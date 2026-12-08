'use strict';
/* تاسكاية — a plain, endless task notebook.
   Model: each note is a flat list of lines {id,text,level,created,est,collapsed}.
   level 0 = section header, 1 = task, 2+ = notes under a task (e.g. meeting notes).
   Finished tasks move (with their sub-lines) into note.done, grouped by the day they were finished. */

const $ = (s, r = document) => r.querySelector(s);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
let LOC = 'ar-EG-u-nu-latn';
const pad = n => String(n).padStart(2, '0');
const isoOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayISO = () => isoOf(new Date());
const parseISO = iso => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtShort = iso => parseISO(iso).toLocaleDateString(LOC, { day: 'numeric', month: 'short' });
const fmtLong = iso => parseISO(iso).toLocaleDateString(LOC, { weekday: 'long', day: 'numeric', month: 'long' });
const isElectron = !!window.api;
if (isElectron) document.body.classList.add('electron');

/* ---------------- storage ---------------- */
const KEY = 'taskaya-data-v1';
const store = {
  async load() {
    if (isElectron) return window.api.load();
    try { return localStorage.getItem(KEY); } catch { return null; }
  },
  save(json) {
    if (isElectron) return window.api.save(json);
    try { localStorage.setItem(KEY, json); } catch { /* storage unavailable */ }
  },
  saveSync(json) {
    if (isElectron) return window.api.saveSync(json);
    try { localStorage.setItem(KEY, json); } catch { /* storage unavailable */ }
  }
};

const DEFAULTS = {
  doneMode: 'stay',      // 'stay' = struck through until the day ends, 'move' = goes down right away
  logOpenDays: 7,        // how many past days stay expanded in the log
  showDate: 'hover',     // 'hover' | 'always' | 'never'
  lang: 'ar',            // 'ar' (Modern Standard Arabic) | 'en'
  theme: 'system',       // 'system' | 'light' | 'dark'
  fontSize: 15,
  reminders: true,
  sound: true,
  staleDays: 7,          // mark open tasks older than this (0 = off)
  morning: true,         // morning summary on the first open of the day
  quickKey: 'CommandOrControl+Alt+N', // desktop only: global quick-add shortcut
  closeToTray: true,     // desktop only: closing the window keeps reminders running
  openAtLogin: false     // desktop only
};
let S = null;      // whole state
let note = null;   // active note
let curDay = todayISO();

const newLine = (text = '', level = 1) => ({ id: uid(), text, level, created: todayISO() });
function newNote(title) {
  return { id: uid(), title: title || tx('defaultNote'), created: todayISO(), lines: [newLine('', 1)], done: [] };
}

let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  $('#saveState').textContent = tx('saving');
  saveTimer = setTimeout(saveNow, 350);
}
async function saveNow() {
  clearTimeout(saveTimer); saveTimer = null;
  try { await store.save(JSON.stringify(S)); $('#saveState').textContent = tx('saved'); }
  catch (e) { $('#saveState').textContent = tx('saveError'); console.error(e); }
  renderNoteList();
}
window.addEventListener('beforeunload', () => { if (saveTimer) store.saveSync(JSON.stringify(S)); });

/* ---------------- undo / redo ---------------- */
let hist = [], fut = [], lastTextPush = 0, lastTextLine = null;
const snap = () => JSON.stringify({ lines: note.lines, done: note.done });
function pushHist() { hist.push(snap()); if (hist.length > 400) hist.shift(); fut = []; lastTextPush = 0; }
function pushHistText(lineId) {
  const now = Date.now();
  if (now - lastTextPush > 1200 || lineId !== lastTextLine) { hist.push(snap()); if (hist.length > 400) hist.shift(); fut = []; }
  lastTextPush = now; lastTextLine = lineId;
}
function applySnap(s) { const o = JSON.parse(s); note.lines = o.lines; note.done = o.done; }
function undo() {
  if (!hist.length) return;
  const keep = focusedId();
  fut.push(snap()); applySnap(hist.pop()); lastTextPush = 0;
  render(); scheduleSave(); if (keep) focusLine(keep);
}
function redo() {
  if (!fut.length) return;
  const keep = focusedId();
  hist.push(snap()); applySnap(fut.pop()); lastTextPush = 0;
  render(); scheduleSave(); if (keep) focusLine(keep);
}

/* ---------------- tree helpers (flat list) ---------------- */
const L = () => note.lines;
const idx = id => note.lines.findIndex(l => l.id === id);
const lineById = id => note.lines.find(l => l.id === id);
function blockEnd(i) { const lv = L()[i].level; let j = i + 1; while (j < L().length && L()[j].level > lv) j++; return j; }
function hasKids(i) { return i + 1 < L().length && L()[i + 1].level > L()[i].level; }
function sectionIndex(i) { for (let k = i; k >= 0; k--) if (L()[k].level === 0) return k; return -1; }
function parentIndex(i) { const lv = L()[i].level; for (let k = i - 1; k >= 0; k--) if (L()[k].level < lv) return k; return -1; }

/* ---------------- time estimates ---------------- */
const EST_RE = /\s~\s*(\d+(?:[.,]\d+)?\s*(?:hrs?|h|mins?|m|d|ساعات|ساعة|ساعه|س|دقايق|دقائق|دقيقة|دقيقه|د|أيام|ايام|يوم|ي)?)\s*$/i;
function estMin(s) {
  if (!s) return 0;
  const m = String(s).trim().match(/^(\d+(?:[.,]\d+)?)\s*(.*)$/);
  if (!m) return 0;
  const n = parseFloat(m[1].replace(',', '.')); const u = m[2].toLowerCase();
  if (/^(m|min|د|دق)/.test(u)) return n;
  if (/^(d|ي|يوم|أيام|ايام)/.test(u)) return n * 480;
  return n * 60;
}
function fmtMin(min) {
  if (!min) return '';
  if (min < 60) return Math.round(min) + 'm';
  const h = Math.round(min / 6) / 10; return h + 'h';
}
function extractEst0(l) {
  const m = l.text.match(EST_RE);
  if (!m) return false;
  l.est = m[1].replace(/\s+/g, ''); l.text = l.text.slice(0, m.index).replace(/\s+$/, '');
  return true;
}

/* reminders: "@14:00", "@2:30pm", "@9 ص" at the end of a line */
const REM_RE = /\s@\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm|ص|م)?\s*$/i;
function extractRem(l) {
  const m = l.text.match(REM_RE); if (!m) return false;
  let h = +m[1]; const mi = +(m[2] || 0); const ap = (m[3] || '').toLowerCase();
  if ((ap === 'pm' || ap === 'م') && h < 12) h += 12;
  if ((ap === 'am' || ap === 'ص') && h === 12) h = 0;
  if (h > 23 || mi > 59) return false;
  const d = new Date(); d.setHours(h, mi, 0, 0);
  if (d.getTime() < Date.now() - 60000) d.setDate(d.getDate() + 1);
  l.remind = `${isoOf(d)}T${pad(h)}:${pad(mi)}`; delete l.reminded;
  l.text = l.text.slice(0, m.index).replace(/\s+$/, '');
  return true;
}
function extractEst(l) { let any = false, hit = true; while (hit) { hit = extractEst0(l) || extractRem(l); any = any || hit; } return any; }
function fmtRem(v) {
  const d = new Date(v); const t = d.toLocaleTimeString(LOC, { hour: 'numeric', minute: '2-digit' });
  const day = isoOf(d); if (day === curDay) return t;
  const tm = new Date(); tm.setDate(tm.getDate() + 1); if (day === isoOf(tm)) return tx('tomorrowPrefix') + t;
  return fmtShort(day) + ' ' + t;
}

/* ---------------- rendering ---------------- */
const doc = $('#doc');
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

function sectionTotals() {
  const t = {}; let sec = null;
  for (const l of L()) { if (l.level === 0) { sec = l.id; t[sec] = 0; } else if (sec && l.est && !l.doneAt) t[sec] += estMin(l.est); }
  return t;
}

function kidProgress(i) {
  const A = L(); const lv = A[i].level; let dn = 0, tot = 0;
  for (let k = i + 1; k < A.length && A[k].level > lv; k++) if (A[k].level === lv + 1) { tot++; if (A[k].doneAt) dn++; }
  // points that were finished on earlier days and already moved down still count
  if (tot || note.done.length) { const pid = A[i].id; for (const e of note.done) if (e.parentId === pid) { tot++; dn++; } }
  return [dn, tot];
}
function underDone(i) { let lv = L()[i].level; for (let k = i - 1; k >= 0 && lv > 1; k--) if (L()[k].level < lv) { if (L()[k].doneAt) return true; lv = L()[k].level; } return false; }
function rowEl(l, i, kids, totals, inDone) {
  if (inDone === undefined) inDone = underDone(i);
  const r = el('div', 'row lv' + Math.min(l.level, 9) + (l.level === 0 ? ' section' : '') + (l.doneAt ? ' checked' : '') + (l.doneAt || inDone ? ' is-done' : ''));
  r.dataset.id = l.id; r.style.setProperty('--lv', l.level);
  const h = el('span', 'handle', '⠿'); h.title = tx('dragTip'); r.append(h);
  const f = el('span', 'fold', kids ? (l.collapsed ? (LANG === 'en' ? '▸' : '◂') : '▾') : ''); if (kids) f.title = l.collapsed ? tx('expand') : tx('collapse'); r.append(f);
  if (l.level >= 1) { const b = el('span', 'box' + (l.level >= 2 ? ' sub' : '')); b.title = l.doneAt ? tx('markUndone') : tx('markDone'); r.append(b); }
  const t = el('div', 'text'); t.contentEditable = 'plaintext-only'; t.spellcheck = false; t.dir = 'auto';
  t.dataset.ph = l.level === 0 ? tx('phSection') : tx('phLine'); t.textContent = l.text; r.append(t);
  const m = el('span', 'meta');
  if (l.level === 0) {
    const tot = totals && totals[l.id]; if (tot) { const p = el('span', 'total', fmtMin(tot)); p.title = tx('sectionTotal'); m.append(p); }
  } else {
    if (l.est) { const e = el('span', 'est', l.est); e.title = tx('estEdit'); m.append(e); }
    else { const e = el('span', 'est-add', '⏱'); e.title = tx('estAdd'); m.append(e); }
    if (l.remind) {
      const when = l.snoozeUntil ? '😴 ' + fmtRem(localDT(new Date(l.snoozeUntil))) : (l.repeat ? '🔁 ' : '🔔 ') + fmtRem(l.remind);
      const rb = el('span', 'rem' + (l.reminded && !l.doneAt && !l.snoozeUntil ? ' fired' : ''), when);
      rb.title = (l.repeat ? tx('repeatsTip', { r: tx(REPEAT_SHORT[l.repeat]) }) : '') + tx('remEditTip'); m.append(rb);
    }
    else if (S.settings.reminders && !l.doneAt) { const rb = el('span', 'rem-add', '🔔'); rb.title = tx('remAddTip'); m.append(rb); }
    if (isStale(l)) { const sx = el('span', 'stale', '🕰️'); sx.title = tx('staleTip', { n: ageDays(l.created) }); m.append(sx); }
    const d = el('span', 'date', fmtShort(l.created || todayISO())); d.title = tx('createdTip'); m.append(d);
  }
  if (kids && l.level >= 1) {
    const [dn, tot] = kidProgress(i);
    if (tot) { const pg = el('span', 'prog' + (dn === tot ? ' full' : ''), `${dn}/${tot}`); pg.title = tx('progTip'); m.prepend(pg); }
  }
  const sub = el('span', 'add-sub', tx('addSub')); sub.title = tx('addSubTip'); m.append(sub);
  const del = el('span', 'del-line', '🗑️'); del.title = tx('deleteLineTip'); m.append(del);
  r.append(m);
  return r;
}

