/**
 * Signature Manager (like ClixSign's): TYPE — enter your name and initials and pick one of four styles (each tile shows
 * the signature and the initials, the chosen one marked SELECTED); DRAW — draw your signature and your initials with a
 * mouse or finger. "Adopt & Confirm Signature" returns PNGs (signature 4:1, initials 2:1, transparent). Used by clients
 * on the signing page and by agents in My Account; the server checks the name against the signer.
 */
import { useEffect, useRef, useState } from 'react';

export type Adopted = { name: string; initials: string; image: string; initialsImage: string; style: 'typed' | 'drawn' };
const INK = '#0d1f73';
export const TYPE_STYLES: [string, string, boolean][] = [
  ['Script', "'Segoe Script', 'Snell Roundhand', 'Brush Script MT', 'Apple Chancery', cursive", false],
  ['Handwriting', "'Lucida Handwriting', 'Bradley Hand', 'Segoe Print', 'Comic Sans MS', cursive", false],
  ['Ink pen', "'Ink Free', 'Segoe Print', 'Marker Felt', 'Chalkboard SE', cursive", false],
  ['Classic', "Georgia, 'Times New Roman', serif", true],
];
export const initialsOf = (name: string) => name.trim().split(/\s+/).map((w) => w.replace(/[^\p{L}]/gu, '')).filter(Boolean).map((w) => w[0]).join('').toUpperCase().slice(0, 4);

export function renderTyped(text: string, family: string, italic: boolean, w: number, h: number) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d')!; g.fillStyle = INK; g.textBaseline = 'middle';
  let size = Math.round(h * 0.62);
  const font = () => `${italic ? 'italic ' : ''}${size}px ${family}`;
  g.font = font(); while (size > 20 && g.measureText(text).width > w - 40) { size -= 4; g.font = font(); }
  g.fillText(text, 20, h / 2 + 6);
  return c.toDataURL('image/png');
}

function Pad({ w, h, label, onInk }: { w: number; h: number; label: string; onInk: (c: HTMLCanvasElement | null) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    const g = c.getContext('2d')!; g.lineWidth = Math.max(4, w / 160); g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = INK;
    let down = false;
    const pos = (e: PointerEvent) => { const r = c.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * c.width, ((e.clientY - r.top) / r.height) * c.height]; };
    const dn = (e: PointerEvent) => { down = true; const [x, y] = pos(e); g.beginPath(); g.moveTo(x, y); c.setPointerCapture(e.pointerId); e.preventDefault(); };
    const mv = (e: PointerEvent) => { if (!down) return; const [x, y] = pos(e); g.lineTo(x, y); g.stroke(); onInk(c); e.preventDefault(); };
    const up = () => { down = false; };
    c.addEventListener('pointerdown', dn); c.addEventListener('pointermove', mv); c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    return () => { c.removeEventListener('pointerdown', dn); c.removeEventListener('pointermove', mv); c.removeEventListener('pointerup', up); c.removeEventListener('pointercancel', up); };
  }, [w, onInk]);
  return <div className="sigmgr-padwrap">
    <b className="small">{label}</b>
    <canvas ref={ref} width={w} height={h} className="sigmgr-pad" style={{ aspectRatio: `${w} / ${h}` }} aria-label={label} />
    <button type="button" className="btn-link small" onClick={() => { const c = ref.current; if (c) c.getContext('2d')!.clearRect(0, 0, c.width, c.height); onInk(null); }}>Clear</button>
  </div>;
}

