import { parseReport } from './parser.js';
import * as L from './logic.js';
import { makeInvoicePdf } from './pdf.js';
import * as V from './store.js';

const PDFJS = './vendor/pdfjs/';
const KEY = 'memento-facturi-v1';        // vechi, text clar — migrat și șters
const EKEY = 'memento-plati-enc-v1';      // date criptate
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const IC = {
  copy: '<svg class="i" viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  skip: '<svg class="i" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  check: '<svg class="i" viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>',
  undo: '<svg class="i" viewBox="0 0 24 24"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-15-6.7L3 13"/></svg>',
  eye: '<svg class="i" viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  user: '<svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
  file: '<svg class="i" viewBox="0 0 24 24"><path d="M14 3H6v18h12V7z"/><path d="M14 3v4h4"/></svg>',
  cal: '<svg class="i" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4"/></svg>',
  sun: '<svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  moon: '<svg class="i" viewBox="0 0 24 24"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
  wa: '<svg class="i" viewBox="0 0 24 24"><path d="M3 21l1.6-4.8A8.5 8.5 0 1 1 8 19.6z"/></svg>'
};

// ---------- stare (criptată) ----------
const blank = () => ({ report: null, contacts: {}, paid: {}, log: {}, settings: { ...L.DEFAULT_SETTINGS }, theme: null, view: 'today', forceRule: null, netMode: {} });
const normalize = s => ({ ...blank(), ...s, settings: { ...L.DEFAULT_SETTINGS, ...(s?.settings || {}) } });
let S = blank();
let SESSION = null; // { key, salt } — doar în memorie
let saveTimer = null;
function save() {
  if (!SESSION) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 250);
}
async function flush() {
  if (!SESSION) return;
  clearTimeout(saveTimer);
  try { localStorage.setItem(EKEY, JSON.stringify(await V.seal(S, SESSION.key, SESSION.salt))); }
  catch (e) { toast('Nu am putut salva local: ' + e.message); }
}
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});

const today = () => new Date();
const todayIso = () => L.iso(today());
let busy = null; // 'pdf' în curs
let installEvt = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; render(); });
addEventListener('appinstalled', () => { installEvt = null; render(); toast('Aplicația a fost instalată'); });

function theme() {
  const t = S.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name=theme-color]').content = t === 'dark' ? '#0e0f11' : '#ecebe7';
}

function contactFor(point) {
  if (S.contacts[point]) return S.contacts[point];
  const n = L.normName(point);
  const k = Object.keys(S.contacts).find(k => L.normName(k) === n);
  return k ? S.contacts[k] : null;
}

function currentQueue() {
  if (!S.report) return { rule: null, queue: [] };
  const d = today();
  const forced = S.forceRule?.date === todayIso() ? S.forceRule.rule : null;
  const rule = forced || L.dayRule(d, S.settings);
  const queue = L.mergeNetworks(L.buildQueue(S.report, d, S.settings, S.paid, rule), networks(), S.netMode || {});
  // câte puncte ale rețelei nu au deloc facturi cu termen depășit
  queue.forEach(q => { if (q.isNet) q.cleanPoints = networks().get(q.netKey).points.filter(pt => { const c = S.report.clients.find(x => x.name === pt); return c && !q.points.includes(pt) && !c.noDetail && !c.invoices.some(i => !S.paid[i.id] && L.ageDays(i.date, d) > S.settings.term); }).length; });
  return { rule, forced: !!forced, queue };
}
let netCache = null;
function networks() { if (!netCache || netCache.r !== S.report) netCache = { r: S.report, m: L.buildNetworks(S.report) }; return netCache.m; }
const qLabel = q => q.label || q.point;
const logKey = p => todayIso() + '|' + p;

// ---------- randare ----------
function setView(v) {
  S.view = v; save();
  document.querySelectorAll('[data-view]').forEach(b => b.toggleAttribute('aria-current', false));
  document.querySelectorAll(`[data-view="${v}"]`).forEach(b => b.setAttribute('aria-current', 'page'));
  render();
}

function render() {
  theme();
  const m = $('#main');
  const views = { today: vToday, clients: vClients, debt: vDebt, import: vImport, settings: vSettings };
  const openK = [...m.querySelectorAll('details[open][data-k]')].map(x => x.dataset.k);
  m.innerHTML = (views[S.view] || vToday)();
  openK.forEach(k => { const el = m.querySelector(`details[data-k="${CSS.escape(k)}"]`); if (el) el.open = true; });
  const { queue } = currentQueue();
  const pending = queue.filter(q => !S.log[logKey(q.point)]).length;
  const b = $('#bcount'); b.textContent = pending; b.classList.toggle('hide', !pending);
}

function top(title, sub) {
  const dark = document.documentElement.dataset.theme === 'dark';
  return `<header class="top"><div style="flex:1"><div class="lab">Memento Plăți · ${L.fmtDate(todayIso())}</div><h1>${title}</h1>${sub ? `<div class="sub" style="margin-top:8px">${sub}</div>` : ''}</div>
  ${installEvt ? '<button class="btn sm pri" data-act="install">Instalează</button>' : ''}<button class="icon-btn" data-act="theme" aria-label="${dark ? 'Temă luminoasă' : 'Temă întunecată'}">${dark ? IC.sun : IC.moon}</button></header>`;
}

function emptyState(icon, h, p, btn) {
  return `<div class="card empty">${icon}<h2>${h}</h2><p>${p}</p>${btn || ''}</div>`;
}

function skeleton() {
  return `<div class="kpis">${'<div class="card kpi"><div class="sk" style="height:12px;width:60%"></div><div class="sk" style="height:26px;width:70%;margin-top:8px"></div></div>'.repeat(4)}</div>
  <div class="list">${'<div class="card msg"><div class="sk" style="height:16px;width:75%"></div><div class="sk" style="height:12px;width:45%;margin-top:8px"></div><div class="sk" style="height:34px;width:100%;margin-top:14px"></div></div>'.repeat(3)}</div>`;
}

const DOW = ['duminică', 'luni', 'marți', 'miercuri', 'joi', 'vineri', 'sâmbătă'];
const SCOL = i => `var(--s${(i % 3) + 1})`;

function staleNotice() {
  if (!S.report) return '';
  const age = L.ageDays(S.report.reportDate, today());
  return age > 7 ? `<div class="notice">Raportul este din <b>${L.fmtDate(S.report.reportDate)}</b> (${age} zile). Plățile făcute după această dată nu sunt incluse. <button class="btn sm" data-act="pick-pdf">Încarcă raport nou</button></div>` : '';
}

