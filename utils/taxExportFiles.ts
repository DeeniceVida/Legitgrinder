// Turns the accountant's pack (utils/taxExport.ts) into files — Excel, CSV and
// PDF — made in the browser and saved to his Downloads. Nothing is uploaded,
// stored on a server or written into the repo: these files hold client names
// and his KRA PIN, so they go only where he sends them.

import * as XLSX from 'xlsx';
import { Cell, ExportPack, Row, toCsv } from './taxExport';

const save = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
};

// --- Excel ---------------------------------------------------------------------

const sheet = (rows: Row[], empty: string) => {
  const ws = rows.length ? XLSX.utils.json_to_sheet(rows) : XLSX.utils.aoa_to_sheet([[empty]]);
  if (rows.length) {
    ws['!cols'] = Object.keys(rows[0]).map(k => ({
      wch: Math.min(60, Math.max(k.length + 2, ...rows.slice(0, 200).map(r => String(r[k] ?? '').length + 1), 10)),
    }));
  }
  return ws;
};

/** One workbook: cover, the three schedules, what was left out, what's still wrong, the questions. */
export const makeWorkbook = (p: ExportPack) => {
  const wb = XLSX.utils.book_new();
  const cover: Cell[][] = [[p.title], [p.disclaimer], []];
  for (const [k, v] of p.summary) cover.push(k ? [k, v] : [], ...(k ? [] : [[String(v).toUpperCase()]]));
  const ws = XLSX.utils.aoa_to_sheet(cover);
  ws['!cols'] = [{ wch: 58 }, { wch: 70 }];
  XLSX.utils.book_append_sheet(wb, ws, 'Summary');
  XLSX.utils.book_append_sheet(wb, sheet(p.income, 'No sales counted in this period.'), 'Income');
  XLSX.utils.book_append_sheet(wb, sheet(p.expenses, 'No business costs recorded in this period.'), 'Expenses');
  XLSX.utils.book_append_sheet(wb, sheet(p.etims, 'No eTIMS invoices issued or due in this period.'), 'eTIMS');
  XLSX.utils.book_append_sheet(wb, sheet(p.notCounted, 'Nothing left out.'), 'Not counted');
  XLSX.utils.book_append_sheet(wb, sheet(p.toCheck, 'Nothing flagged.'), 'Still to fix');
  const q = XLSX.utils.aoa_to_sheet([['To confirm with the accountant'], [], ...p.questions.map((x, i) => [`${i + 1}. ${x}`]), [], [p.disclaimer]]);
  q['!cols'] = [{ wch: 140 }];
  XLSX.utils.book_append_sheet(wb, q, 'Questions');
  return wb;
};

export const downloadExcel = (p: ExportPack) => XLSX.writeFile(makeWorkbook(p), `${p.fileStem}.xlsx`);

// --- CSV -----------------------------------------------------------------------

/** One schedule as CSV, with a byte-order mark so Excel reads "—" and "KES" right. */
export const downloadCsv = (rows: Row[], name: string) =>
  save(new Blob(['\uFEFF' + toCsv(rows)], { type: 'text/csv;charset=utf-8' }), name);

// --- PDF -----------------------------------------------------------------------

/** The built-in PDF font is Latin-1: swap the few characters it can't draw. */
const pdfText = (v: Cell | undefined) => String(v ?? '')
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/→/g, '->').replace(/…/g, '...')
  .replace(/[–—]/g, '-').replace(/[^\x20-\x7E\xA0-\xFF]/g, '');
const num = (v: Cell | undefined) => (typeof v === 'number' ? v.toLocaleString('en-US') : pdfText(v));

interface Col { key: string; label: string; w: number; right?: boolean }

