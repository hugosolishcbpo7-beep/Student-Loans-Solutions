/** Stamps merge values, signatures and dates onto the approved source PDF, and appends a Certificate of Completion. */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

export interface Placement { page: number; x: number; y: number }
/** A merge-field placement may limit its width (points) and use 2 lines (the value wraps, preferably after a comma). */
export interface FieldPlacement extends Placement { w?: number; lines?: 1 | 2 }
export interface TemplateDef {
  pages: number;
  signature_points: { id: string; role: 'client' | 'company'; kind?: 'signature' | 'initials'; required: boolean; title: string; note?: string | null; signature_at: Placement; date_at: Placement | null }[];
  not_signed: { id: string; page: number; title: string; reason: string }[];
  merge_fields: { key: string; label: string; type: string; sensitive: boolean; required: boolean; placements: FieldPlacement[] }[];
  draft_schedule: { n: number; date_at: Placement; amount_at: Placement }[];
  excluded_fields: { label: string; page: number; reason: string }[];
  /** "Edit printed text" (template builder): covers a piece of the PDF's own wording with white and prints new text in its
   *  place — e.g. "Permanent Address:" → "Address:". (x, y) is the left baseline; w is how wide an area is covered. */
  text_edits?: TextEdit[];
}
export interface TextEdit { id: string; page: number; x: number; y: number; w: number; size: number; style: 'bold-italic' | 'bold' | 'italic' | 'regular'; text: string }
export interface StampSig { name: string; image?: string | null; date: string; initials?: boolean }

/** Nothing is masked on any copy of the agreement: SSN, date of birth, ID, income, the full card number and expiration,
 *  the FSA login and the bank account print in full on the review copy, the signed copy and the original on file — the
 *  agreement, its Limited Power of Attorney and its Credit Card Authorization must carry the complete information to be
 *  legally sound (owner decision 2026-12-06, repeated: "the credit card information has to be complete … it has to show
 *  the full information"). The CVV is never printed (card-network rules forbid keeping it once a charge is authorized).
 *  Kept as a set so a type can be masked again later without touching the stamping code. */
