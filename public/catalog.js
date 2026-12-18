/* ============================================================
   CATALOG: surgeons, body areas, surgeries and studies.
   Shared by the patient guide (/) and the QR Code Generator (/QR).
   Everything comes from data/catalog.js, which tools/build_data.py
   generates from the Surgery Guide Protocol Database (Google Sheet).
   Load data/catalog.js before this file.
   Link/QR params: ?s=<surgeon_id>&a=<body_region>&p=<procedure_id>[,<procedure_id>...]&st=<study>&d=YYYY-MM-DD
   p can list several surgeries done together (comma-separated, same body area).
   ============================================================ */

const GD = window.GUIDE_DATA || { surgeons: {}, regions: [], procedures: {}, routes: {}, covers: {}, categories: [], conditionFields: {} };

// "Guillem Lomas, MD" -> "Dr. Lomas"; "A, MD & B, MD" -> "Drs. A and B" (last names).
function shortSurgeonName(full) {
  const last = p => p.split(',')[0].trim().split(/\s+/).pop();
  const parts = full.split('&').map(last).filter(Boolean);
  return parts.length > 1 ? 'Drs. ' + parts.join(' and ') : 'Dr. ' + parts[0];
}

// Short names that need a first initial (Arjan, 2026-12-18: "Dr. A. Campbell" everywhere).
const SHORT_NAMES = { campbell: 'Dr. A. Campbell' };

const SURGEONS = Object.fromEntries(Object.entries(GD.surgeons).map(([id, s]) => [id, {
  name: SHORT_NAMES[id] || shortSurgeonName(s.display_name), fullName: s.display_name, phone: s.phone || '',
}]));

const AREAS = Object.fromEntries(GD.regions.map(r => [r, { label: r[0].toUpperCase() + r.slice(1) }]));

// label = full name from the sheet; short = without the bracketed list, for headers.
const PROCEDURES = Object.fromEntries(Object.entries(GD.procedures).map(([id, p]) => [id, {
  label: p.label, short: p.label.replace(/\s*\(.*\)\s*$/, ''), area: p.region, type: p.type || null,
}]));

// Research studies, listed by body area (not by surgery). None yet.
// Example: xyz: { label: 'XYZ Study', areas: ['knee'] },
const STUDIES = {
};

// What a surgeon has protocols for: whole body regions and/or single procedures.
function surgeonCovers(s, procId) {
  const cv = GD.covers[s];
  if (!s || !cv) return true;
  const p = PROCEDURES[procId];
  return cv.procedures.includes(procId) || (!!p && cv.regions.includes(p.area));
}
const areasFor = s => Object.entries(AREAS).filter(([a]) => !s || Object.keys(PROCEDURES).some(p => PROCEDURES[p].area === a && surgeonCovers(s, p)));

const LINK_KEYS = ['s', 'a', 'p', 'st', 'd'];
const procsFor = (area, s) => Object.entries(PROCEDURES).filter(([k, v]) => (!area || v.area === area) && surgeonCovers(s, k));
const studiesFor = area => Object.entries(STUDIES).filter(([, v]) => !area || v.areas.includes(area));

// QR codes printed before the sheet existed used these ids.
const LEGACY = {
  s: {},
  p: { scope: 'elbow_arthroscopy', dbr: 'distal_biceps_repair', ucl: 'ucl_repair', unt: 'ulnar_nerve_transposition', epi: 'epicondylectomy' },
};

// The selected surgeries as a list ("a,b" -> ['a', 'b']).
const procList = p => (p || '').split(',').map(x => x.trim()).filter(Boolean);
const procLabel = (p, key = 'short') => procList(p).map(k => PROCEDURES[k] ? PROCEDURES[k][key] : k).join(' + ');

// Keeps a details object consistent: unknown values dropped, all surgeries in one body area, area follows the surgeries.
function cleanDetails(x) {
  const o = { s: '', a: '', p: '', st: '', d: '', ...x };
  if (LEGACY.s[o.s]) o.s = LEGACY.s[o.s];
  if (!SURGEONS[o.s]) o.s = '';
  if (!AREAS[o.a]) o.a = '';
  let ps = [...new Set(procList(o.p).map(k => LEGACY.p[k] || k))].filter(k => PROCEDURES[k]);
  // The surgeries decide the body area (a stale saved area never drops them).
  const area = ps.length ? PROCEDURES[ps[0]].area : o.a;
  ps = ps.filter(k => PROCEDURES[k].area === area);
  o.p = ps.join(',');
  if (ps.length) o.a = area;
  if (!STUDIES[o.st] || (o.a && !STUDIES[o.st].areas.includes(o.a))) o.st = '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.d || '')) o.d = '';
  return o;
}
