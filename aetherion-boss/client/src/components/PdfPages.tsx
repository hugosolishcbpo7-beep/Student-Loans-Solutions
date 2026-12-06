/**
 * Shows every page of a PDF as images drawn in the page itself (pdf.js, Mozilla, Apache-2.0), so the document can be read
 * in any browser — including phones and browsers set to download PDFs, where an embedded PDF viewer shows nothing.
 * Pages are drawn when they scroll into view, at the width of the screen.
 */
import { useEffect, useRef, useState } from 'react';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export default function PdfPages({ url, label }: { url: string; label: string }) {
  const [doc, setDoc] = useState<pdfjs.PDFDocumentProxy | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true; setDoc(null); setFailed(false);
    fetch(url, { cache: 'no-store' })
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); })
      .then((buf) => pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise)
      .then((d) => { if (live) setDoc(d); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [url]);
  if (failed) return <p className="error-note" role="alert">The agreement could not be shown here. Use the link below to open it.</p>;
  if (!doc) return <p className="muted" role="status">Loading the agreement…</p>;
  return <div className="pdf-pages" role="document" aria-label={label}>
    {Array.from({ length: doc.numPages }, (_, i) => <PdfPage key={i} doc={doc} n={i + 1} total={doc.numPages} />)}
  </div>;
}

function PdfPage({ doc, n, total }: { doc: pdfjs.PDFDocumentProxy; n: number; total: number }) {
  const box = useRef<HTMLDivElement>(null); const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(n <= 2);
  const [ratio, setRatio] = useState(11 / 8.5);
  useEffect(() => {
    const el = box.current; if (!el || visible) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setVisible(true); io.disconnect(); } }, { rootMargin: '600px 0px' });
    io.observe(el); return () => io.disconnect();
  }, [visible]);
  useEffect(() => {
    if (!visible) return;
    let task: pdfjs.RenderTask | null = null; let live = true;
    doc.getPage(n).then((page) => {
      if (!live || !canvas.current || !box.current) return;
      const base = page.getViewport({ scale: 1 }); setRatio(base.height / base.width);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const vp = page.getViewport({ scale: (box.current.clientWidth / base.width) * dpr });
      const c = canvas.current; c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
      task = page.render({ canvasContext: c.getContext('2d')!, viewport: vp, canvas: c });
      task.promise.catch(() => undefined);
    }).catch(() => undefined);
    return () => { live = false; task?.cancel(); };
  }, [visible, doc, n]);
  return <div ref={box} className="pdf-page" style={{ aspectRatio: `1 / ${ratio}` }}>
    <canvas ref={canvas} aria-label={`Page ${n} of ${total}`} role="img" />
    <small className="pdf-page-no">Page {n} of {total}</small>
  </div>;
}