export const MASKED_ON_CLIENT_COPIES = new Set<string>();
/** Dates print as MM/DD/YYYY (U.S. forms); other text as entered. */
const printable = (type: string, v: string) => (type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v.slice(5, 7)}/${v.slice(8, 10)}/${v.slice(0, 4)}` : v);
export const maskValue = (type: string, v: string) => {
  if (!v) return v;
  if (type === 'ssn') return `***-**-${v.replace(/\D/g, '').slice(-4)}`;
  if (type === 'date') return '**/**/' + v.slice(0, 4);
  if (type === 'secret') return '********';
  return v.length <= 4 ? '****' : `${'*'.repeat(Math.max(4, v.length - 4))}${v.slice(-4)}`;
};

/** Standard PDF fonts use WinAnsi; replace characters it cannot encode instead of failing. */
export const winAnsi = (t: string) => t.replace(/[^\x20-\x7E\u00A0-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2026\u2022]/g, '?');

function fit(font: PDFFont, text: string, size: number, max: number) {
  let t = winAnsi(text);
  while (t.length > 1 && font.widthOfTextAtSize(t, size) > max) t = t.slice(0, -1);
  return t === text ? t : t.slice(0, -1) + '…';
}

export async function stampAgreement(source: Uint8Array, def: TemplateDef, values: Record<string, string>, opts: {
  maskSensitive: boolean; draft?: { date: string; amount: string }[]; signatures?: Record<string, StampSig>; certificate?: string[];
}) {
  const pdf = await PDFDocument.load(source);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const sigFont = await pdf.embedFont(StandardFonts.HelveticaOblique);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const pages = pdf.getPages();
  const ink = rgb(0.05, 0.12, 0.45);
  // the template's own text edits first (they are part of the document, printed in black like the original wording)
  if (def.text_edits?.length) {
    const fonts = { 'bold-italic': await pdf.embedFont(StandardFonts.TimesRomanBoldItalic), bold: await pdf.embedFont(StandardFonts.TimesRomanBold),
      italic: await pdf.embedFont(StandardFonts.TimesRomanItalic), regular: await pdf.embedFont(StandardFonts.TimesRoman) };
    for (const e of def.text_edits) {
      const page = pages[e.page - 1]; if (!page) continue;
      page.drawRectangle({ x: e.x - 1, y: e.y - e.size * 0.3, width: e.w + 2, height: e.size * 1.18, color: rgb(1, 1, 1) });
      if (e.text) page.drawText(winAnsi(e.text), { x: e.x, y: e.y, size: e.size, font: fonts[e.style] ?? fonts.regular, color: rgb(0, 0, 0) });
    }
  }
  const put = (p: Placement, text: string, size = 9.5, f: PDFFont = font, maxW = 200) => {
    const page = pages[p.page - 1]; if (!page || !text) return;
    page.drawText(fit(f, text, size, maxW), { x: p.x, y: p.y, size, font: f, color: ink });
  };
  /** Two lines inside one form row (e.g. "123 Main St. Los Angeles," / "CA. 90210"): one line at full size when it fits;
   *  otherwise 8 pt, the first line raised and the second lowered so neither touches the rows above or below. */
  const putTwoLines = (p: Placement, text: string, maxW: number) => {
    const t = winAnsi(text).trim();
    if (font.widthOfTextAtSize(t, 9.5) <= maxW) return put(p, t, 9.5, font, maxW);
    const size = 8; const words = t.split(/\s+/);
    let best = -1;   // break after the last word that still fits; prefer a break right after a comma
    for (let i = 1; i < words.length; i++) {
      if (font.widthOfTextAtSize(words.slice(0, i).join(' '), size) > maxW) break;
      if (best < 0 || words[i - 1].endsWith(',') || !words[best - 1]?.endsWith(',')) best = i;
    }
    const cut = best > 0 ? best : 1;
    put({ ...p, y: p.y + 3.5 }, words.slice(0, cut).join(' '), size, font, maxW);
    put({ ...p, y: p.y - 5 }, words.slice(cut).join(' '), size, font, maxW);
  };
  for (const fld of def.merge_fields) {
    const raw = values[fld.key]; if (raw === undefined || raw === null || raw === '') continue;
    const v = fld.sensitive && opts.maskSensitive && MASKED_ON_CLIENT_COPIES.has(fld.type) ? maskValue(fld.type, String(raw)) : printable(fld.type, String(raw));
    for (const pl of fld.placements) {
      const maxW = pl.w ?? (pl.x > 300 ? 560 - pl.x : 190);
      if (pl.lines === 2) putTwoLines(pl, v, maxW); else put(pl, v, 9.5, font, maxW);
    }
  }
  (opts.draft ?? []).forEach((row, i) => { const slot = def.draft_schedule[i]; if (!slot) return; put(slot.date_at, row.date, 9, font, 80); put(slot.amount_at, row.amount ? `$${row.amount}` : '', 9, font, 80); });
  for (const pt of def.signature_points) {
    const s = opts.signatures?.[pt.id]; if (!s) continue;
    const page = pages[pt.signature_at.page - 1];
    if (s.initials) {   // "Initial Here": the adopted initials (2:1), or the typed initials of the name
      if (s.image?.startsWith('data:image/png;base64,')) { const png = await pdf.embedPng(Buffer.from(s.image.split(',')[1], 'base64')); const h = 18, w = Math.min(48, (png.width / png.height) * h); page.drawImage(png, { x: pt.signature_at.x, y: pt.signature_at.y - 3, width: w, height: h }); }
      else put(pt.signature_at, s.name.split(/\s+/).map((w) => w[0] ?? '').join('').toUpperCase(), 11, sigFont, 60);
    } else if (s.image?.startsWith('data:image/png;base64,')) {
      const png = await pdf.embedPng(Buffer.from(s.image.split(',')[1], 'base64'));
      const h = 24, w = Math.min(150, (png.width / png.height) * h);   // 4:1 signature area
      page.drawImage(png, { x: pt.signature_at.x, y: pt.signature_at.y - 3, width: w, height: h });
      // only the signature itself (owner decision 2026-12-06: no "/s/ name" text beside it; the certificate records who signed)
    } else put(pt.signature_at, s.name, 11, sigFont, 220);   // no signature image: the signer's name in script style
    if (pt.date_at) put(pt.date_at, s.date, 9.5, font, 90);
  }
  if (opts.certificate?.length) {
    let page: PDFPage = pdf.addPage([612, 792]); let y = 740;
    page.drawText('Certificate of Completion — Aetherion Agreement Center', { x: 50, y, size: 14, font: bold, color: rgb(0.45, 0.33, 0.06) }); y -= 24;
    for (const line of opts.certificate) {
      if (y < 50) { page = pdf.addPage([612, 792]); y = 740; }
      const words = winAnsi(line).split(' '); let cur = '';
      for (const w of words) { const next = cur ? `${cur} ${w}` : w; if (font.widthOfTextAtSize(next, 8.5) > 510) { page.drawText(cur, { x: 50, y, size: 8.5, font }); y -= 12; cur = w; } else cur = next; }
      if (cur) { page.drawText(cur, { x: 50, y, size: 8.5, font: line.endsWith(':') ? bold : font }); y -= 12; }
    }
  }
  pdf.setProducer('Aetherion BOSS Agreement Center'); pdf.setCreator('Aetherion BOSS');
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}