export default function SignatureManager({ defaultName, lockName, nameHint, title = 'Signature Manager', confirmLabel = 'Adopt & Confirm Signature', onAdopt, onCancel, busy }: {
  defaultName: string; lockName?: boolean; nameHint?: string; title?: string; confirmLabel?: string; busy?: boolean;
  onAdopt: (a: Adopted) => void; onCancel?: () => void;
}) {
  const [tab, setTab] = useState<'typed' | 'drawn'>('typed');
  const [name, setName] = useState(defaultName);
  const [initials, setInitials] = useState(initialsOf(defaultName));
  const [styleIx, setStyleIx] = useState(0);
  const [sigPad, setSigPad] = useState<HTMLCanvasElement | null>(null);
  const [iniPad, setIniPad] = useState<HTMLCanvasElement | null>(null);
  const clean = name.trim().replace(/\s+/g, ' ');
  const ready = clean.length >= 2 && (tab === 'typed' ? initials.trim().length >= 1 : !!sigPad && !!iniPad);
  const adopt = () => {
    const [, fam, italic] = TYPE_STYLES[styleIx];
    const ini = (initials.trim() || initialsOf(clean)).slice(0, 6);
    onAdopt(tab === 'typed'
      ? { name: clean, initials: ini, image: renderTyped(clean, fam, italic, 960, 240), initialsImage: renderTyped(ini, fam, italic, 480, 240), style: 'typed' }
      : { name: clean, initials: ini, image: sigPad!.toDataURL('image/png'), initialsImage: iniPad!.toDataURL('image/png'), style: 'drawn' });
  };
  return <div className="sigmgr" role="dialog" aria-modal="true" aria-label={title}>
    <div className="sigmgr-card">
      <div className="row between"><h2>{title}</h2>{onCancel && <button type="button" className="sigmgr-x" aria-label="Close" onClick={onCancel}>×</button>}</div>
      <div className="sigmgr-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'typed'} className={tab === 'typed' ? 'on' : ''} onClick={() => setTab('typed')}>⌶ Type</button>
        <button role="tab" aria-selected={tab === 'drawn'} className={tab === 'drawn' ? 'on' : ''} onClick={() => setTab('drawn')}>✎ Draw</button>
      </div>
      <div className="sigmgr-names">
        <label className="field"><span>Enter Name</span><input value={name} readOnly={lockName} onChange={(e) => { setName(e.target.value); setInitials(initialsOf(e.target.value)); }} autoComplete="name" aria-label="Full name" /></label>
        <label className="field"><span>Enter Initials</span><input value={initials} maxLength={6} onChange={(e) => setInitials(e.target.value.toUpperCase())} aria-label="Initials" /></label>
      </div>
      {lockName ? <small className="muted">Your name exactly as it appears on the agreement.</small> : nameHint && <small className="muted">{nameHint}</small>}
      {tab === 'typed' ? <div className="sigmgr-styles" role="radiogroup" aria-label="Signature style">
        {TYPE_STYLES.map(([label, fam, italic], i) => <button key={label} role="radio" aria-checked={styleIx === i} className={`sigmgr-style ${styleIx === i ? 'on' : ''}`} onClick={() => setStyleIx(i)} aria-label={`${label} style`}>
          {styleIx === i && <span className="sigmgr-selected">SELECTED</span>}
          <span className="sigmgr-sig" style={{ fontFamily: fam, fontStyle: italic ? 'italic' : undefined }}>{clean || 'Your name'}</span>
          <span className="sigmgr-ini" style={{ fontFamily: fam, fontStyle: italic ? 'italic' : undefined }}>{initials || 'AB'}</span></button>)}
      </div> : <div className="sigmgr-draw">
        <Pad w={960} h={240} label="Draw Signature" onInk={setSigPad} />
        <Pad w={480} h={240} label="Draw Initials" onInk={setIniPad} />
        <small className="muted">Use your mouse, or your finger on a phone or tablet.</small>
      </div>}
      <p className="small muted">By selecting {confirmLabel}, I agree that this signature and these initials are the electronic representation of my signature and initials for all purposes when I use them on documents, the same as pen-and-paper.</p>
      <div className="sigmgr-foot"><button className="btn sigmgr-adopt" disabled={!ready || busy} onClick={adopt}>{confirmLabel}</button></div>
    </div>
  </div>;
}
