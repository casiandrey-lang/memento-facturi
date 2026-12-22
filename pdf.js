// Detalierea facturilor unui punct, în PDF (la cererea clientului).
import { money, fmtDate, iso, parseIso } from './logic.js';

const JSPDF = './vendor/jspdf.umd.min.js';
const FONT = './vendor/fonts/';
let fonts = null;

function loadScript(src) {
  return new Promise((ok, ko) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => ko(new Error('Nu am putut încărca generatorul PDF')); document.head.append(s); });
}
async function b64(url) {
  const r = await fetch(url); if (!r.ok) throw new Error('Nu am putut încărca fontul PDF');
  const u8 = new Uint8Array(await r.arrayBuffer()); let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function makeInvoicePdf({ point, invoices, suppliers, settings, reportDate, note }) {
  if (!window.jspdf) await loadScript(JSPDF);
  if (!fonts) fonts = await Promise.all([b64(FONT + 'DejaVuSans.ttf'), b64(FONT + 'DejaVuSans-Bold.ttf')]);
  const doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' });
  doc.addFileToVFS('DV.ttf', fonts[0]); doc.addFont('DV.ttf', 'DV', 'normal');
  doc.addFileToVFS('DVB.ttf', fonts[1]); doc.addFont('DVB.ttf', 'DV', 'bold');

  const W = 210, M = 18, R = W - M, cur = settings.currency;
  let y = 22;
  const rule = (w = 0.2, c = 200) => { doc.setDrawColor(c); doc.setLineWidth(w); doc.line(M, y, R, y); };
  const need = h => { if (y + h > 280) { doc.addPage(); y = 20; } };
  const due = d => { const x = parseIso(d); x.setDate(x.getDate() + settings.term); return fmtDate(iso(x)); };

  doc.setFont('DV', 'normal'); doc.setFontSize(8); doc.setTextColor(90);
  doc.text('DETALIEREA FACTURILOR', M, y); y += 9;
  doc.setFont('DV', 'bold'); doc.setFontSize(16); doc.setTextColor(17);
  const title = doc.splitTextToSize(point, R - M); doc.text(title, M, y); y += title.length * 7;
  doc.setFont('DV', 'normal'); doc.setFontSize(9); doc.setTextColor(90);
  if (note) { doc.text(doc.splitTextToSize(note, R - M), M, y); y += 5; }
  doc.text(`Generat: ${fmtDate(iso(new Date()))} · Date conform raportului din ${fmtDate(reportDate)}`, M, y); y += 4;
  y += 2; rule(0.6, 17); y += 8;

  const by = {};
  invoices.forEach(i => (by[i.supplier] ||= []).push(i));
  for (const k of Object.keys(by).map(Number).sort((a, b) => a - b)) {
    const list = by[k].sort((a, b) => a.date.localeCompare(b.date));
    const sub = list.reduce((t, i) => t + i.amount, 0);
    need(24);
    doc.setFont('DV', 'bold'); doc.setFontSize(11); doc.setTextColor(17);
    doc.text(suppliers[k], M, y); doc.text(`${money(sub)} ${cur}`, R, y, { align: 'right' }); y += 3; rule(0.4, 17); y += 5;
    doc.setFont('DV', 'bold'); doc.setFontSize(7.5); doc.setTextColor(90);
    doc.text('FACTURA', M, y); doc.text('DATA', M + 60, y); doc.text('ACHITARE PÂNĂ LA', M + 95, y); doc.text(`SUMA, ${cur}`, R, y, { align: 'right' }); y += 2.5; rule(); y += 5;
    doc.setFont('DV', 'normal'); doc.setFontSize(9.5); doc.setTextColor(17);
    for (const i of list) {
      need(7);
      doc.text(i.id, M, y); doc.text(fmtDate(i.date), M + 60, y); doc.text(due(i.date), M + 95, y); doc.text(money(i.amount), R, y, { align: 'right' });
      y += 2.5; rule(0.15, 215); y += 4.5;
    }
    y += 5;
  }
  need(18);
  doc.setFont('DV', 'normal'); doc.setFontSize(8); doc.setTextColor(90);
  doc.text(doc.splitTextToSize('Plățile efectuate după data raportului pot să nu fie reflectate în această situație.', R - M), M, y); y += 8;
  doc.setFontSize(9.5); doc.setTextColor(17);
  doc.text('Vă rugăm să efectuați achitarea.', M, y); y += 5;
  doc.text('Vânzări mari în continuare!', M, y);
  if (settings.sign) { y += 5; doc.text(settings.sign, M, y); }

  const safe = point.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
  const name = `Facturi_${safe}_${iso(new Date())}.pdf`;
  return new File([doc.output('blob')], name, { type: 'application/pdf' });
}