function render() {
  const totals = sectionTotals();
  const frag = document.createDocumentFragment();
  let hideLv = null, doneLv = null; const A = L();
  for (let i = 0; i < A.length; i++) {
    const l = A[i];
    if (doneLv !== null && l.level <= doneLv) doneLv = null;
    const inDone = doneLv !== null;
    if (l.doneAt && doneLv === null && l.level > 0) doneLv = l.level;
    if (hideLv !== null) { if (l.level > hideLv) continue; hideLv = null; }
    const kids = hasKids(i);
    frag.append(rowEl(l, i, kids, totals, inDone));
    if (l.collapsed && kids) hideLv = l.level;
  }
  doc.replaceChildren(frag);
  if (selected.size) paintSel();
  renderDone();
  if (searchOpen) runSearch(false);
}

function refreshRow(id) {
  const i = idx(id); const old = doc.querySelector(`.row[data-id="${id}"]`);
  if (i < 0 || !old) return;
  old.replaceWith(rowEl(L()[i], i, hasKids(i), sectionTotals()));
  const si = sectionIndex(i);
  if (si >= 0 && si !== i) { const so = doc.querySelector(`.row[data-id="${L()[si].id}"]`); if (so) so.replaceWith(rowEl(L()[si], si, hasKids(si), sectionTotals())); }
}

function renderDone() {
  const box = $('#doneLog');
  const entries = note.done || [];
  if (!entries.length) { box.replaceChildren(); return; }
  const byDay = {};
  for (const e of entries) (byDay[e.date] ||= []).push(e);
  const days = Object.keys(byDay).sort().reverse();
  const openDays = new Set([...box.querySelectorAll('details[open]')].map(d => d.dataset.day));
  const frag = document.createDocumentFragment();
  for (const day of days) {
    const det = el('details', 'day' + (day === curDay ? ' today' : '')); det.dataset.day = day;
    if (day === curDay || openDays.has(day) || days.indexOf(day) < S.settings.logOpenDays) det.open = true;
    const sum = el('summary', null, (day === curDay ? tx('today') : '') + fmtLong(day));
    sum.append(el('span', 'cnt', `(${byDay[day].length})`));
    det.append(sum);
    // group the day's tasks under their sections, in the same order as the list up top
    const secOrder = new Map(); L().forEach((l, i) => { if (l.level === 0) secOrder.set(l.id, i); });
    const groups = new Map();
    byDay[day].forEach((e, n) => {
      const key = e.secId || ('t:' + (e.secText || ''));
      if (!groups.has(key)) groups.set(key, { secText: e.secText, pos: secOrder.has(e.secId) ? secOrder.get(e.secId) : 1e9 + n, items: [] });
      groups.get(key).items.push(e);
    });
    for (const g of [...groups.values()].sort((x, y) => x.pos - y.pos)) {
      if (g.secText) { const h = el('div', 'dsec'); const ht = el('div', 'text', g.secText); ht.dir = 'auto'; h.append(ht); det.append(h); }
      let lastParent = null;
      for (const e of g.items) {
        const shift = e.parentText ? 1 : 0;
        if (e.parentText && e.parentText !== lastParent) {
          const pr = el('div', 'drow dparent'); pr.style.setProperty('--lv', 0);
          pr.append(el('span', 'box bullet')); const pt = el('div', 'text', e.parentText); pt.dir = 'auto'; pr.append(pt); det.append(pr);
        }
        lastParent = e.parentText || null;
        e.lines.forEach((l, k) => {
          const r = el('div', 'drow' + (k === 0 ? ' top' : '')); r.dataset.entry = e.id; r.style.setProperty('--lv', l.level + shift);
          const bx = el('span', 'box' + (k === 0 ? '' : ' bullet')); if (k === 0) { bx.title = tx('restoreTip'); bx.dataset.restore = e.id; }
          r.append(bx);
          { const dt = el('div', 'text', l.text); dt.dir = 'auto'; r.append(dt); }
          if (k === 0) {
            if (l.est) r.append(el('span', 'chip', l.est));
            const del = el('button', 'del', '✕'); del.title = tx('removeFromLog'); del.dataset.del = e.id; r.append(del);
          }
          det.append(r);
        });
      }
    }
    frag.append(det);
  }
  box.replaceChildren(frag);
}

/* ---------------- caret helpers ---------------- */
const txtOf = t => t.textContent.replace(/\u200b/g, '');
function textEl(id) { return doc.querySelector(`.row[data-id="${id}"] .text`); }
function focusedId() { const a = document.activeElement; return a && a.classList.contains('text') && a.closest('.row') ? a.closest('.row').dataset.id : null; }
function setCaret(t, off) {
  t.normalize();
  const r = document.createRange(); const tn = t.firstChild;
  if (!tn) r.setStart(t, 0); else r.setStart(tn, Math.max(0, Math.min(off, tn.length)));
  r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r);
}
function caretOffset(t) {
  const s = getSelection(); if (!s.rangeCount) return 0;
  const r = s.getRangeAt(0); const pre = r.cloneRange(); pre.selectNodeContents(t); pre.setEnd(r.startContainer, r.startOffset);
  return pre.toString().length;
}
function focusLine(id, off) {
  const t = textEl(id); if (!t) return;
  t.focus({ preventScroll: true }); setCaret(t, off == null ? t.textContent.length : off);
  const rr = t.getBoundingClientRect(), sr = $('#scroller').getBoundingClientRect();
  if (rr.top < sr.top + 10 || rr.bottom > sr.bottom - 10) t.scrollIntoView({ block: 'center' });
}
function caretEdge(t, up) {
  const s = getSelection(); if (!s.rangeCount || !t.textContent) return true;
  const rects = s.getRangeAt(0).getClientRects(); if (!rects.length) return true;
  const c = rects[0], b = t.getBoundingClientRect();
  return up ? c.top - b.top < 18 : b.bottom - c.bottom < 18;
}
function visibleRows() { return [...doc.querySelectorAll('.row')]; }
function neighborRow(id, dir) {
  const rows = visibleRows(); const k = rows.findIndex(r => r.dataset.id === id);
  const n = rows[k + dir]; return n ? n.dataset.id : null;
}

/* ---------------- editing operations ---------------- */
function commitText(id) {
  const l = lineById(id); const t = textEl(id); if (!l || !t) return false;
  l.text = txtOf(t);
  if (l.level > 0 && extractEst(l)) { refreshRow(id); scheduleSave(); return true; }
  return false;
}

function splitLine(i, t) {
  const l = L()[i];
  pushHist();
  const off = caretOffset(t); const txt = txtOf(t); l.text = txt;
  if (txt === '' && l.level > 1) { shiftBlock(i, -1); render(); focusLine(l.id, 0); scheduleSave(); return; }
  if (off === 0 && txt !== '') {
    const nl = newLine('', l.level === 0 ? 0 : l.level);
    L().splice(i, 0, nl); render(); focusLine(l.id, 0); scheduleSave(); return;
  }
  const before = txt.slice(0, off), after = txt.slice(off);
  l.text = before; extractEst(l);
  let pos, level;
  if (l.level >= 1 && after === '' && /[:：]\s*$/.test(before) && !hasKids(i)) { pos = i + 1; level = l.level + 1; }
  else if (hasKids(i) && !l.collapsed) { pos = i + 1; level = l.level + 1; }
  else { pos = blockEnd(i); level = l.level === 0 ? 1 : l.level; }
  const nl = newLine(after, level);
  L().splice(pos, 0, nl); render(); focusLine(nl.id, 0); scheduleSave();
}

function shiftBlock(i, d) {
  const e = blockEnd(i);
  for (let k = i; k < e; k++) L()[k].level = Math.max(0, L()[k].level + d);
}
function indent(i) {
  if (i === 0) return;
  const l = L()[i], prev = L()[i - 1];
  if (l.level + 1 > prev.level + 1) return;
  pushHist(); commitText(l.id); const off = caretOffset(textEl(l.id));
  if (prev.collapsed) prev.collapsed = false;
  shiftBlock(i, 1); render(); focusLine(l.id, off); scheduleSave();
}
function outdent(i) {
  const l = L()[i]; if (l.level === 0) return;
  pushHist(); commitText(l.id); const off = caretOffset(textEl(l.id));
  shiftBlock(i, -1); render(); focusLine(l.id, off); scheduleSave();
}

