/**
 * Small dimensional module glyphs used across the application (headers, login, loading).
 * Each is a real WebGL scene with lighting and metallic materials — one shared visual language.
 */
import * as THREE from 'three';
import { getStage, lightRig, type StageView } from './stage';

export type GlyphKind = 'emblem' | 'shield' | 'swarm' | 'ledger' | 'designer' | 'network' | 'workforce' | 'crm' | 'academy' | 'bpo' | 'portal' | 'agreement';

const GOLD = new THREE.Color('#d4a73a'), CYAN = new THREE.Color('#28e0ff'), BLUE = new THREE.Color('#1f6bff');
const metal = (c: THREE.Color, e = 0.15) => new THREE.MeshStandardMaterial({ color: c, metalness: 1, roughness: 0.25, emissive: c, emissiveIntensity: e });
const glow = (c: THREE.Color) => new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 2.4, metalness: 0.4, roughness: 0.3 });

function build(kind: GlyphKind): { root: THREE.Group; tick: (t: number) => void } {
  const root = new THREE.Group();
  const ring = (r: number, c: THREE.Color, tilt: number) => { const m = new THREE.Mesh(new THREE.TorusGeometry(r, 0.035, 12, 96), glow(c)); m.rotation.x = tilt; root.add(m); return m; };
  switch (kind) {
    case 'emblem': { // Aetherion "A": beveled triangular frame (chrome outer, gold inner) with a blue energy core and gold orbital rings
      const tri = (r: number) => { const sh = new THREE.Shape(); for (let i = 0; i < 3; i++) { const a = Math.PI / 2 + (i * 2 * Math.PI) / 3; if (i) sh.lineTo(Math.cos(a) * r, Math.sin(a) * r); else sh.moveTo(Math.cos(a) * r, Math.sin(a) * r); } sh.closePath(); return sh; };
      const frame = (outer: number, inner: number, depth: number, mat: THREE.Material) => {
        const sh = tri(outer); sh.holes.push(new THREE.Path(tri(inner).getPoints().reverse()));
        const g = new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: true, bevelThickness: 0.06, bevelSize: 0.05, bevelSegments: 3 }); g.center();
        return new THREE.Mesh(g, mat);
      };
      const chrome = new THREE.MeshStandardMaterial({ color: new THREE.Color('#dfe8f5'), metalness: 1, roughness: 0.12, emissive: BLUE, emissiveIntensity: 0.08 });
      const outer = frame(1.15, 0.86, 0.18, chrome); root.add(outer);
      const inner = frame(0.78, 0.6, 0.24, metal(GOLD, 0.22)); inner.position.z = 0.04; root.add(inner);
      const core = new THREE.Mesh(new THREE.SphereGeometry(0.2, 32, 32), glow(new THREE.Color('#3aa0ff'))); core.position.y = -0.06; root.add(core);
      const halo = new THREE.Mesh(new THREE.SphereGeometry(0.3, 32, 32), new THREE.MeshBasicMaterial({ color: CYAN, transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false })); halo.position.copy(core.position); root.add(halo);
      const r1 = new THREE.Mesh(new THREE.TorusGeometry(1.35, 0.045, 16, 120), metal(GOLD, 0.6)); r1.rotation.set(1.25, 0.25, 0); root.add(r1);
      const r2 = new THREE.Mesh(new THREE.TorusGeometry(1.2, 0.025, 12, 120), metal(GOLD, 0.8)); r2.rotation.set(1.4, -0.35, 0.3); root.add(r2);
      return { root, tick: (t) => { root.rotation.y = Math.sin(t * 0.5) * 0.5; r1.rotation.z = t * 0.45; r2.rotation.z = -t * 0.3; const s = 1 + Math.sin(t * 2.2) * 0.12; halo.scale.setScalar(s); } };
    }
    case 'shield': { // Sentinel diamond-shaped shield
      const s = new THREE.Mesh(new THREE.OctahedronGeometry(0.9, 0), metal(BLUE, 0.3)); s.scale.set(0.8, 1.15, 0.35); root.add(s);
      const inner = new THREE.Mesh(new THREE.OctahedronGeometry(0.45, 0), glow(CYAN)); inner.scale.set(0.8, 1.15, 0.5); root.add(inner);
      const r = ring(1.2, GOLD, Math.PI / 2);
      return { root, tick: (t) => { root.rotation.y = Math.sin(t * 0.8) * 0.6; r.rotation.z = t * 0.4; } };
    }
    case 'swarm': { // Helios with orbiting agents
      const sun = new THREE.Mesh(new THREE.IcosahedronGeometry(0.45, 2), glow(GOLD)); root.add(sun);
      const agents = Array.from({ length: 8 }, (_, i) => { const m = new THREE.Mesh(new THREE.OctahedronGeometry(0.11), glow(i % 2 ? CYAN : BLUE)); root.add(m); return m; });
      ring(1.05, CYAN, Math.PI / 2.2);
      return { root, tick: (t) => agents.forEach((a, i) => { const ang = t * (0.5 + i * 0.07) + (i / 8) * Math.PI * 2, tilt = (i % 3) * 0.6; a.position.set(Math.cos(ang) * 1.05, Math.sin(ang) * Math.sin(tilt) * 1.05, Math.sin(ang) * Math.cos(tilt) * 1.05); a.rotation.y = t * 2; }) };
    }
    case 'ledger': { // stacked gold discs (balanced ledger)
      const discs = [0, 1, 2, 3].map((i) => { const d = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 0.12, 48), metal(i % 2 ? GOLD : new THREE.Color('#b8862a'), 0.2)); d.position.y = -0.4 + i * 0.27; root.add(d); return d; });
      const r = ring(1.1, CYAN, Math.PI / 2);
      return { root, tick: (t) => { discs.forEach((d, i) => (d.rotation.y = t * (0.3 + i * 0.1))); r.position.y = Math.sin(t) * 0.3; } };
    }
    case 'designer': { // modular cubes assembling
      const cubes = Array.from({ length: 8 }, (_, i) => { const c = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), i === 0 ? glow(CYAN) : metal(GOLD, 0.12)); root.add(c); return c; });
      return { root, tick: (t) => cubes.forEach((c, i) => { const s = 0.3 + 0.08 * Math.sin(t * 1.5 + i); c.position.set(((i & 1) ? 1 : -1) * s, ((i & 2) ? 1 : -1) * s, ((i & 4) ? 1 : -1) * s); c.rotation.set(t * 0.3, t * 0.4, 0); root.rotation.y = t * 0.3; }) };
    }
    case 'workforce': { // team nodes around a core
      const core = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 0.8, 6), metal(GOLD, 0.2)); root.add(core);
      const people = Array.from({ length: 6 }, (_, i) => { const p = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 16), glow(i % 2 ? CYAN : BLUE)); p.position.set(Math.cos((i / 6) * Math.PI * 2), 0, Math.sin((i / 6) * Math.PI * 2)); root.add(p); return p; });
      return { root, tick: (t) => { root.rotation.y = t * 0.4; people.forEach((p, i) => (p.position.y = Math.sin(t * 2 + i) * 0.15)); } };
    }
    case 'crm': { // contact constellation
      const hub = new THREE.Mesh(new THREE.DodecahedronGeometry(0.4), metal(GOLD, 0.2)); root.add(hub);
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i < 10; i++) { const v = new THREE.Vector3().randomDirection().multiplyScalar(1.05); pts.push(new THREE.Vector3(), v); const m = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 12), glow(CYAN)); m.position.copy(v); root.add(m); }
      root.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: CYAN, transparent: true, opacity: 0.5 })));
      return { root, tick: (t) => { root.rotation.y = t * 0.35; root.rotation.x = Math.sin(t * 0.3) * 0.3; } };
    }
    case 'academy': { // MCA Academy: open book of gold pages, floating mortarboard diamond, orbiting knowledge star
      const page = (dir: number) => { const g = new THREE.BoxGeometry(0.75, 0.04, 0.95); g.translate(dir * 0.375, 0, 0); const m = new THREE.Mesh(g, metal(GOLD, 0.18)); m.rotation.z = dir * 0.28; return m; };
      const book = new THREE.Group(); book.add(page(1), page(-1)); book.position.y = -0.45; root.add(book);
      const spine = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.95, 16), glow(CYAN)); spine.rotation.x = Math.PI / 2; spine.position.y = -0.45; root.add(spine);
      const cap = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.06, 0.85), metal(new THREE.Color('#1b2f6b'), 0.25)); cap.rotation.y = Math.PI / 4; cap.position.y = 0.45; root.add(cap);
      const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.28, 0.22, 24), metal(new THREE.Color('#1b2f6b'), 0.2)); crown.position.y = 0.33; root.add(crown);
      const tassel = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 12), glow(GOLD)); root.add(tassel);
      const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.1), glow(CYAN)); root.add(star);
      return { root, tick: (t) => { root.rotation.y = Math.sin(t * 0.4) * 0.7; cap.position.y = 0.45 + Math.sin(t * 1.4) * 0.05; crown.position.y = cap.position.y - 0.12; tassel.position.set(0.42, cap.position.y - 0.12 + Math.sin(t * 2.4) * 0.04, 0.42); star.position.set(Math.cos(t * 1.2) * 1.05, Math.sin(t * 0.8) * 0.3, Math.sin(t * 1.2) * 1.05); star.rotation.y = t * 3; } };
    }
    case 'bpo': { // BPO: three stacked queue rings with work packets flowing between levels
      const levels = [-0.45, 0, 0.45].map((y, i) => { const r = new THREE.Mesh(new THREE.TorusGeometry(0.8 - i * 0.15, 0.05, 12, 64), metal(i === 1 ? GOLD : new THREE.Color('#b8862a'), 0.25)); r.rotation.x = Math.PI / 2; r.position.y = y; root.add(r); return r; });
      const packets = Array.from({ length: 9 }, (_, i) => { const p = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 0.12), glow(i % 3 === 0 ? GOLD : CYAN)); root.add(p); return p; });
      return { root, tick: (t) => { root.rotation.y = t * 0.25; packets.forEach((p, i) => { const lv = i % 3; const a = t * (0.9 - lv * 0.2) + (i / 9) * Math.PI * 2; const rr = 0.8 - lv * 0.15; p.position.set(Math.cos(a) * rr, levels[lv].position.y + 0.08, Math.sin(a) * rr); p.rotation.set(t, t * 1.3, 0); }); } };
    }
    case 'portal': { // Portal: gold gateway arch with a shimmering light sheet
      const arch = new THREE.Mesh(new THREE.TorusGeometry(0.85, 0.09, 20, 80, Math.PI), metal(GOLD, 0.25)); root.add(arch);
      const posts = [-0.85, 0.85].map((x) => { const p = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.9, 0.18), metal(GOLD, 0.2)); p.position.set(x, -0.45, 0); root.add(p); return p; });
      void posts;
      const sheet = new THREE.Mesh(new THREE.CircleGeometry(0.76, 48, 0, Math.PI), new THREE.MeshBasicMaterial({ color: CYAN, transparent: true, opacity: 0.25, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false })); root.add(sheet);
      const lower = new THREE.Mesh(new THREE.PlaneGeometry(1.52, 0.9), sheet.material); lower.position.y = -0.45; root.add(lower);
      const key = new THREE.Mesh(new THREE.OctahedronGeometry(0.16), glow(GOLD)); root.add(key);
      return { root, tick: (t) => { root.rotation.y = Math.sin(t * 0.5) * 0.6; (sheet.material as THREE.MeshBasicMaterial).opacity = 0.18 + Math.sin(t * 2) * 0.08; key.position.set(0, Math.sin(t * 1.3) * 0.3, Math.cos(t * 1.3) * 0.3); key.rotation.y = t * 2; } };
    }
    case 'agreement': { // Agreement: document slab, gold wax seal and a signing stylus tracing a signature
      const doc = new THREE.Mesh(new THREE.BoxGeometry(1.0, 1.3, 0.05), metal(new THREE.Color('#dfe8f5'), 0.06)); root.add(doc);
      for (let i = 0; i < 5; i++) { const l = new THREE.Mesh(new THREE.BoxGeometry(0.7 - (i === 4 ? 0.3 : 0), 0.035, 0.02), glow(CYAN)); l.position.set(-0.05 - (i === 4 ? 0.15 : 0), 0.42 - i * 0.16, 0.04); root.add(l); }
      const seal = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.07, 32), metal(GOLD, 0.4)); seal.rotation.x = Math.PI / 2; seal.position.set(0.3, -0.45, 0.06); root.add(seal);
      const pen = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.6, 16), metal(GOLD, 0.2)); root.add(pen);
      return { root, tick: (t) => { root.rotation.y = Math.sin(t * 0.5) * 0.45; const k = (t * 0.6) % 1; pen.position.set(-0.35 + k * 0.5, -0.4 + Math.sin(k * 18) * 0.05 + 0.3, 0.2); pen.rotation.set(0, 0, 0.5); seal.rotation.z = t; } };
    }
    default: { // network globe
      const g = new THREE.Mesh(new THREE.SphereGeometry(0.75, 48, 48), metal(GOLD, 0.15)); root.add(g);
      const r1 = ring(1.1, CYAN, 1.2), r2 = ring(1.25, BLUE, -0.6);
      return { root, tick: (t) => { g.rotation.y = t * 0.4; r1.rotation.z = t * 0.6; r2.rotation.z = -t * 0.4; } };
    }
  }
}

export class Glyph {
  private view: StageView;
  constructor(host: HTMLElement, kind: GlyphKind, reducedMotion = false) {
    const scene = new THREE.Scene(); lightRig(scene);
    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 50); camera.position.set(0, 0.4, 5);
    const g = build(kind); scene.add(g.root);
    this.view = getStage().add(host, scene, camera, (t) => g.tick(t), reducedMotion);
  }
  dispose() { getStage().remove(this.view); }
}
