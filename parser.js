// Parser pentru raportul 1C „Взаиморасчеты по агентам” (PDF).
// Primește o funcție care întoarce itemii de text cu coordonate (pdf.js).
// Funcționează identic în browser și în Node (test).

const AMOUNT = /^-?\d{1,3}(?:[ \u00a0]?\d{3})*(?:[.,]\d{2})$/;
const INVOICE = /^Расходная накладная\s+(\S+)\s+от\s+(\d{2})\.(\d{2})\.(\d{4})/;
const SKIP = /^(Взаиморасчеты|Агент \/|Бух|ИТОГО|\d{2}\.\d{2}\.\d{4} - )/;

const num = s => parseFloat(s.replace(/[ \u00a0]/g, '').replace(',', '.'));
const r2 = x => Math.round(x * 100) / 100;

export async function parseReport(pdfDoc) {
  const lines = [];
  let headers = null; // [{name, cx}]
  let meta = { title: '', period: '', agent: '' };

  for (let p = 1; p <= pdfDoc.numPages; p++) {
    const page = await pdfDoc.getPage(p);
    const tc = await page.getTextContent();
    const items = tc.items
      .filter(it => it.str && it.str.trim())
      .map(it => ({ s: it.str.trim(), x: it.transform[4], y: it.transform[5], w: it.width }));

    if (!headers) headers = detectHeaders(items);

    // grupare pe rând (y cu toleranță 2pt)
    const rows = [];
    for (const it of items.sort((a, b) => b.y - a.y || a.x - b.x)) {
      const row = rows.find(r => Math.abs(r.y - it.y) <= 2);
      if (row) row.items.push(it); else rows.push({ y: it.y, items: [it] });
    }
    for (const r of rows) {
      r.items.sort((a, b) => a.x - b.x);
      const text = r.items.filter(i => !AMOUNT.test(i.s)).map(i => i.s).join(' ').trim();
      const amounts = r.items.filter(i => AMOUNT.test(i.s)).map(i => ({ v: num(i.s), right: i.x + i.w }));
      lines.push({ page: p, text, amounts });
    }
  }
  if (!headers) throw new Error('Nu am găsit capul de tabel cu furnizorii.');

  const step = headers.length > 1 ? (headers[headers.length - 1].cx - headers[0].cx) / (headers.length - 1) : 60;
  const colOf = right => {
    let best = 0, bd = Infinity;
    headers.forEach((h, i) => { const d = Math.abs(right - (h.cx + step / 2)); if (d < bd) { bd = d; best = i; } });
    return best;
  };
  const toCols = amounts => { const c = headers.map(() => 0); amounts.forEach(a => c[colOf(a.right)] += a.v); return c.map(r2); };

  const clients = [];
  let cur = null, agentSeen = false;
  const warnings = [];
  for (const ln of lines) {
    if (!ln.text) continue;
    if (ln.page === 1 && !meta.title && /^Взаиморасчеты/.test(ln.text)) { meta.title = ln.text; continue; }
    if (/^\d{2}\.\d{2}\.\d{4} - \d{2}\.\d{2}\.\d{4}/.test(ln.text)) { meta.period = ln.text; continue; }
    if (SKIP.test(ln.text)) continue;
    if (headers.some(h => ln.text.includes(h.name.split(' ')[0])) && !ln.amounts.length) continue;
    const m = ln.text.match(INVOICE);
    if (m) {
      if (!cur) { warnings.push(`Factură fără client: ${ln.text}`); continue; }
      if (ln.amounts.length !== 1) warnings.push(`Factura ${m[1]} are ${ln.amounts.length} sume`);
      const a = ln.amounts[0];
      if (!a) continue;
      cur.invoices.push({ id: m[1], date: `${m[4]}-${m[3]}-${m[2]}`, amount: a.v, supplier: colOf(a.right) });
      continue;
    }
    if (!ln.amounts.length) continue; // rânduri de antet rămase
    if (!agentSeen) { agentSeen = true; meta.agent = ln.text; meta.agentTotals = toCols(ln.amounts); continue; } // primul rând cu sume = agentul
    cur = { name: ln.text, totals: toCols(ln.amounts), invoices: [] };
    clients.push(cur);
  }

  // validare: totalul clientului pe furnizor = suma facturilor
  for (const c of clients) {
    if (!c.invoices.length) { c.noDetail = true; continue; }
    const s = headers.map(() => 0);
    c.invoices.forEach(i => s[i.supplier] += i.amount);
    c.mismatch = s.map((v, i) => r2(v - c.totals[i])).some(d => Math.abs(d) > 0.01);
    if (c.mismatch) warnings.push(`Sume neconcordante la ${c.name}`);
  }
  let agentMismatch = '';
  if (meta.agentTotals) {
    const sums = headers.map((_, i) => r2(clients.reduce((t, c) => t + c.totals[i], 0)));
    const diff = sums.map((v, i) => r2(v - meta.agentTotals[i]));
    if (diff.some(d => Math.abs(d) > 0.01)) agentMismatch = headers.map((h, i) => `${h.name}: antet ${meta.agentTotals[i]} / puncte ${sums[i]}`).join('; ');
  }
  return { meta, suppliers: headers.map(h => h.name), clients, warnings, agentMismatch };
}

function detectHeaders(items) {
  // caută blocul de antet: cuvinte pe două rânduri, la dreapta coloanei de nume
  const anchor = items.find(i => /Агент \/ Контрагент/.test(i.s));
  if (!anchor) return null;
  const cand = items.filter(i => i.x > anchor.x + anchor.w && Math.abs(i.y - anchor.y) <= 14 && !AMOUNT.test(i.s));
  const groups = [];
  for (const it of cand.sort((a, b) => (a.x + a.w / 2) - (b.x + b.w / 2))) {
    const cx = it.x + it.w / 2;
    const g = groups.find(g => Math.abs(g.cx - cx) < 22);
    if (g) g.parts.push(it); else groups.push({ cx, parts: [it] });
  }
  return groups.map(g => ({
    cx: g.parts.reduce((s, p) => s + p.x + p.w / 2, 0) / g.parts.length,
    name: g.parts.sort((a, b) => b.y - a.y).map(p => p.s).join(' ')
  }));
}
