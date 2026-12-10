/* ============================================================
   RESOLVER: turns the sheet's instruction rows into one patient's list.
   Follows "How to resolve a patient's instruction list" in the sheet handoff:
     1. region from the procedure
     2. routing (Protocols rows_procedure_id)
     3. candidates: surgeon / region / procedure blank or matching
     4. conditions: false -> dropped; unknown -> kept and labeled ("If you smoke")
     5. overrides: per (instruction_key, condition) keep the most specific rows
     6. order: phase, start_day (blank first), category
   Needs catalog.js (PROCEDURES, GD).
   ============================================================ */

const PHASE_ORDER = { 'Pre-op': 1, 'Day of surgery': 2, 'Post-op': 3 };

// ---------- conditions ----------
// Grammar: field = value | field != value | field in (a, b) ; clauses joined with "or".
const condCache = new Map();
function parseCondition(text) {
  if (condCache.has(text)) return condCache.get(text);
  let out = [];
  try {
    for (const part of text.trim().split(/\s+or\s+/i)) {
      const m = part.match(/^\s*([a-z_]+)\s*(!=|=|\s+in\s+)\s*(.+?)\s*$/i);
      if (!m) throw part;
      const op = m[2].trim().toLowerCase();
      let vals;
      if (op === 'in') {
        if (!/^\(.*\)$/.test(m[3])) throw part;
        vals = m[3].slice(1, -1).split(',').map(v => v.trim()).filter(Boolean);
      } else vals = [m[3].trim()];
      out.push({ field: m[1].toLowerCase(), op, vals: vals.map(v => v.toLowerCase()) });
    }
  } catch (bad) {
    console.warn('Surgery Guide: could not parse condition', JSON.stringify(text), 'at', JSON.stringify(bad));
    out = null; // unparseable: treated as unknown, so the row still shows with its condition text
  }
  condCache.set(text, out);
  return out;
}

// Which surgery each procedure_detail sub-type belongs to. A sub-type that can't be part of the
// patient's surgery counts as "no" instead of unknown (e.g. no "For MACI" rows for an ACL patient).
const DETAIL_PARENTS = {
  meniscal_repair: ['knee_arthroscopy'], partial_meniscectomy: ['knee_arthroscopy'], maci_biopsy: ['knee_arthroscopy'],
  maci: ['cartilage_condyle', 'cartilage_pf'], oca: ['cartilage_condyle', 'cartilage_pf'],
  denovo: ['cartilage_condyle', 'cartilage_pf'], cartiheal: ['cartilage_condyle', 'cartilage_pf'],
  distalization: ['tto'], anterior_labral_repair: ['shoulder_stabilization'], posterior_labral_repair: ['shoulder_stabilization'],
};

// true / false / null (unknown). attrs values are strings or arrays of strings; missing = unknown.
function evalCondition(text, attrs) {
  const clauses = parseCondition(text);
  if (!clauses) return null;
  let unknown = false;
  for (const c of clauses) {
    let have = attrs[c.field];
    if (have == null && c.field === 'procedure_detail' && attrs.rows_procedure &&
        c.vals.every(v => DETAIL_PARENTS[v] && !DETAIL_PARENTS[v].includes(attrs.rows_procedure))) have = [];
    // A sub-type that is also a surgery on the picker (e.g. meniscal_repair) is known from what was picked:
    // a "Various knee arthroscopy" patient who didn't pick Meniscal repair isn't having one.
    if (have == null && c.field === 'procedure_detail' && attrs.selected && c.vals.every(v => PROCEDURES[v]))
      have = c.vals.filter(v => attrs.selected.includes(v));
    if (have == null) { unknown = true; continue; }
    const list = (Array.isArray(have) ? have : [have]).map(v => String(v).toLowerCase());
    const hit = c.vals.some(v => list.includes(v));
    if (c.op === '!=' ? !hit : hit) return true;
  }
  return unknown ? null : false;
}