function vToday() {
  const d = today();
  const label = `${DOW[d.getDay()]}, ${L.fmtDate(todayIso())}`;
  if (busy === 'pdf') return top('Azi', DOW[d.getDay()]) + skeleton();
  if (!S.report) return top('Azi', DOW[d.getDay()]) + emptyState(IC.file, 'Niciun raport încărcat', 'Încarcă PDF-ul „Взаиморасчеты по агентам” din 1C. Datele rămân doar pe acest telefon.', '<button class="btn pri" data-act="pick-pdf">Încarcă PDF</button>');

  const { rule, forced, queue } = currentQueue();
  const s = S.settings;
  // KPI-uri
  const all = S.report.clients.map(c => L.classify(c, d, s, S.paid));
  const sum = a => a.reduce((t, i) => t + i.amount, 0);
  const due = all.flatMap(x => x.due), old = all.flatMap(x => x.old);
  const esc45 = due.filter(i => i.age >= s.escal);
  const pending = queue.filter(q => !S.log[logKey(q.point)]);
  const done = queue.length - pending.length;
  const noContact = pending.filter(q => !contactFor(q.point)?.phone).length;

  let h = top('Azi', DOW[d.getDay()]) + staleNotice();
  h += `<div class="kpis">
    <div class="card kpi main"><div class="l">Mesaje de trimis azi</div><div class="v num">${pending.length}</div><div class="h">${done} procesate din ${queue.length}</div></div>
    <div class="card kpi"><div class="l">Termen depășit (&gt; ${s.term} z)</div><div class="v num">${L.money(sum(due))}</div><div class="h">${s.currency} · ${due.length} facturi</div></div>
    <div class="card kpi"><div class="l">Din care ≥ ${s.escal} zile</div><div class="v num">${L.money(sum(esc45))}</div><div class="h">${s.currency} · ${esc45.length} facturi</div></div>
    <div class="card kpi"><div class="l">Restanțe vechi ≥ ${s.old} zile</div><div class="v num">${L.money(sum(old))}</div><div class="h">excluse din memento · ${old.length}</div></div>
  </div>`;

  if (!rule) {
    const nx = L.nextSendDay(d, s);
    const nq = L.buildQueue(S.report, nx, s, S.paid, L.dayRule(nx, s));
    h += emptyState(IC.cal, 'Azi nu este zi de trimitere', `Următoarea trimitere: <b>${DOW[nx.getDay()]}, ${L.fmtDate(L.iso(nx))}</b> — ${nq.length} mesaje estimate.`,
      `<div class="row" style="justify-content:center"><button class="btn" data-act="force" data-rule="mon">Generează azi (regula de luni)</button><button class="btn ghost" data-act="force" data-rule="wed">Doar ≥ ${s.escal} zile</button></div>`);
  } else {
    h += `<div class="section-h"><h2>${rule === 'mon' ? `Regula de luni: termen depășit (din ziua ${s.term + 1})` : `Regula de miercuri: facturi ≥ ${s.escal} zile de la emitere`}${forced ? ' · generat manual' : ''}</h2>
      ${forced ? '<button class="btn sm ghost" data-act="unforce">Anulează</button>' : ''}</div>`;
    if (noContact) h += `<div class="notice">${noContact} puncte nu au număr de telefon. <button class="btn sm" data-act="go" data-v="clients">Completează contactele</button></div>`;
    if (!queue.length) h += emptyState(IC.check, 'Nimic de trimis', 'Nicio factură nu atinge pragul de azi.');
    else if (!pending.length) h += `<div class="notice ok">Toate mesajele de azi au fost procesate.</div>`;
    if (queue.length) h += `<div class="search"><input type="text" id="qq" placeholder="Caută client în coada de azi…" value="${esc(tfilter)}" aria-label="Caută client în coada de azi"></div>`;
    const shown = tfilter ? queue.filter(q => L.normName(qLabel(q) + ' ' + (q.points || []).join(' ')).includes(L.normName(tfilter))) : queue;
    if (queue.length && !shown.length) h += emptyState(IC.user, 'Niciun client găsit', 'Schimbă textul căutat.');
    h += '<div class="list">' + shown.map(msgCard).join('') + '</div>';
  }
  h += agingCard();
  return h;
}

function msgCard(q) {
  const st = S.log[logKey(q.point)];
  const c = contactFor(q.point);
  const sup = [...new Set(q.invoices.map(i => i.supplier))];
  const id = encodeURIComponent(q.point);
  return `<div class="card msg ${st ? (st.status === 'sent' ? 'sent' : 'done') : ''}">
    <div class="t"><div class="name">${esc(qLabel(q))}${q.isNet ? `<div class="sub">Rețea · ${q.points.length} din ${q.netSize} puncte cu restanțe</div>` : ''}</div><div class="amt num">${L.money(q.total)}</div></div>
    <div class="meta"><span>${q.invoices.length} facturi · depășit până la ${q.maxOver} z</span>
      ${c?.phone ? `<span>${esc(c.name || 'contact')} · ${esc(L.normPhone(c.phone))}</span>` : '<span class="status nocontact">fără telefon</span>'}
      ${st ? `<span class="status ${st.status === 'sent' ? 'sent' : 'skip'}">${st.status === 'sent' ? 'trimis' : 'omis'}</span>` : ''}</div>
    <div class="chips">${sup.map(i => `<span class="chip"><span class="dot" style="background:${SCOL(i)}"></span>${esc(S.report.suppliers[i])}</span>`).join('')}</div>
    ${q.netKey && !st ? `<label class="netsw"><input type="checkbox" data-net="${encodeURIComponent(q.netKey)}" ${q.isNet ? 'checked' : ''}> Mesaj comun pe rețea${q.isNet ? '' : ` (${esc(networks().get(q.netKey)?.name || '')})`}</label>` : ''}
    <div class="acts">
      ${st ? `<button class="btn sm" data-act="undo" data-p="${id}">${IC.undo}Anulează marcajul</button>` : `
      <button class="btn sm viber" data-act="viber" data-p="${id}" ${c?.phone ? '' : 'disabled'}>Viber</button>
      <button class="btn sm" data-act="preview" data-p="${id}">${IC.eye}Text</button>
      <button class="btn sm" data-act="pdf-q" data-p="${id}">${IC.file}PDF</button>
      <button class="btn sm" data-act="sent" data-p="${id}">${IC.check}Trimis</button>
      <button class="btn sm ghost" data-act="skip" data-p="${id}">${IC.skip}Omite</button>`}
    </div></div>`;
}

function agingCard() {
  const B = buckets(), inv = debtInvoices(), tot = inv.reduce((t, i) => t + i.amount, 0);
  const v = B.map(b => inv.filter(i => i.age >= b.a && i.age < b.b).reduce((t, i) => t + i.amount, 0));
  return `<div class="section-h"><h2>Vechimea datoriei</h2><span class="sub">${S.settings.currency}</span></div>
    <button class="card dentry" data-act="go" data-v="debt" aria-label="Deschide analiza datoriilor">
      <div class="stack" aria-hidden="true">${v.map((x, k) => x ? `<span style="width:${x / tot * 100}%;background:${B[k].c}"></span>` : '').join('')}</div>
      <div class="dleg">${B.map((b, k) => `<span><span class="dot" style="background:${b.c}"></span>${b.l} <b class="num">${shortMoney(v[k])}</b></span>`).join('')}</div>
      <div class="sub" style="margin-top:8px">Deschide analiza pe furnizori, clienți și facturi →</div>
    </button>`;
}

