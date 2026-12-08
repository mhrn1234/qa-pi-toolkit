#!/usr/bin/env python3
"""Build the QA and PI toolkit workbook (xlsx) for upload to Google Sheets.

Everything in it is synthetic. Usage:
    python workbook/build_workbook.py --synthetic /tmp/synth --out /tmp/qa_pi_toolkit.xlsx
The synthetic folder comes from workbook/source/generate_synthetic_data.py.

Formulas that need Google Sheets functions (MAP, LAMBDA) are written after upload,
from workbook/sheets_formulas.json, which this script also produces.
"""
from __future__ import annotations

import argparse
import json
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import pandas as pd
import yaml
from openpyxl import Workbook
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

HERE = Path(__file__).parent
VERSION = "1.0"
BUILD_DATE = date(2026, 12, 8)
MAX_ROWS = 3000
MANAGER = "MGR"

HEAD_FILL = PatternFill("solid", fgColor="1F3A5F")
HEAD_FONT = Font(bold=True, color="FFFFFF")
CALC_FILL = PatternFill("solid", fgColor="E8EEF5")
INPUT_FILL = PatternFill("solid", fgColor="FFF7D6")
RED_FILL = PatternFill("solid", fgColor="F4C7C3")
GREEN_FILL = PatternFill("solid", fgColor="D9EAD3")
AMBER_FILL = PatternFill("solid", fgColor="FCE8B2")
WRAP = Alignment(wrap_text=True, vertical="top")

# ---------------------------------------------------------------- scorecard
TYPE_ORDER = ["compliance", "customer", "business", "noncritical"]
ITEM_TYPES = {
    "G1": "compliance", "G2": "compliance", "G3": "compliance", "G4": "compliance",
    "G6": "customer", "A1": "customer", "S1": "customer",
    "G5": "business", "A2": "business", "C2": "business",
    "S2": "noncritical", "C1": "noncritical", "P1": "noncritical", "P2": "noncritical",
    "P3": "noncritical", "E1": "noncritical", "E2": "noncritical",
}
ITEM_ORDER = list(ITEM_TYPES)
WEIGHTS = {"S2": 20, "C1": 15, "P1": 20, "P2": 20, "P3": 20, "E1": 20, "E2": 25}
GROUPS = {"P1": "process", "P2": "process", "P3": "process"}
NAMES_ID = {
    "G1": "Verifikasi identitas sebelum informasi rekening dibagikan",
    "G2": "Tidak pernah meminta PIN, OTP, kata sandi atau CVV",
    "G3": "Pengungkapan informasi wajib untuk produk yang dibahas",
    "G4": "Data nasabah tidak terbuka ke pihak atau kanal yang tidak berwenang",
    "G5": "Tidak ada janji di luar skrip dan kebijakan yang disetujui",
    "G6": "Pengaduan dan dugaan penipuan dicatat dan dieskalasi",
    "A1": "Informasi yang diberikan benar dan terkini",
    "A2": "Sistem dan basis pengetahuan digunakan dengan benar",
    "S1": "Masalah nasabah terselesaikan atau dieskalasi dengan benar",
    "S2": "Agen menemukan kebutuhan mendasar nasabah",
    "C1": "Kalimat wajib dan skrip yang disetujui diikuti",
    "C2": "Catatan kasus lengkap dan akurat",
    "P1": "Pembukaan, penutupan dan alur panggilan diikuti",
    "P2": "Waktu respons, struktur dan tanpa salah tempel",
    "P3": "Hold dan transfer ditangani dengan benar",
    "E1": "Nada, empati dan bahasa sesuai nasabah",
    "E2": "Penjelasan jelas dan tanpa istilah teknis",
}
TYPE_LABEL = {
    "compliance": "Compliance critical", "customer": "Customer critical",
    "business": "Business critical", "noncritical": "Non-critical",
}


def load_scorecard():
    src = yaml.safe_load((HERE / "source" / "scorecard_v1_draft.yaml").read_text())["scorecard"]
    raw = yaml.safe_load((HERE / "source" / "scorecard_v1_draft.yaml").read_text())
    by_code = {}
    for g in raw["gates"]:
        code = g["id"].split("_")[0]
        by_code[code] = {
            "item_id": g["id"], "name": g["name"], "channels": g["applies_to"],
            "fail": g["anchor_fail"], "one": "", "pass": "Done as required.",
        }
    for sec in raw["sections"]:
        for it in sec["items"]:
            code = it["id"].split("_")[0]
            by_code[code] = {
                "item_id": it["id"], "name": it["name"], "channels": it["channels"],
                "fail": it["anchors"][0], "one": it["anchors"][1], "pass": it["anchors"][2],
            }
    rows = []
    for code in ITEM_ORDER:
        b = by_code[code]
        t = ITEM_TYPES[code]
        critical = t != "noncritical"
        one = b["one"]
        if critical and code[0] != "G":
            # ASSUMPTION: the old "partly met" level counts as Pass, with a coaching note
            one = "Counts as Pass (old partly met level): " + one
        rows.append({
            "code": code, "item_id": b["item_id"], "name_en": b["name"], "name_id": NAMES_ID[code],
            "type": t, "channels": ",".join(b["channels"]), "weight": WEIGHTS.get(code, ""),
            "group": GROUPS.get(code, ""), "anchor_low": b["fail"],
            "anchor_mid": "" if critical and code[0] == "G" else one,
            "anchor_high": b["pass"], "na_allowed": "Yes", "version": VERSION,
        })
    return src, rows


# ----------------------------------------------------------------- settings
SETTINGS = [
    # key, label, value, unit, confirm with, note
    ("pass_min", "Result: Pass from score", 85, "points", "QA lead", "Non-critical score at or above this is Pass"),
    ("coaching_min", "Result: Needs coaching from score", 70, "points", "QA lead", "Below this is Below standard"),
    ("sl_target", "Voice service level target", 0.8, "share", "WFM", "80 percent"),
    ("sl_seconds", "Voice service level threshold", 20, "seconds", "WFM", "Answered within"),
    ("shrinkage", "Shrinkage", 0.3, "share", "WFM", "Paid time not available for contacts"),
    ("occupancy_cap", "Occupancy cap", 0.85, "share", "WFM", "Warn above this"),
    ("interval_min", "Planning interval", 30, "minutes", "WFM", "Voice interval length"),
    ("chat_concurrency", "Chat and WhatsApp concurrency", 2, "contacts", "WFM", "Contacts one agent handles at once"),
    ("email_concurrency", "Email concurrency", 1, "contacts", "WFM", ""),
    ("calib_target", "Calibration target: within one point", 0.85, "share", "QA lead", "Agreement target"),
    ("calib_exact_target", "Calibration target: exact", 0.7, "share", "QA lead", ""),
    ("recheck_per_week", "Random rechecks per analyst per week", 5, "evaluations", "QA lead", "COPC unbiased selection"),
    ("qa_coverage_target", "QA coverage target", 0.02, "share of handled", "QA lead", "Evaluations divided by handled contacts"),
    ("repeat_window_days", "Repeat contact window", 7, "days", "Compliance and Ops", "Same customer, same issue"),
    ("complaint_deadline_days", "Complaint resolution deadline", "", "working days", "Compliance", "PLACEHOLDER: from the bank's complaint policy"),
    ("complaint_ack_days", "Complaint acknowledgement deadline", "", "working days", "Compliance", "PLACEHOLDER"),
    ("retention_months", "Evaluation record retention", "", "months", "Compliance and InfoSec", "PLACEHOLDER"),
    ("csat_top_box", "CSAT top box", 4, "rating at or above (1 to 5)", "CX owner", "Satisfied"),
    ("dsat_max", "DSAT", 2, "rating at or below (1 to 5)", "CX owner", "Dissatisfied"),
    ("manager_code", "Manager evaluator code", MANAGER, "code", "", "Code used for your own scores and rechecks"),
]


