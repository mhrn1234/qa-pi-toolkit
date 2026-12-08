# Run guide

About 15 minutes, once. Everything here uses synthetic data.

## 1. Publish the app (2 minutes)

1. Open the repository on GitHub, then **Settings**, then **Pages**.
2. Under **Build and deployment**, pick **Deploy from a branch**, branch **main**, folder **/ (root)**, then **Save**.
3. After a minute the app is live at `https://mhrn1234.github.io/qa-pi-toolkit/app/`.

## 2. Add the script to the workbook (5 minutes)

1. Open the workbook **QA and PI toolkit (synthetic)** in Google Sheets on a computer.
2. **Extensions**, then **Apps Script**. Delete the sample code in `Code.gs`.
3. Paste the whole of `dist/apps-script/Code.gs` from this repository. Save.
4. Back in the workbook, reload the page. A **QA toolkit** menu appears.
5. **QA toolkit**, then **Set up (run once)**. Google asks you to authorise the script: choose your account, **Advanced**, then **Go to project**. This is your own script.
6. Set up creates the Recheck queue tab, draws the first random rechecks, fills the Calibration tab and shows your **sync token**.
7. In Apps Script: **Deploy**, then **New deployment**, type **Web app**, execute as **Me**, who has access **Anyone**. Copy the **Web app URL**.
   Anyone with both the URL and the token can sync, so keep the token private.

## 3. Install on your phone (3 minutes)

1. Open the app link in Chrome on your Android phone, then the menu, then **Install app** (or **Add to Home screen**).
2. Open it, tap **Settings**, paste the Web app URL and the token, check your evaluator code (default `MGR`), then **Save and sync**.
3. The Recheck tile now shows a count.

## 4. Try the whole loop (5 minutes)

1. **Score** a made-up call. Use "Rest Pass" on each critical group to go faster.
2. **Recheck** one item from the queue. Fail one compliance item the analyst passed. You get the missed critical error banner.
3. Turn on airplane mode, score another, see "not synced", turn it off, tap **Sync**.
4. In the workbook: the rows are in Evaluations and locked, the analyst row is Superseded, Summary shows 2 open escalations, Calibration is refreshed.
5. **Capacity**: the default numbers give 14 agents and 20 to schedule.

## Daily use

- Analysts fill rows in Evaluations and tick **submitted**; the row then locks. A change is a new row with status Correction and original_eval_id.
- Every Monday at 6:00 the script draws 5 random rechecks per analyst from the past week (Settings: recheck_per_week).
- To recheck a specific evaluation, add it to Recheck queue with selection **Targeted** and status **Open**. Targeted rechecks stay out of bias and kappa.

## When the scorecard or code changes

- Change items, anchors or weights on the Scorecard tab and log it in Scorecard changelog. The phone picks it up at the next sync.
- If this repository's script changes, paste `dist/apps-script/Code.gs` again, then **Deploy**, **Manage deployments**, edit, **New version**. The URL stays the same.

## Assumptions to confirm

| Assumption | Where | Confirm with |
| --- | --- | --- |
| Result thresholds: Pass from 85, Needs coaching from 70, below that Below standard | Settings | QA lead |
| Critical mapping: G1 to G4 compliance; G6, A1, S1 customer; G5, A2, C2 business | Scorecard | Compliance |
| Non-critical weights: S2 20, C1 15, process 20, E1 20, E2 25 | Scorecard | Calibrate with data |
| Old "partly met" level of A1, S1, A2, C2 counts as Pass | Scorecard anchors | QA lead |
| Service level 80% in 20 s, shrinkage 30%, occupancy cap 85%, 30 minute interval | Settings | WFM |
| Digital staffing: workload / (hours x concurrency x occupancy cap); concurrency 2 for chat | Settings, app | WFM |
| Calibration target 85% within one point, 70% exact | Settings | QA lead |
| 5 random rechecks per analyst per week; lookback 7 days | Settings, script | QA lead |
| QA coverage target 2% of handled | Settings | QA lead |
| Complaint deadlines and retention: placeholders, blank | Settings | Compliance |
| "Response rate" means survey response rate | Metrics log | You |