// ---------- Datorii: dashboard cu desfășurare pe niveluri ----------
let drill = { b: null, s: null, c: null };
function buckets() {
  const s = S.settings;
  return [
    { l: `${s.term + 1}–${s.escal - 1} z`, a: s.term + 1, b: s.escal, c: 'color-mix(in oklab, var(--ink) 35%, transparent)' },
    { l: `${s.escal}–${s.old - 1} z`, a: s.escal, b: s.old, c: 'color-mix(in oklab, var(--ink) 75%, transparent)' },
    { l: `≥ ${s.old} z`, a: s.old, b: 1e9, c: 'var(--ink)' }
  ];
}
function debtInvoices() {
  const d = today();
  return S.report.clients.flatMap(c => c.invoices.filter(i => !S.paid[i.id]).map(i => ({ ...i, client: c.name, age: L.ageDays(i.date, d) }))).filter(i => i.age > S.settings.term);
}
function shortMoney(v) {
  if (v >= 1e6) return (v / 1e6).toFixed(2).replace('.', ',') + ' mil.';
  if (v >= 1e4) return Math.round(v / 1e3) + ' mii';
  return L.money(v);
}
function vDebt() {
  if (!S.report) return top('Datorii') + emptyState(IC.file, 'Niciun raport încărcat', 'Analiza apare după importul PDF-ului.', '<button class="btn pri" data-act="pick-pdf">Încarcă PDF</button>');
  const B = buckets(), cur = S.settings.currency, all = debtInvoices();
  const sum = a => a.reduce((t, i) => t + i.amount, 0);
  const nd = S.report.clients.filter(c => c.noDetail);
  // filtrare pe nivelul curent
  let inv = all;
  if (drill.b != null) inv = inv.filter(i => i.age >= B[drill.b].a && i.age < B[drill.b].b);
  if (drill.s != null) inv = inv.filter(i => i.supplier === drill.s);
  if (drill.c != null) inv = inv.filter(i => i.client === drill.c);
  const crumbs = [['Toate', 'root']];
  if (drill.b != null) crumbs.push([B[drill.b].l, 'b']);
  if (drill.s != null) crumbs.push([S.report.suppliers[drill.s], 's']);
  if (drill.c != null) crumbs.push([drill.c, 'c']);
  let h = top('Datorii', `Doar facturi cu termenul depășit (din ziua ${S.settings.term + 1}) · raport din ${L.fmtDate(S.report.reportDate)}`);
  h += `<div class="kpis">
    <div class="card kpi"><div class="l">Restanțe selecție</div><div class="v num">${shortMoney(sum(inv))}</div><div class="h">${cur} · ${L.money(sum(inv))}</div></div>
    <div class="card kpi"><div class="l">Facturi</div><div class="v num">${inv.length}</div><div class="h">neachitate</div></div>
    <div class="card kpi"><div class="l">Clienți</div><div class="v num">${new Set(inv.map(i => i.client)).size}</div><div class="h">puncte de livrare</div></div>
    <div class="card kpi"><div class="l">Depășire maximă</div><div class="v num">${inv.length ? Math.max(0, ...inv.map(i => i.age - S.settings.term)) : 0}</div><div class="h">zile peste termen</div></div></div>`;
  h += `<nav class="crumbs" aria-label="Nivel">${crumbs.map(([t, k], i) => i < crumbs.length - 1 ? `<button data-act="crumb" data-k="${k}">${esc(t)}</button><span aria-hidden="true">›</span>` : `<b aria-current="page">${esc(t)}</b>`).join('')}</nav>`;
  let rows = [], title = '', act = '';
  if (drill.b == null) {
    title = 'Pe intervale de vechime'; act = 'db';
    rows = B.map((b, k) => { const x = all.filter(i => i.age >= b.a && i.age < b.b); return { k, label: b.l, sub: `${x.length} facturi · ${new Set(x.map(i => i.client)).size} clienți`, v: sum(x), c: b.c }; });
  } else if (drill.s == null) {
    title = 'Pe furnizori'; act = 'ds';
    rows = S.report.suppliers.map((n, k) => { const x = inv.filter(i => i.supplier === k); return { k, label: n, sub: `${x.length} facturi · ${new Set(x.map(i => i.client)).size} clienți`, v: sum(x) }; }).filter(r => r.v);
  } else if (drill.c == null) {
    title = 'Pe clienți'; act = 'dc';
    const m = new Map(); inv.forEach(i => { const r = m.get(i.client) || { k: i.client, label: i.client, n: 0, v: 0 }; r.n++; r.v += i.amount; m.set(i.client, r); });
    rows = [...m.values()].sort((a, b) => b.v - a.v).map(r => ({ ...r, sub: `${r.n} facturi` }));
  }
  if (drill.c == null) {
    const max = Math.max(1, ...rows.map(r => r.v)), tot = rows.reduce((t, r) => t + r.v, 0);
    h += `<div class="card"><h2>${title}</h2>${rows.length ? `<div class="drows">${rows.map((r, n) => `
      <button class="drow reveal" style="animation-delay:${n * 40}ms" data-act="${act}" data-k="${encodeURIComponent(r.k)}" title="${esc(r.label)}: ${L.money(r.v)} ${cur}" aria-label="${esc(r.label)}, ${L.money(r.v)} ${cur}, ${r.sub}. Deschide detalierea">
        <div class="dl"><div class="dn">${esc(r.label)}</div><div class="sub">${r.sub} · ${tot ? Math.round(r.v / tot * 100) : 0}%</div></div>
        <div class="dv num">${L.money(r.v)}</div>
        <div class="dbar" aria-hidden="true"><span style="width:${r.v / max * 100}%;${r.c ? 'background:' + r.c : ''}"></span></div>
        <span class="dgo" aria-hidden="true">›</span>
      </button>`).join('')}</div>` : '<p class="sub">Nicio factură în această selecție.</p>'}</div>`;
  } else {
    const list = inv.sort((a, b) => a.date.localeCompare(b.date));
    h += `<div class="card"><h2>Facturi</h2><table><thead><tr><th>Factura</th><th>Data</th><th class="r">Depășit, z</th><th class="r">Suma</th></tr></thead><tbody>
      ${list.map(i => `<tr><td class="mono" style="color:var(--ink)">${i.id}</td><td>${L.fmtDate(i.date)}</td><td class="r num">${Math.max(0, i.age - S.settings.term)}</td><td class="r num">${L.money(i.amount)}</td></tr>`).join('')}</tbody></table>
      <div class="row" style="margin-top:var(--sp4)"><button class="btn sm" data-act="pdf-d">${IC.file}PDF pentru client</button></div></div>`;
  }
  if (nd.length && drill.b == null) h += `<div class="notice" style="margin-top:var(--sp4)">${nd.length} puncte au doar sold, fără facturi (${L.money(nd.reduce((t, c) => t + c.totals.reduce((a, b) => a + b, 0), 0))} ${cur}). Nu pot fi repartizate pe vechime și nu apar mai sus.</div>`;
  return h;
}