// ---------- patient-facing labels for conditions we can't check ----------
const DETAIL_LABELS = {
  meniscal_repair: 'meniscus repair', partial_meniscectomy: 'partial meniscectomy', maci: 'MACI', oca: 'OCA (donor cartilage)',
  denovo: 'DeNovo', cartiheal: 'CartiHeal (Agili-C)', maci_biopsy: 'a MACI biopsy', distalization: 'distalization',
  anterior_labral_repair: 'anterior labral repair', posterior_labral_repair: 'posterior labral repair', multiligament: 'a multiligament reconstruction',
};
const nice = v => (PROCEDURES[v] && PROCEDURES[v].short) || DETAIL_LABELS[v] || v.replace(/_/g, ' ');
const orList = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' or ' + a[a.length - 1];
function clauseLabel(c) {
  const v = c.vals, yes = v[0] === 'yes', not = c.op === '!=';
  switch (c.field) {
    case 'patient_med': return `If you take a ${v.map(x => x.toUpperCase()).join(' or ')} medicine`;
    case 'patient_smoker': return yes ? 'If you smoke or use tobacco' : 'If you don’t smoke';
    case 'patient_diabetic': return yes ? 'If you have diabetes' : 'If you don’t have diabetes';
    case 'has_brace': return yes ? 'If you have a brace' : 'If you don’t have a brace';
    case 'has_splint': return yes ? 'If you have a splint' : 'If you don’t have a splint';
    case 'has_cpm': return yes ? 'If you were given a CPM machine' : 'If you don’t have a CPM machine';
    case 'surgeon_instructs': return 'Only if your surgeon tells you to';
    case 'surgeon_allows_heel_slides': return 'Unless your surgeon tells you not to';
    case 'procedure_type': return v[0] === 'open' ? 'For open surgery (one larger cut)' : 'For arthroscopic surgery (small cuts and a camera)';
    case 'concomitant': return `If you also have ${orList(v.map(nice))}`;
    case 'region': return `For ${orList(v)} surgery`;
    default: return (not ? 'Except for ' : 'For ') + orList(v.map(nice));
  }
}
function conditionLabel(text) {
  const cl = parseCondition(text);
  return cl ? cl.map(clauseLabel).join('; or ') : 'Ask your care team if this applies to you';
}

// ---------- resolving ----------
const scopeLevel = r => (r.surgeon ? 4 : 0) + (r.procedure ? 2 : 0) + (r.region ? 1 : 0);

// input: { surgeon, procedure, region, attrs }. rows: the surgeon's rows file.
function resolveInstructions(rows, input) {
  const proc = PROCEDURES[input.procedure];
  const region = proc ? proc.area : (input.region || '');
  const rowsProc = (input.procedure && GD.routes[input.surgeon + '|' + input.procedure]) || input.procedure || '';
  const attrs = { ...(input.attrs || {}) };
  if (input.procedure) { attrs.procedure = input.procedure; attrs.rows_procedure = rowsProc; }
  if (region) attrs.region = region;
  if (proc && proc.type) attrs.procedure_type = proc.type;
  // A surgery covered inside another surgery's packet (e.g. meniscal repair in the knee arthroscopy packet).
  if (rowsProc !== input.procedure && attrs.procedure_detail == null) attrs.procedure_detail = input.procedure;

  const kept = [];
  for (const r of rows) {
    if (r.surgeon && r.surgeon !== input.surgeon) continue;
    if (r.region && r.region !== region) continue;
    if (r.procedure && r.procedure !== rowsProc) continue;
    let unknown = false;
    if (r.condition) {
      const ok = evalCondition(r.condition, attrs);
      if (ok === false) continue;
      unknown = ok === null;
    }
    kept.push(unknown ? { ...r, ifLabel: conditionLabel(r.condition) } : r);
  }

  // Overrides: same key and same condition -> only the most specific rows survive.
  const best = new Map();
  for (const r of kept) {
    const g = (r.key || r.id) + '|' + (r.condition || '');
    best.set(g, Math.max(best.get(g) || 0, scopeLevel(r)));
  }
  const out = kept.filter(r => scopeLevel(r) === best.get((r.key || r.id) + '|' + (r.condition || '')));

  return sortRows(out);
}

// ---------- loading a surgeon's rows ----------
const rowsCache = {};
function loadRows(surgeon) {
  if (!rowsCache[surgeon]) {
    rowsCache[surgeon] = fetch(`data/rows/${surgeon}.json?v=${encodeURIComponent(GD.built || '')}`)
      .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(rows => (rowsCache[surgeon].rows = rows))
      .catch(err => { console.warn('Surgery Guide: could not load rows for', surgeon, err); rowsCache[surgeon].failed = true; return []; });
  }
  return rowsCache[surgeon];
}

