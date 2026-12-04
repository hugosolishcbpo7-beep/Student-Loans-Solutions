/**
 * Dimensional data chart — hexagonal metal columns on a holographic platform, heights driven by REAL values
 * passed in from the API (no decorative data). Rendered through the shared stage (no extra WebGL context).
 */
import * as THREE from 'three';
import { getStage, lightRig, type StageView } from './stage';

export interface Datum { label: string; value: number; color?: string }
const TONE: Record<string, string> = { gold: '#d4a73a', cyan: '#28e0ff', blue: '#3a7bff', ok: '#3ddc97', warn: '#ffb020', bad: '#ff4d6d', violet: '#a78bfa' };
export const toneColor = (c?: string) => TONE[c ?? 'gold'] ?? c ?? TONE.gold;

export class Chart3D {
  private view: StageView; private bars: { mesh: THREE.Mesh; cap: THREE.Mesh; target: number; cur: number }[] = []; private root = new THREE.Group();
  constructor(host: HTMLElement, data: Datum[], reducedMotion = false) {
    const scene = new THREE.Scene(); lightRig(scene); scene.add(this.root);
    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 60);
    const n = Math.max(1, data.length); const span = Math.min(7, n * 1.15);
    camera.position.set(0, 3.4, span + 4.2); camera.lookAt(0, 0.7, 0);
    // platform: metal disc + hex grid glow + rim ring
    const plat = new THREE.Mesh(new THREE.CylinderGeometry(span * 0.62 + 0.8, span * 0.62 + 0.95, 0.16, 6), new THREE.MeshStandardMaterial({ color: 0x0c1430, metalness: 0.9, roughness: 0.35 }));
    plat.position.y = -0.08; this.root.add(plat);
    const grid = new THREE.Mesh(new THREE.CircleGeometry(span * 0.62 + 0.75, 6), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uTime: { value: 0 } },
      vertexShader: 'varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: `uniform float uTime; varying vec2 vP; float hd(vec2 p){ p=abs(p); return max(dot(p, normalize(vec2(1.,1.732))), p.x); }
        void main(){ vec2 r=vec2(1.,1.732), h=r*.5; vec2 uv=vP*3.; vec2 a=mod(uv,r)-h, b=mod(uv-h,r)-h; vec2 g = dot(a,a)<dot(b,b)?a:b;
          float e = smoothstep(.5,.46,hd(g)) - smoothstep(.46,.42,hd(g)); float ring = exp(-pow(length(vP) - mod(uTime*1.2, 6.), 2.)*6.);
          gl_FragColor = vec4(vec3(.16,.88,1.) * (e*.35 + ring*.5*e) + vec3(.83,.65,.23)*ring*.15, (e*.5+ring*.3)*smoothstep(6.,1.,length(vP))); }` }));
    grid.rotation.x = -Math.PI / 2; grid.position.y = 0.005; this.root.add(grid);
    const max = Math.max(1, ...data.map((d) => d.value));
    data.forEach((d, i) => {
      const x = n === 1 ? 0 : -span / 2 + (i / (n - 1)) * span; const z = -Math.sin((i / Math.max(1, n - 1)) * Math.PI) * 0.6;
      const color = new THREE.Color(toneColor(d.color));
      const g = new THREE.CylinderGeometry(0.34, 0.34, 1, 6); g.translate(0, 0.5, 0);
      const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: color.clone().lerp(new THREE.Color('#d4a73a'), 0.35), metalness: 1, roughness: 0.28, emissive: color, emissiveIntensity: 0.12 }));
      mesh.position.set(x, 0, z); mesh.scale.y = 0.001; this.root.add(mesh);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.05, 6), new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 2.2 }));
      cap.position.set(x, 0, z); this.root.add(cap);
      this.bars.push({ mesh, cap, target: Math.max(0.04, (d.value / max) * 2.6), cur: reducedMotion ? Math.max(0.04, (d.value / max) * 2.6) : 0.001 });
    });
    this.view = getStage().add(host, scene, camera, (t, dt) => {
      (grid.material as THREE.ShaderMaterial).uniforms.uTime.value = t;
      this.root.rotation.y = Math.sin(t * 0.25) * 0.18;
      for (const b of this.bars) { b.cur += (b.target - b.cur) * Math.min(1, dt * 3 || 1); b.mesh.scale.y = b.cur; b.cap.position.y = b.cur + 0.025; }
    }, reducedMotion);
  }
  dispose() { getStage().remove(this.view); }
}
