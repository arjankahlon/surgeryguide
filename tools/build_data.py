#!/usr/bin/env python3
"""
Builds the site's data files from the Surgery Guide Protocol Database (Google Sheet).

  Sheet: "Surgery Guide Protocol Database"
  ID:    1byK3lOudlA10V7uH5SEkkLPqh4GNj4HUFi6W5JK05Ow

Input: a JSON export of the sheet, either
  - a Sheets API spreadsheets.get response with grid data for the tabs
    Surgeons, Procedures, Protocols, Lookups and Instructions (A:P), or
  - a folder with one CSV per tab (Surgeons.csv, Procedures.csv, ...), e.g. from File > Download > CSV.

Output (in public/data/):
  catalog.js              surgeons, regions, procedures, routing and categories (small; loaded by every page)
  rows/<surgeon_id>.json  that surgeon's instruction rows plus global rows (loaded when needed)

Only rows with status "Approved" are published, unless --drafts is given, which also
publishes "Draft - needs review" rows (the site then shows a draft warning on every page).
"Retired" rows and the internal notes column are never published.

Usage:
  python3 tools/build_data.py <export.json | folder> [--drafts]
"""
import csv, json, os, re, sys
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'public', 'data')
TABS = ['Surgeons', 'Procedures', 'Protocols', 'Lookups', 'Instructions']
SHEET_ID = '1byK3lOudlA10V7uH5SEkkLPqh4GNj4HUFi6W5JK05Ow'


# ---------- reading ----------
def read_export(path):
    """Returns {tab: [dict per row]} keyed by header name."""
    grids = {}
    if os.path.isdir(path):
        for t in TABS:
            with open(os.path.join(path, t + '.csv'), newline='', encoding='utf-8') as f:
                grids[t] = list(csv.reader(f))
    else:
        with open(path, encoding='utf-8') as f:
            d = json.load(f)
        d = d.get('content', d)
        for sh in d['sheets']:
            title = sh.get('properties', {}).get('title')
            rows = []
            for r in sh['data'][0].get('rowData', []):
                rows.append([str(c.get('formattedValue', '')) for c in r.get('values', [])])
            grids[title] = rows
        missing = [t for t in TABS if t not in grids]
        if missing:
            sys.exit('Export is missing tabs: ' + ', '.join(missing))
    out = {}
    for t in TABS:
        rows = grids[t]
        head = [h.strip() for h in rows[0]]
        recs = []
        for r in rows[1:]:
            r = (r + [''] * len(head))[:len(head)]  # pad short rows
            rec = {h: (v or '').strip() for h, v in zip(head, r) if h}
            if any(rec.values()):
                recs.append(rec)
        out[t] = recs
    return out


def to_int(v):
    v = (v or '').strip()
    if v == '':
        return None
    try:
        return int(float(v))
    except ValueError:
        return 'BAD'


# ---------- condition grammar (mirrors public/resolve.js) ----------
CLAUSE = re.compile(r'^\s*([a-z_]+)\s*(=|!=|\s+in\s+)\s*(.+?)\s*$', re.I)


def parse_condition(text):
    """Returns a list of OR'ed clauses [(field, op, [values])], or raises ValueError."""
    clauses = []
    for part in re.split(r'\s+or\s+', text.strip(), flags=re.I):
        m = CLAUSE.match(part)
        if not m:
            raise ValueError(part)
        field, op, val = m.group(1).lower(), m.group(2).strip().lower(), m.group(3)
        if op == 'in':
            if not (val.startswith('(') and val.endswith(')')):
                raise ValueError(part)
            vals = [v.strip() for v in val[1:-1].split(',') if v.strip()]
        else:
            vals = [val.strip()]
        clauses.append((field, op, vals))
    return clauses