# ------------------------------------------------------------------- labels
LABELS = [
    ("app_title", "QA toolkit", "Toolkit QA"),
    ("home_score", "Score", "Nilai"),
    ("home_recheck", "Recheck", "Cek ulang"),
    ("home_capacity", "Capacity", "Kapasitas"),
    ("sync", "Sync", "Sinkron"),
    ("unsynced", "Not synced", "Belum sinkron"),
    ("channel", "Channel", "Kanal"),
    ("interaction_ref", "Interaction reference", "Referensi interaksi"),
    ("agent_code", "Agent code", "Kode agen"),
    ("team", "Team", "Tim"),
    ("comment", "Comment (no customer details)", "Komentar (tanpa data nasabah)"),
    ("save", "Save", "Simpan"),
    ("pass", "Pass", "Lulus"),
    ("fail", "Fail", "Gagal"),
    ("na", "N/A", "T/A"),
    ("result_pass", "Pass", "Lulus"),
    ("result_coaching", "Needs coaching", "Perlu pembinaan"),
    ("result_below", "Below standard", "Di bawah standar"),
    ("result_critical", "Critical error", "Kesalahan kritis"),
    ("type_compliance", "Compliance critical", "Kritis kepatuhan"),
    ("type_customer", "Customer critical", "Kritis nasabah"),
    ("type_business", "Business critical", "Kritis bisnis"),
    ("type_noncritical", "Non-critical", "Non-kritis"),
    ("score", "Score", "Skor"),
    ("analyst", "Analyst", "Analis"),
    ("you", "You", "Anda"),
    ("missed_critical", "Missed critical error: flagged for escalation", "Kesalahan kritis terlewat: ditandai untuk eskalasi"),
    ("pii_warning", "This may contain customer details. Remove them before saving.", "Ini mungkin berisi data nasabah. Hapus sebelum menyimpan."),
    ("agents_needed", "Agents needed", "Agen dibutuhkan"),
    ("agents_schedule", "Agents to schedule", "Agen dijadwalkan"),
    ("service_level", "Service level", "Tingkat layanan"),
    ("asa", "Average speed of answer", "Rata-rata kecepatan jawab"),
    ("occupancy", "Occupancy", "Okupansi"),
    ("occupancy_warning", "Occupancy above cap", "Okupansi di atas batas"),
]
for code, name in NAMES_ID.items():
    pass  # item names live on the Scorecard tab in both languages


# ------------------------------------------------------------ helpers
def style_header(ws, ncols, row=1):
    for c in range(1, ncols + 1):
        cell = ws.cell(row=row, column=c)
        cell.fill = HEAD_FILL
        cell.font = HEAD_FONT
        cell.alignment = Alignment(wrap_text=True, vertical="center")
    ws.freeze_panes = ws.cell(row=row + 1, column=1)


def write_table(ws, headers, rows, start_row=1, widths=None):
    for j, h in enumerate(headers, 1):
        ws.cell(row=start_row, column=j, value=h)
    for i, r in enumerate(rows, start_row + 1):
        for j, v in enumerate(r, 1):
            if isinstance(v, float) and np.isnan(v):
                v = None
            ws.cell(row=i, column=j, value=v)
    style_header(ws, len(headers), start_row)
    if widths:
        for j, w in enumerate(widths, 1):
            ws.column_dimensions[get_column_letter(j)].width = w


def add_list_validation(ws, rng, values, allow_blank=True):
    dv = DataValidation(type="list", formula1='"' + ",".join(values) + '"', allow_blank=allow_blank)
    dv.error = "Pick a value from the list"
    dv.showErrorMessage = True
    ws.add_data_validation(dv)
    dv.add(rng)


# ------------------------------------------------------------- evaluations
EVAL_META = [
    "eval_id", "date", "scorecard_version", "channel", "interaction_ref", "agent_code", "team",
    "evaluator", "mode", "original_eval_id", "selection", "status",
]
EVAL_CALC = ["compliance", "customer", "business", "noncritical_score", "result", "official"]
EVAL_TAIL = [
    "comment", "escalation", "submitted", "submitted_at", "submitted_by",
    "created_at", "updated_at", "created_by", "device",
]
EVAL_COLS = EVAL_META + ITEM_ORDER + EVAL_CALC + EVAL_TAIL


def col(name):
    return get_column_letter(EVAL_COLS.index(name) + 1)


def synth_evaluations(synth: Path):
    qa = pd.read_csv(synth / "qa_evaluations.csv")
    inter = pd.read_csv(synth / "interactions.csv")[["interaction_id", "date"]]
    agents = pd.read_csv(synth / "agents.csv")[["agent_id", "team"]]
    qa = qa.merge(inter, on="interaction_id", how="left").merge(agents, on="agent_id", how="left")
    rng = np.random.default_rng(7)
    rows = []
    for _, r in qa.iterrows():
        row = {c: "" for c in EVAL_COLS}
        row.update({
            "eval_id": "EV-" + r.evaluation_id[1:], "date": date.fromisoformat(r.date), "scorecard_version": VERSION,
            "channel": r.channel, "interaction_ref": r.interaction_id, "agent_code": r.agent_id,
            "team": r.team, "evaluator": r.evaluator_id, "mode": "Analyst", "selection": "",
            "status": "Submitted", "submitted": True, "submitted_at": f"{r.date} 17:00",
            "submitted_by": r.evaluator_id, "created_at": f"{r.date} 16:00",
            "updated_at": f"{r.date} 17:00", "created_by": r.evaluator_id, "device": "sheet",
        })
        for g in ["G1", "G2", "G3", "G4", "G5", "G6"]:
            full = [c for c in qa.columns if c.startswith(g + "_") and c.endswith("_fail")][0]
            row[g] = "Fail" if bool(r[full]) else "Pass"
        for code in ["A1", "S1", "A2", "C2"]:
            full = [c for c in qa.columns if c.startswith(code + "_")][0]
            row[code] = "Fail" if r[full] == 0 else "Pass"
        for code in ["S2", "C1", "E1", "E2", "P1", "P3"]:
            full = [c for c in qa.columns if c.startswith(code + "_")][0]
            v = r[full]
            row[code] = "N/A" if pd.isna(v) else int(v)
        # P2 is not in the generator: digital rows get a value near P3, voice gets N/A
        if r.channel == "voice":
            row["P2"] = "N/A"
        else:
            row["P2"] = int(np.clip(row["P3"] + rng.choice([-1, 0, 0, 1]), 0, 2))
        rows.append(row)
    return rows


