#!/usr/bin/env python3
"""Generate fully synthetic contact center data for building and testing the toolkit.

Nothing here is real. Every id, date and number is random with a fixed seed.
Planted patterns (so your tools can prove they find them):
  - Driver "card_dispute": long AHT for ALL agents (policy complexity).
  - Agent A007: slow on every driver (skill issue).
  - Evaluator E06: scores +1 higher than others in calibration (bias).
  - Item C1_script_and_wording: evaluators disagree a lot (ambiguous anchors).
  - Treated group in impact_series.csv drops 15 percent after week 7 (planted effect).
  - Wave 2 in waves.csv has a repeat-contact spike (early warning test).

Usage: python data/generate_synthetic_data.py [--out data/synthetic] [--seed 42]
Needs: numpy, pandas.
"""
from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import pandas as pd

ITEMS = [
    "A1_correct_information", "A2_correct_tool_use", "S1_issue_resolved",
    "S2_root_need_identified", "C1_script_and_wording", "C2_record_keeping",
    "P1_call_flow", "P3_hold_and_transfer", "E1_tone_and_empathy", "E2_clarity",
]
GATES = [
    "G1_identity_verification", "G2_no_otp_pin_request", "G3_required_disclosures",
    "G4_data_privacy", "G5_no_unapproved_promise", "G6_complaint_and_fraud_handling",
]
REASONS = {
    "app_login_token": 0.18, "card_dispute": 0.12, "transfer_failed": 0.14,
    "loan_fee_question": 0.10, "fraud_report": 0.05, "card_activation": 0.09,
    "statement_request": 0.10, "wealth_product_info": 0.07, "complaint_followup": 0.08,
    "other": 0.07,
}
BASE_AHT = {  # seconds, talk part
    "app_login_token": 300, "card_dispute": 540, "transfer_failed": 330,
    "loan_fee_question": 360, "fraud_report": 480, "card_activation": 210,
    "statement_request": 180, "wealth_product_info": 420, "complaint_followup": 400,
    "other": 300,
}
PRODUCTS = {
    "app_login_token": "digital", "card_dispute": "cards", "transfer_failed": "digital",
    "loan_fee_question": "loans", "fraud_report": "cards", "card_activation": "cards",
    "statement_request": "deposits", "wealth_product_info": "wealth",
    "complaint_followup": "general", "other": "general",
}


def make_agents(rng):
    n = 60
    teams = [f"T{(i % 6) + 1}" for i in range(n)]
    return pd.DataFrame({
        "agent_id": [f"A{i + 1:03d}" for i in range(n)],
        "team": teams,
        "tenure_months": rng.integers(1, 96, n),
        "channel_skill": rng.choice(["voice", "chat", "blended"], n, p=[0.5, 0.2, 0.3]),
    })


def make_interactions(rng, agents):
    n = 6000
    start = pd.Timestamp("2026-01-05")
    days = rng.integers(0, 84, n)
    reasons = rng.choice(list(REASONS), n, p=list(REASONS.values()))
    channel = rng.choice(["voice", "chat", "whatsapp"], n, p=[0.55, 0.30, 0.15])
    agent = rng.choice(agents["agent_id"], n)
    talk = np.array([BASE_AHT[r] for r in reasons]) * rng.lognormal(0, 0.25, n)
    talk = np.where(channel == "voice", talk, talk * 1.4)  # chat takes longer elapsed
    talk = np.where(agent == "A007", talk * 1.5, talk)
    hold = rng.gamma(2, 20, n) * (reasons == "card_dispute").clip(0.5, 1) * 2
    wrap = rng.gamma(3, 25, n)
    transferred = rng.random(n) < np.where(reasons == "fraud_report", 0.35, 0.10)
    repeat_p = np.where(np.isin(reasons, ["transfer_failed", "card_dispute"]), 0.22, 0.09)
    repeat = rng.random(n) < repeat_p
    csat = np.clip(np.round(4.3 - repeat * 1.2 - transferred * 0.5 + rng.normal(0, 0.8, n)), 1, 5)
    csat = np.where(rng.random(n) < 0.7, np.nan, csat)  # 30 percent respond
    reason_out = np.where(rng.random(n) < 0.03, None, reasons)
    df = pd.DataFrame({
        "interaction_id": [f"I{i + 1:06d}" for i in range(n)],
        "date": (start + pd.to_timedelta(days, unit="D")).date,
        "channel": channel,
        "product": [PRODUCTS[r] for r in reasons],
        "contact_reason": reason_out,
        "agent_id": agent,
        "customer_id": [f"C{rng.integers(1, 3500):05d}" for _ in range(n)],
        "talk_sec": talk.round(0), "hold_sec": hold.round(0), "wrap_sec": wrap.round(0),
        "transferred": transferred, "repeat_7d": repeat, "csat": csat,
    })
    df["aht_sec"] = df["talk_sec"] + df["hold_sec"] + df["wrap_sec"]
    return df.sort_values("date").reset_index(drop=True)


def make_qa_evaluations(rng, inter, agents):
    sample = inter.sample(700, random_state=1).copy()
    evaluators = [f"E{i:02d}" for i in range(1, 7)]
    rows = []
    for _, r in sample.iterrows():
        row = {
            "evaluation_id": f"Q{len(rows) + 1:05d}",
            "interaction_id": r.interaction_id, "agent_id": r.agent_id,
            "channel": r.channel, "evaluator_id": rng.choice(evaluators),
            "scorecard_version": "1.0-draft",
        }
        quality = rng.normal(1.55, 0.35)
        for it in ITEMS:
            if it == "P1_call_flow" and r.channel != "voice":
                row[it] = np.nan
                continue
            row[it] = int(np.clip(round(quality + rng.normal(0, 0.45)), 0, 2))
        for g in GATES:
            row[g + "_fail"] = bool(rng.random() < (0.03 if g != "G3_required_disclosures" else 0.05))
        rows.append(row)
    return pd.DataFrame(rows)