# ---------- building ----------
def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    drafts = '--drafts' in sys.argv
    if not args:
        sys.exit(__doc__)
    db = read_export(args[0])
    problems = []

    lookups = db['Lookups']
    col = lambda k: [r[k] for r in lookups if r.get(k)]
    categories = col('category')
    regions = col('body_region')
    cond_fields = {r['condition_field']: r.get('condition_meaning', '') for r in lookups if r.get('condition_field')}
    allowed = {'Approved'} | ({'Draft - needs review'} if drafts else set())

    surgeons = {}
    for r in db['Surgeons']:
        sid = r['surgeon_id']
        surgeons[sid] = {k: r.get(k, '') for k in ('display_name', 'phone')}

    procedures = {}
    for r in db['Procedures']:
        p = {'label': r['display_name'], 'region': r['body_region']}
        if r.get('aliases'):
            p['aliases'] = [a.strip() for a in r['aliases'].split(';') if a.strip()]
        if r.get('procedure_type'):  # arthroscopic / open; blank = can be done either way
            if r['procedure_type'] not in ('arthroscopic', 'open'):
                problems.append(f"Procedure {r['procedure_id']}: procedure_type must be arthroscopic or open")
            p['type'] = r['procedure_type']
        if p['region'] not in regions:
            problems.append(f"Procedure {r['procedure_id']}: unknown body_region '{p['region']}'")
        procedures[r['procedure_id']] = p

    # Routing and coverage. A surgeon covers a procedure if a protocol names it, or names its whole region.
    routes, covers = {}, {}
    for r in db['Protocols']:
        sid, pid, reg = r['surgeon_id'], r['procedure_id'], r['body_region']
        if r.get('status', '').upper().startswith('NOT EXTRACTED') or r.get('instruction_rows') in ('0',):
            continue
        cov = covers.setdefault(sid, {'regions': [], 'procedures': []})
        if pid in procedures:
            cov['procedures'].append(pid)
            rp = r.get('rows_procedure_id') or pid
            if rp != pid:
                routes[f'{sid}|{pid}'] = rp
        elif reg in regions:
            cov['regions'].append(reg)
        else:
            problems.append(f"Protocol {r['protocol_id']}: no procedure or region match")

    rows_by_surgeon = {sid: [] for sid in surgeons}
    global_rows, counts, seen = [], {'published': 0, 'skipped_status': 0}, set()
    for r in db['Instructions']:
        iid = r['instruction_id']
        if iid in seen:
            problems.append(f'{iid}: duplicate instruction_id')
        seen.add(iid)
        if r.get('status') not in allowed:
            counts['skipped_status'] += 1
            continue
        sd, ed = to_int(r.get('start_day')), to_int(r.get('end_day'))
        if 'BAD' in (sd, ed):
            problems.append(f'{iid}: start_day/end_day is not a whole number')
            continue
        cond = r.get('condition', '')
        if cond:
            try:
                for field, _, _ in parse_condition(cond):
                    if field not in cond_fields:
                        problems.append(f"{iid}: condition field '{field}' is not listed in Lookups")
            except ValueError as e:
                problems.append(f"{iid}: can't parse condition '{cond}' (at '{e}')")
        if r.get('category') and r['category'] not in categories:
            problems.append(f"{iid}: category '{r['category']}' is not in Lookups")
        if r.get('surgeon_id') and r['surgeon_id'] not in surgeons:
            problems.append(f"{iid}: unknown surgeon_id '{r['surgeon_id']}'")
            continue
        if r.get('procedure_id') and r['procedure_id'] not in procedures:
            problems.append(f"{iid}: unknown procedure_id '{r['procedure_id']}'")
        row = {
            'id': iid, 'surgeon': r.get('surgeon_id', ''), 'region': r.get('body_region', ''),
            'procedure': r.get('procedure_id', ''), 'key': r.get('instruction_key', ''),
            'phase': r.get('phase', ''), 'start': sd, 'end': ed, 'timing': r.get('timing_text', ''),
            'category': r.get('category', ''), 'text': r.get('patient_text', ''), 'title': r.get('title', ''),
            'condition': cond,
            # important = Y: ignoring it could plausibly hurt the patient, damage the repair, or cancel surgery.
            'important': r.get('important', '').upper() == 'Y',
        }
        if r.get('status') != 'Approved':
            row['draft'] = True
        row = {k: v for k, v in row.items() if v is not None and v != '' and v is not False}
        counts['published'] += 1
        (rows_by_surgeon[r['surgeon_id']] if r.get('surgeon_id') else global_rows).append(row)

    os.makedirs(os.path.join(OUT, 'rows'), exist_ok=True)
    for f in os.listdir(os.path.join(OUT, 'rows')):
        if f.endswith('.json'):
            os.remove(os.path.join(OUT, 'rows', f))
    for sid, rows in rows_by_surgeon.items():
        with open(os.path.join(OUT, 'rows', sid + '.json'), 'w', encoding='utf-8') as f:
            json.dump(global_rows + rows, f, ensure_ascii=False, separators=(',', ':'))

    catalog = {
        'built': datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC'),
        'sheet': SHEET_ID,
        'drafts': drafts,
        'surgeons': surgeons,
        'regions': regions,
        'procedures': procedures,
        'routes': routes,
        'covers': covers,
        'categories': categories,
        'conditionFields': cond_fields,
    }
    with open(os.path.join(OUT, 'catalog.js'), 'w', encoding='utf-8') as f:
        f.write('/* GENERATED by tools/build_data.py from the Surgery Guide Protocol Database sheet. Do not edit by hand. */\n')
        f.write('window.GUIDE_DATA = ' + json.dumps(catalog, ensure_ascii=False, indent=1) + ';\n')

    print(f"Published {counts['published']} rows ({'Approved + drafts' if drafts else 'Approved only'}); "
          f"skipped {counts['skipped_status']} by status.")
    print(f'{len(surgeons)} surgeons, {len(procedures)} procedures, {len(routes)} routes.')
    for sid, rows in rows_by_surgeon.items():
        print(f'  rows/{sid}.json: {len(global_rows) + len(rows)} rows')
    if problems:
        print(f'\n{len(problems)} problem(s) to fix in the sheet:')
        for p in problems:
            print('  - ' + p)


if __name__ == '__main__':
    main()