// ---------- several surgeries at once ----------
// Each surgery is resolved on its own (the others count as "concomitant"), then the lists are merged:
// rows they share or that only one has are kept; where two surgeries give different rows for the same
// instruction_key, none of them is shown and a flag asks the patient to contact the office instead.
// If one surgery's packet already handles another as concomitant (e.g. Campbell's ACL packet covers a
// meniscal repair), that packet alone is used for both.
const sameSet = (a, b) => a.size === b.size && [...a].every(x => b.has(x));
function packetCovers(rows, surgeon, a, b) {
  const pa = GD.routes[surgeon + '|' + a] || a, pb = GD.routes[surgeon + '|' + b] || b;
  return rows.some(r => (!r.surgeon || r.surgeon === surgeon) && r.procedure === pa && r.condition &&
    (parseCondition(r.condition) || []).some(c => c.field === 'concomitant' && (c.vals.includes(b) || c.vals.includes(pb))));
}
function sortRows(out) {
  const catIdx = c => { const i = GD.categories.indexOf(c); return i < 0 ? 999 : i; };
  return out.sort((a, b) => (PHASE_ORDER[a.phase] || 9) - (PHASE_ORDER[b.phase] || 9)
    || (a.start == null ? -1e9 : a.start) - (b.start == null ? -1e9 : b.start)
    || catIdx(a.category) - catIdx(b.category)
    || a.id.localeCompare(b.id));
}
// input: { surgeon, procedures: [ids], region, attrs, office: "Dr. Lomas’s office" }
// Scope-only picks ("Various ... arthroscopy without repair"). Picked together with a repair done through
// the scope in the same body area, the scope is just how the repair is done: only the repair's rows are used.
const SCOPE_ONLY = ['knee_arthroscopy', 'shoulder_arthroscopy_other', 'elbow_arthroscopy'];
function resolveCombined(rows, input) {
  let procs = input.procedures || [];
  procs = procs.filter(p => !(SCOPE_ONLY.includes(p) && procs.some(q => q !== p && !SCOPE_ONLY.includes(q) &&
    PROCEDURES[q] && PROCEDURES[p] && PROCEDURES[q].area === PROCEDURES[p].area && PROCEDURES[q].type === 'arthroscopic')));
  const selected = input.procedures || [];
  const base = { surgeon: input.surgeon, region: input.region, attrs: input.attrs };
  // The surgery list is what the patient or staff picked, so "also having X" is known once a surgery is chosen.
  if (procs.length < 2) return resolveInstructions(rows, { ...base, procedure: procs[0] || '',
    attrs: { ...(input.attrs || {}), ...(procs.length ? { concomitant: [], selected } : {}) } });

  const covered = new Set();
  for (const a of procs) for (const b of procs)
    if (a !== b && !covered.has(a) && !covered.has(b) && packetCovers(rows, input.surgeon, a, b)) covered.add(b);
  const main = procs.filter(p => !covered.has(p));
  const per = main.map(p => resolveInstructions(rows, { ...base, procedure: p,
    attrs: { ...(input.attrs || {}), concomitant: procs.filter(x => x !== p), selected } }));
  if (per.length === 1) return per[0];

  // For each instruction_key, which rows each surgery gives.
  const byKey = new Map();
  per.forEach((list, i) => list.forEach(r => {
    const k = r.key || r.id;
    if (!byKey.has(k)) byKey.set(k, per.map(() => new Set()));
    byKey.get(k)[i].add(r.id);
  }));
  const conflict = new Set();
  for (const [k, sets] of byKey) {
    const present = sets.filter(s => s.size);
    if (present.length > 1 && present.some(s => !sameSet(s, present[0]))) conflict.add(k);
  }

  const out = [], seen = new Set(), flags = new Map();
  for (const r of per.flat()) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    if (!conflict.has(r.key || r.id)) { out.push(r); continue; }
    // One flag per topic (category) and phase, dated at the earliest conflicting row.
    const fk = r.category + '|' + r.phase;
    const f = flags.get(fk) || { start: null, keys: new Set() };
    if (r.start != null) f.start = f.start == null ? r.start : Math.min(f.start, r.start);
    f.keys.add(r.key);
    flags.set(fk, f);
  }
  const office = input.office || 'your surgeon’s office';
  for (const [fk, f] of flags) {
    const [category, phase] = fk.split('|');
    const topic = (category || 'this').toLowerCase();
    out.push({
      id: 'conflict|' + fk, key: 'conflict|' + fk, category, phase, start: f.start, important: true, conflict: true,
      ifLabel: 'Your surgeries have different instructions',
      text: `Contact ${office} for instructions on ${topic}.`,
      conflictKeys: [...f.keys],
    });
  }
  return sortRows(out);
}