let filter = '', cfilter = 'all', tfilter = '';
function vClients() {
  if (!S.report) return top('Puncte și contacte') + emptyState(IC.file, 'Niciun raport încărcat', 'Lista punctelor apare după importul PDF-ului.', '<button class="btn pri" data-act="pick-pdf">Încarcă PDF</button>');
  const d = today(), s = S.settings;
  const withC = S.report.clients.filter(c => contactFor(c.name)?.phone).length;
  let list = [...S.report.clients].sort((a, b) => a.name.localeCompare(b.name, 'ro', { sensitivity: 'base' }));
  if (cfilter === 'nophone') list = list.filter(c => !contactFor(c.name)?.phone);
  const isOver = i => L.ageDays(i.date, d) > s.term;
  if (cfilter === 'due') list = list.filter(c => c.invoices.some(i => isOver(i) && !S.paid[i.id]));
  if (filter) list = list.filter(c => L.normName(c.name).includes(L.normName(filter)));
  const nOver = S.report.clients.filter(c => c.invoices.some(i => isOver(i) && !S.paid[i.id])).length;
  let h = top('Puncte și contacte', `${S.report.clients.length} puncte · ${nOver} cu restanțe · ${withC} cu telefon`);
  h += `<div class="search"><input type="text" id="q" placeholder="Caută punct…" value="${esc(filter)}" aria-label="Caută punct"></div>
    <div class="row" style="margin-bottom:var(--sp3)"><div class="seg" role="group" aria-label="Filtru">
    ${[['all', 'Toate'], ['due', 'Cu restanțe'], ['nophone', 'Fără telefon']].map(([k, l]) => `<button data-act="cf" data-k="${k}" aria-pressed="${cfilter === k}">${l}</button>`).join('')}</div></div>`;
  // rețele (client cu mai multe puncte, un singur responsabil)
  const unpaidOver = c => c.invoices.filter(i => isOver(i) && !S.paid[i.id]);
  let nets = [...networks().values()].sort((a, b) => a.name.localeCompare(b.name, 'ro', { sensitivity: 'base' }));
  const ptsOf = n => n.points.map(pt => S.report.clients.find(x => x.name === pt)).filter(Boolean);
  if (cfilter === 'due') nets = nets.filter(n => ptsOf(n).some(c => unpaidOver(c).length));
  if (cfilter === 'nophone') nets = nets.filter(n => !S.contacts[n.key]?.phone);
  if (filter) nets = nets.filter(n => L.normName(n.name + ' ' + n.points.join(' ')).includes(L.normName(filter)));
  if (nets.length) {
    h += `<div class="section-h"><h2>Rețele · ${nets.length}</h2><span class="sub">mesaj și PDF comun</span></div><div class="card" style="padding:0 var(--sp4);margin-bottom:var(--sp3)">` + nets.map(n => {
      const pts = ptsOf(n), ct = S.contacts[n.key], id = encodeURIComponent(n.key), on = S.netMode?.[n.key] === true;
      const sumOf = c => (cfilter === 'due' ? unpaidOver(c) : c.invoices.filter(i => !S.paid[i.id])).reduce((t, i) => t + i.amount, 0);
      const tot = pts.reduce((t, c) => t + sumOf(c), 0), nOv = pts.reduce((t, c) => t + unpaidOver(c).length, 0);
      return `<details class="cl" data-k="n:${id}"><summary><div style="flex:1;min-width:0"><div style="font-weight:600;overflow-wrap:anywhere">${esc(n.name)}</div>
        <div class="sub">${ct?.phone ? esc((ct.name || '') + ' ' + L.normPhone(ct.phone)) : '<span class="status nocontact">fără telefon</span>'} · ${n.points.length} puncte · ${nOv ? nOv + ' depășite' : 'fără restanțe'}${on ? '' : ' · mod per punct'}</div></div>
        <div class="num" style="font-weight:600">${L.money(tot)}</div></summary>
        <div class="body">
          <label class="netsw"><input type="checkbox" data-net="${id}" ${on ? 'checked' : ''}> Mesaj comun pe rețea (debifat = mesaje separate pe fiecare punct)</label>
          <div class="sups">${pts.map(c => `<div class="sp-row" style="cursor:default"><div style="flex:1;min-width:0"><div style="overflow-wrap:anywhere">${esc(c.name.slice(n.name.length).replace(/^[\s\/,]+/, '') || c.name)}</div><div class="sub">${unpaidOver(c).length} depășite</div></div><div class="num">${L.money(sumOf(c))}</div></div>`).join('')}</div>
          ${nOv ? `<div class="row" style="margin-top:var(--sp3)"><button class="btn sm" data-act="pdf-n" data-p="${id}">${IC.file}PDF rețea (${nOv} facturi)</button></div>` : ''}
          <div class="grid2" style="margin-top:var(--sp4)"><div class="field"><label>Responsabil rețea</label><input type="text" data-cn="${id}" value="${esc(ct?.name || '')}"></div>
          <div class="field"><label>Telefon Viber (rețea)</label><input type="tel" data-cp="${id}" value="${esc(ct?.phone || '')}" placeholder="069123456"></div></div>
        </div></details>`;
    }).join('') + '</div><div class="section-h"><h2>Puncte de livrare</h2></div>';
  }
  if (!list.length) return h + emptyState(IC.user, 'Niciun rezultat', 'Schimbă filtrul sau textul căutat.');
  h += '<div class="card" style="padding:0 var(--sp4)">' + list.map(c => {
    const k = L.classify(c, d, s, S.paid), ct = contactFor(c.name);
    // „Cu restanțe”: doar facturile cu termenul depășit. „Toate” / „Fără telefon”: toate facturile, inclusiv cele în termen
    const onlyOver = cfilter === 'due';
    const overInv = onlyOver ? c.invoices.filter(isOver) : c.invoices;
    const nOverC = c.invoices.filter(i => isOver(i) && !S.paid[i.id]).length;
    const tot = overInv.filter(i => !S.paid[i.id]).reduce((t, i) => t + i.amount, 0);
    const id = encodeURIComponent(c.name);
    const sups = S.report.suppliers.map((name, si) => {
      const inv = overInv.filter(i => i.supplier === si);
      return { name, si, inv, total: inv.filter(i => !S.paid[i.id]).reduce((t, i) => t + i.amount, 0), sold: c.noDetail ? c.totals[si] : 0, over: inv.filter(i => isOver(i) && !S.paid[i.id]).length };
    }).filter(x => x.inv.length || x.sold);
    const sev = a => a >= s.old ? 'var(--muted)' : a >= s.escal ? 'var(--bad)' : a > s.term ? 'var(--warn)' : 'inherit';
    return `<details class="cl${S.log[logKey(c.name)]?.status === 'sent' ? ' sentday' : ''}" data-k="c:${id}"><summary><div style="flex:1;min-width:0"><div style="font-weight:600;overflow-wrap:anywhere">${esc(c.name)}</div>
      <div class="sub">${ct?.phone ? esc((ct.name || '') + ' ' + L.normPhone(ct.phone)) : '<span class="status nocontact">fără telefon</span>'}${c.noDetail ? ' · sold fără facturi detaliate' : nOverC ? ` · ${nOverC} depășite` : ' · fără restanțe'}${k.old.length ? ` · ${k.old.length} vechi` : ''}</div></div>
      <div class="num" style="font-weight:600">${c.noDetail ? (onlyOver ? '—' : L.money(c.totals.reduce((a, b) => a + b, 0))) : L.money(tot)}</div></summary>
      <div class="body">
        <div class="sups">${sups.map(x => {
          const open = x.inv.filter(i => !S.paid[i.id]).length;
          const head = `<span class="dot" style="background:${SCOL(x.si)}"></span><div style="flex:1;min-width:0"><div style="font-weight:600">${esc(x.name)}</div>
            <div class="sub">${x.inv.length ? (onlyOver ? `${open} facturi depășite` : `${open} facturi · ${x.over} depășite`) + (x.inv.length > open ? ` · ${x.inv.length - open} achitate` : '') : 'sold fără facturi (vechime necunoscută)'}</div></div><div class="num" style="font-weight:600">${L.money(x.inv.length ? x.total : x.sold)}</div>`;
          if (!x.inv.length) return `<div class="sp-row"><span class="plus" aria-hidden="true" style="visibility:hidden">+</span>${head}</div>`;
          return `<details class="sp" data-k="s:${id}:${x.si}"><summary class="sp-row"><span class="plus" aria-hidden="true"></span>${head}</summary>
            <div class="inv">${x.inv.map(i => { const a = L.ageDays(i.date, d), p = !!S.paid[i.id]; return `<div class="inv-row${p ? ' paid' : ''}">
              <div style="flex:1;min-width:0"><div class="mono">${i.id}</div><div class="sub">${L.fmtDate(i.date)} · <span style="color:${sev(a)};font-weight:600;white-space:nowrap">${a > s.term ? `depășit ${a - s.term} z` : `în termen · ${s.term - a} z rămase`}</span></div></div>
              <div class="num">${L.money(i.amount)}</div>
              <button class="btn sm ghost" data-act="paid" data-i="${i.id}">${p ? 'Neachitat' : 'Achitat'}</button></div>`; }).join('')}</div></details>`;
        }).join('')}</div>
        ${k.due.length ? `<div class="row" style="margin-top:var(--sp3)"><button class="btn sm" data-act="pdf-c" data-p="${id}">${IC.file}PDF detaliere facturi (${k.due.length})</button><span class="sub">facturile cu termen depășit</span></div>` : ''}
        ${c.noDetail ? '<div class="notice" style="margin-top:var(--sp3)">Raportul conține doar soldul, fără facturi. Punctul nu intră în memento și nici în totalurile de restanțe, fiindcă vârsta datoriei nu se poate calcula.</div>' : ''}
        ${!c.noDetail && !nOverC ? '<p class="sub" style="margin-top:var(--sp3)">Nicio factură cu termenul depășit.</p>' : ''}
        <div class="grid2" style="margin-top:var(--sp4)"><div class="field"><label>Persoană de contact</label><input type="text" data-cn="${id}" value="${esc(ct?.name || '')}"></div>
        <div class="field"><label>Telefon Viber</label><input type="tel" data-cp="${id}" value="${esc(ct?.phone || '')}" placeholder="069123456"></div></div>
      </div></details>`;
  }).join('') + '</div>';
  return h;
}

