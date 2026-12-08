# QA and PI toolkit

Tools for a contact center quality assurance and process improvement manager:

- **Workbook** (Google Sheets): QA scoring, calibration, metrics log, capacity calculator, 30-60-90 plan and stakeholder map. Built by `workbook/build_workbook.py` from synthetic data.
- **Apps Script** (`apps-script/`): locks submitted rows, draws the weekly random recheck queue, serves the sync endpoint for the phone app, and computes calibration figures.
- **Phone app** (`app/`): an installable offline web app with Score, Recheck and Capacity screens. It syncs with the workbook.
- **Shared rules** (`shared/`): scoring, Erlang C and calibration statistics, written once and used by the app, the script and the tests.

This repository holds code only. It never holds data, tokens or anything about customers.

## Scoring (COPC style)

Critical items are Pass, Fail or N/A in three types: compliance, customer and business critical. Any failed critical item makes the result a Critical error, whatever the score. Non-critical items are scored 0, 1 or 2 into a weighted score from 0 to 100; N/A items leave the denominator.

## Run the tests

```
npm test
```

## Build the workbook

```
python workbook/source/generate_synthetic_data.py --out /tmp/synth
python workbook/build_workbook.py --synthetic /tmp/synth --out /tmp/qa_pi_toolkit.xlsx
```

Upload the xlsx to Google Drive as a Google Sheet, then write the formulas in `workbook/sheets_formulas.json` into the Evaluations header cells they name (they use Sheets-only functions).