function moveBlock(i, dir) {
  const l = L()[i]; const e = blockEnd(i); const A = L();
  pushHist(); commitText(l.id); const off = caretOffset(textEl(l.id));
  if (dir < 0) {
    let j = i - 1; while (j >= 0 && A[j].level > l.level) j--;
    if (j < 0) { hist.pop(); return; }
    if (A[j].level === l.level) { const blk = A.splice(i, e - i); A.splice(j, 0, ...blk); }
    else if (l.level === 1 && A[j].level === 0) {
      // first task of a section → move to the end of the previous section
      const ps = sectionIndex(j - 1); if (ps < 0) { hist.pop(); return; }
      const blk = A.splice(i, e - i); A.splice(j, 0, ...blk);
    } else { hist.pop(); return; }
  } else {
    if (e >= A.length) { hist.pop(); return; }
    if (A[e].level === l.level) { const ne = blockEnd(e); const nb = A.splice(e, ne - e); A.splice(i, 0, ...nb); }
    else if (l.level === 1 && A[e].level === 0) { const sec = A[e]; A.splice(e, 1); A.splice(i, 0, sec); }
    else { hist.pop(); return; }
  }
  if (A[idx(l.id) - 1]?.collapsed) A[idx(l.id) - 1].collapsed = false;
  render(); focusLine(l.id, off); scheduleSave();
}

function deleteLine(i, focusPrev = true) {
  const l = L()[i]; const prevId = neighborRow(l.id, -1) || neighborRow(l.id, 1);
  if (hasKids(i)) { const e = blockEnd(i); for (let k = i + 1; k < e; k++) L()[k].level = Math.max(0, L()[k].level - 1); }
  L().splice(i, 1);
  if (!L().length) L().push(newLine());
  render(); if (focusPrev && prevId && lineById(prevId)) focusLine(prevId); else focusLine(L()[0].id);
}

/* When every point under a line is done, the line itself is done (and the other way round). */
function syncParents(i, day) {
  day = day || curDay;
  const A = L(); let changedTop = null;
  let p = parentIndex(i);
  while (p >= 0 && A[p].level >= 1) {
    const [dn, tot] = kidProgress(p);
    const all = tot > 0 && dn === tot;
    if (all && !A[p].doneAt) { A[p].doneAt = day; A[p].doneTs = Date.now(); A[p].autoDone = true; changedTop = p; }
    else if (!all && A[p].doneAt && A[p].autoDone) { delete A[p].doneAt; delete A[p].doneTs; delete A[p].autoDone; }
    else break;
    p = parentIndex(p);
  }
  return changedTop;
}
function setDone(i, done) {
  const l = L()[i]; if (!l || l.level === 0) return;
  if (done && !l.doneAt) { l.doneAt = curDay; l.doneTs = Date.now(); delete l.autoDone; }
  if (!done && l.doneAt) { delete l.doneAt; delete l.doneTs; delete l.autoDone; }
}
function toggleDone(id) {
  const i = idx(id); if (i < 0) return; const l = L()[i]; if (l.level === 0) return;
  pushHist(); commitText(id);
  if (l.doneAt) { setDone(i, false); syncParents(i); render(); scheduleSave(); focusLine(id); return; }
  setDone(i, true);
  const top = syncParents(i);
  if (S.settings.doneMode === 'move') {
    const target = top != null ? top : i;
    const tid = L()[target].id;
    const next = neighborRowOutside(tid);
    archiveAt(note, target);
    render(); scheduleSave(); if (next && lineById(next)) focusLine(next);
    return;
  }
  render(); scheduleSave(); focusLine(id);
  if (top != null) toast(tx('allPointsDone'));
}
function neighborRowOutside(id) {
  const i = idx(id); const e = blockEnd(i);
  const ids = new Set(L().slice(i, e).map(x => x.id));
  const rows = visibleRows(); const k = rows.findIndex(r => r.dataset.id === id);
  for (let j = k + 1; j < rows.length; j++) if (!ids.has(rows[j].dataset.id)) return rows[j].dataset.id;
  for (let j = k - 1; j >= 0; j--) if (!ids.has(rows[j].dataset.id)) return rows[j].dataset.id;
  return null;
}

function addSub(id) {
  const i = idx(id); if (i < 0) return; commitText(id); pushHist();
  const l = L()[i]; l.collapsed = false;
  const nl = newLine('', l.level + 1); L().splice(blockEnd(i), 0, nl);
  render(); focusLine(nl.id); scheduleSave();
}

/* mark done on a specific day; a past day files it under that day right away */
function doneOn(ids, iso) {
  if (!ids.length) return;
  pushHist(); const fid = focusedId(); if (fid) commitText(fid);
  for (const id of ids) {
    const i = idx(id); if (i < 0) continue; const l = L()[i]; if (l.level === 0) continue;
    l.doneAt = iso; l.doneTs = Date.now(); delete l.autoDone;
    syncParents(i, iso);
  }
  if (iso < curDay || S.settings.doneMode === 'move') { archiveFinished(note); toast(tx('doneOnDay', { d: fmtLong(iso) })); }
  render(); scheduleSave();
}
function yesterdayISO() { const d = new Date(); d.setDate(d.getDate() - 1); return isoOf(d); }
async function pickDoneDay(ids) {
  const box = el('div', 'rem-edit');
  const inp = el('input'); inp.type = 'date'; inp.max = curDay; inp.value = yesterdayISO();
  const w = el('label', 'rem-row'); w.append(el('span', null, tx('remWhen')), inp); box.append(w);
  if (await modal(tx('pickDoneDay'), box, tx('ok')) && inp.value) doneOn(ids, inp.value > curDay ? curDay : inp.value);
}
const ctx = el('div'); ctx.id = 'ctxMenu'; ctx.hidden = true; document.body.append(ctx);
function openDoneMenu(id, x, y) {
  ctx.replaceChildren();
  const item = (label, fn) => { const b = el('button', null, label); b.onclick = () => { ctx.hidden = true; fn(); }; ctx.append(b); };
  item(tx('doneToday'), () => doneOn([id], curDay));
  item(tx('doneYesterday'), () => doneOn([id], yesterdayISO()));
  item(tx('doneOtherDay'), () => pickDoneDay([id]));
  ctx.hidden = false;
  const r = ctx.getBoundingClientRect();
  ctx.style.left = Math.min(x, innerWidth - r.width - 8) + 'px'; ctx.style.top = Math.min(y, innerHeight - r.height - 8) + 'px';
}
doc.addEventListener('contextmenu', e => {
  const b = e.target.closest('.box'); if (!b) return;
  e.preventDefault(); const id = b.closest('.row').dataset.id; commitText(id); openDoneMenu(id, e.clientX, e.clientY);
});
document.addEventListener('mousedown', e => { if (!ctx.hidden && !e.target.closest('#ctxMenu')) ctx.hidden = true; });
window.addEventListener('keydown', e => { if (!ctx.hidden && e.key === 'Escape') ctx.hidden = true; });

/* delete a line together with everything under it */
function deleteBlock(id) {
  const i = idx(id); if (i < 0) return;
  commitText(id); pushHist();
  const next = neighborRowOutside(id);
  const e = blockEnd(i); const n = e - i;
  L().splice(i, n); if (!L().length) L().push(newLine());
  render(); scheduleSave();
  if (next && lineById(next)) focusLine(next); else focusLine(L()[0].id);
  toast(n > 1 ? tx('deletedBlock', { n: n - 1 }) : tx('deletedLine'), tx('undoOne'), undo);
}

/* At the start of a new day, lines checked on earlier days leave the list and go
   under that day's heading in the log. Unchecked lines stay where they are. */
function archiveAt(n, i) {
  const A = n.lines; const l = A[i];
  let e = i + 1; while (e < A.length && A[e].level > l.level) e++;
  let sec = null, parent = null;
  for (let k = i - 1; k >= 0; k--) { if (!parent && A[k].level < l.level && A[k].level > 0) parent = A[k]; if (A[k].level === 0) { sec = A[k]; break; } }
  const base = l.level;
  const blk = A.splice(i, e - i).map(b => { const c = { ...b, level: b.level - base }; delete c.collapsed; delete c.doneAt; delete c.doneTs; return c; });
  n.done.push({ id: uid(), date: l.doneAt, at: l.doneTs || 0, secId: sec?.id || null, secText: sec?.text || '', parentId: parent?.id || null, parentText: parent?.text || '', lines: blk });
  if (!A.length) A.push(newLine());
}
function archiveFinished(n) {
  const A = n.lines; let moved = false;
  for (let i = 0; i < A.length;) {
    const l = A[i];
    if (l.level > 0 && l.doneAt && (l.doneAt < curDay || S.settings.doneMode === 'move')) { archiveAt(n, i); moved = true; }
    else i++;
  }
  if (!A.length) A.push(newLine());
  return moved;
}
function rollDay() {
  let moved = false;
  for (const n of S.notes) if (archiveFinished(n)) moved = true;
  if (moved) { hist = []; fut = []; }
  return moved;
}

function restoreDone(entryId) {
  const k = note.done.findIndex(e => e.id === entryId); if (k < 0) return;
  pushHist();
  const e = note.done.splice(k, 1)[0];
  const lines = e.lines.map(l => ({ ...l, level: l.level + 1 }));
  let pos = L().length;
  const si = e.secId ? idx(e.secId) : -1;
  if (si >= 0) pos = blockEnd(si);
  // drop a trailing empty line placeholder if the doc is just one blank line
  if (L().length === 1 && !L()[0].text) { L().splice(0, 1); pos = 0; }
  L().splice(pos, 0, ...lines);
  if (si >= 0) L()[si].collapsed = false;
  render(); scheduleSave(); focusLine(lines[0].id);
}

function addSection() {
  pushHist();
  const s = newLine('', 0), t = newLine('', 1);
  if (L().length === 1 && !L()[0].text && L()[0].level === 1) L().splice(0, 1);
  L().push(s, t); render(); focusLine(s.id); scheduleSave();
}

