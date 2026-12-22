// Reguli de memento — pure, testabile în Node.

export const DAY = 86400000;
export const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const parseIso = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const ageDays = (invDate, today) => Math.round((parseIso(iso(today)) - parseIso(invDate)) / DAY);
export const fmtDate = s => s.split('-').reverse().join('.');
export const money = v => {
  const [i, d] = Math.abs(v).toFixed(2).split('.');
  return (v < 0 ? '−' : '') + i.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0') + ',' + d;
};

export const DEFAULT_SETTINGS = {
  term: 30,        // termen de plată, zile calendaristice; restanța începe în ziua term+1
  escal: 45,       // de la această vârstă: și miercuri
  old: 180,        // de la această vârstă: exclus din memento (restanță veche)
  monday: 1, wednesday: 3,
  currency: 'MDL',
  sign: '',
  keepDays: 180,   // păstrare jurnal trimiteri
  tgToken: '', tgChat: ''
};

// Ce regulă se aplică într-o zi: 'mon' (≥term), 'wed' (≥escal) sau null
export function dayRule(date, s) {
  const wd = date.getDay();
  if (wd === s.monday) return 'mon';
  if (wd === s.wednesday) return 'wed';
  return null;
}

export function nextSendDay(from, s) {
  const d = new Date(from);
  for (let i = 0; i < 8; i++) { if (dayRule(d, s)) return d; d.setDate(d.getDate() + 1); }
  return null;
}

// Clasifică facturile unui punct pentru data dată
export function classify(client, today, s, paid) {
  const due = [], old = [], notYet = [];
  for (const inv of client.invoices) {
    if (paid[inv.id]) continue;
    const age = ageDays(inv.date, today);
    const x = { ...inv, age, overdue: age - s.term };
    if (age >= s.old) old.push(x);
    else if (age > s.term) due.push(x);
    else notYet.push(x);
  }
  return { due, old, notYet };
}

// Coada zilei: un mesaj per punct
export function buildQueue(report, today, s, paid, rule) {
  if (!report || !rule) return [];
  const min = rule === 'wed' ? s.escal : s.term + 1;
  const out = [];
  for (const c of report.clients) {
    const { due } = classify(c, today, s, paid);
    const sel = due.filter(i => i.age >= min).sort((a, b) => a.supplier - b.supplier || a.date.localeCompare(b.date));
    if (!sel.length) continue;
    out.push({ point: c.name, invoices: sel, total: sel.reduce((t, i) => t + i.amount, 0), maxAge: Math.max(...sel.map(i => i.age)), maxOver: Math.max(...sel.map(i => i.age - s.term)) });
  }
  return out.sort((a, b) => a.point.localeCompare(b.point, 'ro', { sensitivity: 'base' }));
}

const MARK = ['🟦', '🟩', '🟧', '🟪', '🟥'];

export function buildMessage(item, suppliers, contact, s) {
  const L = [];
  L.push(`Bună ziua${contact?.name ? ', ' + contact.name : ''}!`);
  L.push('');
  if (item.isNet) {
    L.push(`Vă reamintim despre facturile cu termen de plată depășit pentru rețeaua:`);
    const x = item.cleanPoints || 0;
    const rest = x === 1 ? ', pentru celălalt punct de livrare facturi cu termen depășit nu aveți' : x > 1 ? `, pentru alte ${x} puncte de livrare facturi cu termen depășit nu aveți` : '';
    L.push(`*${item.label}* — ${item.points.length} ${item.points.length === 1 ? 'punct' : 'puncte'} de livrare${rest}.`);
  } else {
    L.push(`Vă reamintim despre facturile cu termen de plată depășit pentru punctul:`);
    L.push(`*${item.point}*`);
  }
  const by = {};
  item.invoices.forEach(i => (by[i.supplier] ||= []).push(i));
  L.push('');
  for (const k of Object.keys(by).map(Number).sort((a, b) => a - b)) {
    const list = by[k];
    const sub = list.reduce((t, i) => t + i.amount, 0);
    L.push(`${MARK[k % MARK.length]} *${suppliers[k]}* — ${money(sub)} ${s.currency}`);
  }
  L.push('');
  L.push('Vă rugăm să efectuați achitarea.');
  L.push('Vânzări mari în continuare!');
  if (s.sign) L.push(s.sign);
  return L.join('\n');
}

export function normPhone(p) {
  let d = String(p || '').replace(/[^\d+]/g, '');
  if (!d) return '';
  if (d.startsWith('+')) return d;
  if (d.startsWith('00')) return '+' + d.slice(2);
  if (d.startsWith('373')) return '+' + d;
  if (d.startsWith('0') && d.length === 9) return '+373' + d.slice(1);
  if (d.length === 8) return '+373' + d;
  return '+' + d;
}

// CSV cu ; , sau TAB; prima linie = antet
export function parseCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const first = text.split(/\r?\n/)[0] || '';
  const sep = [';', '\t', ','].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim()));
}

export const normName = s => s.toLowerCase().replace(/[^a-z0-9ăâîșşțţа-я]/gi, '');

export const overdueDays = (invDate, today, s) => Math.max(0, ageDays(invDate, today) - s.term);

// ---------- rețele: un client cu mai multe puncte de livrare ----------
const LEGAL = /^(.*?\b(?:S\.?R\.?L|S\.?A|I\.?I|Î\.?I|I\.?M|Î\.?M|Î\.?C\.?S|I\.?C\.?S)\b\.?)/i;
export function companyOf(name) {
  const m = name.match(LEGAL);
  const c = m ? m[1] : name.split(/[\/,]/)[0];
  return c.replace(/\s+/g, ' ').trim();
}
export function buildNetworks(report) {
  const m = new Map();
  for (const c of report.clients) {
    const k = 'net:' + normName(companyOf(c.name));
    if (!m.has(k)) m.set(k, { key: k, name: companyOf(c.name), points: [] });
    m.get(k).points.push(c.name);
  }
  return new Map([...m].filter(([, v]) => v.points.length > 1));
}
// unește punctele unei rețele într-un singur element de coadă
export function mergeNetworks(queue, networks, netMode) {
  const byPoint = new Map(); networks.forEach(n => n.points.forEach(p => byPoint.set(p, n)));
  const out = [], acc = new Map();
  for (const q of queue) {
    const n = byPoint.get(q.point);
    if (!n || netMode[n.key] !== true) { out.push(n ? { ...q, netKey: n.key } : q); continue; }
    let g = acc.get(n.key);
    if (!g) { g = { point: n.key, label: n.name, isNet: true, netKey: n.key, points: [], invoices: [], total: 0, maxAge: 0, maxOver: 0, netSize: n.points.length }; acc.set(n.key, g); out.push(g); }
    g.points.push(q.point);
    g.invoices.push(...q.invoices.map(i => ({ ...i, point: q.point })));
    g.total += q.total; g.maxAge = Math.max(g.maxAge, q.maxAge); g.maxOver = Math.max(g.maxOver, q.maxOver);
  }
  out.forEach(g => g.isNet && g.invoices.sort((a, b) => a.supplier - b.supplier || a.date.localeCompare(b.date)));
  return out.sort((a, b) => (a.label || a.point).localeCompare(b.label || b.point, 'ro', { sensitivity: 'base' }));
}
