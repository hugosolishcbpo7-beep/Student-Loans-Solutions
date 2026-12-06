/**
 * Shows every page of a PDF as images drawn in the page itself (pdf.js, Mozilla, Apache-2.0), so the document can be read
 * in any browser — including phones and browsers set to download PDFs, where an embedded PDF viewer shows nothing.
 * Pages are drawn when they scroll into view, at the width of the screen (times `zoom`). `overlay` places elements over a
 * page (signing fields): it receives the page number, the scale (screen pixels per PDF point) and the page size in points.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

type Size = { w: number; h: number };
type Overlay = (page: number, scale: number, size: Size) => ReactNode;

export default function PdfPages({ url, label, zoom = 1, overlay, headers }: { url: string; label: string; zoom?: number; overlay?: Overlay; headers?: Record<string, string> }) {
  const [doc, setDoc] = useState<pdfjs.PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<Size[]>([]);
  const [failed, setFailed] = useState(false);
  const hdr = JSON.stringify(headers ?? {});
  useEffect(() => {
    let live = true; setDoc(null); setSizes([]); setFailed(false);
    fetch(url, { cache: 'no-store', headers: JSON.parse(hdr) })
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); })
      .then((buf) => pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise)
      .then(async (d) => {
        const s: Size[] = [];
        for (let i = 1; i <= d.numPages; i++) { const v = (await d.getPage(i)).getViewport({ scale: 1 }); s.push({ w: v.width, h: v.height }); }
        if (live) { setSizes(s); setDoc(d); }
      })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [url, hdr]);
  if (failed) return <p className="error-note" role="alert">The agreement could not be shown here. Use the link below to open it.</p>;
  if (!doc) return <p className="muted" role="status">Loading the agreement…</p>;
  return <div className="pdf-pages" role="document" aria-label={label} style={{ width: `${zoom * 100}%` }}>
    {sizes.map((sz, i) => <PdfPage key={i} doc={doc} n={i + 1} total={doc.numPages} size={sz} zoom={zoom} overlay={overlay} />)}
  </div>;
}

function PdfPage({ doc, n, total, size, zoom, overlay }: { doc: pdfjs.PDFDocumentProxy; n: number; total: number; size: Size; zoom: number; overlay?: Overlay }) {
  const box = useRef<HTMLDivElement>(null); const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(n <= 2);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth)); ro.observe(el); setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const el = box.current; if (!el || visible) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setVisible(true); io.disconnect(); } }, { rootMargin: '600px 0px' });
    io.observe(el); return () => io.disconnect();
  }, [visible]);
  useEffect(() => {
    if (!visible || !width) return;
    let task: pdfjs.RenderTask | null = null; let live = true;
    const t = setTimeout(() => doc.getPage(n).then((page) => {
      if (!live || !canvas.current) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const vp = page.getViewport({ scale: (width / size.w) * dpr });
      const c = canvas.current; c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
      task = page.render({ canvasContext: c.getContext('2d')!, viewport: vp, canvas: c });
      task.promise.catch(() => undefined);
    }).catch(() => undefined), 60);   // debounced: zooming or resizing re-draws once
    return () => { live = false; clearTimeout(t); task?.cancel(); };
  }, [visible, doc, n, width, size.w, zoom]);
  return <div ref={box} className="pdf-page" data-page={n} style={{ aspectRatio: `${size.w} / ${size.h}` }}>
    <canvas ref={canvas} aria-label={`Page ${n} of ${total}`} role="img" />
    {overlay && width > 0 && overlay(n, width / size.w, size)}
    <small className="pdf-page-no">Page {n} of {total}</small>
  </div>;
}
