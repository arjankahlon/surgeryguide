# Patient Surgery Guide (NYU Langone Orthopedics)

Patient-facing perioperative information site. Static page in `public/index.html`,
plus one Netlify function (`netlify/functions/ics.mjs`) for adding reminders to Apple Calendar.

No patient names or medical records are collected. Surgeon, surgery and date are
optional and stored only in the patient's browser.

## Where the content comes from

All instructions live in the Google Sheet **Surgery Guide Protocol Database**
(ID `1byK3lOudlA10V7uH5SEkkLPqh4GNj4HUFi6W5JK05Ow`). The site never calls Google; a build
step copies the sheet into `public/data/`:

- `public/data/catalog.js`: surgeons, regions, procedures, routing, categories (generated)
- `public/data/rows/<surgeon_id>.json`: that surgeon's instruction rows (generated)
- `public/catalog.js`: turns the data into the surgeon / area / surgery lists (shared with /QR)
- `public/resolve.js`: picks one patient's rows (scope, routing, conditions, overrides, order)
- `public/index.html`: lays the rows out (dated steps, category groups, contacts)

To update the site after the sheet changes:

1. Export the tabs Surgeons, Procedures, Protocols, Lookups and Instructions (A:P) as one
   Sheets API `spreadsheets.get` JSON (grid data, formattedValue), or one CSV per tab in a folder.
2. `python3 tools/build_data.py <export> ` publishes **Approved** rows only.
   Add `--drafts` to also publish "Draft - needs review" rows; every page then shows a
   "Draft instructions" banner. Never publish a drafts build to patients.
3. The script lists any sheet problems (unparseable conditions, unknown ids or categories).

Patients and staff can pick several surgeries done together (`p=a,b`). Each surgery is resolved
on its own, with the others counted as `concomitant`, and the lists are merged. Where two surgeries
give different rows for the same `instruction_key`, neither is shown; a flag says "Contact
<surgeon>'s office for instructions on <category>". If one surgery's packet already covers the
other as concomitant (e.g. Campbell's ACL packet), only that packet is used.

`procedure_type` on the Procedures tab (arthroscopic / open) decides which wound-care style rows a
patient sees. Fill it in for every new procedure.

Rows with `important = Y` (ignoring them could plausibly hurt the patient, damage the repair,
or cancel surgery) are shown in bold. Conditions the site can't check (e.g. GLP-1, smoker,
brace) are shown with an "If ..." tag instead of being hidden.

## Links and testing

- Links/QR codes: `?s=lomas&p=distal_biceps_repair&d=2026-12-01` (ids from the sheet; see DEPLOY.txt)
- Testing a date: `&today=MM-DD-YYYY`
- Local preview: `python3 serve.py` then open http://localhost:8775