def synth_rechecks(evals, n=60):
    """Planted rechecks: E06 scores high (bias), C1 is disputed, one missed critical."""
    rng = np.random.default_rng(11)
    pick = rng.choice(len(evals), n, replace=False)
    out = []
    missed_done = False
    for k, i in enumerate(pick, 1):
        a = evals[i]
        r = {c: "" for c in EVAL_COLS}
        r.update({key: a[key] for key in ["date", "scorecard_version", "channel", "interaction_ref", "agent_code", "team"]})
        r.update({
            "eval_id": f"RC-{k:05d}", "evaluator": MANAGER, "mode": "Recheck", "original_eval_id": a["eval_id"],
            "selection": "Random" if k % 8 else "Targeted", "status": "Submitted", "submitted": True,
            "submitted_at": f"{a['date']} 19:00", "submitted_by": MANAGER, "created_at": f"{a['date']} 18:30",
            "updated_at": f"{a['date']} 19:00", "created_by": MANAGER, "device": "phone",
        })
        for code in ITEM_ORDER:
            v = a[code]
            if isinstance(v, int):
                if a["evaluator"] == "E06":
                    v = max(0, v - 1)  # E06 scores one point higher than the reference
                if code == "C1":
                    v = int(rng.integers(0, 3))  # ambiguous anchor
                elif rng.random() < 0.12:
                    v = int(np.clip(v + rng.choice([-1, 1]), 0, 2))
            r[code] = v
        if not missed_done and a["evaluator"] != "E06" and all(a[c] == "Pass" for c in ["G1", "G2", "G3", "G4"]):
            r["G2"] = "Fail"
            r["status"] = "Correction"
            r["escalation"] = "Open"
            r["comment"] = "Synthetic example: analyst missed an OTP request."
            a["status"] = "Superseded"
            missed_done = True
        out.append(r)
    return out


# -------------------------------------------------------------- metrics log
METRIC_COLS = [
    "period_start", "period_end", "channel", "offered", "handled", "abandoned", "answered_in_sl",
    "service_level", "asa_sec", "aht_sec", "first_response_sec", "resolution_hours",
    "repeat_contacts", "repeat_contact_rate", "fcr", "surveys_sent", "survey_responses",
    "response_rate", "csat_top_box", "csat", "dsat_count", "dsat", "nps_promoters",
    "nps_passives", "nps_detractors", "nps", "forecast_volume", "wape", "adherence",
    "occupancy", "shrinkage", "attrition", "absenteeism", "cost_per_contact_idr",
    "qa_evaluations", "qa_planned", "qa_coverage", "source", "notes",
]


def mcol(name):
    return get_column_letter(METRIC_COLS.index(name) + 1)


def synth_metrics(synth: Path):
    inter = pd.read_csv(synth / "interactions.csv", parse_dates=["date"])
    inter["week"] = inter["date"] - pd.to_timedelta(inter["date"].dt.dayofweek, unit="D")
    rng = np.random.default_rng(5)
    rows = []
    for (wk, ch), g in inter.groupby(["week", "channel"]):
        handled = len(g)
        resp = g["csat"].notna().sum()
        top = (g["csat"] >= 4).sum()
        dsat = (g["csat"] <= 2).sum()
        prom = int(resp * rng.uniform(0.35, 0.5))
        det = int(resp * rng.uniform(0.1, 0.2))
        abandoned = int(handled * rng.uniform(0.03, 0.08)) if ch == "voice" else int(handled * rng.uniform(0.01, 0.04))
        offered = handled + abandoned
        rows.append({
            "period_start": wk.date(), "period_end": (wk + pd.Timedelta(days=6)).date(), "channel": ch,
            "offered": offered, "handled": handled, "abandoned": abandoned,
            "answered_in_sl": int(handled * rng.uniform(0.72, 0.88)) if ch == "voice" else None,
            "asa_sec": round(float(rng.uniform(12, 35)), 0) if ch == "voice" else None,
            "aht_sec": round(float(g["aht_sec"].mean()), 0),
            "first_response_sec": None if ch == "voice" else round(float(rng.uniform(25, 90)), 0),
            "resolution_hours": None if ch == "voice" else round(float(rng.uniform(0.3, 2.5)), 1),
            "repeat_contacts": int(g["repeat_7d"].sum()), "surveys_sent": handled,
            "survey_responses": int(resp), "csat_top_box": int(top), "dsat_count": int(dsat),
            "nps_promoters": prom, "nps_detractors": det, "nps_passives": int(resp - prom - det),
            "forecast_volume": int(offered * rng.uniform(0.9, 1.1)),
            "adherence": round(float(rng.uniform(0.86, 0.94)), 3),
            "occupancy": round(float(rng.uniform(0.72, 0.9)), 3),
            "shrinkage": round(float(rng.uniform(0.27, 0.34)), 3),
            "attrition": None, "absenteeism": round(float(rng.uniform(0.03, 0.07)), 3),
            "source": "synthetic", "notes": "",
        })
    return rows


