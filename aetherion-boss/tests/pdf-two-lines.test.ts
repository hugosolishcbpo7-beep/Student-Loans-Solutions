/** Field tags with a maximum width and 2 lines: the Employer Street Address on page 3 wraps after the comma and stays
 *  inside its column (never over "Family Size" to the right or "Employer Phone" below). Real PDF stamping + text extraction. */
import { describe, it, expect } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { stampAgreement, type TemplateDef } from '../server/src/modules/agreements/pdf.js';

async function textItems(bytes: Uint8Array) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise;
  const page = await doc.getPage(1);
  const tc = await page.getTextContent();
  return (tc.items as any[]).filter((i) => i.str?.trim()).map((i) => ({ s: i.str as string, x: i.transform[4] as number, y: i.transform[5] as number, w: i.width as number }));
}

describe('Two-line field tags', () => {
  it('wraps the employer address after the comma inside its width, between the rows above and below', async () => {
    const src = await PDFDocument.create(); src.addPage([612, 792]);
    const def: TemplateDef = { pages: 1, signature_points: [], not_signed: [], draft_schedule: [], excluded_fields: [], merge_fields: [
      { key: 'employer_address', label: 'Employer street address', type: 'text', sensitive: false, required: false, placements: [{ page: 1, x: 193.9, y: 346.3, w: 120, lines: 2 }] },
      { key: 'employer_phone', label: 'Employer phone', type: 'text', sensitive: false, required: false, placements: [{ page: 1, x: 158.3, y: 329 }] },
      { key: 'employer_name', label: 'Employer name', type: 'text', sensitive: false, required: false, placements: [{ page: 1, x: 155.8, y: 363.5 }] },
    ] };
    const out = await stampAgreement(await src.save(), def, { employer_address: '123 Main St. Los Angeles, CA. 90210', employer_phone: '1234567894', employer_name: 'BPO Help Center (TEST)' }, { maskSensitive: false });
    const items = await textItems(out);
    const l1 = items.find((i) => i.s === '123 Main St. Los Angeles,'); const l2 = items.find((i) => i.s === 'CA. 90210');
    expect(l1).toBeTruthy(); expect(l2).toBeTruthy();
    for (const l of [l1!, l2!]) { expect(l.x).toBeCloseTo(193.9, 0); expect(l.x + l.w).toBeLessThanOrEqual(193.9 + 120 + 0.5); }   // stays left of "Family Size"
    expect(l1!.y).toBeGreaterThan(l2!.y);
    const phone = items.find((i) => i.s === '1234567894')!; const name = items.find((i) => i.s.startsWith('BPO Help Center'))!;
    expect(l2!.y - phone.y).toBeGreaterThanOrEqual(11);   // clear of the Employer Phone row
    expect(name.y - l1!.y).toBeGreaterThanOrEqual(11);    // clear of the Employer Name row

    // a short address stays on one line at the normal size
    const short = await textItems(await stampAgreement(await src.save(), def, { employer_address: '1 Elm St, Bonita CA' }, { maskSensitive: false }));
    expect(short.find((i) => i.s === '1 Elm St, Bonita CA')?.y).toBeCloseTo(346.3, 0);
  });

  it('"Edit printed text" covers the original words and prints the new wording (e.g. Permanent Address: → Address:)', async () => {
    const src = await PDFDocument.create(); const pg = src.addPage([612, 792]);
    const { StandardFonts } = await import('pdf-lib'); const f = await src.embedFont(StandardFonts.TimesRomanBoldItalic);
    pg.drawText('Permanent Address:', { x: 306.5, y: 258.17, size: 10.97, font: f });
    const def: TemplateDef = { pages: 1, merge_fields: [], signature_points: [], not_signed: [], draft_schedule: [], excluded_fields: [],
      text_edits: [{ id: 'text_1', page: 1, x: 306.5, y: 258.17, w: 92.4, size: 10.97, style: 'bold-italic', text: 'Address:' }] };
    const items = await textItems(await stampAgreement(await src.save(), def, {}, { maskSensitive: false }));
    const added = items.find((i) => i.s === 'Address:'); expect(added).toBeTruthy(); expect(added!.x).toBeCloseTo(306.5, 0);
    // the original words are still in the file underneath (covered in white), the new label is printed on top
    expect(items.filter((i) => i.s === 'Address:' || i.s === 'Permanent Address:')).toHaveLength(2);
  });

  it('prints only the signature (no "/s/ name" text beside it) and the date', async () => {
    const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const src = await PDFDocument.create(); src.addPage([612, 792]);
    const def: TemplateDef = { pages: 1, merge_fields: [], not_signed: [], draft_schedule: [], excluded_fields: [], signature_points: [
      { id: 'client_sig', role: 'client', required: true, title: 'Client', signature_at: { page: 1, x: 100, y: 200 }, date_at: { page: 1, x: 400, y: 200 } },
      { id: 'agent_sig', role: 'company', required: true, title: 'Agent', signature_at: { page: 1, x: 100, y: 300 }, date_at: null }] };
    const items = await textItems(await stampAgreement(await src.save(), def, {}, { maskSensitive: false, signatures: {
      client_sig: { name: 'Test Client (TEST)', image: PNG, date: '12/06/2026' }, agent_sig: { name: 'Hugo Solis', image: PNG, date: '12/06/2026' } } }));
    expect(items.some((i) => i.s.includes('/s/'))).toBe(false);
    expect(items.map((i) => i.s)).toContain('12/06/2026');
  });
});