function vImport() {
  const r = S.report;
  let h = top('Import date');
  h += `<div class="card" style="margin-bottom:var(--sp3)"><h2>1. Raport datorii (PDF din 1C)</h2>
    <div class="sub" style="margin-bottom:var(--sp3)">${r ? `Încărcat: <b>${esc(r.file)}</b> · raport din ${L.fmtDate(r.reportDate)} · ${r.clients.length} puncte · ${r.clients.reduce((t, c) => t + c.invoices.length, 0)} facturi` : 'Niciun raport.'}</div>
    ${r?.warnings?.length ? `<div class="notice err">${r.warnings.map(esc).join('<br>')}</div>` : r ? '<div class="notice ok">Validare: totalul fiecărui punct coincide cu suma facturilor lui.</div>' : ''}
    ${r?.agentMismatch ? `<div class="notice">Totalul agentului din antet diferă de suma punctelor: ${esc(r.agentMismatch)}. Memento-urile folosesc facturile, nu totalul din antet.</div>` : ''}
    <button class="btn pri" data-act="pick-pdf">${r ? 'Înlocuiește raportul' : 'Încarcă PDF'}</button></div>`;
  h += `<div class="card" style="margin-bottom:var(--sp3)"><h2>2. Contacte (CSV)</h2>
    <div class="sub" style="margin-bottom:var(--sp3)">Coloane: <code>punct;persoana_contact;telefon</code>. Descarcă șablonul precompletat cu punctele din raport, completează-l în Excel și încarcă-l înapoi.</div>
    <div class="row"><button class="btn" data-act="tpl" ${r ? '' : 'disabled'}>Descarcă șablon</button><button class="btn pri" data-act="pick-contacts">Încarcă contacte</button></div></div>`;
  h += `<div class="card" style="margin-bottom:var(--sp3)"><h2>3. Achitări (CSV)</h2>
    <div class="sub" style="margin-bottom:var(--sp3)">Provizoriu: o coloană <code>nr_factura</code> cu facturile achitate. Formatul final se stabilește când există exportul real. Marcare manuală: din „Puncte”.</div>
    <div class="row"><button class="btn pri" data-act="pick-paid">Încarcă achitări</button><span class="sub">${Object.keys(S.paid).length} facturi marcate achitate</span></div></div>`;
  h += `<div class="card"><h2>Copie de siguranță</h2>
    <div class="sub" style="margin-bottom:var(--sp3)">Datele stau doar pe acest dispozitiv. Exportă periodic o copie <b>criptată cu parolă</b> (fișier .mpbak) și păstreaz-o separat.</div>
    <div class="row"><button class="btn" data-act="backup">Exportă</button><button class="btn" data-act="pick-backup">Restaurează</button></div></div>`;
  return h;
}

function vSettings() {
  const s = S.settings;
  const f = (k, l, t = 'number', extra = '') => `<div class="field"><label for="s-${k}">${l}</label><input id="s-${k}" type="${t}" data-set="${k}" value="${esc(s[k])}" ${extra}></div>`;
  return top('Setări') + `<div class="card" style="margin-bottom:var(--sp3)"><h2>Reguli de trimitere</h2>
    <div class="grid2">${f('term', 'Termen de plată (zile calendaristice, restanță din ziua următoare)', 'number', 'min="1"')}${f('escal', 'Prag a doua zi de trimitere (zile de la emitere)', 'number', 'min="1"')}</div>
    <div class="grid2">
      <div class="field"><label for="s-monday">Zi trimitere 1 (toate ≥ termen)</label><select id="s-monday" data-set="monday">${DOW.map((d, i) => `<option value="${i}" ${+s.monday === i ? 'selected' : ''}>${d}</option>`).join('')}</select></div>
      <div class="field"><label for="s-wednesday">Zi trimitere 2 (doar ≥ prag)</label><select id="s-wednesday" data-set="wednesday">${DOW.map((d, i) => `<option value="${i}" ${+s.wednesday === i ? 'selected' : ''}>${d}</option>`).join('')}</select></div></div>
    ${f('old', 'Restanță veche: exclusă de la (zile)', 'number', 'min="1"')}</div>
    <div class="card" style="margin-bottom:var(--sp3)"><h2>Mesaj</h2>
    <div class="grid2">${f('currency', 'Monedă', 'text')}${f('sign', 'Semnătură', 'text', 'placeholder="Nume, telefon"')}</div></div>
    <div class="card" style="margin-bottom:var(--sp3)"><h2>Securitate și date</h2>
    <p class="sub" style="margin-bottom:var(--sp3)">Datele sunt criptate pe acest dispozitiv (AES-256, cheie derivată din PIN). Aplicația se blochează după 10 minute de inactivitate sau 5 minute în fundal.</p>
    ${f('keepDays', 'Păstrare jurnal trimiteri (zile)', 'number', 'min="30"')}
    <div class="row"><button class="btn" data-act="pin-change">Schimbă PIN-ul</button><button class="btn" data-act="lock">Blochează acum</button></div></div>
    <div class="card"><h2>Telegram (notificări către tine)</h2>
    <div class="sub" style="margin-bottom:var(--sp3)">Bot creat în @BotFather. Tokenul rămâne doar pe acest telefon.</div>
    ${f('tgToken', 'Token bot', 'password', 'autocomplete="off"')}${f('tgChat', 'Chat ID', 'text')}
    <div class="row"><button class="btn" data-act="tg-test">Trimite test</button><button class="btn pri" data-act="tg-summary">Trimite rezumatul zilei</button></div></div>`;
}

// ---------- acțiuni ----------
function toast(t) { const e = document.createElement('div'); e.className = 'toast'; e.textContent = t; e.setAttribute('role', 'status'); document.body.append(e); setTimeout(() => e.remove(), 2800); }
function download(name, text, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }
const findQ = p => currentQueue().queue.find(q => q.point === p);
const textFor = q => L.buildMessage(q, S.report.suppliers, contactFor(q.point), S.settings);

function sheet(html) {
  const o = document.createElement('div'); o.className = 'overlay';
  o.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  o.addEventListener('click', e => { if (e.target === o || e.target.closest('[data-close]')) o.remove(); });
  document.addEventListener('keydown', function k(e) { if (e.key === 'Escape') { o.remove(); document.removeEventListener('keydown', k); } });
  document.body.append(o); o.querySelector('button')?.focus(); return o;
}

let pendingConfirm = null;
async function openViber(q) {
  const c = contactFor(q.point); const text = textFor(q);
  try { await navigator.clipboard.writeText(text); } catch {}
  pendingConfirm = q.point;
  location.href = `viber://chat?number=${encodeURIComponent(L.normPhone(c.phone))}&draft=${encodeURIComponent(text)}`;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !pendingConfirm) return;
  const p = pendingConfirm; pendingConfirm = null;
  setTimeout(() => {
    const o = sheet(`<h2>Mesajul a fost trimis?</h2><p class="sub">${esc(p)}</p><p class="sub">Textul este copiat în clipboard: dacă Viber a deschis conversația goală, lipește-l (apăsare lungă → Paste).</p>
      <div class="row" style="margin-top:var(--sp4)"><button class="btn pri" data-yes>${IC.check}Da, trimis</button><button class="btn" data-close>Nu încă</button></div>`);
    o.querySelector('[data-yes]').onclick = () => { mark(p, 'sent'); o.remove(); };
  }, 350);
});

