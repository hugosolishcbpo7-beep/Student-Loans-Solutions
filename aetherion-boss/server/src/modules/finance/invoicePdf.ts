/** Invoice / credit note / bill PDF (US Letter). Pure rendering: the caller supplies the data and stores the result. */
import { PDFDocument, StandardFonts, rgb, degrees, type PDFFont, type PDFPage } from 'pdf-lib';
import { winAnsi } from '../agreements/pdf.js';

export interface InvoicePdfInput {
  title: string;                 // Invoice | Credit note | Supplier bill | Vendor credit
  number: string | null;         // null for a draft
  issue_date: string | null; due_date: string | null;
  currency: string;
  entity: { legal_name: string; jurisdiction: string };
  brand: string | null;
  counterparty: { name: string; email: string | null };
  counterpartyLabel: string;     // Bill to | Supplier
  original_number?: string | null;
  lines: { description: string; quantity: number; unit_price_minor: number; tax_rate_bp: number; line_subtotal_minor: number; line_tax_minor: number }[];
  subtotal_minor: number; tax_minor: number; total_minor: number;
  notes: string | null;
  draft: boolean;
}

const fmt = (minor: number, cur: string) => `${(minor < 0 ? '-' : '')}${(Math.abs(minor) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur}`;
function fit(font: PDFFont, text: string, size: number, max: number) {
  let t = winAnsi(text);
  if (font.widthOfTextAtSize(t, size) <= max) return t;
  while (t.length > 1 && font.widthOfTextAtSize(`${t}...`, size) > max) t = t.slice(0, -1);
  return `${t}...`;
}

export async function renderInvoicePdf(d: InvoicePdfInput): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(winAnsi(`${d.title} ${d.number ?? 'DRAFT'}`)); pdf.setProducer('Aetherion BOSS'); pdf.setCreator('Aetherion BOSS');
  const font = await pdf.embedFont(StandardFonts.Helvetica); const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 612, H = 792, M = 48; const ink = rgb(0.1, 0.13, 0.2), muted = rgb(0.42, 0.46, 0.55), gold = rgb(0.72, 0.55, 0.16);
  let page: PDFPage = pdf.addPage([W, H]); let y = H - M;
  const text = (s: string, x: number, size = 10, f = font, color = ink) => page.drawText(winAnsi(s), { x, y, size, font: f, color });
  const right = (s: string, xRight: number, size = 10, f = font, color = ink) => page.drawText(winAnsi(s), { x: xRight - f.widthOfTextAtSize(winAnsi(s), size), y, size, font: f, color });
  const watermark = () => { if (d.draft) page.drawText('DRAFT', { x: 150, y: 330, size: 110, font: bold, color: rgb(0.85, 0.85, 0.85), rotate: degrees(35), opacity: 0.5 }); };
  watermark();

  // Header
  text(d.brand ?? d.entity.legal_name, M, 18, bold); right(d.title.toUpperCase(), W - M, 18, bold, gold); y -= 18;
  if (d.brand) { text(`Issued by ${d.entity.legal_name}`, M, 9, font, muted); }
  right(d.number ?? 'DRAFT - not issued', W - M, 11, bold); y -= 12;
  text(d.entity.jurisdiction, M, 9, font, muted); y -= 24;
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.8, color: gold }); y -= 22;

  // Parties and dates
  const top = y;
  text(d.counterpartyLabel.toUpperCase(), M, 8, bold, muted); y -= 14;
  text(d.counterparty.name, M, 11, bold); y -= 13;
  if (d.counterparty.email) { text(d.counterparty.email, M, 10); y -= 13; }
  y = top;
  const meta: [string, string][] = [['Issue date', d.issue_date ?? '-'], ...(d.due_date ? [['Due date', d.due_date] as [string, string]] : []), ['Currency', d.currency], ...(d.original_number ? [['Credits invoice', d.original_number] as [string, string]] : [])];
  for (const [k, v] of meta) { right(k, W - M - 110, 9, font, muted); right(v, W - M, 10, bold); y -= 14; }
  y = Math.min(y, top - 46) - 18;

  // Lines
  const cols = { desc: M, qty: 340, unit: 410, tax: 470, amt: W - M };
  const header = () => {
    page.drawRectangle({ x: M - 4, y: y - 5, width: W - 2 * M + 8, height: 18, color: rgb(0.95, 0.93, 0.87) });
    text('Description', cols.desc, 9, bold); right('Qty', cols.qty, 9, bold); right('Unit price', cols.unit + 40, 9, bold); right('Tax', cols.tax + 40, 9, bold); right('Amount', cols.amt, 9, bold); y -= 20;
  };
  header();
  for (const l of d.lines) {
    if (y < 140) { page = pdf.addPage([W, H]); y = H - M; watermark(); header(); }
    text(fit(font, l.description, 9.5, cols.qty - cols.desc - 40), cols.desc, 9.5);
    right(String(Number(l.quantity)), cols.qty, 9.5);
    right(fmt(l.unit_price_minor, '').trim(), cols.unit + 40, 9.5);
    right(l.tax_rate_bp ? `${(l.tax_rate_bp / 100).toFixed(2)}%` : '-', cols.tax + 40, 9.5);
    right(fmt(l.line_subtotal_minor, '').trim(), cols.amt, 9.5);
    y -= 16;
    page.drawLine({ start: { x: M, y: y + 10 }, end: { x: W - M, y: y + 10 }, thickness: 0.3, color: rgb(0.85, 0.85, 0.85) });
  }

  // Totals
  y -= 8;
  for (const [k, v, b] of [['Subtotal', d.subtotal_minor, false], ['Tax', d.tax_minor, false], [d.title === 'Credit note' || d.title === 'Vendor credit' ? 'Total credit' : 'Total due', d.total_minor, true]] as [string, number, boolean][]) {
    right(k, cols.tax + 40, b ? 11 : 10, b ? bold : font, b ? ink : muted); right(fmt(v, d.currency), cols.amt, b ? 11 : 10, b ? bold : font); y -= b ? 18 : 15;
  }
  if (d.notes) { y -= 10; text('Notes', M, 9, bold, muted); y -= 13; for (const chunk of (d.notes.match(/.{1,95}(\s|$)/g) ?? [d.notes]).slice(0, 8)) { text(chunk.trim(), M, 9.5); y -= 12; } }

  // Footer on every page
  for (const [i, p] of pdf.getPages().entries()) {
    p.drawText(winAnsi(`${d.entity.legal_name} · ${d.title} ${d.number ?? 'DRAFT'} · page ${i + 1} of ${pdf.getPageCount()}`), { x: M, y: 28, size: 8, font, color: muted });
  }
  return Buffer.from(await pdf.save());
}