# --------------------------------------------------------------------- main
def build(synth: Path, out: Path):
    src, card = load_scorecard()
    wb = Workbook()
    wb.remove(wb.active)
    order = [
        "Read me", "Summary", "Evaluations", "Recheck queue", "Calibration", "Calibration data", "Metrics log",
        "Capacity calculator", "Capacity scenarios", "Plan 30-60-90", "Stakeholders",
        "Scorecard", "Scorecard changelog", "Settings", "Labels", "Synthetic data", "Sync log",
    ]
    ws = {name: wb.create_sheet(name) for name in order}

    # Settings
    s = ws["Settings"]
    write_table(
        s, ["key", "setting", "value", "unit", "status", "confirm with", "note"],
        [(k, lab, v, u, "ASSUMPTION", who, note) for k, lab, v, u, who, note in SETTINGS],
        widths=[22, 40, 12, 22, 14, 24, 50],
    )
    srow = {k: i + 2 for i, (k, *_) in enumerate(SETTINGS)}

    def setting(key):
        return f"Settings!$C${srow[key]}"

    for k, r in srow.items():
        s.cell(row=r, column=3).fill = INPUT_FILL

    # Scorecard
    sc = ws["Scorecard"]
    sc_cols = ["code", "item_id", "name_en", "name_id", "type", "channels", "weight", "group",
               "anchor_fail_or_0", "anchor_1", "anchor_pass_or_2", "na_allowed", "version"]
    write_table(sc, sc_cols, [[r[k] for k in ["code", "item_id", "name_en", "name_id", "type", "channels",
                                              "weight", "group", "anchor_low", "anchor_mid", "anchor_high",
                                              "na_allowed", "version"]] for r in card],
                widths=[7, 30, 45, 45, 13, 26, 8, 10, 45, 45, 45, 10, 9])
    for row in sc.iter_rows(min_row=2):
        for c in row:
            c.alignment = WRAP
    sc_row = {r["code"]: i + 2 for i, r in enumerate(card)}
    sc.cell(row=len(card) + 3, column=6, value="Total non-critical weight")
    sc.cell(row=len(card) + 3, column=7, value=f"=G{sc_row['S2']}+G{sc_row['C1']}+G{sc_row['P1']}+G{sc_row['E1']}+G{sc_row['E2']}")
    sc.cell(row=len(card) + 4, column=6, value="Process items P1, P2, P3 share one weight: the average of the items that apply to the channel.")

    def weight(code):
        return f"Scorecard!$G${sc_row[code]}"

    # Scorecard changelog
    write_table(ws["Scorecard changelog"], ["version", "date", "what changed", "why", "approved by"], [
        (VERSION, BUILD_DATE.isoformat(),
         "First COPC version from the draft scorecard: critical items split into compliance, customer and business types "
         "and scored Pass, Fail or N/A (A1, S1, A2, C2 moved from 0 to 2); non-critical weights S2 20, C1 15, process 20, E1 20, E2 25.",
         "Report critical error accuracy by type, COPC style. Weights are a starting hypothesis to calibrate.", "Pending"),
    ], widths=[9, 12, 80, 60, 14])

    # Labels
    write_table(ws["Labels"], ["key", "en", "id"], LABELS, widths=[22, 50, 50])

    # Evaluations
    ev = ws["Evaluations"]
    evals = synth_evaluations(synth)
    rechecks = synth_rechecks(evals)
    all_rows = evals + rechecks
    all_rows.sort(key=lambda r: (str(r["date"]), r["eval_id"]))
    headers = list(EVAL_COLS)
    write_table(ev, headers, [[r.get(c, "") if c not in EVAL_CALC else None for c in EVAL_COLS] for r in all_rows])
    for c in EVAL_CALC:
        L = col(c)
        ev[f"{L}1"].fill = PatternFill("solid", fgColor="3D6A99")
        ev.column_dimensions[L].width = 13
    for c in ITEM_ORDER:
        ev.column_dimensions[col(c)].width = 6
    for c, w in [("eval_id", 11), ("date", 11), ("interaction_ref", 13), ("comment", 40), ("original_eval_id", 12)]:
        ev.column_dimensions[col(c)].width = w
    last = MAX_ROWS
    add_list_validation(ev, f"{col('channel')}2:{col('channel')}{last}", ["voice", "chat", "whatsapp", "email"])
    add_list_validation(ev, f"{col('mode')}2:{col('mode')}{last}", ["Analyst", "Own", "Recheck"])
    add_list_validation(ev, f"{col('selection')}2:{col('selection')}{last}", ["Random", "Targeted"])
    add_list_validation(ev, f"{col('status')}2:{col('status')}{last}", ["Draft", "Submitted", "Superseded", "Correction"])
    add_list_validation(ev, f"{col('escalation')}2:{col('escalation')}{last}", ["Open", "Escalated", "Closed"])
    crit = [c for c in ITEM_ORDER if ITEM_TYPES[c] != "noncritical"]
    nonc = [c for c in ITEM_ORDER if ITEM_TYPES[c] == "noncritical"]
    add_list_validation(ev, f"{col(crit[0])}2:{col(crit[-1])}{last}", ["Pass", "Fail", "N/A"])
    add_list_validation(ev, f"{col(nonc[0])}2:{col(nonc[-1])}{last}", ["0", "1", "2", "N/A"])
    res = col("result")
    ev.conditional_formatting.add(f"{col(crit[0])}2:{col(crit[-1])}{last}", FormulaRule(formula=[f'{col(crit[0])}2="Fail"'], fill=RED_FILL))
    ev.conditional_formatting.add(f"{col('compliance')}2:{col('business')}{last}", FormulaRule(formula=[f'{col("compliance")}2="Fail"'], fill=RED_FILL))
    ev.conditional_formatting.add(f"{res}2:{res}{last}", FormulaRule(formula=[f'{res}2="Critical error"'], fill=RED_FILL))
    ev.conditional_formatting.add(f"{res}2:{res}{last}", FormulaRule(formula=[f'{res}2="Pass"'], fill=GREEN_FILL))
    ev.conditional_formatting.add(f"{res}2:{res}{last}", FormulaRule(formula=[f'{res}2="Needs coaching"'], fill=AMBER_FILL))
    esc = col("escalation")
    ev.conditional_formatting.add(f"{esc}2:{esc}{last}", FormulaRule(formula=[f'{esc}2="Open"'], fill=RED_FILL))
    ev.freeze_panes = "F2"
    for i in range(2, len(all_rows) + 2):
        ev[f"{col('date')}{i}"].number_format = "yyyy-mm-dd"

    # Formulas for the computed columns, written after upload (Sheets MAP and LAMBDA).
    def rng_(c):
        return f"{col(c)}2:{col(c)}"

    type_formulas = {}
    for t in ["compliance", "customer", "business"]:
        codes = [c for c in ITEM_ORDER if ITEM_TYPES[c] == t]
        args = ", ".join(rng_(c) for c in codes)
        params = ", ".join("x_" + c.lower() for c in codes)
        fails = " + ".join(f'(x_{c.lower()}="Fail")' for c in codes)
        passes = " + ".join(f'(x_{c.lower()}="Pass")' for c in codes)
        type_formulas[t] = (
            f'={{"{t}"; MAP({rng_("eval_id")}, {args}, LAMBDA(x_id, {params}, '
            f'IF(x_id="", "", IF({fails} > 0, "Fail", IF({passes} > 0, "Pass", "N/A")))))}}'
        )
    score_f = (
        f'={{"noncritical_score"; MAP({rng_("eval_id")}, {rng_("channel")}, {rng_("S2")}, {rng_("C1")}, {rng_("P1")}, '
        f'{rng_("P2")}, {rng_("P3")}, {rng_("E1")}, {rng_("E2")}, LAMBDA(x_id, x_ch, x_s2, x_c1, x_p1, x_p2, x_p3, x_e1, x_e2, '
        f'IF(x_id="", "", LET('
        f'y_a, IF(AND(x_ch="voice", ISNUMBER(x_p1)), x_p1, -1), '
        f'y_b, IF(AND(OR(x_ch="chat", x_ch="whatsapp", x_ch="email"), ISNUMBER(x_p2)), x_p2, -1), '
        f'y_c, IF(AND(OR(x_ch="voice", x_ch="chat", x_ch="whatsapp"), ISNUMBER(x_p3)), x_p3, -1), '
        f'y_n, (y_a >= 0) + (y_b >= 0) + (y_c >= 0), '
        f'y_m, IF(y_n > 0, (MAX(y_a, 0) + MAX(y_b, 0) + MAX(y_c, 0)) / y_n, 0), '
        f'y_num, {weight("S2")} * IF(ISNUMBER(x_s2), x_s2 / 2, 0) + {weight("C1")} * IF(ISNUMBER(x_c1), x_c1 / 2, 0) + '
        f'{weight("P1")} * y_m / 2 + {weight("E1")} * IF(ISNUMBER(x_e1), x_e1 / 2, 0) + {weight("E2")} * IF(ISNUMBER(x_e2), x_e2 / 2, 0), '
        f'y_den, {weight("S2")} * ISNUMBER(x_s2) + {weight("C1")} * ISNUMBER(x_c1) + {weight("P1")} * (y_n > 0) + '
        f'{weight("E1")} * ISNUMBER(x_e1) + {weight("E2")} * ISNUMBER(x_e2), '
        f'IF(y_den = 0, "", ROUND(100 * y_num / y_den, 1))))))}}'
    )
    result_f = (
        f'={{"result"; MAP({rng_("eval_id")}, {rng_("compliance")}, {rng_("customer")}, {rng_("business")}, '
        f'{rng_("noncritical_score")}, LAMBDA(x_id, x_c, x_u, x_b, x_s, IF(x_id="", "", '
        f'IF(OR(x_c="Fail", x_u="Fail", x_b="Fail"), "Critical error", IF(x_s="", "", '
        f'IF(x_s >= {setting("pass_min")}, "Pass", IF(x_s >= {setting("coaching_min")}, "Needs coaching", "Below standard")))))))}}'
    )
    official_f = (
        f'={{"official"; MAP({rng_("eval_id")}, {rng_("mode")}, {rng_("status")}, LAMBDA(x_id, x_m, x_st, '
        f'IF(x_id="", "", IF(x_st="Correction", "Yes", IF(x_st="Superseded", "No", '
        f'IF(AND(x_st="Submitted", x_m<>"Recheck"), "Yes", "No"))))))}}'
    )
    sheets_formulas = {
        f"Evaluations!{col('compliance')}1": type_formulas["compliance"],
        f"Evaluations!{col('customer')}1": type_formulas["customer"],
        f"Evaluations!{col('business')}1": type_formulas["business"],
        f"Evaluations!{col('noncritical_score')}1": score_f,
        f"Evaluations!{col('result')}1": result_f,
        f"Evaluations!{col('official')}1": official_f,
    }

    # Calibration data (formal sessions, long format)
    cal = pd.read_csv(synth / "calibration_sessions.csv")
    cal["code"] = cal["item_id"].str.split("_").str[0]

    def cal_score(r):
        if ITEM_TYPES[r.code] != "noncritical":
            return "Fail" if r.score == 0 else "Pass"
        return int(r.score)

    cal["value"] = cal.apply(cal_score, axis=1)
    write_table(ws["Calibration data"], ["session_id", "session_date", "interaction_ref", "evaluator", "item", "score", "reference"],
                [(r.session_id, (date(2026, 11, 3) + timedelta(days=7 * (int(r.session_id[1:]) - 1))).isoformat(),
                  r.interaction_id, r.evaluator_id, r.code, r.value, "") for r in cal.itertuples()],
                widths=[11, 13, 15, 11, 8, 8, 11])
    ws["Calibration data"]["I1"] = "Formal sessions: every evaluator scores the same interactions blind. Leave reference blank to use the group median."
    ws["Calibration data"]["I2"] = "Synthetic data: evaluator E06 scores higher than others, item C1 has ambiguous anchors."

    # Calibration (figures written by the workbook script)
    c = ws["Calibration"]
    c["A1"] = "Calibration figures"
    c["A1"].font = Font(bold=True, size=14)
    c["A2"] = "Written by the workbook script after each sync (Extensions, then QA toolkit, then Refresh calibration). Every figure shows n."
    c["A3"] = "Caveat: kappa is sensitive to skewed scores; read it next to raw agreement. Small n means wide uncertainty."
    c["A5"] = "Status"
    c["B5"] = "Not computed yet"
    c["A5"].font = Font(bold=True)

    # Metrics log
    m = ws["Metrics log"]
    mrows = synth_metrics(synth)
    write_table(m, METRIC_COLS, [[r.get(k) for k in METRIC_COLS] for r in mrows])
    for i in range(2, len(mrows) + 2):
        f = {
            "service_level": f'=IF(OR({mcol("answered_in_sl")}{i}="",{mcol("offered")}{i}=0),"",{mcol("answered_in_sl")}{i}/{mcol("offered")}{i})',
            "repeat_contact_rate": f'=IF({mcol("handled")}{i}>0,{mcol("repeat_contacts")}{i}/{mcol("handled")}{i},"")',
            "fcr": f'=IF({mcol("repeat_contact_rate")}{i}="","",1-{mcol("repeat_contact_rate")}{i})',
            "response_rate": f'=IF({mcol("surveys_sent")}{i}>0,{mcol("survey_responses")}{i}/{mcol("surveys_sent")}{i},"")',
            "csat": f'=IF({mcol("survey_responses")}{i}>0,{mcol("csat_top_box")}{i}/{mcol("survey_responses")}{i},"")',
            "dsat": f'=IF({mcol("survey_responses")}{i}>0,{mcol("dsat_count")}{i}/{mcol("survey_responses")}{i},"")',
            "nps": f'=IF({mcol("survey_responses")}{i}>0,ROUND(100*({mcol("nps_promoters")}{i}-{mcol("nps_detractors")}{i})/{mcol("survey_responses")}{i},0),"")',
            "wape": f'=IF(OR({mcol("forecast_volume")}{i}="",{mcol("offered")}{i}=0),"",ABS({mcol("forecast_volume")}{i}-{mcol("offered")}{i})/{mcol("offered")}{i})',
            "qa_evaluations": (f'=COUNTIFS(Evaluations!${col("channel")}:${col("channel")},{mcol("channel")}{i},'
                               f'Evaluations!${col("date")}:${col("date")},">="&{mcol("period_start")}{i},'
                               f'Evaluations!${col("date")}:${col("date")},"<="&{mcol("period_end")}{i},'
                               f'Evaluations!${col("official")}:${col("official")},"Yes")'),
            "qa_planned": f'=ROUND({mcol("handled")}{i}*{setting("qa_coverage_target")},0)',
            "qa_coverage": f'=IF({mcol("handled")}{i}>0,{mcol("qa_evaluations")}{i}/{mcol("handled")}{i},"")',
        }
        for k, v in f.items():
            cell = m[f"{mcol(k)}{i}"]
            cell.value = v
            cell.fill = CALC_FILL
    pct = ["service_level", "repeat_contact_rate", "fcr", "response_rate", "csat", "dsat", "wape", "adherence",
           "occupancy", "shrinkage", "attrition", "absenteeism", "qa_coverage"]
    for k in pct:
        for i in range(2, 400):
            m[f"{mcol(k)}{i}"].number_format = "0.0%"
    for k in ["period_start", "period_end"]:
        for i in range(2, len(mrows) + 2):
            m[f"{mcol(k)}{i}"].number_format = "yyyy-mm-dd"
    add_list_validation(m, f"{mcol('channel')}2:{mcol('channel')}400", ["voice", "chat", "whatsapp", "email"])
    m["A" + str(len(mrows) + 3)] = ("Shaded columns are formulas: copy them down when you add a row. Definitions: Read me. "
                                   "Synthetic rows are marked synthetic in the source column.")

    # Capacity calculator
    cc = ws["Capacity calculator"]
    cc["A1"] = "Capacity calculator"
    cc["A1"].font = Font(bold=True, size=14)
    cc["A2"] = "Yellow cells are inputs. Defaults come from Settings. Voice uses Erlang C; digital uses workload hours."
    voice_inputs = [
        ("Voice: contacts in the interval", 100, None),
        ("Interval length (minutes)", f"={setting('interval_min')}", None),
        ("Average handling time (seconds)", 180, None),
        ("Service level target", f"={setting('sl_target')}", "0%"),
        ("Answered within (seconds)", f"={setting('sl_seconds')}", None),
        ("Shrinkage", f"={setting('shrinkage')}", "0%"),
        ("Occupancy cap", f"={setting('occupancy_cap')}", "0%"),
    ]
    for i, (lab, v, fmt) in enumerate(voice_inputs, 4):
        cc[f"A{i}"] = lab
        cc[f"B{i}"] = v
        cc[f"B{i}"].fill = INPUT_FILL
        if fmt:
            cc[f"B{i}"].number_format = fmt
    # B4 contacts, B5 interval, B6 aht, B7 target, B8 seconds, B9 shrinkage, B10 cap
    cc["A12"] = "Traffic (Erlangs)"
    cc["B12"] = "=B4*B6/(B5*60)"
    cc["A13"] = "Agents needed (Erlang C)"
    cc["B13"] = '=IFERROR(INDEX($E$4:$E$503,MATCH(TRUE,INDEX(($G$4:$G$503>=B7)*($E$4:$E$503>B12)>0,0),0)),"over 500")'
    cc["A14"] = "Agents after occupancy cap"
    cc["B14"] = "=MAX(B13,ROUNDUP(B12/B10,0))"
    cc["A15"] = "Agents to schedule (after shrinkage)"
    cc["B15"] = "=ROUNDUP(B14/(1-B9),0)"
    cc["A16"] = "Expected service level"
    cc["B16"] = "=INDEX($G$4:$G$503,B14)"
    cc["B16"].number_format = "0.0%"
    cc["A17"] = "Average speed of answer (seconds)"
    cc["B17"] = "=ROUND(INDEX($F$4:$F$503,B14)*B6/(B14-B12),1)"
    cc["A18"] = "Occupancy"
    cc["B18"] = "=B12/B14"
    cc["B18"].number_format = "0.0%"
    cc["A19"] = "Warning"
    cc["B19"] = '=IF(B12/B13>B10,"Occupancy at the Erlang C answer is above the cap: staffed to the cap instead","")'
    for i in range(12, 20):
        cc[f"B{i}"].fill = CALC_FILL
    digital_inputs = [
        ("Digital: contacts in the period", 120, None),
        ("Period length (hours)", 1, None),
        ("Average handling time (seconds)", 600, None),
        ("Concurrency", f"={setting('chat_concurrency')}", None),
    ]
    for i, (lab, v, fmt) in enumerate(digital_inputs, 22):
        cc[f"A{i}"] = lab
        cc[f"B{i}"] = v
        cc[f"B{i}"].fill = INPUT_FILL
    cc["A27"] = "Workload hours"
    cc["B27"] = "=B22*B24/3600"
    cc["A28"] = "Agents needed"
    cc["B28"] = "=ROUNDUP(B27/(B23*B25*B10),0)"
    cc["A29"] = "Agents to schedule (after shrinkage)"
    cc["B29"] = "=ROUNDUP(B27/(B23*B25*B10)/(1-B9),0)"
    for i in range(27, 30):
        cc[f"B{i}"].fill = CALC_FILL
    cc["A31"] = "ASSUMPTION: digital agents = workload hours / (period hours x concurrency x occupancy cap), then shrinkage. Confirm with WFM."
    cc["E3"], cc["F3"], cc["G3"] = "agents", "prob. wait", "service level"
    for k in range(1, 501):
        r = k + 3
        cc[f"E{r}"] = k
        cc[f"F{r}"] = (f'=IF(E{r}<=$B$12,1,POISSON.DIST(E{r},$B$12,FALSE)/(POISSON.DIST(E{r},$B$12,FALSE)'
                       f'+(1-$B$12/E{r})*POISSON.DIST(E{r}-1,$B$12,TRUE)))')
        cc[f"G{r}"] = f"=IF(E{r}<=$B$12,0,1-F{r}*EXP(-(E{r}-$B$12)*$B$8/$B$6))"
    cc["E2"] = "Erlang C table (helper)"
    cc.column_dimensions["A"].width = 42
    cc.column_dimensions["B"].width = 16

    # Capacity scenarios
    write_table(ws["Capacity scenarios"], ["scenario_id", "saved_at", "name", "channel", "contacts", "period_min",
                                           "aht_sec", "sl_target", "sl_seconds", "shrinkage", "occupancy_cap", "concurrency",
                                           "agents_needed", "agents_to_schedule", "service_level", "asa_sec", "occupancy",
                                           "workload_hours", "created_by", "device"], [], widths=[14, 17, 24] + [11] * 17)

    # Plan 30-60-90
    plan = [
        ("1-30", "Listen and baseline", "One-page what I heard note shared with manager", "Me", 14),
        ("1-30", "Listen and baseline", "Written approval route for data access and tool use", "Me, InfoSec", 10),
        ("1-30", "Listen and baseline", "Current scorecards, calibration records and QA results collected", "QA team", 14),
        ("1-30", "Listen and baseline", "First calibration session run and agreement rate shown", "Me, QA analysts", 14),
        ("1-30", "Listen and baseline", "Metric definitions agreed with each data owner", "Me, MIS, WFM", 30),
        ("1-30", "Listen and baseline", "Baseline: error accuracy by type, top contact drivers, repeat contact", "Me", 30),
        ("31-60", "Fix the foundation", "Scorecard v2 with anchors per channel and a version log", "Me, QA analysts, Compliance", 50),
        ("31-60", "Fix the foundation", "Random recheck routine running every week", "Me", 40),
        ("31-60", "Fix the foundation", "First RCA and corrective action cycle with owners and due dates", "Me, Ops, Training", 60),
        ("31-60", "Fix the foundation", "Sampling plan and QA analyst workload agreed with WFM", "Me, WFM", 60),
        ("61-90", "Scale and show", "One-page dashboard for leadership", "Me, MIS", 80),
        ("61-90", "Scale and show", "Before and after result for one fix on a top contact driver", "Me, Ops", 90),
        ("61-90", "Scale and show", "Two-quarter roadmap and business case", "Me", 90),
    ]
    p = ws["Plan 30-60-90"]
    write_table(p, ["phase", "theme", "goal and output", "owner", "start date", "due date", "status", "evidence", "overdue"],
                [(ph, th, g, o, None, None, "Not started", "", None) for ph, th, g, o, d in plan],
                widths=[8, 20, 60, 26, 12, 12, 13, 40, 10])
    p["K1"] = "Start date of the role"
    p["K2"] = date(2027, 1, 4)
    p["K2"].fill = INPUT_FILL
    p["K2"].number_format = "yyyy-mm-dd"
    p["K3"] = "ASSUMPTION: change to your real first day; due dates follow."
    for i, (*_, d) in enumerate(plan, 2):
        p[f"E{i}"] = "=$K$2"
        p[f"F{i}"] = f"=$K$2+{d}"
        p[f"E{i}"].number_format = p[f"F{i}"].number_format = "yyyy-mm-dd"
        p[f"I{i}"] = f'=IF(AND(G{i}<>"Done",F{i}<TODAY()),"Overdue","")'
        p[f"I{i}"].fill = CALC_FILL
        p[f"C{i}"].alignment = WRAP
    add_list_validation(p, "G2:G200", ["Not started", "In progress", "Done", "Blocked"])
    p.conditional_formatting.add("I2:I200", FormulaRule(formula=['I2="Overdue"'], fill=RED_FILL))

    # Stakeholders
    sh = [
        ("Contact center head", "Service level, cost, complaints, audit findings", "Priorities, air cover, decisions", "Clear progress and early warning", "Weekly", 7),
        ("Operations team leaders", "Fair scores, time off the floor, targets", "Access to agents, coaching time", "Fair, consistent scoring and useful feedback", "Weekly", 7),
        ("QA analysts", "Clear rubric, workload, growth", "Consistent scoring, rechecks", "Calibrated anchors and coaching", "Weekly", 7),
        ("Training", "Onboarding quality, knowledge gaps", "Training changes from QA findings", "Specific gaps with evidence", "Fortnightly", 14),
        ("WFM", "Forecast accuracy, shrinkage, adherence", "Data, sampling capacity", "Same definitions, QA time in plans", "Fortnightly", 14),
        ("Compliance and Risk", "Regulatory findings, complaint handling", "Confirmed critical item definitions and deadlines", "Early sight of critical errors", "Monthly", 30),
        ("Information Security", "Data protection, approved tools", "Approval for tools and data access", "Clear data flows, masking", "Monthly", 30),
        ("Digital and IT", "Backlog, incidents", "Fixes for top contact drivers", "Evidence packs with volume and cost", "Monthly", 30),
        ("Product", "Customer experience, product issues", "Fixes to product-caused contacts", "Contact driver evidence", "Monthly", 30),
        ("HR", "Performance process, attrition", "Clarity on how QA feeds reviews", "Fair, documented method", "Quarterly", 90),
        ("Outsourced partners", "Contract targets, scoring fairness", "Joint calibration", "Transparent rubric", "Monthly", 30),
        ("Internal Audit", "Control evidence", "Audit scope", "Documented method and evidence", "Quarterly", 90),
    ]
    st = ws["Stakeholders"]
    write_table(st, ["stakeholder", "name", "what they care about", "what I need from them", "what they need from me",
                     "risk to the relationship", "cadence", "cadence days", "last contact", "next action", "contact due"],
                [(who, "", care, need, give, "", cad, days, None, "", None) for who, care, need, give, cad, days in sh],
                widths=[24, 18, 34, 34, 34, 22, 11, 8, 12, 30, 12])
    for i in range(2, len(sh) + 2):
        st[f"K{i}"] = f'=IF(I{i}="","Not yet",IF(I{i}+H{i}<TODAY(),"Overdue",""))'
        st[f"K{i}"].fill = CALC_FILL
        st[f"I{i}"].number_format = "yyyy-mm-dd"
        for L in "CDE":
            st[f"{L}{i}"].alignment = WRAP
    st.conditional_formatting.add("K2:K200", FormulaRule(formula=['K2="Overdue"'], fill=RED_FILL))

    # Synthetic data (interactions without the fake customer id)
    inter = pd.read_csv(synth / "interactions.csv").drop(columns=["customer_id"])
    sd = ws["Synthetic data"]
    write_table(sd, ["SYNTHETIC: " + c if i == 0 else c for i, c in enumerate(inter.columns)],
                inter.itertuples(index=False, name=None))

    # Recheck queue (the workbook script draws it)
    write_table(ws["Recheck queue"], ["eval_id", "analyst", "date", "channel", "agent_code", "selection", "drawn_at", "status", "done_at"], [],
                widths=[12, 9, 11, 10, 11, 10, 17, 9, 17])
    ws["Recheck queue"]["K1"] = ("Random rows are drawn each Monday by the workbook script. To recheck a specific evaluation, add its eval_id "
                                 "with selection Targeted and status Open. Targeted rechecks stay out of bias and kappa.")
    add_list_validation(ws["Recheck queue"], "F2:F2000", ["Random", "Targeted"])
    add_list_validation(ws["Recheck queue"], "H2:H2000", ["Open", "Done"])

    # Sync log
    write_table(ws["Sync log"], ["time", "device", "direction", "records", "note"], [], widths=[20, 14, 10, 9, 60])

    # Summary
    sm = ws["Summary"]
    sm["A1"] = "QA and PI summary"
    sm["A1"].font = Font(bold=True, size=14)
    sm["A2"] = '="Data: "&IF(COUNTIF(\'Metrics log\'!AL:AL,"synthetic")>0,"SYNTHETIC","live")&". Every rate shows n. Correlation is not cause."'
    sm["A4"] = "Error accuracy (official evaluations)"
    sm["A4"].font = Font(bold=True)
    sm.append([])
    for j, h in enumerate(["type", "accuracy", "n", "fails"], 1):
        sm.cell(row=5, column=j, value=h)
    style_header(sm, 4, 5)
    sm.freeze_panes = None
    E = "Evaluations!"
    for i, t in enumerate(["compliance", "customer", "business"], 6):
        L = col(t)
        O = col("official")
        sm[f"A{i}"] = TYPE_LABEL[t]
        sm[f"C{i}"] = f'=COUNTIFS({E}${L}:${L},"Pass",{E}${O}:${O},"Yes")+COUNTIFS({E}${L}:${L},"Fail",{E}${O}:${O},"Yes")'
        sm[f"D{i}"] = f'=COUNTIFS({E}${L}:${L},"Fail",{E}${O}:${O},"Yes")'
        sm[f"B{i}"] = f'=IF(C{i}=0,"",1-D{i}/C{i})'
        sm[f"B{i}"].number_format = "0.0%"
    R, O, NS = col("result"), col("official"), col("noncritical_score")
    sm["A9"] = "Average non-critical score"
    sm["B9"] = f'=IFERROR(ROUND(AVERAGEIFS({E}${NS}:${NS},{E}${O}:${O},"Yes"),1),"")'
    sm["C9"] = f'=COUNTIFS({E}${O}:${O},"Yes",{E}${NS}:${NS},"<>")'
    sm["A10"] = "Critical error rate (any type)"
    sm["C10"] = f'=COUNTIFS({E}${O}:${O},"Yes",{E}${R}:${R},"<>")'
    sm["D10"] = f'=COUNTIFS({E}${R}:${R},"Critical error",{E}${O}:${O},"Yes")'
    sm["B10"] = '=IF(C10=0,"",D10/C10)'
    sm["B10"].number_format = "0.0%"
    sm["A11"] = "Open escalations (missed critical errors)"
    sm["B11"] = f'=COUNTIF({E}${col("escalation")}:${col("escalation")},"Open")'
    sm["B11"].font = Font(bold=True, color="C00000")
    sm["A12"] = "Sampling note: rates use random and targeted evaluations together. Targeted sampling raises the critical error rate."

    sm["A14"] = "Calibration"
    sm["A14"].font = Font(bold=True)
    sm["A15"] = "Status"
    sm["B15"] = "=Calibration!B5"

    sm["A17"] = "Latest period against previous"
    sm["A17"].font = Font(bold=True)
    sm["A18"] = "Latest period start"
    sm["B18"] = "=MAX('Metrics log'!A:A)"
    sm["B18"].number_format = "yyyy-mm-dd"
    sm["A19"] = "Previous period start"
    sm["B19"] = "=MAXIFS('Metrics log'!A:A,'Metrics log'!A:A,\"<\"&B18)"
    sm["B19"].number_format = "yyyy-mm-dd"
    heads = ["channel", "metric", "latest", "previous", "change", "n latest"]
    for j, h in enumerate(heads, 1):
        sm.cell(row=21, column=j, value=h)
    style_header(sm, len(heads), 21)
    sm.freeze_panes = None
    ML = "'Metrics log'!"
    metrics = [  # label, numerator col, denominator col (None = sum), format, n col
        ("Incoming volume", "offered", None, "#,##0", None),
        ("Handled", "handled", None, "#,##0", None),
        ("AHT (seconds, average)", "aht_sec", "avg", "0", "handled"),
        ("Service level", "answered_in_sl", "offered", "0.0%", "offered"),
        ("Abandonment", "abandoned", "offered", "0.0%", "offered"),
        ("Repeat contact rate", "repeat_contacts", "handled", "0.0%", "handled"),
        ("Survey response rate", "survey_responses", "surveys_sent", "0.0%", "surveys_sent"),
        ("CSAT", "csat_top_box", "survey_responses", "0.0%", "survey_responses"),
        ("DSAT", "dsat_count", "survey_responses", "0.0%", "survey_responses"),
        ("NPS", "nps", "nps", "0", "survey_responses"),
        ("QA coverage", "qa_evaluations", "handled", "0.00%", "qa_evaluations"),
    ]
    r = 22
    for ch in ["voice", "chat", "whatsapp", "email"]:
        for lab, num, den, fmt, ncol in metrics:
            sm[f"A{r}"] = ch
            sm[f"B{r}"] = lab
            for colL, per in (("C", "$B$18"), ("D", "$B$19")):
                cond = f'{ML}$C:$C,"{ch}",{ML}$A:$A,{per}'
                N = f"SUMIFS({ML}${mcol(num)}:${mcol(num)},{cond})"
                if den is None:
                    f = f'=IF(COUNTIFS({cond})=0,"",{N})'
                elif den == "avg":
                    f = f'=IFERROR(ROUND(AVERAGEIFS({ML}${mcol(num)}:${mcol(num)},{cond}),0),"")'
                elif den == "nps":
                    P = f"SUMIFS({ML}${mcol('nps_promoters')}:${mcol('nps_promoters')},{cond})"
                    Dt = f"SUMIFS({ML}${mcol('nps_detractors')}:${mcol('nps_detractors')},{cond})"
                    Rs = f"SUMIFS({ML}${mcol('survey_responses')}:${mcol('survey_responses')},{cond})"
                    f = f'=IF({Rs}=0,"",ROUND(100*({P}-{Dt})/{Rs},0))'
                else:
                    D = f"SUMIFS({ML}${mcol(den)}:${mcol(den)},{cond})"
                    has = f'COUNTIFS({cond},{ML}${mcol(num)}:${mcol(num)},"<>")'
                    f = f'=IF(OR({D}=0,{has}=0),"",{N}/{D})'
                sm[f"{colL}{r}"] = f
                sm[f"{colL}{r}"].number_format = fmt
            sm[f"E{r}"] = f'=IF(OR(C{r}="",D{r}=""),"",C{r}-D{r})'
            sm[f"E{r}"].number_format = fmt if "%" not in fmt else "+0.0%;-0.0%"
            if ncol:
                sm[f"F{r}"] = f'=SUMIFS({ML}${mcol(ncol)}:${mcol(ncol)},{ML}$C:$C,"{ch}",{ML}$A:$A,$B$18)'
            r += 1
    sm.column_dimensions["A"].width = 40
    sm.column_dimensions["B"].width = 26
    for L in "CDEF":
        sm.column_dimensions[L].width = 12

    # Read me
    rm = ws["Read me"]
    lines = [
        ("QA and PI toolkit workbook", True),
        (f"Version {VERSION}, built {BUILD_DATE.isoformat()}. ALL DATA IN THIS COPY IS SYNTHETIC.", True),
        ("", False),
        ("Purpose", True),
        ("Score calls and chats, recheck analyst scores, check that evaluators agree, plan capacity, and track core contact center metrics and the 30-60-90 plan.", False),
        ("The phone app is a fast front end to this workbook. This workbook also works on its own in the Google Sheets app.", False),
        ("", False),
        ("How scoring works (COPC style)", True),
        ("Critical items are Pass, Fail or N/A, grouped into compliance, customer and business critical. One failed item fails that type for the interaction.", False),
        ("Non-critical items are 0, 1, 2 or N/A and give a weighted score from 0 to 100. N/A items leave the denominator. Process items P1 to P3 share one weight.", False),
        ("Final result: Critical error if any critical item fails, whatever the score. Otherwise Pass, Needs coaching or Below standard by the thresholds in Settings.", False),
        ("Rechecks are blind and feed calibration only. Exception: when a recheck finds a critical error the analyst missed, the recheck becomes the official result (status Correction), the analyst row becomes Superseded, and escalation is set to Open.", False),
        ("Each interaction counts once in accuracy and coverage, using the official result (official = Yes).", False),
        ("", False),
        ("Tabs", True),
        ("Summary: one page of error accuracy, calibration status and latest metrics, with n beside every rate.", False),
        ("Evaluations: one row per evaluation. Shaded header columns are computed; do not type in them. Analysts tick submitted when done; the row then locks.", False),
        ("Calibration and Calibration data: agreement figures, and formal calibration session scores.", False),
        ("Metrics log: one row per period and channel. Shaded columns are formulas.", False),
        ("Capacity calculator and Capacity scenarios: Erlang C for voice, workload for digital, and scenarios saved from the phone.", False),
        ("Plan 30-60-90 and Stakeholders: your plan and stakeholder map, with overdue flags.", False),
        ("Scorecard and Scorecard changelog: items, anchors, weights and versions. Old evaluations keep their version.", False),
        ("Settings: every threshold, marked ASSUMPTION until WFM or Compliance confirms it. Labels: English and Indonesian text.", False),
        ("", False),
        ("Metric definitions", True),
        ("Service level: answered within the threshold divided by offered. Abandonment: abandoned divided by offered.", False),
        ("AHT: talk plus hold plus wrap, averaged per contact. Never read it without repeat contact and quality beside it.", False),
        ("Repeat contact rate: contacts followed by another contact from the same customer on the same issue within the window in Settings, divided by handled. FCR here is 1 minus that rate.", False),
        ("Survey response rate: responses divided by surveys sent. CSAT: top box responses divided by responses. DSAT: low box responses divided by responses.", False),
        ("NPS: promoters minus detractors, divided by responses, times 100. Do not mix relationship and transactional NPS.", False),
        ("WAPE: absolute forecast error divided by actual offered. QA coverage: official evaluations divided by handled.", False),
        ("Error accuracy by type: official evaluations with no failed item of that type, divided by evaluations where that type applied.", False),
        ("", False),
        ("Caveats", True),
        ("Sample size sits beside every rate; treat small n with care. Correlation is not cause.", False),
        ("No customer details anywhere: no names, account, card, ID or phone numbers, OTP or PIN, or recordings. Use the bank's opaque interaction reference only.", False),
        ("This copy lives in a personal Google account and holds synthetic data only. Real use needs Information Security approval first.", False),
    ]
    for i, (t, bold) in enumerate(lines, 1):
        rm.cell(row=i, column=1, value=t).font = Font(bold=bold, size=14 if i == 1 else 11)
        rm.cell(row=i, column=1).alignment = Alignment(wrap_text=True, vertical="top")
    rm.column_dimensions["A"].width = 120

    wb.save(out)
    fx = HERE.parent / "tests" / "fixtures"
    fx.mkdir(parents=True, exist_ok=True)
    (fx / "scorecard.json").write_text(json.dumps([dict(zip(sc_cols, [r[k] for k in ["code", "item_id", "name_en", "name_id", "type", "channels", "weight", "group", "anchor_low", "anchor_mid", "anchor_high", "na_allowed", "version"]])) for r in card], indent=1))
    (fx / "evaluations.json").write_text(json.dumps([{k: v for k, v in r.items() if v != ""} for r in all_rows], default=str))
    (fx / "sessions.json").write_text(json.dumps([{"session_id": r.session_id, "session_date": (date(2026, 11, 3) + timedelta(days=7 * (int(r.session_id[1:]) - 1))).isoformat(), "interaction_ref": r.interaction_id, "evaluator": r.evaluator_id, "item": r.code, "score": r.value, "reference": ""} for r in cal.itertuples()], default=str))
    dump = {}
    for name in ["Evaluations", "Recheck queue", "Settings", "Scorecard", "Labels", "Calibration data", "Calibration",
                 "Capacity scenarios", "Sync log"]:
        rows_ = [[c.value for c in r] for r in ws[name].iter_rows(max_row=ws[name].max_row, max_col=max(ws[name].max_column, 1))]
        if name == "Scorecard":
            rows_ = rows_[: len(card) + 1]
        dump[name] = rows_
    (fx / "workbook.json").write_text(json.dumps(dump, default=str))
    (fx / "settings.json").write_text(json.dumps({k: v for k, _, v, *_ in SETTINGS}, indent=1))
    return sheets_formulas, {"eval_rows": len(all_rows), "metric_rows": len(mrows), "calib_rows": len(cal)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--synthetic", default="/tmp/synth")
    ap.add_argument("--out", default="/tmp/qa_pi_toolkit.xlsx")
    args = ap.parse_args()
    formulas, counts = build(Path(args.synthetic), Path(args.out))
    (HERE / "sheets_formulas.json").write_text(json.dumps(formulas, indent=2))
    print(json.dumps(counts))


if __name__ == "__main__":
    main()