def make_calibration(rng):
    evaluators = [f"E{i:02d}" for i in range(1, 7)]
    rows = []
    for s in range(1, 4):
        for k in range(1, 9):
            iid = f"CAL{s}-{k}"
            truth = {it: int(np.clip(round(rng.normal(1.5, 0.6)), 0, 2)) for it in ITEMS}
            for ev in evaluators:
                for it in ITEMS:
                    noise = rng.choice([-1, 0, 0, 0, 1])
                    if it == "C1_script_and_wording":      # ambiguous item
                        score = int(rng.integers(0, 3))
                    else:
                        score = truth[it] + noise
                    if ev == "E06":                         # biased evaluator
                        score += 1
                    rows.append({"session_id": f"S{s}", "interaction_id": iid,
                                 "evaluator_id": ev, "item_id": it,
                                 "score": int(np.clip(score, 0, 2))})
    return pd.DataFrame(rows)


def make_contacts_interval(rng):
    idx = pd.date_range("2026-01-05", periods=84 * 48, freq="30min")
    rows = []
    for ch, level, aht in [("voice", 38, 420), ("chat", 22, 780), ("whatsapp", 12, 900)]:
        hour = idx.hour + idx.minute / 60
        daily = np.exp(-((hour - 11) ** 2) / 18) + 0.6 * np.exp(-((hour - 15) ** 2) / 12) + 0.05
        weekday = np.where(idx.dayofweek >= 5, 0.6, 1.0)
        payday = np.where(np.isin(idx.day, [25, 26, 27]), 1.25, 1.0)
        trend = 1 + 0.002 * np.arange(len(idx)) / 48
        mu = level * daily * weekday * payday * trend
        vol = rng.poisson(mu)
        rows.append(pd.DataFrame({
            "interval_start": idx, "channel": ch, "offered": vol,
            "aht_sec": (aht * rng.lognormal(0, 0.05, len(idx))).round(0),
        }))
    return pd.concat(rows, ignore_index=True)


def make_capa(rng):
    base = pd.Timestamp("2026-10-01")
    sev = rng.choice(["low", "medium", "high", "critical"], 30, p=[0.3, 0.4, 0.22, 0.08])
    opened = base + pd.to_timedelta(rng.integers(0, 60, 30), unit="D")
    due = opened + pd.to_timedelta(np.where(sev == "critical", 7, 30), unit="D")
    status = rng.choice(["open", "in_progress", "verification", "closed"], 30, p=[0.2, 0.3, 0.15, 0.35])
    return pd.DataFrame({
        "issue_id": [f"CAPA{i + 1:03d}" for i in range(30)],
        "source": rng.choice(["qa_finding", "gate_failure", "complaint", "audit", "analytics"], 30),
        "severity": sev, "opened": opened.date, "due": due.date, "status": status,
        "owner": rng.choice(["Ops", "Training", "Digital", "IT", "Compliance", "Product"], 30),
        "root_cause_id": [f"RC{rng.integers(1, 15):02d}" for _ in range(30)],
        "evidence_attached": status == "closed",
    })


def make_waves(rng):
    rows = []
    for w, (cust, day) in enumerate([(40000, 0), (120000, 21), (176000, 49)], start=1):
        for d in range(-3, 11):
            repeat = 0.09 + (0.06 if (w == 2 and 2 <= d <= 5) else 0.0) + rng.normal(0, 0.005)
            rows.append({
                "wave_id": f"W{w}", "customers": cust,
                "date": (pd.Timestamp("2026-06-01") + pd.Timedelta(days=day + d)).date(),
                "day_offset": d,
                "contacts": int(cust * 0.004 * (1 + max(0, 1 - abs(d - 1) / 5)) + rng.integers(0, 40)),
                "forecast": int(cust * 0.0035),
                "repeat_rate": round(float(repeat), 4),
                "critical_errors": int(rng.poisson(2 + (4 if (w == 2 and 2 <= d <= 5) else 0))),
            })
    return pd.DataFrame(rows)


def make_impact_series(rng):
    rows = []
    for grp in ["treated", "control"]:
        for week in range(1, 15):
            level = 100 + 0.5 * week + rng.normal(0, 2)
            if grp == "treated" and week >= 8:
                level *= 0.85          # planted effect
            rows.append({"group": grp, "week": week, "weekly_contacts": round(level, 1)})
    return pd.DataFrame(rows)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="data/synthetic")
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()
    rng = np.random.default_rng(args.seed)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    agents = make_agents(rng)
    inter = make_interactions(rng, agents)
    files = {
        "agents.csv": agents,
        "interactions.csv": inter,
        "qa_evaluations.csv": make_qa_evaluations(rng, inter, agents),
        "calibration_sessions.csv": make_calibration(rng),
        "contacts_interval.csv": make_contacts_interval(rng),
        "capa.csv": make_capa(rng),
        "waves.csv": make_waves(rng),
        "impact_series.csv": make_impact_series(rng),
    }
    for name, df in files.items():
        df.to_csv(out / name, index=False)
        print(f"{name}: {len(df):,} rows")
    print(f"Written to {out.resolve()}. All data is synthetic.")


if __name__ == "__main__":
    main()