/* ---------------- doc events ---------------- */
doc.addEventListener('input', e => {
  const t = e.target.closest('.text'); if (!t) return;
  const id = t.closest('.row').dataset.id; const l = lineById(id); if (!l) return;
  pushHistText(id);
  const txt = t.textContent;
  if (txt === '' && t.firstChild) t.replaceChildren();
  // markdown-ish shortcuts at the start of a line
  if (l.level > 0 && /^#\s/.test(txt)) { l.text = txt.slice(2); l.level = 0; shiftKidsAfterConvert(id); render(); focusLine(id, 0); scheduleSave(); return; }
  if (l.level === 0 && /^[-*]\s/.test(txt)) { l.text = txt.slice(2); l.level = 1; render(); focusLine(id, 0); scheduleSave(); return; }
  l.text = txt.replace(/\u200b/g, ''); scheduleSave();
  if (searchOpen) clearTimeout(searchTimer), searchTimer = setTimeout(() => runSearch(false), 250);
});
function shiftKidsAfterConvert() { /* children keep their levels; they now sit under the new section */ }

doc.addEventListener('focusout', e => {
  const t = e.target.closest('.text'); if (!t) return;
  const row = t.closest('.row'); if (!row) return;
  const id = row.dataset.id; const l = lineById(id); if (!l) return;
  l.text = txtOf(t);
  if (l.level > 0 && extractEst(l)) { setTimeout(() => refreshRow(id), 0); scheduleSave(); }
});

doc.addEventListener('keydown', e => {
  const t = e.target.closest('.text'); if (!t || e.isComposing) return;
  const id = t.closest('.row').dataset.id; const i = idx(id); if (i < 0) return;
  const l = L()[i]; const k = e.key; const mod = e.ctrlKey || e.metaKey;
  const sel = getSelection(); const collapsed = sel.rangeCount && sel.getRangeAt(0).collapsed;

  if (k === 'Enter' && mod) { e.preventDefault(); toggleDone(id); return; }
  if (k === 'Enter' && e.shiftKey) { e.preventDefault(); insertNewlineAtCaret(t); return; }
  if (k === 'Enter') { e.preventDefault(); splitLine(i, t); return; }
  if (mod && e.shiftKey && (k === 'K' || k === 'k' || e.code === 'KeyK')) { e.preventDefault(); deleteBlock(id); return; }
  if (e.shiftKey && !mod && !e.altKey && (k === 'ArrowUp' || k === 'ArrowDown') && caretEdge(t, k === 'ArrowUp') && (k === 'ArrowUp' ? caretOffset(t) === 0 : caretOffset(t) === t.textContent.length)) {
    const nb = neighborRow(id, k === 'ArrowUp' ? -1 : 1); if (!nb) return;
    e.preventDefault(); commitText(id); selAnchor = id; selectRange(id, nb); return;
  }
  if (k === 'Tab') { e.preventDefault(); e.shiftKey ? outdent(i) : indent(i); return; }
  if (e.altKey && (k === 'ArrowUp' || k === 'ArrowDown')) { e.preventDefault(); moveBlock(i, k === 'ArrowUp' ? -1 : 1); return; }
  if (mod && e.shiftKey && (k === 'ArrowUp' || k === 'ArrowDown')) { e.preventDefault(); moveBlock(i, k === 'ArrowUp' ? -1 : 1); return; }
  if (mod && (k === '.' )) { e.preventDefault(); toggleFold(id); return; }
  if (k === 'Backspace' && collapsed && caretOffset(t) === 0) {
    if (t.textContent === '') {
      if (L().length === 1) return;
      e.preventDefault(); pushHist(); deleteLine(i); scheduleSave(); return;
    }
    if (l.level > 1) { e.preventDefault(); outdent(i); return; }
    const pid = neighborRow(id, -1); if (!pid) return;
    e.preventDefault(); pushHist();
    const p = lineById(pid); const pl = p.text.length; p.text += txtOf(t);
    if (!p.est && l.est) p.est = l.est;
    L().splice(i, 1); render(); focusLine(pid, pl); scheduleSave(); return;
  }
  if (k === 'Delete' && collapsed && caretOffset(t) === t.textContent.length) {
    const nid = neighborRow(id, 1); if (!nid) return;
    e.preventDefault(); pushHist();
    const n = lineById(nid); const off = t.textContent.length; l.text = txtOf(t) + n.text;
    L().splice(idx(nid), 1); render(); focusLine(id, off); scheduleSave(); return;
  }
  if (k === 'ArrowUp' && !e.shiftKey && caretEdge(t, true)) { const p = neighborRow(id, -1); if (p) { e.preventDefault(); focusLine(p, Math.min(caretOffset(t), lineById(p).text.length)); } return; }
  if (k === 'ArrowDown' && !e.shiftKey && caretEdge(t, false)) { const n = neighborRow(id, 1); if (n) { e.preventDefault(); focusLine(n, Math.min(caretOffset(t), lineById(n).text.length)); } return; }
});

doc.addEventListener('paste', e => {
  const t = e.target.closest('.text'); if (!t) return;
  const txt = (e.clipboardData || window.clipboardData).getData('text/plain');
  if (!txt) return;
  e.preventDefault();
  if (!/\r?\n/.test(txt.trim())) { document.execCommand('insertText', false, txt.replace(/\s+/g, ' ')); return; }
  const id = t.closest('.row').dataset.id; let i = idx(id); const cur = L()[i];
  pushHist(); cur.text = t.textContent;
  const parsed = parseText(txt, cur.level === 0 ? 1 : cur.level);
  if (!parsed.length) return;
  let pos = blockEnd(i);
  if (!cur.text) { L().splice(i, 1); pos = i; }
  L().splice(pos, 0, ...parsed);
  render(); focusLine(parsed[parsed.length - 1].id); scheduleSave();
});

function toggleFold(id) {
  const i = idx(id); if (i < 0 || !hasKids(i)) return;
  commitText(id); L()[i].collapsed = !L()[i].collapsed; render(); scheduleSave(); focusLine(id);
}

doc.addEventListener('mousedown', e => {
  const row = e.target.closest('.row'); if (!row || !e.shiftKey) return;
  const from = selAnchor || focusedId(); if (!from || from === row.dataset.id) return;
  e.preventDefault(); commitText(from); selAnchor = from; selectRange(from, row.dataset.id);
});
doc.addEventListener('click', e => {
  const row = e.target.closest('.row'); if (!row) return; const id = row.dataset.id;
  if (e.shiftKey) return;
  if (selected.size) clearSel();
  if (e.target.closest('.del-line')) { deleteBlock(id); return; }
  if (e.target.closest('.add-sub')) { addSub(id); return; }
  if (e.target.closest('.fold')) { toggleFold(id); return; }
  if (e.target.closest('.box')) { toggleDone(id); return; }
  if (e.target.closest('.date')) { openDatePicker(id, e.target.closest('.date')); return; }
  if (e.target.closest('.est, .est-add')) { editEst(id, e.target.closest('.est, .est-add')); return; }
  if (e.target.closest('.rem, .rem-add')) { openRemPicker(id); return; }
  if (!e.target.closest('.text')) focusLine(id);
});

$('#docPad').addEventListener('click', () => {
  const A = L(); const last = A[A.length - 1];
  if (last && !last.text && last.level > 0) { focusLine(last.id); return; }
  pushHist(); const nl = newLine('', last ? Math.max(1, last.level) : 1);
  A.push(nl); render(); focusLine(nl.id); scheduleSave();
});

$('#doneLog').addEventListener('click', e => {
  const r = e.target.closest('[data-restore]'); if (r) { restoreDone(r.dataset.restore); return; }
  const d = e.target.closest('[data-del]');
  if (d) { pushHist(); note.done = note.done.filter(x => x.id !== d.dataset.del); renderDone(); scheduleSave(); }
});

/* date picker */
let dateFor = null;
const dp = $('#datePicker');
function openDatePicker(id, anchor) {
  dateFor = id; const l = lineById(id); dp.value = l.created || todayISO();
  const r = anchor.getBoundingClientRect(); dp.style.left = r.left + 'px'; dp.style.top = r.bottom + 'px';
  try { dp.showPicker(); } catch { dp.focus(); dp.click(); }
}
dp.addEventListener('change', () => {
  const l = dateFor && lineById(dateFor); if (!l || !dp.value) return;
  pushHist(); l.created = dp.value; refreshRow(l.id); scheduleSave();
});

/* estimate editor */
function editEst(id, anchor) {
  const l = lineById(id); commitText(id);
  const inp = el('input', 'est-in'); inp.value = l.est || ''; inp.placeholder = '2h / 30m';
  anchor.replaceWith(inp); inp.focus(); inp.select();
  let done = false;
  const finish = ok => {
    if (done) return; done = true;
    if (ok) {
      const v = inp.value.trim().replace(/^~/, '').replace(/\s+/g, '');
      if (v !== (l.est || '')) { pushHist(); if (v) l.est = v; else delete l.est; scheduleSave(); }
    }
    refreshRow(id);
  };
  inp.addEventListener('keydown', ev => {
    if (ev.key === 'Enter') { ev.preventDefault(); finish(true); focusLine(id); }
    if (ev.key === 'Escape') { ev.preventDefault(); finish(false); focusLine(id); }
  });
  inp.addEventListener('blur', () => finish(true));
}

/* ---------------- drag & drop ---------------- */
let drag = null;
const dropLine = $('#dropLine');
doc.addEventListener('pointerdown', e => {
  const h = e.target.closest('.handle'); if (!h || e.button > 0) return;
  e.preventDefault();
  const row = h.closest('.row'); const id = row.dataset.id; commitText(id);
  const i = idx(id); const end = blockEnd(i);
  const ids = new Set(L().slice(i, end).map(l => l.id));
  drag = { id, level: L()[i].level, ids, startY: e.clientY, moved: false, drop: null, pid: e.pointerId };
  h.setPointerCapture(e.pointerId);
});
doc.addEventListener('pointermove', e => {
  if (!drag) return;
  if (!drag.moved) {
    if (Math.abs(e.clientY - drag.startY) < 5) return;
    drag.moved = true;
    visibleRows().forEach(r => { if (drag.ids.has(r.dataset.id)) r.classList.add('dragging'); });
  }
  const sc = $('#scroller'); const sr = sc.getBoundingClientRect();
  if (e.clientY < sr.top + 50) sc.scrollTop -= 14; else if (e.clientY > sr.bottom - 50) sc.scrollTop += 14;
  computeDrop(e.clientY);
});
function computeDrop(y) {
  const rows = visibleRows().filter(r => !drag.ids.has(r.dataset.id));
  const isSec = drag.level === 0;
  let beforeRow = null;
  for (const r of rows) {
    if (isSec && !r.classList.contains('section')) continue;
    const b = r.getBoundingClientRect();
    if (y < b.top + b.height / 2) { beforeRow = r; break; }
  }
  // previous visible row (not dragged) before the gap
  let prevRow = null;
  if (beforeRow) { const k = rows.indexOf(beforeRow); prevRow = rows[k - 1] || null; }
  else prevRow = rows[rows.length - 1] || null;
  const prevLv = prevRow ? lineById(prevRow.dataset.id).level : -1;
  let level = isSec ? 0 : Math.max(1, Math.min(drag.level, prevLv + 1));
  if (!isSec && prevLv < 0) level = 1;
  drag.drop = { beforeId: beforeRow ? beforeRow.dataset.id : null, level };
  const ref = beforeRow || prevRow; if (!ref) { dropLine.hidden = true; return; }
  const rb = ref.getBoundingClientRect(); const pg = $('#page').getBoundingClientRect();
  const yy = beforeRow ? rb.top - 1 : rb.bottom + 1;
  const ind = Math.max(0, level - 1) * 26 + (level ? 36 : 0);
  dropLine.hidden = false;
  dropLine.style.top = yy + 'px';
  dropLine.style.left = (pg.left + 28 + (LANG === 'en' ? ind : 0)) + 'px';
  dropLine.style.width = (pg.width - 56 - ind) + 'px';
}
function endDrag(apply) {
  if (!drag) return;
  const d = drag; drag = null; dropLine.hidden = true;
  doc.querySelectorAll('.row.dragging').forEach(r => r.classList.remove('dragging'));
  if (!apply || !d.moved || !d.drop) return;
  pushHist();
  const i = idx(d.id); const end = blockEnd(i);
  const blk = L().splice(i, end - i);
  let pos = d.drop.beforeId ? idx(d.drop.beforeId) : L().length;
  if (pos < 0) pos = L().length;
  const delta = d.drop.level - d.level;
  blk.forEach(b => { b.level = Math.max(0, b.level + delta); });
  L().splice(pos, 0, ...blk);
  const p = L()[pos - 1]; if (p && p.collapsed && blk[0].level > p.level) p.collapsed = false;
  render(); scheduleSave();
}
doc.addEventListener('pointerup', () => endDrag(true));
doc.addEventListener('pointercancel', () => endDrag(false));
window.addEventListener('keydown', e => { if (drag && e.key === 'Escape') endDrag(false); });

/* ---------------- search (inside the note) ---------------- */
let searchOpen = false, hits = [], hitIdx = -1, searchTimer = null;
const norm = s => s.toLowerCase().replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
function openSearch() {
  searchOpen = true; $('#searchBar').hidden = false;
  const s = getSelection().toString().trim(); if (s && s.length < 60) $('#searchInput').value = s;
  $('#searchInput').focus(); $('#searchInput').select(); runSearch(true);
}
function closeSearch() {
  searchOpen = false; $('#searchBar').hidden = true; hits = []; hitIdx = -1;
  if (window.CSS && CSS.highlights) { CSS.highlights.delete('sq'); CSS.highlights.delete('sqcur'); }
}
function runSearch(jump) {
  const q = norm($('#searchInput').value.trim());
  if (window.CSS && CSS.highlights) { CSS.highlights.delete('sq'); CSS.highlights.delete('sqcur'); }
  hits = [];
  if (!q) { $('#searchCount').textContent = ''; hitIdx = -1; return; }
  // make sure matches inside folded lines / old days are visible
  let changed = false; const A = L();
  for (let i = 0; i < A.length; i++) if (norm(A[i].text).includes(q)) {
    let lv = A[i].level;
    for (let k = i - 1; k >= 0 && lv > 0; k--) if (A[k].level < lv) { if (A[k].collapsed) { A[k].collapsed = false; changed = true; } lv = A[k].level; }
  }
  if (changed) { const keep = focusedId(); render(); if (keep) focusLine(keep); return; }
  for (const det of document.querySelectorAll('#doneLog details')) {
    if ([...det.querySelectorAll('.text')].some(t => norm(t.textContent).includes(q))) det.open = true;
  }
  for (const t of document.querySelectorAll('#doc .text, #doneLog .text')) {
    t.normalize(); const tn = t.firstChild; if (!tn) continue;
    const s = norm(tn.textContent); let p = s.indexOf(q);
    while (p !== -1) { const r = new Range(); r.setStart(tn, p); r.setEnd(tn, p + q.length); hits.push(r); p = s.indexOf(q, p + q.length); }
  }
  if (window.CSS && CSS.highlights && hits.length) CSS.highlights.set('sq', new Highlight(...hits));
  if (jump || hitIdx >= hits.length || hitIdx < 0) hitIdx = hits.length ? 0 : -1;
  showHit(jump);
}
function showHit(scroll) {
  $('#searchCount').textContent = hits.length ? `${hitIdx + 1} / ${hits.length}` : tx('noResults');
  if (window.CSS && CSS.highlights) CSS.highlights.delete('sqcur');
  if (hitIdx < 0) return;
  const r = hits[hitIdx];
  if (window.CSS && CSS.highlights) CSS.highlights.set('sqcur', new Highlight(r));
  if (scroll) { const elx = r.startContainer.parentElement; elx && elx.scrollIntoView({ block: 'center' }); }
}
function stepHit(d) { if (!hits.length) return; hitIdx = (hitIdx + d + hits.length) % hits.length; showHit(true); }
$('#openSearch').onclick = openSearch;
$('#searchClose').onclick = closeSearch;
$('#searchNext').onclick = () => stepHit(1);
$('#searchPrev').onclick = () => stepHit(-1);
$('#searchInput').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => runSearch(true), 120); });
$('#searchInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); stepHit(e.shiftKey ? -1 : 1); }
  if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
});