function pdfFor(q) { sendPdf(qLabel(q), q.invoices, q.isNet ? `Rețea · ${q.points.length} ${q.points.length === 1 ? 'punct' : 'puncte'} de livrare` : ''); }
async function sendPdf(point, invoices, note = '') {
  if (!invoices?.length) { toast('Nicio factură depășită pentru acest punct'); return; }
  toast('Generez PDF-ul…');
  let file;
  try { file = await makeInvoicePdf({ point, invoices, suppliers: S.report.suppliers, settings: S.settings, reportDate: S.report.reportDate, note }); }
  catch (e) { toast('PDF eșuat: ' + e.message); return; }
  if (navigator.canShare?.({ files: [file] })) {
    // partajarea cere un click proaspăt: fișierul se trimite direct, fără să fie salvat pe telefon
    const o = sheet(`<h2>PDF gata</h2><p class="sub">${esc(point)}</p><p class="sub">Apasă „Trimite”, apoi alege Viber și clientul. Fișierul nu se salvează pe telefon.</p>
      <div class="row" style="margin-top:var(--sp4)"><button class="btn pri" data-share>${IC.file}Trimite PDF</button><button class="btn" data-close>Renunță</button></div>`);
    o.querySelector('[data-share]').onclick = async () => {
      try { await navigator.share({ files: [file], title: file.name }); o.remove(); }
      catch (e) { if (e.name !== 'AbortError') toast('Partajare eșuată: ' + e.message); }
    };
  } else {
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    toast('Acest browser nu permite partajarea directă: PDF descărcat');
  }
}

function mark(p, status) { S.log[logKey(p)] = { status, at: new Date().toISOString() }; save(); render(); }

function preview(q) {
  const c = contactFor(q.point);
  const o = sheet(`<h2>${esc(qLabel(q))}</h2><div class="sub">${c?.phone ? esc((c.name || '') + ' · ' + L.normPhone(c.phone)) : 'Fără telefon'}</div>
    <pre class="preview">${esc(textFor(q))}</pre>
    <div class="row" style="margin-top:var(--sp4)">
      ${c?.phone ? '<button class="btn viber" data-v>Deschide în Viber</button>' : ''}
      <button class="btn" data-c>${IC.copy}Copiază</button>
      <button class="btn" data-pdf>${IC.file}PDF facturi</button>
      ${c?.phone ? `<button class="btn" data-w>${IC.wa}WhatsApp</button>` : ''}
      <button class="btn ghost" data-close>Închide</button></div>`);
  o.querySelector('[data-v]')?.addEventListener('click', () => { o.remove(); openViber(q); });
  o.querySelector('[data-pdf]').onclick = () => pdfFor(q);
  o.querySelector('[data-c]').onclick = async () => { try { await navigator.clipboard.writeText(textFor(q)); toast('Text copiat'); } catch { toast('Copierea nu e permisă'); } };
  o.querySelector('[data-w]')?.addEventListener('click', () => { pendingConfirm = q.point; o.remove(); location.href = `https://wa.me/${L.normPhone(c.phone).replace('+', '')}?text=${encodeURIComponent(textFor(q))}`; });
}

