/**
 * Signature Manager: create a signature by typing it (choice of styles) or drawing it with a mouse or finger, then
 * "Adopt & Confirm Signature". Used by clients on the signing page and by agents in My Account. The result is a PNG
 * (4:1, transparent) plus the full name typed; the server checks the name against the signer.
 */
import { useEffect, useRef, useState } from 'react';

export type Adopted = { name: string; image: string; style: 'typed' | 'drawn' };
const W = 960, H = 240;   // 4:1, like the signature areas on the document
export const TYPE_STYLES: [string, string][] = [
  ['Script', "'Segoe Script', 'Snell Roundhand', 'Brush Script MT', 'Apple Chancery', cursive"],
  ['Handwriting', "'Lucida Handwriting', 'Bradley Hand', 'Segoe Print', 'Comic Sans MS', cursive"],
  ['Classic', "Georgia, 'Times New Roman', serif"],
];
const INK = '#0d1f73';

export function renderTyped(name: string, family: string, italic = false) {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d')!; g.fillStyle = INK; g.textBaseline = 'middle';
  let size = 150;
  const font = () => `${italic ? 'italic ' : ''}${size}px ${family}`;
  g.font = font(); while (size > 30 && g.measureText(name).width > W - 60) { size -= 6; g.font = font(); }
  g.fillText(name, 30, H / 2 + 8);
  return c.toDataURL('image/png');
}

export default function SignatureManager({ defaultName, lockName, title = 'Adopt your signature', confirmLabel = 'Adopt & Confirm Signature', onAdopt, onCancel, busy }: {
  defaultName: string; lockName?: boolean; title?: string; confirmLabel?: string; busy?: boolean;
  onAdopt: (a: Adopted) => void; onCancel?: () => void;
}) {
  const [tab, setTab] = useState<'typed' | 'drawn'>('typed');
  const [name, setName] = useState(defaultName);
  const [styleIx, setStyleIx] = useState(0);
  const pad = useRef<HTMLCanvasElement>(null); const [hasInk, setHasInk] = useState(false);
  useEffect(() => {
    const c = pad.current; if (!c || tab !== 'drawn') return;
    const g = c.getContext('2d')!; g.lineWidth = 6; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = INK;
    let down = false;
    const pos = (e: PointerEvent) => { const r = c.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * c.width, ((e.clientY - r.top) / r.height) * c.height]; };
    const dn = (e: PointerEvent) => { down = true; const [x, y] = pos(e); g.beginPath(); g.moveTo(x, y); c.setPointerCapture(e.pointerId); e.preventDefault(); };
    const mv = (e: PointerEvent) => { if (!down) return; const [x, y] = pos(e); g.lineTo(x, y); g.stroke(); setHasInk(true); e.preventDefault(); };
    const up = () => { down = false; };
    c.addEventListener('pointerdown', dn); c.addEventListener('pointermove', mv); c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    return () => { c.removeEventListener('pointerdown', dn); c.removeEventListener('pointermove', mv); c.removeEventListener('pointerup', up); c.removeEventListener('pointercancel', up); };
  }, [tab]);
  const clear = () => { const c = pad.current; if (c) c.getContext('2d')!.clearRect(0, 0, c.width, c.height); setHasInk(false); };
  const nameOk = name.trim().replace(/\s+/g, ' ').length >= 2;
  const ready = nameOk && (tab === 'typed' || hasInk);
  const adopt = () => {
    const clean = name.trim().replace(/\s+/g, ' ');
    const image = tab === 'typed' ? renderTyped(clean, TYPE_STYLES[styleIx][1], styleIx === 2) : pad.current!.toDataURL('image/png');
    onAdopt({ name: clean, image, style: tab });
  };
  return <div className="sigmgr" role="dialog" aria-modal="true" aria-label={title}>
    <div className="sigmgr-card">
      <h2>{title}</h2>
      <label className="field"><span>Full name</span><input value={name} readOnly={lockName} onChange={(e) => setName(e.target.value)} autoComplete="name" aria-label="Full name" /></label>
      {lockName && <small className="muted">Your name as it appears on the agreement.</small>}
      <div className="sigmgr-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'typed'} className={tab === 'typed' ? 'on' : ''} onClick={() => setTab('typed')}>Type</button>
        <button role="tab" aria-selected={tab === 'drawn'} className={tab === 'drawn' ? 'on' : ''} onClick={() => setTab('drawn')}>Draw</button>
      </div>
      {tab === 'typed' ? <div className="sigmgr-styles" role="radiogroup" aria-label="Signature style">
        {TYPE_STYLES.map(([label, fam], i) => <button key={label} role="radio" aria-checked={styleIx === i} className={`sigmgr-style ${styleIx === i ? 'on' : ''}`} onClick={() => setStyleIx(i)}>
          <span style={{ fontFamily: fam, fontStyle: i === 2 ? 'italic' : undefined }}>{name.trim() || 'Your name'}</span><small>{label}</small></button>)}
      </div> : <div className="sigmgr-draw">
        <canvas ref={pad} width={W} height={H} className="sigmgr-pad" aria-label="Draw your signature here" />
        <div className="row between"><small className="muted">Draw your signature with your mouse or finger.</small><button className="btn sm btn-ghost" onClick={clear}>Clear</button></div>
      </div>}
      <p className="small muted">By selecting {confirmLabel}, I agree that this signature is the electronic representation of my signature for all purposes when I use it on documents, the same as a pen-and-paper signature.</p>
      <div className="row"><button className="btn btn-gold" disabled={!ready || busy} onClick={adopt}>{confirmLabel}</button>{onCancel && <button className="btn btn-ghost" onClick={onCancel}>Cancel</button>}</div>
    </div>
  </div>;
}