/* ---------------- notes list / global search ---------------- */
function noteText(n) { return n.lines.map(l => l.text).join('\n') + '\n' + n.done.flatMap(e => e.lines.map(l => l.text)).join('\n'); }
function renderNoteList() {
  const q = norm($('#globalSearch').value.trim());
  const list = $('#noteList'); const frag = document.createDocumentFragment();
  for (const n of S.notes) {
    let count = null;
    if (q) { const s = norm(n.title + '\n' + noteText(n)); let c = 0, p = s.indexOf(q); while (p !== -1) { c++; p = s.indexOf(q, p + q.length); } if (!c) continue; count = c; }
    const it = el('div', 'note-item' + (n.id === note.id ? ' active' : '')); it.dataset.id = n.id;
    it.append(el('span', 'nt', n.title || tx('untitled')));
    const open = n.lines.filter(l => l.level === 1 && l.text.trim() && !l.doneAt).length;
    it.append(el('span', 'nc', q ? tx('nResults', { n: count }) : String(open)));
    it.title = q ? '' : tx('nOpen', { n: open });
    frag.append(it);
  }
  list.replaceChildren(frag);
}
$('#noteList').addEventListener('click', e => {
  const it = e.target.closest('.note-item'); if (!it) return;
  const q = $('#globalSearch').value.trim();
  openNote(it.dataset.id);
  if (q) { $('#searchInput').value = q; openSearch(); }
  if (matchMedia('(max-width: 720px)').matches) $('#app').classList.add('side-closed');
});
$('#globalSearch').addEventListener('input', renderNoteList);
$('#newNote').onclick = () => { const n = newNote(tx('newNoteTitle')); S.notes.unshift(n); openNote(n.id); scheduleSave(); $('#noteTitle').focus(); $('#noteTitle').select(); };
$('#toggleSide').onclick = () => { $('#app').classList.toggle('side-closed'); S.sideClosed = $('#app').classList.contains('side-closed'); scheduleSave(); };

function openNote(id) {
  if (saveTimer) saveNow();
  note = S.notes.find(n => n.id === id) || S.notes[0];
  S.active = note.id; hist = []; fut = [];
  $('#noteTitle').value = note.title;
  render(); renderNoteList();
  if (searchOpen) runSearch(true);
}
$('#noteTitle').addEventListener('input', () => { note.title = $('#noteTitle').value; scheduleSave(); });
$('#noteTitle').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); const f = L()[0]; f && focusLine(f.id); } });
$('#addSection').onclick = addSection;

/* ---------------- text import / export ---------------- */
function parseText(txt, baseLevel = 1) {
  const out = []; const rawLines = txt.replace(/\r/g, '').split('\n');
  const indents = [];
  for (const raw of rawLines) {
    if (!raw.trim()) continue;
    const ws = raw.match(/^[\t ]*/)[0].replace(/\t/g, '    ').length;
    let s = raw.trim();
    const bullet = /^([-*•–—·]|\[[ xX✓]?\]|☐|☑|✅|✔|\d+[.)])\s*/.test(s);
    s = s.replace(/^([-*•–—·]|\[[ xX✓]?\]|☐|☑|✅|✔)\s*/, '');
    if (!s) continue;
    // indentation depth relative to distinct indent widths seen so far
    while (indents.length && indents[indents.length - 1] > ws) indents.pop();
    if (!indents.length || indents[indents.length - 1] < ws) indents.push(ws);
    const depth = indents.length - 1;
    let level;
    if (!bullet && depth === 0 && /[:：]\s*$/.test(s)) level = 0;
    else level = baseLevel + depth;
    const l = newLine(s, level); extractEst(l); out.push(l);
  }
  // sections inside a pasted block start a new top level; items after a section get at least level 1
  let sawSection = false;
  for (const l of out) { if (l.level === 0) sawSection = true; else if (sawSection && l.level < 1) l.level = 1; }
  return out;
}
function noteToText(n) {
  const lines = n.lines.filter(l => l.text.trim()).map(l => l.level === 0 ? (l.text) : '  '.repeat(l.level - 1) + (l.doneAt ? '✓ ' : '- ') + l.text.replace(/\n/g, '\n' + '  '.repeat(l.level)) + (l.est ? ` ~${l.est}` : ''));
  const days = {}; for (const e of n.done) (days[e.date] ||= []).push(e);
  for (const d of Object.keys(days).sort()) {
    lines.push('', fmtLong(d) + ':');
    for (const e of days[d]) e.lines.forEach((l, k) => lines.push('  '.repeat(l.level) + (k === 0 ? '✓ ' : '- ') + l.text));
  }
  return lines.join('\n');
}

