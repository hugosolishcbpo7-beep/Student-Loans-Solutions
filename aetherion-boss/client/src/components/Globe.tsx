import { useEffect, useRef, useState } from 'react';
import { CommandScene, webglAvailable, type NetNode, type SceneConfig } from '../three/CommandScene';
import { useApp } from '../state';

/** React wrapper for the command scene. Falls back to an accessible node list when WebGL or 3D is unavailable. */
export function Globe({ nodes, config, onSelect, kinds, focusId, height = '100%' }: {
  nodes: NetNode[]; config?: SceneConfig; onSelect?: (n: NetNode | null) => void; kinds?: NetNode['kind'][]; focusId?: string | null; height?: number | string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<CommandScene | null>(null);
  const { quality, reducedMotion, onEvent } = useApp();
  const [hover, setHover] = useState<NetNode | null>(null);
  const [failed, setFailed] = useState(false); const [lost, setLost] = useState(false);
  const can3d = quality !== 'off' && webglAvailable() && !failed && !lost;

  useEffect(() => {
    if (!can3d || !host.current) return;
    try {
      const s = new CommandScene(host.current, config ?? {}, quality === 'high' ? 'high' : 'low', reducedMotion);
      s.onSelect = (n) => onSelect?.(n); s.onHover = setHover; s.onContextLost = () => setLost(true);
      scene.current = s;
      (host.current as any).__aethScene = s; // read-only handle for automated UI tests
      return () => { s.dispose(); scene.current = null; };
    } catch (e) { console.error('3D renderer failed', e); setFailed(true); }
  }, [can3d, quality]);  
  useEffect(() => { scene.current?.setNodes(nodes); }, [nodes, can3d, quality]);
  useEffect(() => { if (config) scene.current?.setConfig(config); }, [config]);
  useEffect(() => { scene.current?.setReducedMotion(reducedMotion); }, [reducedMotion]);
  useEffect(() => { if (kinds) scene.current?.setVisibleKinds(kinds); }, [kinds]);
  useEffect(() => { if (focusId !== undefined) scene.current?.focus(focusId); }, [focusId]);
  useEffect(() => onEvent((e) => {
    const t: string = e.type;
    scene.current?.pulse(t.startsWith('lead') || t.startsWith('record') ? 'lead' : t.startsWith('ai') ? 'ai' : t.startsWith('security') ? 'security' : t.startsWith('payment') || t.startsWith('finance') ? 'finance' : t.startsWith('workflow') ? 'workflow' : 'generic');
  }), [onEvent]);

  if (!can3d) {
    return (
      <div className="globe-fallback" style={{ height }}>
        <p className="muted">{quality === 'off' ? '3D rendering is turned off.' : lost ? 'The graphics processor reset the 3D view — showing the network as a list.' : 'WebGL is unavailable on this device — showing the network as a list.'}</p>
        {lost && <button className="btn sm" onClick={() => setLost(false)}>Restart 3D view</button>}
        <ul>{nodes.filter((n) => !kinds || kinds.includes(n.kind)).map((n) => <li key={n.id}><button className="link" onClick={() => onSelect?.(n)}>{n.label}</button> <span className="muted">{n.kind}{n.sub ? ` · ${n.sub}` : ''}</span></li>)}</ul>
      </div>
    );
  }
  return (
    <div className="globe-host" style={{ height }}>
      <div ref={host} className="globe-canvas" />
      <div className="globe-controls" role="group" aria-label="3D view controls">
        <button onClick={() => scene.current?.zoom(0.85)} aria-label="Zoom in">＋</button>
        <button onClick={() => scene.current?.zoom(1.18)} aria-label="Zoom out">－</button>
      </div>
      {hover && <div className="globe-hover">{hover.label}<span>{hover.kind}{hover.sub ? ` · ${hover.sub}` : ''}</span></div>}
    </div>
  );
}