/** A4 landscape: cover page, then each schedule as a table that breaks across pages. */
export const makePdf = async (p: ExportPack) => {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 12;
  let y = M;

  const ensure = (h: number) => { if (y + h > H - 14) { doc.addPage(); y = M; } };
  const fit = (s: string, w: number) => {
    if (doc.getTextWidth(s) <= w) return s;
    let t = s;
    while (t.length > 1 && doc.getTextWidth(t + '...') > w) t = t.slice(0, -1);
    return t + '...';
  };

  // Cover
  doc.setFont('helvetica', 'bold'); doc.setFontSize(17); doc.setTextColor(17, 24, 39);
  doc.text(pdfText(p.title), M, y + 5); y += 10;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(107, 114, 128);
  doc.text(pdfText('Legit Grinder Imports - prepared from the dashboard\'s Tax tab'), M, y); y += 6;
  doc.setFillColor(254, 243, 199); doc.rect(M, y, W - 2 * M, 7, 'F');
  doc.setTextColor(146, 64, 14); doc.setFont('helvetica', 'bold');
  doc.text(pdfText(p.disclaimer), M + 2, y + 4.7); y += 11;

  // Cover: the summary in sections; a section that won't fit moves to the next column.
  const colW = (W - 2 * M - 10) / 2;
  const labelW = colW * 0.5;
  const startY = y;
  let x = M;
  const sections: { head?: string; lines: [string, Cell][] }[] = [];
  for (const [k, v] of p.summary) {
    if (!k) sections.push({ head: String(v), lines: [] });
    else (sections.at(-1) || sections[sections.push({ lines: [] }) - 1]).lines.push([k, v]);
  }
  const valueText = (k: string, v: Cell) => typeof v === 'number'
    ? (/^(Orders|eTIMS|Problems)/.test(k) ? String(v) : `KES ${v.toLocaleString('en-US')}`) : pdfText(v);
  const lineH = (k: string, v: Cell) => {
    doc.setFontSize(9);
    doc.setFont('helvetica', 'normal'); const a = doc.splitTextToSize(pdfText(k), labelW - 2).length;
    doc.setFont('helvetica', 'bold'); const b = doc.splitTextToSize(valueText(k, v), colW - labelW).length;
    return Math.max(a, b) * 4 + 1.8;
  };
  for (const sec of sections) {
    const h = (sec.head ? 8 : 0) + sec.lines.reduce((s, [k, v]) => s + lineH(k, v), 0);
    if (y + h > H - 16 && x === M) { x = M + colW + 10; y = startY; }
    if (sec.head) {
      y += 2;
      doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5); doc.setTextColor(61, 133, 147);
      doc.text(doc.splitTextToSize(pdfText(sec.head).toUpperCase(), colW)[0], x, y + 3.5); y += 6;
    }
    for (const [k, v] of sec.lines) {
      const lh = lineH(k, v);
      doc.setFontSize(9);
      doc.setFont('helvetica', 'normal'); doc.setTextColor(75, 85, 99);
      doc.text(doc.splitTextToSize(pdfText(k), labelW - 2), x, y + 3.5);
      doc.setFont('helvetica', 'bold'); doc.setTextColor(k === 'DEMO' ? 180 : 17, k === 'DEMO' ? 83 : 24, k === 'DEMO' ? 9 : 39);
      const vals: string[] = doc.splitTextToSize(valueText(k, v), colW - labelW);
      vals.forEach((s, i) => doc.text(s, x + colW, y + 3.5 + i * 4, { align: 'right' }));
      doc.setDrawColor(243, 244, 246); doc.line(x, y + lh - 0.6, x + colW, y + lh - 0.6);
      y += lh;
    }
  }

  doc.addPage(); y = M;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(17, 24, 39);
  doc.text('To confirm with the accountant', M, y + 4); y += 9;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(55, 65, 81);
  p.questions.forEach((q, i) => {
    const lines = doc.splitTextToSize(pdfText(`${i + 1}. ${q}`), W - 2 * M);
    ensure(lines.length * 4.6 + 2);
    doc.text(lines, M, y + 3.5); y += lines.length * 4.6 + 2;
  });
  y += 4;

  const table = (title: string, rows: Row[], cols: Col[], empty: string) => {
    ensure(20);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(17, 24, 39);
    doc.text(pdfText(title), M, y + 4); y += 8;
    if (!rows.length) {
      doc.setFont('helvetica', 'italic'); doc.setFontSize(9); doc.setTextColor(107, 114, 128);
      doc.text(pdfText(empty), M, y + 3); y += 9; return;
    }
    const total = cols.reduce((t, c) => t + c.w, 0);
    const scale = (W - 2 * M) / total;
    const head = () => {
      doc.setFillColor(243, 244, 246); doc.rect(M, y, W - 2 * M, 6, 'F');
      doc.setFont('helvetica', 'bold'); doc.setFontSize(7.2); doc.setTextColor(75, 85, 99);
      let cx = M;
      for (const c of cols) {
        const w = c.w * scale;
        const label = fit(pdfText(c.label), w - 2);
        if (c.right) doc.text(label, cx + w - 1, y + 4, { align: 'right' }); else doc.text(label, cx + 1, y + 4);
        cx += w;
      }
      y += 6.5;
    };
    head();
    for (const r of rows) {
      if (y + 5 > H - 14) { doc.addPage(); y = M; head(); }
      const isTotal = r['Date'] === 'TOTAL';
      doc.setFont('helvetica', isTotal ? 'bold' : 'normal'); doc.setFontSize(7.6);
      doc.setTextColor(isTotal ? 17 : 31, isTotal ? 24 : 41, isTotal ? 39 : 55);
      let cx = M;
      for (const c of cols) {
        const w = c.w * scale;
        const s = fit(c.right ? num(r[c.key]) : pdfText(r[c.key]), w - 2);
        if (/^(MISSING|Covers the full|Order cancelled|Amount differs|None - at risk|Critical)/.test(s)) doc.setTextColor(180, 83, 9);
        if (c.right) doc.text(s, cx + w - 1, y + 3.4, { align: 'right' }); else doc.text(s, cx + 1, y + 3.4);
        doc.setTextColor(isTotal ? 17 : 31, isTotal ? 24 : 41, isTotal ? 39 : 55);
        cx += w;
      }
      doc.setDrawColor(243, 244, 246); doc.line(M, y + 4.6, W - M, y + 4.6);
      y += 5;
    }
    y += 6;
  };

  table('Income schedule', p.income, [
    { key: 'Date', label: 'Date', w: 18 }, { key: 'Invoice / ref', label: 'Invoice / ref', w: 36 },
    { key: 'Client', label: 'Client', w: 32 }, { key: 'Type', label: 'Type', w: 21 },
    { key: 'What was sold', label: 'What was sold', w: 40 },
    { key: 'Received from client (KES)', label: 'Received', w: 20, right: true },
    { key: 'Income (KES)', label: 'Income', w: 18, right: true }, { key: 'Turnover (KES)', label: 'Turnover', w: 18, right: true },
    { key: 'Cost of goods (KES)', label: 'Cost of goods', w: 21, right: true }, { key: 'Gross profit (KES)', label: 'Gross profit', w: 20, right: true },
    { key: 'eTIMS invoice no.', label: 'eTIMS no.', w: 24 },
  ], 'No sales counted in this period.');

  table('Expense schedule (business costs)', p.expenses, [
    { key: 'Date', label: 'Date', w: 18 }, { key: 'Category', label: 'Category', w: 26 },
    { key: 'Description', label: 'Description', w: 46 }, { key: 'Amount (KES)', label: 'Amount', w: 18, right: true },
    { key: 'Paid from', label: 'Paid from', w: 22 }, { key: 'Counts as', label: 'Counts as', w: 54 },
    { key: 'Proof', label: 'Proof', w: 34 }, { key: 'Provable now (KES)', label: 'Provable', w: 18, right: true },
  ], 'No business costs recorded in this period.');

  table('eTIMS invoices', p.etims, [
    { key: 'eTIMS invoice no.', label: 'eTIMS no.', w: 26 }, { key: 'Issued on', label: 'Issued', w: 18 },
    { key: 'Order date', label: 'Order date', w: 18 }, { key: 'Invoice / ref', label: 'Invoice / ref', w: 34 },
    { key: 'Client', label: 'Client', w: 32 }, { key: 'Client KRA PIN', label: 'Client PIN', w: 20 },
    { key: 'eTIMS amount (KES)', label: 'eTIMS amount', w: 20, right: true },
    { key: 'Should cover (KES)', label: 'Should cover', w: 20, right: true }, { key: 'Check', label: 'Check', w: 58 },
  ], 'No eTIMS invoices issued or due in this period.');

  table('Not counted, and why', p.notCounted, [
    { key: 'Date', label: 'Date', w: 18 }, { key: 'Invoice / ref', label: 'Invoice / ref', w: 36 },
    { key: 'Client', label: 'Client', w: 32 }, { key: 'What', label: 'What', w: 52 },
    { key: 'Amount (KES)', label: 'Amount', w: 20, right: true }, { key: 'Why not counted', label: 'Why not counted', w: 50 },
    { key: 'eTIMS issued?', label: 'eTIMS issued?', w: 30 },
  ], 'Nothing left out.');

  table('Still to fix', p.toCheck, [
    { key: 'How serious', label: 'How serious', w: 18 }, { key: 'Problem', label: 'Problem', w: 60 },
    { key: 'Item', label: 'Item', w: 60 }, { key: 'Detail', label: 'Detail', w: 80 }, { key: 'Date', label: 'Date', w: 18 },
  ], 'Nothing flagged.');

  // Footer on every page
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(156, 163, 175);
    doc.text(pdfText(`${p.title} - ${p.disclaimer}`), M, H - 6);
    doc.text(`Page ${i} of ${pages}`, W - M, H - 6, { align: 'right' });
  }
  return doc;
};

export const downloadPdf = async (p: ExportPack) => (await makePdf(p)).save(`${p.fileStem}.pdf`);