/* ---------------- modal + menu ---------------- */
function modal(title, bodyNode, okText = tx('ok'), showCancel = true) {
  return new Promise(res => {
    $('#modalTitle').textContent = title; $('#modalBody').replaceChildren(bodyNode);
    $('#modalOk').textContent = okText; $('#modalCancel').hidden = !showCancel; $('#modal').hidden = false;
    const close = v => { $('#modal').hidden = true; $('#modalOk').onclick = $('#modalCancel').onclick = null; res(v); };
    $('#modalOk').onclick = () => close(true); $('#modalCancel').onclick = () => close(false);
    const ta = bodyNode.querySelector && bodyNode.querySelector('textarea'); (ta || $('#modalOk')).focus();
  });
}
$('#menuBtn').onclick = e => { e.stopPropagation(); $('#menu').hidden = !$('#menu').hidden; };
document.addEventListener('click', e => { if (!e.target.closest('.menu-wrap')) $('#menu').hidden = true; });
$('#menu').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return; $('#menu').hidden = true;
  const act = b.dataset.act;
  if (act === 'import-text') {
    const wrap = el('div');
    wrap.append(el('p', null, tx('importHelp')));
    const ta = el('textarea'); ta.placeholder = tx('importExample'); wrap.append(ta);
    const where = el('label'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = true; where.append(cb, document.createTextNode(tx('inNewNote')));
    wrap.append(where);
    if (await modal(tx('importText'), wrap, tx('importBtn'))) {
      const parsed = parseText(ta.value, 1); if (!parsed.length) return;
      if (cb.checked) { const n = newNote(tx('importedTitle') + fmtShort(todayISO())); n.lines = parsed; S.notes.unshift(n); openNote(n.id); }
      else { pushHist(); if (L().length === 1 && !L()[0].text) note.lines = []; note.lines.push(...parsed); render(); }
      scheduleSave();
    }
  }
  if (act === 'copy-text') {
    const txt = noteToText(note);
    try { await navigator.clipboard.writeText(txt); toast(tx('copied')); }
    catch { const ta = el('textarea'); ta.value = txt; await modal(tx('copyText'), ta, tx('close'), false); }
  }
  if (act === 'export-json') {
    const json = JSON.stringify(S, null, 1); const name = `taskaya-backup-${todayISO()}.json`;
    if (isElectron) { await window.api.exportFile(name, json); }
    else { const a = el('a'); a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }
  }
  if (act === 'import-json') $('#fileInput').click();
  if (act === 'open-data' && isElectron) window.api.openDataFolder();
  if (act === 'shortcuts') showShortcuts();
  if (act === 'settings') openSettings();
  if (act === 'morning') showMorning();
  if (act === 'update') checkUpdate(true);
  if (act === 'export-txt') {
    const txt = noteToText(note); const name = `${(note.title || 'note').replace(/[\\/:*?"<>|]/g, '_')}-${todayISO()}.txt`;
    if (isElectron) await window.api.exportFile(name, txt);
    else { const a = el('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + txt], { type: 'text/plain;charset=utf-8' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }
  }
  if (act === 'delete-note') {
    if (!(await modal(tx('deleteNote'), el('p', null, tx('deleteNoteQ', { t: note.title })), tx('deleteBtn')))) return;
    S.notes = S.notes.filter(n => n.id !== note.id); if (!S.notes.length) S.notes.push(newNote());
    openNote(S.notes[0].id); scheduleSave();
  }
});
$('#fileInput').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const data = JSON.parse(await f.text()); if (!data.notes) throw new Error('bad file');
    if (!(await modal(tx('restoreBackup'), el('p', null, tx('restoreQ', { n: data.notes.length })), tx('restoreBtn')))) return;
    const have = new Set(S.notes.map(n => n.id));
    for (const n of data.notes) { if (have.has(n.id)) n.id = uid(); S.notes.push(n); }
    renderNoteList(); scheduleSave(); toast(tx('restored'));
  } catch { toast(tx('badBackup')); }
});
function showShortcuts() {
  const rows = tx('sc');
  const tb = el('table'); for (const [k, v] of rows) { const tr = el('tr'); const a = el('td'); a.append(el('kbd', null, k)); tr.append(a, el('td', null, v)); tb.append(tr); }
  modal(tx('shortcuts'), tb, tx('ok'), false);
}
let toastT;
function toast(msg, actLabel, actFn) {
  let t = $('#toast'); if (!t) { t = el('div'); t.id = 'toast'; document.body.append(t); }
  t.replaceChildren(el('span', null, msg));
  if (actLabel) { const b = el('button', 'toast-act', actLabel); b.onclick = () => { t.hidden = true; actFn(); }; t.append(b); }
  t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, actLabel ? 6000 : 1800);
}

