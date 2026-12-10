/* ============================================================
   SURGERY PICKER: a multi-select for the "Surgery" row, shared by
   the setup sheet (/) and the QR Code Generator (/QR).
   Tapping the row opens a checklist under it, with Clear all and Done.
   value is a comma-separated list of procedure ids ("a,b").
   Markup: <div class="form-row" id="..."><label>Surgery</label><button type="button" class="pp-btn"></button></div>
   ============================================================ */
function procPicker(row, { none = 'Not sure', onChange = () => {} } = {}) {
  if (!document.getElementById('pp-style')) {
    const st = document.createElement('style');
    st.id = 'pp-style';
    st.textContent = `
      .pp-btn { flex: 1; min-width: 0; border: 0; background: transparent; font: inherit; font-size: 17px; color: var(--accent); text-align: right; padding: 12px 0; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .pp-btn:disabled { color: var(--label-3); cursor: default; }
      .pp-btn::after { content: ""; display: inline-block; width: 7px; height: 7px; margin-left: 8px; border-right: 2px solid currentColor; border-bottom: 2px solid currentColor; transform: translateY(-3px) rotate(45deg); transition: transform .15s; }
      .pp-btn[aria-expanded="true"]::after { transform: translateY(0) rotate(-135deg); }
      .pp-panel { position: relative; border-top: .5px solid var(--sep); background: var(--card); }
      .pp-panel[hidden] { display: none; }
      .pp-list { max-height: 300px; overflow-y: auto; -webkit-overflow-scrolling: touch; }
      .pp-opt { display: flex; align-items: center; gap: 12px; padding: 11px 16px 11px 28px; cursor: pointer; font-size: 16px; line-height: 1.3; }
      .pp-opt + .pp-opt { border-top: .5px solid var(--sep); }
      .pp-opt input { position: absolute; opacity: 0; pointer-events: none; }
      .pp-opt .pp-t { flex: 1; }
      .pp-opt .pp-c { flex: none; width: 22px; height: 22px; border-radius: 50%; border: 1.5px solid var(--label-3); display: grid; place-items: center; color: #fff; }
      .pp-opt .pp-c svg { width: 13px; height: 13px; opacity: 0; }
      .pp-opt input:checked ~ .pp-c { background: var(--accent); border-color: var(--accent); }
      .pp-opt input:checked ~ .pp-c svg { opacity: 1; }
      .pp-opt input:focus-visible ~ .pp-c { outline: 2px solid var(--accent); outline-offset: 2px; }
      .pp-foot { display: flex; justify-content: space-between; align-items: center; padding: 8px 12px 8px 16px; border-top: .5px solid var(--sep); }
      .pp-foot button { border: 0; background: transparent; font: inherit; font-size: 16px; cursor: pointer; padding: 6px 4px; color: var(--accent); }
      .pp-foot .pp-clear { color: var(--red, #e5332a); }
      .pp-panel + .form-row { border-top: .5px solid var(--sep); }
      .pp-foot .pp-clear:disabled { color: var(--label-3); cursor: default; }
      .pp-foot .pp-done { font-weight: 600; }
      .pp-empty { padding: 12px 16px 12px 28px; color: var(--label-2); font-size: 15px; }`;
    document.head.appendChild(st);
  }
  const btn = row.querySelector('.pp-btn');
  const panel = document.createElement('div');
  panel.className = 'pp-panel';
  panel.hidden = true;
  panel.innerHTML = '<div class="pp-list" role="group"></div><div class="pp-foot"><button type="button" class="pp-clear">Clear all</button><button type="button" class="pp-done">Done</button></div>';
  row.after(panel);
  const list = panel.querySelector('.pp-list'), clear = panel.querySelector('.pp-clear');
  const tick = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
  const esc = s => String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  let options = [];

  const boxes = () => [...list.querySelectorAll('input')];
  const picked = () => boxes().filter(b => b.checked).map(b => b.value);
  function refresh() {
    const ps = picked();
    btn.textContent = ps.length ? ps.map(k => (options.find(([id]) => id === k) || [, { label: k }])[1].short || k).join(' + ') : none;
    btn.title = btn.textContent;
    clear.disabled = !ps.length;
  }
  function open(on) {
    panel.hidden = !on;
    btn.setAttribute('aria-expanded', on);
  }
  btn.setAttribute('aria-expanded', 'false');
  btn.addEventListener('click', () => open(panel.hidden));
  list.addEventListener('change', () => { refresh(); onChange(); });
  clear.addEventListener('click', () => { boxes().forEach(b => (b.checked = false)); refresh(); onChange(); });
  panel.querySelector('.pp-done').addEventListener('click', () => open(false));

  return {
    // entries: [[id, {label, short}]] (the order shown)
    setOptions(entries) {
      const keep = new Set(picked());
      options = entries;
      list.innerHTML = entries.length
        ? entries.map(([id, p]) => `<label class="pp-opt"><input type="checkbox" value="${esc(id)}"${keep.has(id) ? ' checked' : ''}><span class="pp-t">${esc(p.label)}</span><span class="pp-c">${tick}</span></label>`).join('')
        : '<div class="pp-empty">No surgeries available</div>';
      refresh();
    },
    get value() { return picked().join(','); },
    set value(v) {
      const want = new Set(String(v || '').split(',').filter(Boolean));
      boxes().forEach(b => (b.checked = want.has(b.value)));
      refresh();
    },
    close() { open(false); },
  };
}