async function loadPdf(file) {
  busy = 'pdf'; setView('today');
  try {
    const pdfjs = await import(PDFJS + 'pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs';
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
    const r = await parseReport(doc);
    if (!r.clients.length) throw new Error('Nu am găsit niciun punct în raport.');
    const m = r.meta.period.match(/(\d{2})\.(\d{2})\.(\d{4})\s*$/);
    r.reportDate = m ? `${m[3]}-${m[2]}-${m[1]}` : todayIso();
    r.file = file.name; r.importedAt = new Date().toISOString();
    S.report = r; save();
    toast(`Raport importat: ${r.clients.length} puncte`);
  } catch (e) { busy = null; render(); sheet(`<h2>Importul a eșuat</h2><div class="notice err">${esc(e.message)}</div><p class="sub">Verifică dacă PDF-ul este raportul „Взаиморасчеты по агентам” și dacă există conexiune la internet la primul import (se descarcă cititorul PDF).</p><button class="btn" data-close>Închide</button>`); return; }
  busy = null; render();
}

async function tg(text) {
  const s = S.settings;
  if (!s.tgToken || !s.tgChat) { toast('Completează tokenul și Chat ID'); return; }
  try {
    const r = await fetch(`https://api.telegram.org/bot${encodeURIComponent(s.tgToken)}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: s.tgChat, text }) });
    const j = await r.json(); toast(j.ok ? 'Trimis în Telegram' : 'Telegram: ' + (j.description || 'eroare'));
  } catch (e) { toast('Telegram indisponibil: ' + e.message); }
}

document.addEventListener('click', async e => {
  const b = e.target.closest('[data-act],[data-view]'); if (!b) return;
  if (b.dataset.view && !b.dataset.act) { setView(b.dataset.view); return; }
  const a = b.dataset.act, p = b.dataset.p ? decodeURIComponent(b.dataset.p) : null;
  switch (a) {
    case 'theme': S.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; save(); render(); break;
    case 'install': if (installEvt) { installEvt.prompt(); const r = await installEvt.userChoice; if (r.outcome === 'accepted') installEvt = null; render(); } break;
    case 'pick-pdf': $('#fPdf').click(); break;
    case 'pick-contacts': $('#fContacts').click(); break;
    case 'pick-paid': $('#fPaid').click(); break;
    case 'pick-backup': $('#fBackup').click(); break;
    case 'go': setView(b.dataset.v); break;
    case 'force': S.forceRule = { date: todayIso(), rule: b.dataset.rule }; save(); render(); break;
    case 'unforce': S.forceRule = null; save(); render(); break;
    case 'viber': { const q = findQ(p); if (q) openViber(q); break; }
    case 'preview': { const q = findQ(p); if (q) preview(q); break; }
    case 'pdf-q': { const q = findQ(p); if (q) pdfFor(q); break; }
    case 'pdf-n': { const n = networks().get(p); if (n) { const inv = n.points.flatMap(pt => { const c = S.report.clients.find(x => x.name === pt); return c ? L.classify(c, today(), S.settings, S.paid).due : []; }); sendPdf(n.name, inv, `Rețea · ${n.points.length} puncte de livrare`); } break; }
    case 'pdf-c': { const c = S.report.clients.find(x => x.name === p); if (c) sendPdf(c.name, L.classify(c, today(), S.settings, S.paid).due); break; }
    case 'db': drill = { b: +decodeURIComponent(b.dataset.k), s: null, c: null }; render(); scrollTo(0, 0); break;
    case 'ds': drill.s = +decodeURIComponent(b.dataset.k); render(); scrollTo(0, 0); break;
    case 'dc': drill.c = decodeURIComponent(b.dataset.k); render(); scrollTo(0, 0); break;
    case 'crumb': { const k = b.dataset.k; if (k === 'root') drill = { b: null, s: null, c: null }; else if (k === 'b') drill = { ...drill, s: null, c: null }; else if (k === 's') drill.c = null; render(); break; }
    case 'pdf-d': { const B = buckets(); const inv = debtInvoices().filter(i => i.client === drill.c && i.supplier === drill.s && i.age >= B[drill.b].a && i.age < B[drill.b].b); sendPdf(drill.c, inv); break; }
    case 'sent': mark(p, 'sent'); break;
    case 'skip': {
      const o = sheet(`<h2>Omiți trimiterea de azi?</h2><p class="sub">${esc(p)}</p><p class="sub">Mesajul dispare din coada de azi. Facturile rămân și intră din nou la următoarea zi de trimitere.</p>
        <div class="row" style="margin-top:var(--sp4)"><button class="btn pri" data-yes>${IC.skip}Omite</button><button class="btn" data-close>Renunță</button></div>`);
      o.querySelector('[data-yes]').onclick = () => { mark(p, 'skipped'); o.remove(); };
      break;
    }
    case 'undo': delete S.log[logKey(p)]; save(); render(); break;
    case 'paid': { const id = b.dataset.i; if (S.paid[id]) delete S.paid[id]; else S.paid[id] = { at: new Date().toISOString(), src: 'manual' }; save(); render(); break; }
    case 'cf': cfilter = b.dataset.k; render(); break;
    case 'tpl': {
      const rows = [['punct', 'persoana_contact', 'telefon'],
        ...[...networks().values()].map(n => { const ct = S.contacts[n.key]; return ['rețea: ' + n.name, ct?.name || '', ct?.phone || '']; }),
        ...S.report.clients.map(c => { const ct = contactFor(c.name); return [c.name, ct?.name || '', ct?.phone || '']; })];
      download('contacte_puncte.csv', '\uFEFF' + rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\r\n'), 'text/csv');
      break;
    }
    case 'backup': {
      const o = sheet(`<h2>Copie de siguranță criptată</h2><p class="sub">Alege o parolă pentru fișier (minimum 8 caractere). Fără ea copia nu poate fi deschisă.</p>
        <div class="field"><label for="b1">Parola copiei</label><input id="b1" type="password" autocomplete="new-password"></div>
        <div class="field"><label for="b2">Repetă parola</label><input id="b2" type="password" autocomplete="new-password"></div>
        <div class="row"><button class="btn pri" data-ok>Exportă</button><button class="btn" data-close>Renunță</button></div>`);
      o.querySelector('[data-ok]').onclick = async () => {
        const p1 = o.querySelector('#b1').value; if (p1.length < 8) return toast('Parola: minimum 8 caractere'); if (p1 !== o.querySelector('#b2').value) return toast('Parolele nu coincid');
        const salt = V.newSalt(); const blob = await V.seal(S, await V.deriveKey(p1, salt), salt);
        download(`memento_backup_${todayIso()}.mpbak`, JSON.stringify(blob), 'application/octet-stream'); o.remove(); toast('Copie criptată exportată');
      };
      break;
    }
    case 'lock': lockNow(); break;
    case 'pin-change': {
      const o = sheet(`<h2>Schimbă PIN-ul</h2>
        <div class="field"><label for="c0">PIN actual</label><input id="c0" type="password" autocomplete="current-password"></div>
        <div class="field"><label for="c1">PIN nou (minimum ${PINMIN})</label><input id="c1" type="password" autocomplete="new-password"></div>
        <div class="field"><label for="c2">Repetă PIN-ul nou</label><input id="c2" type="password" autocomplete="new-password"></div>
        <div class="row"><button class="btn pri" data-ok>Schimbă</button><button class="btn" data-close>Renunță</button></div>`);
      o.querySelector('[data-ok]').onclick = async () => {
        try { await V.unseal(JSON.parse(localStorage.getItem(EKEY)), o.querySelector('#c0').value); } catch { return toast('PIN-ul actual e greșit'); }
        const p1 = o.querySelector('#c1').value; if (p1.length < PINMIN) return toast(`Minimum ${PINMIN} caractere`); if (p1 !== o.querySelector('#c2').value) return toast('PIN-urile nu coincid');
        const salt = V.newSalt(); SESSION = { key: await V.deriveKey(p1, salt), salt }; await flush(); o.remove(); toast('PIN schimbat');
      };
      break;
    }
    case 'tg-test': tg('Test: Memento Plăți este conectat.'); break;
    case 'tg-summary': {
      const { rule, queue } = currentQueue();
      const pend = queue.filter(q => !S.log[logKey(q.point)]);
      tg(rule ? `Memento Plăți — ${L.fmtDate(todayIso())}\nDe trimis: ${pend.length} mesaje (${queue.length - pend.length} procesate)\nTotal: ${L.money(pend.reduce((t, q) => t + q.total, 0))} ${S.settings.currency}\n` + pend.slice(0, 15).map(q => `• ${q.point}: ${L.money(q.total)}`).join('\n')
        : `Memento Plăți — azi nu este zi de trimitere.`);
      break;
    }
  }
});

document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'qq') { tfilter = t.value; const pos = t.selectionStart; render(); const q = $('#qq'); q.focus(); q.setSelectionRange(pos, pos); return; }
  if (t.id === 'q') { filter = t.value; const pos = t.selectionStart; render(); const q = $('#q'); q.focus(); q.setSelectionRange(pos, pos); return; }
  const id = t.dataset.cn || t.dataset.cp;
  if (id) { const p = decodeURIComponent(id); S.contacts[p] ||= { name: '', phone: '' }; if (t.dataset.cn) S.contacts[p].name = t.value; else S.contacts[p].phone = t.value; save(); return; }
  if (t.dataset.set) { const k = t.dataset.set; const v = t.type === 'number' || t.tagName === 'SELECT' ? +t.value : t.value; if (t.type === 'number' && (!v || v < 1)) return; S.settings[k] = v; save(); }
});
document.addEventListener('change', e => {
  if (e.target.dataset.net) { S.netMode ||= {}; S.netMode[decodeURIComponent(e.target.dataset.net)] = e.target.checked; save(); render(); return; } if (e.target.dataset.cp || e.target.dataset.cn) render(); });

$('#fPdf').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) loadPdf(f); };
$('#fContacts').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const rows = L.parseCsv(await f.text()); const head = rows.shift()?.map(h => h.trim().toLowerCase()) || [];
  const ip = head.findIndex(h => h.startsWith('punct')), in_ = head.findIndex(h => h.includes('contact')), it = head.findIndex(h => h.startsWith('tel'));
  if (ip < 0 || it < 0) { toast('Lipsesc coloanele „punct” și „telefon”'); return; }
  const names = S.report ? new Map(S.report.clients.map(c => [L.normName(c.name), c.name])) : new Map();
  let n = 0, miss = [];
  const nets = S.report ? new Map([...networks().values()].map(n => [L.normName(n.name), n.key])) : new Map();
  for (const r of rows) { const raw = (r[ip] || '').trim(); if (!raw) continue;
    const nm = raw.match(/^re[țţt]ea\s*:\s*(.+)$/i);
    if (nm) { const nk = nets.get(L.normName(nm[1])) || 'net:' + L.normName(nm[1]); S.contacts[nk] = { name: (r[in_] || '').trim(), phone: (r[it] || '').trim() }; n++; continue; }
    const key = names.get(L.normName(raw)) || raw; if (S.report && !names.has(L.normName(raw))) miss.push(raw); S.contacts[key] = { name: (r[in_] || '').trim(), phone: (r[it] || '').trim() }; n++; }
  save(); render();
  sheet(`<h2>Contacte importate: ${n}</h2>${miss.length ? `<div class="notice">${miss.length} puncte nu există în raportul curent (păstrate pentru rapoartele viitoare):<br>${miss.slice(0, 10).map(esc).join('<br>')}</div>` : '<div class="notice ok">Toate punctele corespund raportului.</div>'}<button class="btn" data-close>Închide</button>`);
};
$('#fPaid').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const rows = L.parseCsv(await f.text()); const head = rows.shift()?.map(h => h.trim().toLowerCase()) || [];
  const i = Math.max(0, head.findIndex(h => h.includes('factur')));
  let n = 0; for (const r of rows) { const id = (r[i] || '').trim().toUpperCase(); if (/^[A-Z]{3}\d{5,}$/.test(id)) { S.paid[id] = { at: new Date().toISOString(), src: f.name }; n++; } }
  save(); render(); toast(`${n} facturi marcate achitate`);
};
$('#fBackup').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  let data; try { data = JSON.parse(await f.text()); } catch { toast('Fișier necunoscut'); return; }
  if (data?.ct) {
    const o = sheet(`<h2>Restaurează copia</h2><p class="sub">${esc(f.name)}</p>
      <div class="field"><label for="bk-p">Parola copiei</label><input id="bk-p" type="password" autocomplete="off"></div>
      <div class="notice">Datele de acum din aplicație vor fi înlocuite cu cele din copie.</div>
      <div class="row"><button class="btn pri" data-ok>Restaurează</button><button class="btn" data-close>Renunță</button></div>`);
    o.querySelector('[data-ok]').onclick = async () => {
      try { const r = await V.unseal(data, o.querySelector('#bk-p').value); S = normalize(r.obj); await flush(); o.remove(); render(); toast('Copie restaurată'); }
      catch (err) { toast(err.message); }
    };
  } else if (data && 'contacts' in data) {
    S = normalize(data); await flush(); render(); toast('Copie veche (necriptată) restaurată. Șterge fișierul din telefon.');
  } else toast('Fișier necunoscut');
};

// sidebar desktop
const side = $('#side'), col = $('#collapse');
if (localStorage.getItem(KEY + '-side') === 'c') { side.classList.add('c'); col.setAttribute('aria-expanded', 'false'); }
col.onclick = () => { const c = side.classList.toggle('c'); col.setAttribute('aria-expanded', String(!c)); col.querySelector('.lbl').textContent = c ? 'Extinde' : 'Restrânge'; col.querySelector('svg').style.transform = c ? 'rotate(180deg)' : ''; try { localStorage.setItem(KEY + '-side', c ? 'c' : 'e'); } catch {} };
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', render);

// ---------- pornire: blocare cu PIN ----------
function lockScreen(html) {
  let l = $('#lock'); if (!l) { l = document.createElement('div'); l.id = 'lock'; document.body.append(l); }
  document.querySelector('.stage').inert = true; $('.bnav').inert = true;
  l.innerHTML = `<div class="lock-card card" role="dialog" aria-modal="true" aria-labelledby="lock-h">${html}</div>`;
  l.querySelector('input')?.focus();
  return l;
}
function unlocked() {
  $('#lock')?.remove(); document.querySelector('.stage').inert = false; $('.bnav').inert = false;
  pruneLog(); setView(S.view || 'today'); importShared(); watchIdle();
}
function pruneLog() {
  const lim = Date.now() - (S.settings.keepDays || 180) * 86400000;
  let n = 0; for (const k of Object.keys(S.log)) { const t = Date.parse(S.log[k].at || k.split('|')[0]); if (t && t < lim) { delete S.log[k]; n++; } }
  if (n) save();
}
const PINMIN = 6;
async function boot() {
  theme();
  const raw = localStorage.getItem(EKEY);
  if (raw) return askPin(JSON.parse(raw));
  const legacy = (() => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } })();
  const l = lockScreen(`<div class="lab">Memento Plăți</div><h1 id="lock-h">Setează PIN-ul</h1>
    <p class="sub">Datele (raport, contacte, plăți) se criptează pe acest dispozitiv cu PIN-ul ales. ${legacy ? '<b>Datele existente vor fi criptate.</b>' : ''}</p>
    <div class="field"><label for="p1">PIN nou (minimum ${PINMIN} caractere; cifre sau litere)</label><input id="p1" type="password" autocomplete="new-password"></div>
    <div class="field"><label for="p2">Repetă PIN-ul</label><input id="p2" type="password" autocomplete="new-password"></div>
    <div class="notice">Dacă uiți PIN-ul, datele nu pot fi recuperate. Păstrează o copie de siguranță criptată (Import → Exportă).</div>
    <button class="btn pri" id="pset" style="width:100%">Setează și criptează</button>`);
  l.querySelector('#pset').onclick = async () => {
    const p1 = l.querySelector('#p1').value, p2 = l.querySelector('#p2').value;
    if (p1.length < PINMIN) return toast(`PIN-ul trebuie să aibă cel puțin ${PINMIN} caractere`);
    if (p1 !== p2) return toast('PIN-urile nu coincid');
    const salt = V.newSalt(); SESSION = { key: await V.deriveKey(p1, salt), salt };
    S = normalize(legacy || {}); await flush();
    if (localStorage.getItem(EKEY)) { try { localStorage.removeItem(KEY); } catch {} }
    unlocked(); toast('PIN setat. Datele sunt criptate.');
  };
}
let fails = 0, waitUntil = 0;
function askPin(blob) {
  const l = lockScreen(`<div class="lab">Memento Plăți</div><h1 id="lock-h">Deblochează</h1>
    <form id="pf"><div class="field"><label for="pin">PIN</label><input id="pin" type="password" autocomplete="current-password" inputmode="text"></div>
    <button class="btn pri" style="width:100%">Deblochează</button></form>
    <button class="btn ghost sm" id="pforgot" style="margin-top:var(--sp4)">Am uitat PIN-ul</button>`);
  l.querySelector('#pf').onsubmit = async ev => {
    ev.preventDefault();
    if (Date.now() < waitUntil) return toast(`Prea multe încercări. Așteaptă ${Math.ceil((waitUntil - Date.now()) / 1000)} s`);
    try {
      const r = await V.unseal(blob, l.querySelector('#pin').value);
      SESSION = { key: r.key, salt: r.salt }; S = normalize(r.obj); fails = 0; unlocked();
    } catch (e) {
      fails++; if (fails >= 5) { waitUntil = Date.now() + 30000 * (fails - 4); }
      toast(e.message); l.querySelector('#pin').select();
    }
  };
  l.querySelector('#pforgot').onclick = () => {
    const o = sheet(`<h2>Ștergi toate datele?</h2><p class="sub">Fără PIN, datele criptate nu pot fi citite. Poți porni de la zero și apoi restaura o copie de siguranță.</p>
      <div class="field"><label for="del-c">Scrie ȘTERGE pentru confirmare</label><input id="del-c" type="text" autocomplete="off"></div>
      <div class="row"><button class="btn pri" data-yes>Șterge datele</button><button class="btn" data-close>Renunță</button></div>`);
    o.querySelector('[data-yes]').onclick = () => { if (o.querySelector('#del-c').value.trim().toUpperCase() !== 'ȘTERGE') return toast('Confirmarea nu corespunde'); localStorage.removeItem(EKEY); localStorage.removeItem(KEY); location.reload(); };
  };
}
function lockNow() { flush().finally(() => location.reload()); }
let idleT = null, hiddenAt = 0;
function watchIdle() {
  const reset = () => { clearTimeout(idleT); idleT = setTimeout(lockNow, 10 * 60000); };
  ['pointerdown', 'keydown'].forEach(e => addEventListener(e, reset, { passive: true })); reset();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); flush(); }
    else if (hiddenAt && Date.now() - hiddenAt > 5 * 60000) lockNow();
  });
}
// fișier primit prin „Partajează” din Telegram, Viber etc. (Web Share Target) — după deblocare
async function importShared() {
  if (!new URLSearchParams(location.search).has('shared')) return;
  history.replaceState(null, '', location.pathname);
  try {
    const c = await caches.open('memento-share');
    const r = await c.match('shared-report');
    if (!r) { toast('Nu am primit niciun fișier'); return; }
    const blob = await r.blob(); await c.delete('shared-report');
    const name = decodeURIComponent(r.headers.get('X-Name') || 'raport.pdf');
    if (!/pdf/i.test(blob.type) && !/\.pdf$/i.test(name)) { toast('Fișierul primit nu este PDF'); return; }
    await loadPdf(new File([blob], name, { type: 'application/pdf' }));
  } catch (e) { toast('Import eșuat: ' + e.message); }
}
boot();
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(() => {});