/* ---------------- reminders ---------------- */
const REPEATS = [['', tx('once')], ['daily', tx('rDaily')], ['workdays', tx('rWork')], ['weekly', tx('rWeekly')], ['monthly', tx('rMonthly')]];
const REPEAT_SHORT = { daily: 'sDaily', workdays: 'sWork', weekly: 'sWeekly', monthly: 'sMonthly' };
const localDT = d => `${isoOf(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
function nextOcc(remind, repeat) {
  const d = new Date(remind); const now = Date.now();
  let guard = 0;
  do {
    if (repeat === 'weekly') d.setDate(d.getDate() + 7);
    else if (repeat === 'monthly') d.setMonth(d.getMonth() + 1);
    else { d.setDate(d.getDate() + 1); if (repeat === 'workdays') while (d.getDay() === 5 || d.getDay() === 6) d.setDate(d.getDate() + 1); }
  } while (d.getTime() <= now && ++guard < 2000);
  return localDT(d);
}
function askPermission() { try { if (window.Notification && Notification.permission === 'default') Notification.requestPermission(); } catch { /* ignore */ } }

async function openRemPicker(id) {
  const l = lineById(id); if (!l) return; commitText(id); askPermission();
  const box = el('div', 'rem-edit');
  const dt = el('input'); dt.type = 'datetime-local';
  if (l.remind) dt.value = l.remind;
  else { const d = new Date(Date.now() + 3600e3); d.setMinutes(0, 0, 0); dt.value = localDT(d); }
  const quick = el('div', 'quick');
  const q = (label, fn) => { const b = el('button', 'btn', label); b.type = 'button'; b.onclick = () => { dt.value = localDT(fn()); }; quick.append(b); };
  q(tx('inHour'), () => new Date(Date.now() + 3600e3));
  q(tx('today5'), () => { const d = new Date(); d.setHours(17, 0, 0, 0); return d; });
  q(tx('tomorrow9'), () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d; });
  const rep = el('select'); for (const [v, t] of REPEATS) { const o = el('option', null, t); o.value = v; rep.append(o); } rep.value = l.repeat || '';
  const lab = (t, c) => { const w = el('label', 'rem-row'); w.append(el('span', null, t), c); return w; };
  box.append(el('div', 'rem-task', l.text || tx('emptyLine')), quick, lab(tx('remWhen'), dt), lab(tx('remRepeat'), rep));
  let removed = false;
  if (l.remind) { const rm = el('button', 'btn danger-btn', tx('remRemove')); rm.type = 'button'; rm.onclick = () => { removed = true; $('#modalOk').click(); }; box.append(rm); }
  if (!(await modal(tx('reminder'), box, tx('save')))) return;
  pushHist();
  if (removed || !dt.value) { delete l.remind; delete l.reminded; delete l.repeat; delete l.snoozeUntil; }
  else {
    l.remind = dt.value; delete l.reminded; delete l.snoozeUntil;
    if (rep.value) l.repeat = rep.value; else delete l.repeat;
    if (l.repeat && new Date(l.remind).getTime() < Date.now()) l.remind = nextOcc(l.remind, l.repeat);
  }
  refreshRow(l.id); scheduleSave();
}
doc.addEventListener('contextmenu', e => {
  const rb = e.target.closest('.rem'); if (!rb) return; e.preventDefault();
  const l = lineById(rb.closest('.row').dataset.id); pushHist();
  delete l.remind; delete l.reminded; delete l.repeat; delete l.snoozeUntil; refreshRow(l.id); scheduleSave(); toast(tx('remRemoved'));
});
function beep() {
  try {
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.22, 0.44].forEach((t, k) => {
      const o = ac.createOscillator(), g = ac.createGain(); o.type = 'sine'; o.frequency.value = k === 2 ? 1046 : 880;
      g.gain.setValueAtTime(0.0001, ac.currentTime + t); g.gain.exponentialRampToValueAtTime(0.25, ac.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + t + 0.2); o.connect(g); g.connect(ac.destination); o.start(ac.currentTime + t); o.stop(ac.currentTime + t + 0.22);
    });
    setTimeout(() => ac.close(), 1200);
  } catch { /* no audio */ }
}
function notify(title, body, onClick, tag) {
  try {
    if (window.Notification && Notification.permission === 'granted') {
      const no = new Notification(title, { body, requireInteraction: true, tag, silent: true });
      no.onclick = () => { if (isElectron) window.api.focus(); else window.focus(); onClick && onClick(); no.close(); };
      return true;
    }
  } catch { /* ignore */ }
  return false;
}

/* in-app alert cards with snooze buttons */
const alerts = el('div'); alerts.id = 'alerts'; document.body.append(alerts);
function showAlert(n, l, late) {
  alerts.querySelector(`[data-line="${l.id}"]`)?.remove();
  const c = el('div', 'alert'); c.dataset.line = l.id; c.dataset.note = n.id;
  const head = el('div', 'al-head', (late ? tx('missed') : tx('reminder')) + (n.title ? ' · ' + n.title : ''));
  const x = el('button', 'al-x', '✕'); x.title = tx('close'); head.append(x);
  const body = el('div', 'al-body', l.text || tx('emptyLine'));
  const acts = el('div', 'al-acts');
  const b = (label, act) => { const k = el('button', 'btn', label); k.dataset.act = act; acts.append(k); };
  if (!l.repeat) b(tx('aDone'), 'done');
  b(tx('s10'), 's10'); b(tx('s60'), 's60'); b(tx('sTomorrow'), 'stom');
  c.append(head, body, acts); alerts.append(c);
}
alerts.addEventListener('click', e => {
  const c = e.target.closest('.alert'); if (!c) return;
  const n = S.notes.find(x => x.id === c.dataset.note); const l = n && n.lines.find(x => x.id === c.dataset.line);
  if (e.target.closest('.al-x')) { c.remove(); return; }
  if (e.target.closest('.al-body') && n && l) { if (note.id !== n.id) openNote(n.id); focusLine(l.id); return; }
  const act = e.target.closest('[data-act]')?.dataset.act; if (!act) return;
  c.remove(); if (!l) return;
  if (act === 'done') { if (note.id !== n.id) openNote(n.id); toggleDone(l.id); return; }
  let t;
  if (act === 's10') t = Date.now() + 10 * 60e3;
  else if (act === 's60') t = Date.now() + 60 * 60e3;
  else { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); t = d.getTime(); }
  l.snoozeUntil = t; delete l.reminded;
  toast(tx('snoozed') + fmtRem(localDT(new Date(t))));
  render(); scheduleSave();
});

function fireReminder(n, l, late) {
  if (S.settings.sound) beep();
  showAlert(n, l, late);
  notify((late ? tx('missed') + ' · ' : tx('reminder') + ' · ') + (n.title || tx('appName')), l.text || '', () => { if (note.id !== n.id) openNote(n.id); focusLine(l.id); }, l.id);
  if (isElectron) window.api.flash();
}
function checkReminders(boot) {
  if (!S.settings.reminders) return;
  const now = Date.now(); let fired = false;
  for (const n of S.notes) for (const l of n.lines) {
    if (!l.remind || l.doneAt) continue;
    if (l.snoozeUntil) { if (l.snoozeUntil <= now) { delete l.snoozeUntil; fireReminder(n, l, false); fired = true; } continue; }
    if (l.reminded) continue;
    const t = new Date(l.remind).getTime();
    if (t <= now) {
      fireReminder(n, l, boot && now - t > 120000); fired = true;
      if (l.repeat) l.remind = nextOcc(l.remind, l.repeat); else l.reminded = true;
    }
  }
  if (fired) { render(); scheduleSave(); }
}
setInterval(() => checkReminders(false), 10000);

/* ---------------- old tasks ---------------- */
function ageDays(iso) { return Math.round((parseISO(curDay) - parseISO(iso || curDay)) / 864e5); }
function isStale(l) { const d = S.settings.staleDays; return d > 0 && l.level >= 1 && !l.doneAt && l.text.trim() && ageDays(l.created) >= d; }

/* ---------------- morning summary ---------------- */
function morningData() {
  const out = { open: 0, mins: 0, stale: 0, rems: [], notes: [], yesterday: 0 };
  const y = new Date(); y.setDate(y.getDate() - 1); const yIso = isoOf(y);
  for (const n of S.notes) {
    let open = 0;
    for (const l of n.lines) {
      if (l.level === 0 || l.doneAt || !l.text.trim()) continue;
      if (l.level === 1) open++;
      if (l.est) out.mins += estMin(l.est);
      if (isStale(l)) out.stale++;
      const t = l.snoozeUntil ? localDT(new Date(l.snoozeUntil)) : l.remind;
      if (t && t.slice(0, 10) <= curDay && (!l.reminded || l.snoozeUntil)) out.rems.push({ t, text: l.text, note: n.title });
    }
    out.open += open; if (open) out.notes.push([n.title, open]);
    out.yesterday += n.done.filter(e => e.date === yIso).length;
  }
  out.rems.sort((a, b) => a.t.localeCompare(b.t));
  return out;
}
function showMorning() {
  const d = morningData(); const h = new Date().getHours();
  const box = el('div', 'morning');
  const greet = h < 12 ? tx('gMorning') : h < 18 ? tx('gDay') : tx('gEvening');
  box.append(el('div', 'm-greet', greet + ' — ' + fmtLong(curDay)));
  const stats = el('div', 'm-stats');
  const st = (emo, num, lab) => { const c = el('div', 'm-stat'); c.append(el('div', 'm-num', emo + ' ' + num), el('div', 'm-lab', lab)); stats.append(c); };
  st('📋', d.open, tx('openTasks')); st('⏳', fmtMin(d.mins) || '0', tx('estTime')); st('✅', d.yesterday, tx('doneYesterdayN'));
  if (S.settings.staleDays) st('🕰️', d.stale, tx('staleN', { n: S.settings.staleDays }));
  box.append(stats);
  if (d.notes.length > 1) { const u = el('div', 'm-list'); for (const [t, c] of d.notes) u.append(el('div', null, `📒 ${t}: ${c}`)); box.append(u); }
  if (d.rems.length) {
    box.append(el('div', 'm-sub', tx('todayRems')));
    const u = el('div', 'm-list'); for (const r of d.rems) u.append(el('div', null, `${fmtRem(r.t)} — ${r.text}`)); box.append(u);
  }
  modal(tx('morningTitle'), box, tx('letsGo'), false);
}
function maybeMorning() {
  if (!S.settings.morning || S.lastMorning === curDay || new Date().getHours() < 5) return;
  S.lastMorning = curDay; scheduleSave();
  const d = morningData();
  if (!document.hasFocus()) notify(tx('morningNotif'), `عندك ${d.open} مهمة مفتوحة${d.mins ? ' (' + fmtMin(d.mins) + ')' : ''}`, showMorning, 'morning');
  if ($('#modal').hidden) showMorning();
}
setInterval(maybeMorning, 60000);

/* ---------------- quick add (global shortcut) ---------------- */
function quickAdd() {
  if (!$('#modal').hidden) return;
  const keep = focusedId(); if (keep) commitText(keep);
  pushHist();
  const nl = newLine('', 1);
  note.lines.splice(0, 0, nl);
  render(); focusLine(nl.id); scheduleSave();
}
if (isElectron && window.api.onQuickAdd) window.api.onQuickAdd(quickAdd);

/* ---------------- settings ---------------- */
function applySettings() {
  const st = S.settings;
  document.documentElement.dataset.theme = st.theme;
  document.documentElement.style.setProperty('--fs', st.fontSize + 'px');
  document.body.dataset.date = st.showDate;
  if (isElectron) window.api.setPrefs({ closeToTray: st.closeToTray && st.reminders, openAtLogin: st.openAtLogin, quickKey: st.quickKey, lang: st.lang });
}
function openSettings() {
  const st = S.settings; const f = el('div', 'settings');
  const row = (label, ctrl, hint) => { const r = el('label', 'set-row'); const t = el('div'); t.append(el('div', 'set-l', label)); if (hint) t.append(el('div', 'set-h', hint)); r.append(t, ctrl); f.append(r); };
  const sel = (key, opts) => { const x = el('select'); for (const [v, t] of opts) { const o = el('option', null, t); o.value = v; x.append(o); } x.value = String(st[key]); x.dataset.key = key; return x; };
  const chk = key => { const x = el('input'); x.type = 'checkbox'; x.checked = !!st[key]; x.dataset.key = key; return x; };
  f.append(el('h4', null, tx('stTasks')));
  row(tx('stDoneMode'), sel('doneMode', [['stay', tx('stStay')], ['move', tx('stMove')]]));
  row(tx('stDate'), sel('showDate', [['hover', tx('stHover')], ['always', tx('stAlways')], ['never', tx('stNever')]]));
  row(tx('stStale'), sel('staleDays', [['0', tx('no')], ['3', tx('after3')], ['7', tx('after7')], ['14', tx('after14')], ['30', tx('after30')]]), tx('stStaleHint'));
  row(tx('stLogDays'), sel('logOpenDays', [['1', tx('last1')], ['3', tx('last3')], ['7', tx('last7')], ['30', tx('last30')], ['9999', tx('all')]]));
  f.append(el('h4', null, tx('stRem')));
  row(tx('stRemOn'), chk('reminders'), tx('stRemHint'));
  row(tx('stSound'), chk('sound'));
  if (isElectron) {
    row(tx('stTray'), chk('closeToTray'), tx('stTrayHint'));
    row(tx('stLogin'), chk('openAtLogin'));
  }
  const test = el('button', 'btn', tx('stTest')); test.type = 'button';
  test.onclick = async () => { try { if (window.Notification && Notification.permission === 'default') await Notification.requestPermission(); } catch { /* ignore */ } fireReminder(note, { id: 'test', text: tx('testNotif') }, false); };
  row('', test);
  f.append(el('h4', null, tx('stMorning')));
  row(tx('stMorningOn'), chk('morning'), tx('stMorningHint'));
  if (isElectron) {
    f.append(el('h4', null, tx('stQuick')));
    row(tx('stQuickNew'), sel('quickKey', [['CommandOrControl+Alt+N', 'Ctrl+Alt+N'], ['CommandOrControl+Shift+Space', 'Ctrl+Shift+Space'], ['CommandOrControl+Alt+T', 'Ctrl+Alt+T'], ['Alt+Shift+N', 'Alt+Shift+N'], ['', tx('off')]]), tx('stQuickHint'));
  }
  f.append(el('h4', null, tx('stLook')));
  row(tx('stTheme'), sel('theme', [['system', tx('thSystem')], ['light', tx('thLight')], ['dark', tx('thDark')]]));
  row(tx('stLang'), sel('lang', [['ar', 'العربية'], ['en', 'English']]));
  row(tx('stFont'), sel('fontSize', [['13', tx('fsS')], ['15', tx('fsM')], ['17', tx('fsL')], ['19', tx('fsXL')]]));
  f.addEventListener('change', e => {
    const k = e.target.dataset.key; if (!k) return;
    let v = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    if (typeof DEFAULTS[k] === 'number') v = +v;
    st[k] = v; applySettings();
    if (k === 'lang') { saveNow().then(() => location.reload()); return; }
    if (k === 'doneMode' && v === 'move') { let m = false; for (const n of S.notes) if (archiveFinished(n)) m = true; if (m) { hist = []; fut = []; } }
    if (k === 'reminders' && v) askPermission();
    render(); scheduleSave();
  });
  modal(tx('settingsTitle'), f, tx('ok'), false);
}
$('#openSettings').onclick = openSettings;
if (isElectron && window.api.onQuickKeyFailed) window.api.onQuickKeyFailed(k => toast(`⚠️ الاختصار ${k.replace('CommandOrControl', 'Ctrl')} مستخدم في برنامج تاني — غيّره من الإعدادات`));

/* ---------------- multi-line selection ---------------- */
let selected = new Set(), selAnchor = null;
function selectRange(a, b) {
  const rows = visibleRows().map(r => r.dataset.id);
  let i = rows.indexOf(a), j = rows.indexOf(b); if (i < 0 || j < 0) return;
  if (i > j) [i, j] = [j, i];
  selected = new Set(rows.slice(i, j + 1)); selFocus = b;
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  getSelection().removeAllRanges();
  paintSel();
}
let selFocus = null;
function paintSel() {
  doc.querySelectorAll('.row.sel').forEach(r => r.classList.remove('sel'));
  for (const id of selected) doc.querySelector(`.row[data-id="${id}"]`)?.classList.add('sel');
  const n = selected.size;
  $('#selBar').hidden = !n; if (n) $('#selCount').textContent = tx('selectedN', { n });
}
function clearSel() { selected = new Set(); selAnchor = null; selFocus = null; paintSel(); }
function selOrdered() { return L().filter(l => selected.has(l.id)); }
function selShift(d) {
  pushHist(); const A = L();
  for (const l of selOrdered()) {
    const i = A.indexOf(l);
    if (d > 0) { if (i === 0 || l.level + 1 > A[i - 1].level + 1) continue; if (A[i - 1].collapsed) A[i - 1].collapsed = false; }
    if (d < 0 && l.level === 0) continue;
    const e = blockEnd(i);
    l.level += d;
    for (let k = i + 1; k < e; k++) if (!selected.has(A[k].id)) A[k].level = Math.max(0, A[k].level + d);
  }
  render(); paintSel(); scheduleSave();
}
function selDelete() {
  pushHist(); const A = L(); const kill = new Set();
  for (const l of selOrdered()) { const i = A.indexOf(l); const e = blockEnd(i); for (let k = i; k < e; k++) kill.add(A[k].id); }
  const n = kill.size;
  note.lines = A.filter(l => !kill.has(l.id)); if (!note.lines.length) note.lines.push(newLine());
  clearSel(); render(); scheduleSave();
  toast(tx('deletedN', { n }), tx('undoOne'), undo);
}
function selDone() {
  pushHist(); const list = selOrdered().filter(l => l.level > 0);
  const make = list.some(l => !l.doneAt);
  for (const l of list) setDone(L().indexOf(l), make);
  for (const l of list) syncParents(L().indexOf(l));
  if (S.settings.doneMode === 'move' && make) { let m = true; while (m) { m = false; for (let i = 0; i < L().length; i++) if (L()[i].level > 0 && L()[i].doneAt && L()[i].doneAt === curDay && list.includes(L()[i])) { archiveAt(note, i); m = true; break; } } }
  clearSel(); render(); scheduleSave();
}
window.addEventListener('keydown', e => {
  if (!selected.size || !$('#modal').hidden) return;
  const k = e.key; const mod = e.ctrlKey || e.metaKey;
  if (k === 'Escape') { e.preventDefault(); clearSel(); return; }
  if (k === 'Tab') { e.preventDefault(); selShift(e.shiftKey ? -1 : 1); return; }
  if (k === 'Delete' || k === 'Backspace' || (mod && e.shiftKey && e.code === 'KeyK')) { e.preventDefault(); selDelete(); return; }
  if (k === 'Enter' && mod) { e.preventDefault(); selDone(); return; }
  if (e.shiftKey && (k === 'ArrowUp' || k === 'ArrowDown')) {
    e.preventDefault(); const nb = neighborRow(selFocus, k === 'ArrowUp' ? -1 : 1); if (nb) selectRange(selAnchor, nb); return;
  }
  if (k === 'ArrowUp' || k === 'ArrowDown' || k === 'Enter') { e.preventDefault(); const f = selFocus; clearSel(); focusLine(f); return; }
  if (mod && (e.code === 'KeyZ' || e.code === 'KeyY')) { clearSel(); return; }
  if (!mod && k.length === 1) { e.preventDefault(); }
}, true);
document.addEventListener('mousedown', e => { if (selected.size && !e.target.closest('.row') && !e.target.closest('#selBar')) clearSel(); });
$('#selBar').addEventListener('click', e => {
  const a = e.target.closest('[data-sel]')?.dataset.sel; if (!a) return;
  if (a === 'in') selShift(1); if (a === 'out') selShift(-1); if (a === 'done') selDone(); if (a === 'doneon') { const ids = selOrdered().map(l => l.id); clearSel(); pickDoneDay(ids); } if (a === 'del') selDelete(); if (a === 'x') clearSel();
});

function insertNewlineAtCaret(t) {
  const off = caretOffset(t); const txt = t.textContent;
  const id = t.closest('.row').dataset.id; pushHistText(id);
  // a lone trailing "\n" is invisible in pre-wrap, so keep a zero-width placeholder after it
  const nt = txt.slice(0, off) + '\n' + txt.slice(off);
  t.textContent = nt.endsWith('\n') ? nt + '\u200b' : nt;
  lineById(id).text = t.textContent.replace(/\u200b/g, '');
  setCaret(t, off + 1); scheduleSave();
}

/* ---------------- update check ---------------- */
function verNum(v) { return String(v || '').replace(/^v/, '').split('.').map(n => parseInt(n, 10) || 0); }
function newer(a, b) { const x = verNum(a), y = verNum(b); for (let i = 0; i < 3; i++) { if ((x[i] || 0) > (y[i] || 0)) return true; if ((x[i] || 0) < (y[i] || 0)) return false; } return false; }
async function checkUpdate(manual) {
  if (!isElectron) { if (manual) toast(tx('updWinOnly')); return; }
  try {
    const cur = await window.api.version();
    const r = await fetch('https://api.github.com/repos/YahiaMohamad/taskaya/releases/latest', { headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error(r.status);
    const rel = await r.json();
    if (newer(rel.tag_name, cur)) {
      const setup = (rel.assets || []).find(a => /Setup/i.test(a.name));
      $('#updText').textContent = tx('newVersion', { v: rel.tag_name, c: cur });
      $('#updGo').onclick = () => window.api.openUrl(setup ? setup.browser_download_url : rel.html_url);
      $('#updNotes').onclick = () => window.api.openUrl(rel.html_url);
      $('#updBar').hidden = false;
    } else if (manual) toast(tx('upToDate', { c: cur }));
  } catch { if (manual) toast(tx('noGithub')); }
}
$('#updClose').onclick = () => { $('#updBar').hidden = true; };

/* ---------------- global keys ---------------- */
window.addEventListener('keydown', e => {
  const mod = e.ctrlKey || e.metaKey; const k = e.key.toLowerCase();
  if (!$('#modal').hidden) { if (e.key === 'Escape') $('#modalCancel').click(); return; }
  if (mod && k === 'f') { e.preventDefault(); openSearch(); return; }
  if (e.key === 'F3') { e.preventDefault(); if (!searchOpen) openSearch(); else stepHit(e.shiftKey ? -1 : 1); return; }
  if (e.key === 'Escape' && searchOpen) { closeSearch(); return; }
  const inDoc = e.target.closest && (e.target.closest('#doc') || e.target === document.body);
  if (mod && k === 'z' && !e.shiftKey && inDoc) { e.preventDefault(); const id = focusedId(); if (id) commitText(id); undo(); return; }
  if (mod && (k === 'y' || (k === 'z' && e.shiftKey)) && inDoc) { e.preventDefault(); redo(); return; }
  if (mod && k === 's') { e.preventDefault(); saveNow(); return; }
}, true);

/* ---------------- day rollover ---------------- */
function updateToday() { $('#dayHead').textContent = fmtLong(curDay); }
setInterval(() => {
  const t = todayISO(); if (t === curDay) return;
  curDay = t; updateToday();
  const keep = focusedId(); const off = keep ? caretOffset(textEl(keep)) : 0; if (keep) commitText(keep);
  if (rollDay()) { saveNow(); }
  render(); if (keep && lineById(keep)) focusLine(keep, off);
  maybeMorning();
}, 30000);

/* ---------------- boot ---------------- */
(async function boot() {
  let raw = null; try { raw = await store.load(); } catch (e) { console.error(e); }
  try { S = raw ? JSON.parse(raw) : null; } catch { S = null; }
  if (!S || !Array.isArray(S.notes) || !S.notes.length) S = { version: 1, notes: [newNote(tx('defaultNote'))], active: null };
  for (const n of S.notes) { n.lines ||= [newLine()]; n.done ||= []; if (!n.lines.length) n.lines.push(newLine()); }
  S.settings = { ...DEFAULTS, ...(S.settings || {}) };
  LANG = S.settings.lang === 'en' ? 'en' : 'ar'; LOC = LANG === 'en' ? 'en-GB' : 'ar-EG-u-nu-latn';
  applyStaticI18n(); $('#saveState').textContent = tx('saved');
  applySettings();
  if (S.sideClosed || matchMedia('(max-width: 720px)').matches) $('#app').classList.add('side-closed');
  updateToday();
  const rolled = rollDay();
  openNote(S.active);
  if (rolled) saveNow();
  checkReminders(true);
  setTimeout(maybeMorning, 600);
  setTimeout(() => checkUpdate(false), 4000);
  if (!raw) { S.lastMorning = curDay; saveNow(); }
  const first = L().find(l => !l.text) || L()[L().length - 1]; if (first) focusLine(first.id);
})();
