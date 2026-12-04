/**
 * AETHERION PRISM CORE — the Aetherion BOSS command scene (real-time WebGL, Three.js + custom GLSL).
 *
 *  ▲ Aetherion "A" prism: beveled chrome/gold triangular frame enclosing the planet, vertex energy cores and conduits
 *  ● Gold planet: PBR metal + custom hex-lattice shell (land cells glow gold, ocean lattice cyan) + scan band + city lights
 *  ◎ Orbital rings (System Designer config) with flowing energy-dash shaders and comet tracers
 *  ⇡ Business beacons: light pillars whose height reflects real lead counts; selectable gems
 *  ⌒ Flowing network arcs between businesses and platform services; event packets travel along them
 *  ∴ GPU accretion disk (differential rotation in the vertex shader), nebula sky, holographic floor
 *  ✦ Post: bloom + chromatic/vignette/grain pass; cinematic intro; shockwaves for live events
 * Every node is a real entity from /api/mission/network. Quality levels, reduced motion and full disposal supported.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { aetherionEnvironment } from './env';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { CSS2DRenderer, CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { feature } from 'topojson-client';
import land110 from 'world-atlas/land-110m.json';

export interface SceneRing { radius: number; tilt_deg: number; speed: number; color: string }
export interface SceneConfig {
  globe?: { color?: string; metalness?: number; roughness?: number };
  rings?: SceneRing[]; rotation_speed?: number; show_labels?: boolean; node_scale?: number;
}
export interface NetNode { id: string; kind: 'tenant' | 'business' | 'agent' | 'service'; label: string; to: string; sub?: string; metric?: number; tenant_id?: string }
export type Quality = 'high' | 'low';

const DEFAULT_RINGS: SceneRing[] = [
  { radius: 1.45, tilt_deg: 18, speed: 0.25, color: '#d4a73a' },
  { radius: 1.75, tilt_deg: -32, speed: -0.16, color: '#28e0ff' },
  { radius: 2.1, tilt_deg: 62, speed: 0.1, color: '#1f6bff' },
];
const KIND_COLOR: Record<NetNode['kind'], string> = { tenant: '#ffd36b', business: '#28e0ff', agent: '#8fb4ff', service: '#f4c15a' };
const PULSE_COLOR = { lead: '#28e0ff', ai: '#8fb4ff', security: '#ff4d6d', finance: '#ffd36b', workflow: '#8affc1', generic: '#ffffff' } as const;

export { webglAvailable } from './support';
const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967295; };
const latLonToVec = (lat: number, lon: number, r: number) => {
  const phi = (90 - lat) * (Math.PI / 180), th = (lon + 180) * (Math.PI / 180);
  return new THREE.Vector3(-r * Math.sin(phi) * Math.cos(th), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(th));
};

// ───────────── shared GLSL ─────────────
const NOISE = /* glsl */ `
float h3(vec3 p){ p = fract(p*0.3183099+.1); p *= 17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
float vnoise(vec3 x){ vec3 i=floor(x), f=fract(x); f=f*f*(3.-2.*f);
  return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z); }
float fbm(vec3 p){ float a=.5, s=0.; for(int i=0;i<5;i++){ s+=a*vnoise(p); p*=2.03; a*=.5; } return s; }`;

/** Rasterise land polygons to an equirectangular mask (shared by globe texture, hex shell and city lights). */
let landCache: { canvas: HTMLCanvasElement; rings: [number, number][][] } | null = null;
function getLand() {
  if (landCache) return landCache;
  const W = 1024, H = 512, c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  const geo: any = feature(land110 as any, (land110 as any).objects.land);
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H); g.fillStyle = '#fff';
  const rings: [number, number][][] = [];
  for (const f of geo.features) for (const poly of f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates) for (const ring of poly) {
    rings.push(ring); g.beginPath();
    ring.forEach(([lon, lat]: [number, number], i: number) => { const x = ((lon + 180) / 360) * W, y = ((90 - lat) / 180) * H; if (i) g.lineTo(x, y); else g.moveTo(x, y); });
    g.closePath(); g.fill();
  }
  landCache = { canvas: c, rings };
  return landCache;
}
function glowSprite(color: string) {
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d')!;
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.2, color); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

export class CommandScene {
  private renderer: THREE.WebGLRenderer; private labels: CSS2DRenderer;
  private scene = new THREE.Scene(); private camera: THREE.PerspectiveCamera; private controls: OrbitControls;
  private composer: EffectComposer | null = null; private fxPass: ShaderPass | null = null;
  private lastNow = performance.now(); private time = 0;
  private world = new THREE.Group(); private planet = new THREE.Group(); private prism = new THREE.Group();
  private globe!: THREE.Mesh; private shell!: THREE.Mesh;
  private rings: { group: THREE.Group; speed: number; radius: number; mat: THREE.ShaderMaterial; comets: THREE.Mesh[] }[] = [];
  private nodeMeshes: THREE.Mesh[] = []; private nodeGroup = new THREE.Group(); private arcGroup = new THREE.Group();
  private arcs: { curve: THREE.QuadraticBezierCurve3; mat: THREE.ShaderMaterial; from: string; to: string }[] = [];
  private beacons: { mat: THREE.ShaderMaterial; mesh: THREE.Mesh }[] = [];
  private fx: { obj: THREE.Object3D; t: number; life: number; update: (k: number) => void }[] = [];
  private timeUniforms: { value: number }[] = [];
  private raycaster = new THREE.Raycaster(); private pointer = new THREE.Vector2();
  private hovered: THREE.Mesh | null = null; private selected: THREE.Mesh | null = null;
  private frame = 0; private n = 0; private ro: ResizeObserver; private camTarget: THREE.Vector3 | null = null; private introT = 0;
  private visibleKinds = new Set<NetNode['kind']>(['tenant', 'business', 'agent', 'service']);
  private disposed = false; private sprites = new Map<string, THREE.Texture>();
  onSelect: (n: NetNode | null) => void = () => {};
  onHover: (n: NetNode | null) => void = () => {};
  /** Fired when the GPU drops the WebGL context (driver reset, memory pressure). The host shows the 2D fallback. */
  onContextLost: () => void = () => {};
  /** Adaptive quality: resolution scales between these bounds to hold a smooth frame rate. */
  private prMax = 1; private prMin = 0.6; private prScale = 1; private fpsWindow = { frames: 0, start: performance.now() }; private bloomPass: UnrealBloomPass | null = null;
  /** Live render stats for diagnostics and tests. */
  stats = { fps: 0, pixelRatio: 1, bloom: true, contextLost: false };

  constructor(private host: HTMLElement, private cfg: SceneConfig = {}, private quality: Quality = 'high', private reducedMotion = false) {
    this.renderer = new THREE.WebGLRenderer({ antialias: quality === 'high', alpha: true, powerPreference: 'high-performance' });
    this.prMax = Math.min(window.devicePixelRatio, quality === 'high' ? 2 : 1); this.renderer.setPixelRatio(this.prMax);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping; this.renderer.toneMappingExposure = 0.82;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(this.renderer.domElement);
    this.renderer.domElement.setAttribute('aria-label', 'Interactive 3D Aetherion business network'); this.renderer.domElement.tabIndex = 0;
    this.labels = new CSS2DRenderer(); this.labels.domElement.className = 'scene-labels'; host.appendChild(this.labels.domElement);

    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 400);
    this.camera.position.set(0, 1.6, reducedMotion ? 9.4 : 24);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.06, minDistance: 3.5, maxDistance: 18, enablePan: false, rotateSpeed: 0.55 });
    this.controls.autoRotate = !reducedMotion; this.controls.autoRotateSpeed = 0.25;
    this.introT = reducedMotion ? 1 : 0;

    this.scene.environment = aetherionEnvironment(this.renderer);
    this.scene.add(new THREE.AmbientLight(0x1b2a55, 0.7));
    const key = new THREE.DirectionalLight(0xffe2a8, 1.6); key.position.set(4, 3, 5); this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x2a7bff, 2.2); rim.position.set(-5, -1, -4); this.scene.add(rim);
    const core = new THREE.PointLight(0x28e0ff, 3, 6); core.position.set(0, 0, 0); this.scene.add(core);

    this.scene.add(this.world);
    this.world.add(this.planet, this.prism, this.nodeGroup, this.arcGroup);
    this.buildSky(); this.buildPlanet(); this.buildPrism(); this.buildRings(); this.buildDisk();
    if (quality === 'high') this.buildFloor();

    if (quality === 'high') {
      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.bloomPass = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.42, 0.4, 0.9); this.composer.addPass(this.bloomPass);
      this.fxPass = new ShaderPass({
        uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uAmount: { value: 0.0035 } },
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
        fragmentShader: /* glsl */ `uniform sampler2D tDiffuse; uniform float uTime; uniform float uAmount; varying vec2 vUv;
          float rnd(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233))) * 43758.5453); }
          void main(){ vec2 d = vUv - .5; float r = dot(d,d);
            vec4 c = texture2D(tDiffuse, vUv);
            c.r = texture2D(tDiffuse, vUv + d * uAmount * (1. + r * 4.)).r; c.b = texture2D(tDiffuse, vUv - d * uAmount * (1. + r * 4.)).b;
            c.rgb *= smoothstep(1.05, .25, r * 2.2);
            c.rgb += (rnd(vUv * 900. + uTime) - .5) * .018;
            gl_FragColor = c; }`,
      });
      this.timeUniforms.push(this.fxPass.uniforms.uTime);
      this.composer.addPass(this.fxPass);
      this.composer.addPass(new OutputPass());
    }
    const el = this.renderer.domElement;
    el.addEventListener('pointermove', this.onPointerMove); el.addEventListener('click', this.onClick);
    el.addEventListener('webglcontextlost', this.onLost, false);
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(host);
    this.resize(); this.loop();
  }

  private t() { const u = { value: 0 }; this.timeUniforms.push(u); return u; }
  private sprite(color: string) { let s = this.sprites.get(color); if (!s) { s = glowSprite(color); this.sprites.set(color, s); } return s; }

  // ───────────── environment ─────────────
  private buildSky() {
    const sky = new THREE.Mesh(new THREE.SphereGeometry(180, 48, 24), new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, uniforms: { uTime: this.t() },
      vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: /* glsl */ `uniform float uTime; varying vec3 vDir; ${NOISE}
        void main(){ vec3 d = normalize(vDir); float n = fbm(d*2.6 + vec3(0., uTime*.004, 0.)); float n2 = fbm(d*5.1 - vec3(uTime*.003));
          vec3 base = mix(vec3(.004,.008,.025), vec3(.01,.03,.09), smoothstep(-.4,.8,d.y));
          vec3 neb = vec3(.06,.22,.55) * smoothstep(.45,.85,n) + vec3(.5,.32,.06) * smoothstep(.55,.9,n2) * .55;
          gl_FragColor = vec4(base + neb * .55, 1.); }`,
    }));
    this.scene.add(sky);
    const n = this.quality === 'high' ? 3200 : 1200; const pos = new Float32Array(n * 3), ph = new Float32Array(n), sz = new Float32Array(n);
    for (let i = 0; i < n; i++) { const v = new THREE.Vector3().randomDirection().multiplyScalar(60 + Math.random() * 90); pos.set([v.x, v.y, v.z], i * 3); ph[i] = Math.random() * 6.28; sz[i] = 0.6 + Math.random() * 1.8; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aPhase', new THREE.BufferAttribute(ph, 1)); g.setAttribute('aSize', new THREE.BufferAttribute(sz, 1));
    this.scene.add(new THREE.Points(g, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uTime: this.t(), uPR: { value: this.renderer.getPixelRatio() } },
      vertexShader: 'uniform float uTime; uniform float uPR; attribute float aPhase; attribute float aSize; varying float vA; void main(){ vA = .45 + .55*sin(uTime*1.3 + aPhase); gl_PointSize = aSize * uPR * 1.4; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: 'varying float vA; void main(){ float d = length(gl_PointCoord-.5); if(d>.5) discard; gl_FragColor = vec4(vec3(.75,.85,1.) , (1.-d*2.)*vA); }',
    })));
  }

  private buildFloor() {
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uTime: this.t() },
      vertexShader: 'varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: /* glsl */ `uniform float uTime; varying vec2 vP;
        void main(){ float r = length(vP); float a = atan(vP.y, vP.x);
          float rings = smoothstep(.035, 0., abs(fract(r*1.6)-.5)-.47);
          float spokes = smoothstep(.02, 0., abs(fract(a/6.2831853*36.)-.5)-.48) * step(1.2, r);
          vec2 g = abs(fract(vP*.8)-.5); float grid = smoothstep(.02,0.,min(g.x,g.y)-.0)*.25;
          float wave = smoothstep(.25, 0., abs(r - mod(uTime*1.4, 16.)));
          float fade = smoothstep(16., 2., r);
          vec3 col = vec3(.12,.55,1.) * (rings*.55 + spokes*.35 + grid) + vec3(1.,.75,.25) * wave * .6;
          gl_FragColor = vec4(col, (rings*.5 + spokes*.3 + grid + wave*.5) * fade * .3); }`,
    }));
    floor.rotation.x = -Math.PI / 2; floor.position.y = -2.9; this.scene.add(floor);
  }

  // ───────────── planet ─────────────
  private buildPlanet() {
    const { canvas, rings } = getLand(); const W = canvas.width, H = canvas.height;
    const gc = this.cfg.globe ?? {};
    const col = document.createElement('canvas'); col.width = W; col.height = H; const cg = col.getContext('2d')!;
    cg.fillStyle = '#3a2508'; cg.fillRect(0, 0, W, H);
    const tint = document.createElement('canvas'); tint.width = W; tint.height = H; const tg = tint.getContext('2d')!;
    tg.drawImage(canvas, 0, 0); tg.globalCompositeOperation = 'source-in'; tg.fillStyle = '#e0b04a'; tg.fillRect(0, 0, W, H); cg.drawImage(tint, 0, 0);
    const colorTex = new THREE.CanvasTexture(col); colorTex.colorSpace = THREE.SRGBColorSpace; colorTex.anisotropy = 8;
    const seg = this.quality === 'high' ? 128 : 64;
    this.globe = new THREE.Mesh(new THREE.SphereGeometry(1, seg, seg), new THREE.MeshStandardMaterial({ map: colorTex, color: new THREE.Color(gc.color ?? '#c9a043'), metalness: gc.metalness ?? 1, roughness: gc.roughness ?? 0.34, envMapIntensity: 1.15 }));
    this.planet.add(this.globe);

    // Hex-lattice energy shell — unique Aetherion surface
    const mask = new THREE.CanvasTexture(canvas);
    this.shell = new THREE.Mesh(new THREE.SphereGeometry(1.006, seg, seg), new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uTime: this.t(), uMask: { value: mask } },
      vertexShader: 'varying vec2 vUv; varying vec3 vN; varying vec3 vV; void main(){ vUv = uv; vN = normalize(normalMatrix*normal); vec4 mv = modelViewMatrix*vec4(position,1.); vV = -mv.xyz; gl_Position = projectionMatrix*mv; }',
      fragmentShader: /* glsl */ `uniform float uTime; uniform sampler2D uMask; varying vec2 vUv; varying vec3 vN; varying vec3 vV;
        float hexDist(vec2 p){ p = abs(p); return max(dot(p, normalize(vec2(1.,1.732))), p.x); }
        vec4 hexCoords(vec2 uv){ vec2 r = vec2(1.,1.732), h = r*.5; vec2 a = mod(uv,r)-h, b = mod(uv-h,r)-h; vec2 gv = dot(a,a) < dot(b,b) ? a : b; return vec4(gv, uv-gv); }
        float rnd(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
        void main(){
          float lat = (vUv.y - .5) * 3.14159265; float lon = vUv.x * 6.2831853;
          vec2 p = vec2(lon * cos(lat), lat) * 22.;
          vec4 hc = hexCoords(p); float d = hexDist(hc.xy); float edge = smoothstep(.5, .44, d) - smoothstep(.44, .38, d);
          float land = texture2D(uMask, vUv).r;
          float flick = .55 + .45 * sin(uTime * (1.5 + rnd(hc.zw) * 3.) + rnd(hc.zw) * 30.);
          float cell = smoothstep(.36, .0, d) * land * step(.62, rnd(hc.zw)) * flick;
          float scanLat = sin(uTime * .35) * 1.2; float band = exp(-pow((lat - scanLat) * 9., 2.));
          float fres = pow(1. - abs(dot(normalize(vN), normalize(vV))), 2.);
          vec3 gold = vec3(1., .74, .28), cyan = vec3(.16, .88, 1.);
          vec3 col = gold * (edge * land * .55 + cell * .9) + cyan * edge * (1. - land) * .22 + cyan * band * (.25 + edge) * .8;
          float a = (edge * (land * .6 + .2) + cell * .8 + band * .4) * (.55 + fres);
          gl_FragColor = vec4(col, a); }`,
    }));
    this.planet.add(this.shell);

    // Coastlines
    const segs: number[] = [];
    for (const ring of rings) for (let i = 1; i < ring.length; i++) { const a = latLonToVec(ring[i - 1][1], ring[i - 1][0], 1.009), b = latLonToVec(ring[i][1], ring[i][0], 1.009); segs.push(a.x, a.y, a.z, b.x, b.y, b.z); }
    const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(segs, 3));
    this.planet.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x5fe9ff, transparent: true, opacity: 0.6 })));

    // City lights (twinkling points on land)
    const data = canvas.getContext('2d')!.getImageData(0, 0, W, H).data;
    const pts: number[] = [], phase: number[] = []; const step = this.quality === 'high' ? 1.25 : 2.4;
    for (let lat = -84; lat <= 84; lat += step) { const ls = step / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
      for (let lon = -180; lon < 180; lon += ls) { const x = Math.floor(((lon + 180) / 360) * W), y = Math.floor(((90 - lat) / 180) * H);
        if (data[(y * W + x) * 4] > 128 && Math.random() < 0.7) { const v = latLonToVec(lat, lon, 1.012); pts.push(v.x, v.y, v.z); phase.push(Math.random() * 6.28); } } }
    const cgeo = new THREE.BufferGeometry(); cgeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)); cgeo.setAttribute('aPhase', new THREE.Float32BufferAttribute(phase, 1));
    this.planet.add(new THREE.Points(cgeo, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uTime: this.t(), uPR: { value: this.renderer.getPixelRatio() } },
      vertexShader: 'uniform float uTime; uniform float uPR; attribute float aPhase; varying float vA; void main(){ vA = .35 + .65*pow(.5+.5*sin(uTime*2.1 + aPhase*3.), 3.); vec4 mv = modelViewMatrix*vec4(position,1.); gl_PointSize = uPR * 9. / -mv.z; gl_Position = projectionMatrix*mv; }',
      fragmentShader: 'varying float vA; void main(){ float d = length(gl_PointCoord-.5); if(d>.5) discard; gl_FragColor = vec4(1., .82, .45, (1.-d*2.)*vA); }',
    })));

    // Double atmosphere
    const atm = (r: number, c: string, pow: number, k: number) => new THREE.Mesh(new THREE.SphereGeometry(r, 64, 64), new THREE.ShaderMaterial({
      transparent: true, side: THREE.BackSide, blending: THREE.AdditiveBlending, depthWrite: false, uniforms: { c: { value: new THREE.Color(c) } },
      vertexShader: 'varying vec3 vN; varying vec3 vP; void main(){ vN = normalize(normalMatrix*normal); vec4 mv = modelViewMatrix*vec4(position,1.); vP = mv.xyz; gl_Position = projectionMatrix*mv; }',
      fragmentShader: `uniform vec3 c; varying vec3 vN; varying vec3 vP; void main(){ float f = pow(1. - abs(dot(normalize(-vP), vN)), ${pow.toFixed(1)}); gl_FragColor = vec4(c, f*${k.toFixed(2)}); }`,
    }));
    this.planet.add(atm(1.07, '#3ab8ff', 3.0, 0.6), atm(1.2, '#1f4dff', 5.0, 0.28));
  }

  // ───────────── Aetherion prism ─────────────
  private buildPrism() {
    const R = 3.0;
    const tri = (r: number) => { const sh = new THREE.Shape(); for (let i = 0; i < 3; i++) { const a = Math.PI / 2 + (i * 2 * Math.PI) / 3; const x = Math.cos(a) * r, y = Math.sin(a) * r; if (i) sh.lineTo(x, y); else sh.moveTo(x, y); } sh.closePath(); return sh; };
    const frame = (outer: number, inner: number, depth: number, mat: THREE.Material) => { const sh = tri(outer); sh.holes.push(new THREE.Path(tri(inner).getPoints().reverse()));
      const g = new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.04, bevelSegments: 3, curveSegments: 1 }); g.center(); return new THREE.Mesh(g, mat); };
    const chrome = new THREE.MeshStandardMaterial({ color: 0xb9c6da, metalness: 1, roughness: 0.2, envMapIntensity: 0.85 });
    const gold = new THREE.MeshStandardMaterial({ color: 0xc8962e, metalness: 1, roughness: 0.28, emissive: 0x3d2a08, emissiveIntensity: 0.3 });
    const outer = frame(R, R - 0.2, 0.14, chrome); const inner = frame(R - 0.28, R - 0.38, 0.2, gold);
    this.prism.add(outer, inner);
    // energy edge glow
    const edgePts: THREE.Vector3[] = []; for (let i = 0; i <= 3; i++) { const a = Math.PI / 2 + (i * 2 * Math.PI) / 3; edgePts.push(new THREE.Vector3(Math.cos(a) * (R - 0.33), Math.sin(a) * (R - 0.33), 0.12)); }
    const edgeCurve = new THREE.CatmullRomCurve3(edgePts, false, 'catmullrom', 0);
    const flow = this.flowMaterial('#28e0ff', '#ffffff', 0.35, 6);
    this.prism.add(new THREE.Mesh(new THREE.TubeGeometry(edgeCurve, 240, 0.012, 6, false), flow));
    // vertex cores + conduits to the planet
    for (let i = 0; i < 3; i++) {
      const a = Math.PI / 2 + (i * 2 * Math.PI) / 3; const v = new THREE.Vector3(Math.cos(a) * (R - 0.33), Math.sin(a) * (R - 0.33), 0);
      const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(0.09, 2), new THREE.MeshStandardMaterial({ color: 0x9fe9ff, emissive: 0x28e0ff, emissiveIntensity: 3 })); orb.position.copy(v); this.prism.add(orb);
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.sprite('#28e0ff'), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.7 })); sp.scale.setScalar(0.6); sp.position.copy(v); this.prism.add(sp);
      const conduit = new THREE.QuadraticBezierCurve3(v.clone(), v.clone().multiplyScalar(0.55).add(new THREE.Vector3(0, 0, 0.6)), v.clone().setLength(1.05));
      this.prism.add(new THREE.Mesh(new THREE.TubeGeometry(conduit, 64, 0.008, 6, false), this.flowMaterial('#ffd36b', '#ffffff', 0.25, 3, true)));
    }
  }

  /** Flowing energy material: bright dashes travel along the geometry's u coordinate. */
  private flowMaterial(base: string, head: string, baseAlpha: number, dashes: number, reverse = false) {
    return new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uTime: this.t(), uBase: { value: new THREE.Color(base) }, uHead: { value: new THREE.Color(head) }, uA: { value: baseAlpha }, uN: { value: dashes }, uDir: { value: reverse ? -1 : 1 }, uBurst: { value: -10 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: /* glsl */ `uniform float uTime; uniform vec3 uBase; uniform vec3 uHead; uniform float uA; uniform float uN; uniform float uDir; uniform float uBurst; varying vec2 vUv;
        void main(){ float x = fract(vUv.x * uN - uTime * .35 * uDir); float dash = smoothstep(.0, .85, x) * smoothstep(1., .9, x);
          float burstPos = (uTime - uBurst) * .9; float burst = smoothstep(.08, 0., abs(vUv.x - burstPos)) * step(0., burstPos) * step(burstPos, 1.1);
          vec3 c = mix(uBase, uHead, pow(dash, 6.)) ; float a = uA * .35 + dash * uA + burst * 1.4;
          gl_FragColor = vec4(c + uHead * burst, a); }`,
    });
  }

  // ───────────── rings & disk ─────────────
  private buildRings() {
    for (const r of this.rings) { this.world.remove(r.group); r.group.traverse((o: any) => { o.geometry?.dispose?.(); }); }
    this.rings = [];
    for (const rc of this.cfg.rings?.length ? this.cfg.rings : DEFAULT_RINGS) {
      const group = new THREE.Group(); group.rotation.x = THREE.MathUtils.degToRad(rc.tilt_deg); group.rotation.z = THREE.MathUtils.degToRad(rc.tilt_deg * 0.35);
      const mat = this.flowMaterial(rc.color, '#ffffff', 0.55, Math.round(rc.radius * 9));
      const torus = new THREE.Mesh(new THREE.TorusGeometry(rc.radius, 0.007, 8, 320), mat); torus.rotation.x = Math.PI / 2; group.add(torus);
      const halo = new THREE.Mesh(new THREE.TorusGeometry(rc.radius, 0.03, 8, 200), new THREE.MeshBasicMaterial({ color: rc.color, transparent: true, opacity: 0.07, blending: THREE.AdditiveBlending, depthWrite: false })); halo.rotation.x = Math.PI / 2; group.add(halo);
      const comets: THREE.Mesh[] = [];
      for (let i = 0; i < 2; i++) { const c = new THREE.Mesh(new THREE.SphereGeometry(0.022, 12, 12), new THREE.MeshBasicMaterial({ color: 0xffffff })); const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.sprite(rc.color), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true })); s.scale.setScalar(0.35); c.add(s); group.add(c); comets.push(c); }
      this.world.add(group); this.rings.push({ group, speed: rc.speed, radius: rc.radius, mat, comets });
    }
  }
  private buildDisk() {
    const n = this.quality === 'high' ? 7000 : 1800;
    const r = new Float32Array(n), a = new Float32Array(n), y = new Float32Array(n), m = new Float32Array(n), pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { r[i] = 1.35 + Math.pow(Math.random(), 1.6) * 2.4; a[i] = Math.random() * Math.PI * 2; y[i] = (Math.random() - 0.5) * 0.08 * r[i]; m[i] = Math.random(); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aR', new THREE.BufferAttribute(r, 1)); g.setAttribute('aA', new THREE.BufferAttribute(a, 1)); g.setAttribute('aY', new THREE.BufferAttribute(y, 1)); g.setAttribute('aM', new THREE.BufferAttribute(m, 1));
    const disk = new THREE.Points(g, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uTime: this.t(), uPR: { value: this.renderer.getPixelRatio() } },
      vertexShader: /* glsl */ `uniform float uTime; uniform float uPR; attribute float aR; attribute float aA; attribute float aY; attribute float aM; varying vec3 vC; varying float vA;
        void main(){ float ang = aA + uTime * .55 / pow(aR, 1.5); vec3 p = vec3(cos(ang)*aR, aY + sin(uTime*.7 + aA*5.)*.015, sin(ang)*aR);
          vC = mix(vec3(1., .72, .3), vec3(.2, .7, 1.), smoothstep(1.4, 3.6, aR) * .8 + aM * .2); vA = smoothstep(3.8, 1.5, aR) * (.18 + aM * .3);
          vec4 mv = modelViewMatrix * vec4(p, 1.); gl_PointSize = uPR * (5. + aM * 6.) / -mv.z; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: 'varying vec3 vC; varying float vA; void main(){ float d = length(gl_PointCoord-.5); if(d>.5) discard; gl_FragColor = vec4(vC, (1.-d*2.)*vA); }',
    }));
    disk.rotation.x = 0.32; disk.rotation.z = -0.12; disk.frustumCulled = false; this.world.add(disk);
  }

  setConfig(cfg: SceneConfig) {
    this.cfg = cfg;
    const m = this.globe.material as THREE.MeshStandardMaterial;
    if (cfg.globe?.color) m.color.set(cfg.globe.color);
    if (cfg.globe?.metalness !== undefined) m.metalness = cfg.globe.metalness;
    if (cfg.globe?.roughness !== undefined) m.roughness = cfg.globe.roughness;
    const nodes = this.nodeMeshes.map((x) => x.userData.node as NetNode);
    this.buildRings(); this.setNodes(nodes);
  }

  // ───────────── nodes ─────────────
  setNodes(nodes: NetNode[]) {
    for (const mm of this.nodeMeshes) { mm.userData.label.removeFromParent(); mm.removeFromParent(); }
    for (const b of this.beacons) b.mesh.removeFromParent();
    this.nodeGroup.clear(); this.arcGroup.clear(); this.nodeMeshes = []; this.arcs = []; this.beacons = [];
    const scale = this.cfg.node_scale ?? 1;
    const gem = (n: NetNode, parent: THREE.Object3D, pos: THREE.Vector3) => {
      const color = new THREE.Color(KIND_COLOR[n.kind]);
      const s = n.kind === 'business' ? 0.035 : n.kind === 'tenant' ? 0.06 : 0.045;
      const geo = n.kind === 'agent' ? new THREE.OctahedronGeometry(s) : n.kind === 'service' ? new THREE.TetrahedronGeometry(s * 1.4) : n.kind === 'tenant' ? new THREE.DodecahedronGeometry(s) : new THREE.IcosahedronGeometry(s, 1);
      const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 2.4, metalness: 0.5, roughness: 0.2 }));
      mesh.position.copy(pos); mesh.scale.setScalar(scale);
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.sprite(KIND_COLOR[n.kind]), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.8 }));
      sp.scale.setScalar(s * 9); sp.raycast = () => {}; mesh.add(sp);
      const div = document.createElement('div'); div.className = `node-label node-${n.kind}`; div.textContent = n.label;
      const label = new CSS2DObject(div); label.position.set(0, s * 2.2 + 0.05, 0); label.visible = this.cfg.show_labels ?? true; mesh.add(label);
      mesh.userData = { node: n, label, baseScale: scale };
      parent.add(mesh); this.nodeMeshes.push(mesh); return mesh;
    };
    const byKind = (k: NetNode['kind']) => nodes.filter((n) => n.kind === k);
    const ringSlot = (idx: number, i: number, count: number) => { const r = this.rings[idx % this.rings.length]; const a = (i / Math.max(1, count)) * Math.PI * 2 + idx; return { group: r.group, pos: new THREE.Vector3(Math.cos(a) * r.radius, 0, Math.sin(a) * r.radius) }; };
    // Businesses: beacons rising from the planet surface; height = log(leads)
    const maxMetric = Math.max(1, ...byKind('business').map((b) => b.metric ?? 0));
    const businessGems = byKind('business').map((n) => {
      const lat = -45 + hash(n.id) * 100, lon = -180 + hash(n.id + 'x') * 360;
      const base = latLonToVec(lat, lon, 1.0); const h = 0.18 + 0.42 * (Math.log1p(n.metric ?? 0) / Math.log1p(maxMetric));
      const pillarMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
        uniforms: { uTime: this.t(), uC: { value: new THREE.Color('#28e0ff') }, uPhase: { value: hash(n.id) * 6.28 } },
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
        fragmentShader: 'uniform float uTime; uniform vec3 uC; uniform float uPhase; varying vec2 vUv; void main(){ float a = pow(1.-vUv.y, 1.6) * (.55 + .25*sin(uTime*3. + uPhase + vUv.y*14.)); gl_FragColor = vec4(uC + vec3(.4)*(1.-vUv.y), a*.8); }' });
      const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.014, h, 10, 1, true), pillarMat);
      const up = base.clone().normalize(); pillar.position.copy(base.clone().add(up.clone().multiplyScalar(h / 2))); pillar.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), up);
      this.planet.add(pillar); this.beacons.push({ mat: pillarMat, mesh: pillar });
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.02, 0.028, 32), new THREE.MeshBasicMaterial({ color: 0x28e0ff, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, depthWrite: false }));
      ring.position.copy(base.clone().multiplyScalar(1.003)); ring.lookAt(base.clone().multiplyScalar(2)); this.planet.add(ring); this.beacons.push({ mat: pillarMat, mesh: ring });
      return gem(n, this.planet, base.clone().add(up.multiplyScalar(h + 0.03)));
    });
    byKind('tenant').forEach((n, i, a) => { const s = ringSlot(0, i, a.length); gem(n, s.group, s.pos); });
    byKind('agent').forEach((n, i, a) => { const s = ringSlot(1, i, a.length); gem(n, s.group, s.pos); });
    // services sit on the prism frame (platform services = the Aetherion structure itself)
    const services = byKind('service').map((n, i, a) => {
      const t = (i + 0.5) / a.length * 3; const e = Math.floor(t), f = t - e; const R = 2.67;
      const v0 = new THREE.Vector3(Math.cos(Math.PI / 2 + e * 2.0944) * R, Math.sin(Math.PI / 2 + e * 2.0944) * R, 0.22);
      const v1 = new THREE.Vector3(Math.cos(Math.PI / 2 + (e + 1) * 2.0944) * R, Math.sin(Math.PI / 2 + (e + 1) * 2.0944) * R, 0.22);
      return gem(n, this.prism, v0.lerp(v1, f));
    });
    // flowing arcs: each business ↔ CRM & Finance services (shared platform services)
    const targets = services.filter((s) => ['service:crm', 'service:finance'].includes(s.userData.node.id));
    for (const b of businessGems) for (const s of targets.length ? targets : services.slice(0, 2)) this.addArc(b, s);
    this.applyFilter();
  }
  private addArc(a: THREE.Mesh, b: THREE.Mesh) {
    // arcs live in world space and are rebuilt each frame from the endpoints' world positions (they move)
    const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3());
    const mat = this.flowMaterial('#ffd36b', '#9ff1ff', 0.22, 2);
    const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 48, 0.0035, 5, false), mat);
    mesh.userData = { a, b }; this.arcGroup.add(mesh);
    this.arcs.push({ curve, mat, from: a.userData.node.id, to: b.userData.node.id });
  }
  private refreshArcs() {
    const wa = new THREE.Vector3(), wb = new THREE.Vector3();
    for (const m of this.arcGroup.children as THREE.Mesh[]) {
      const { a, b } = m.userData; a.getWorldPosition(wa); b.getWorldPosition(wb);
      this.world.worldToLocal(wa); this.world.worldToLocal(wb);
      const mid = wa.clone().add(wb).multiplyScalar(0.5); mid.setLength(Math.max(wa.length(), wb.length()) * 1.18);
      const curve = new THREE.QuadraticBezierCurve3(wa, mid, wb);
      m.geometry.dispose(); m.geometry = new THREE.TubeGeometry(curve, 40, 0.0035, 5, false);
      m.visible = a.visible && b.visible;
    }
  }

  setVisibleKinds(kinds: NetNode['kind'][]) { this.visibleKinds = new Set(kinds); this.applyFilter(); }
  private applyFilter() {
    for (const m of this.nodeMeshes) { const v = this.visibleKinds.has(m.userData.node.kind); m.visible = v; (m.userData.label as CSS2DObject).visible = v && (this.cfg.show_labels ?? true); }
    for (const b of this.beacons) b.mesh.visible = this.visibleKinds.has('business');
  }

  /** A real system event → shockwave at matching nodes and an energy burst along their arcs. */
  pulse(kind: keyof typeof PULSE_COLOR) {
    const color = new THREE.Color(PULSE_COLOR[kind]);
    const targets = this.nodeMeshes.filter((m) => { const n: NetNode = m.userData.node;
      return kind === 'ai' ? n.kind === 'agent' : kind === 'lead' ? n.kind === 'business' : kind === 'security' ? n.id === 'service:security' : kind === 'finance' ? n.id === 'service:finance' : n.kind === 'service'; }).slice(0, 8);
    for (const t of targets) {
      const wp = t.getWorldPosition(new THREE.Vector3());
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.04, 0.055, 48), new THREE.MeshBasicMaterial({ color, transparent: true, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }));
      ring.position.copy(wp); ring.lookAt(wp.clone().multiplyScalar(2)); this.scene.add(ring);
      this.fx.push({ obj: ring, t: 0, life: 1.6, update: (k) => { ring.scale.setScalar(1 + k * 9); (ring.material as THREE.MeshBasicMaterial).opacity = 1 - k; } });
      const flash = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.sprite(PULSE_COLOR[kind]), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
      flash.position.copy(wp); this.scene.add(flash);
      this.fx.push({ obj: flash, t: 0, life: 0.9, update: (k) => { flash.scale.setScalar(0.2 + k * 0.9); flash.material.opacity = 1 - k; } });
      for (const arc of this.arcs) if (arc.from === t.userData.node.id || arc.to === t.userData.node.id) arc.mat.uniforms.uBurst.value = this.time;
    }
  }

  focus(id: string | null) {
    const m = this.nodeMeshes.find((x) => x.userData.node.id === id) ?? null; this.select(m);
    if (m) { const wp = m.getWorldPosition(new THREE.Vector3()); this.camTarget = wp.clone().setLength(Math.max(4, wp.length() + 2.6)); this.controls.autoRotate = false; }
  }
  setReducedMotion(r: boolean) { this.reducedMotion = r; this.controls.autoRotate = !r; if (r) this.introT = 1; }
  zoom(f: number) { this.camera.position.multiplyScalar(f); this.controls.update(); }
  screenPosition(id: string) {
    const m = this.nodeMeshes.find((x) => x.userData.node.id === id); if (!m) return null;
    const v = m.getWorldPosition(new THREE.Vector3()).project(this.camera); const r = this.renderer.domElement.getBoundingClientRect();
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
  }
  nodeIds() { return this.nodeMeshes.filter((m) => m.visible).map((m) => m.userData.node.id as string); }

  private select(m: THREE.Mesh | null) {
    if (this.selected) (this.selected.material as THREE.MeshStandardMaterial).emissiveIntensity = 2.4;
    this.selected = m; if (m) (m.material as THREE.MeshStandardMaterial).emissiveIntensity = 7;
    this.onSelect(m ? m.userData.node : null);
  }
  private pick(e: PointerEvent | MouseEvent) {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    return (this.raycaster.intersectObjects(this.nodeMeshes.filter((m) => m.visible), false)[0]?.object as THREE.Mesh) ?? null;
  }
  private onPointerMove = (e: PointerEvent) => {
    const m = this.pick(e);
    if (m !== this.hovered) {
      if (this.hovered) this.hovered.scale.setScalar(this.hovered.userData.baseScale);
      this.hovered = m; if (m) m.scale.setScalar(m.userData.baseScale * 1.8);
      this.renderer.domElement.style.cursor = m ? 'pointer' : 'grab'; this.onHover(m ? m.userData.node : null);
    }
  };
  private onClick = (e: MouseEvent) => { this.select(this.pick(e)); };
  private resize() {
    const w = this.host.clientWidth || 1, h = this.host.clientHeight || 1;
    this.renderer.setSize(w, h, false); this.labels.setSize(w, h);
    this.renderer.domElement.style.width = '100%'; this.renderer.domElement.style.height = '100%';
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); this.composer?.setSize(w, h);
  }

  private onLost = (e: Event) => { e.preventDefault(); this.stats.contextLost = true; cancelAnimationFrame(this.frame); this.disposed = true; this.onContextLost(); };
  /** Every ~2 s: lower the render resolution when frames drop, restore it when there is headroom; drop bloom as a last resort. */
  private adapt(now: number) {
    const w = this.fpsWindow; w.frames++; const el = now - w.start; if (el < 2000) return;
    const fps = (w.frames * 1000) / el; this.stats.fps = Math.round(fps); w.frames = 0; w.start = now;
    if (document.hidden || this.introT < 1) return;
    let next = this.prScale;
    if (fps < 28 && this.prScale * this.prMax > this.prMin) next = Math.max(this.prMin / this.prMax, this.prScale - 0.15);
    else if (fps > 55 && this.prScale < 1) next = Math.min(1, this.prScale + 0.1);
    else if (fps < 20 && this.bloomPass?.enabled) { this.bloomPass.enabled = false; this.stats.bloom = false; }
    if (next !== this.prScale) { this.prScale = next; this.renderer.setPixelRatio(this.prMax * next); this.resize(); }
    this.stats.pixelRatio = Math.round(this.renderer.getPixelRatio() * 100) / 100;
  }
  private loop = () => {
    if (this.disposed) return;
    this.adapt(performance.now());
    this.frame = requestAnimationFrame(this.loop);
    this.n++; const nowMs = performance.now(); const dt = Math.min((nowMs - this.lastNow) / 1000, 0.05); this.lastNow = nowMs; const motion = this.reducedMotion ? 0 : 1;
    this.time += dt * (this.reducedMotion ? 0.15 : 1);
    for (const u of this.timeUniforms) u.value = this.time;
    // cinematic intro: fly in from deep space
    if (this.introT < 1) { this.introT = Math.min(1, this.introT + dt / 3.2); const k = 1 - Math.pow(1 - this.introT, 3); this.camera.position.set(Math.sin((1 - k) * 1.4) * 20 * (1 - k), 1.6 + (1 - k) * 4, 24 + (9.4 - 24) * k); }
    this.planet.rotation.y += dt * (this.cfg.rotation_speed ?? 0.06) * motion;
    // Brand presence: the "A" prism keeps facing the viewer as the camera orbits, with a gentle breathing sway.
    const az = Math.atan2(this.camera.position.x, this.camera.position.z);
    this.prism.rotation.y = az + Math.sin(this.time * 0.18) * 0.32 * motion; this.prism.position.y = Math.sin(this.time * 0.5) * 0.04 * motion;
    for (const r of this.rings) {
      r.group.rotation.y += dt * r.speed * 0.4 * motion;
      r.comets.forEach((c, i) => { const a = this.time * r.speed * 1.6 + i * Math.PI; c.position.set(Math.cos(a) * r.radius, 0, Math.sin(a) * r.radius); });
    }
    for (const m of this.nodeMeshes) m.rotation.y += dt * 0.8 * motion;
    if ((this.n & 1) === 0 || this.introT < 1) this.refreshArcs();
    for (const f of [...this.fx]) { f.t += dt; const k = Math.min(1, f.t / f.life); f.update(k); if (k >= 1) { this.scene.remove(f.obj); (f.obj as any).geometry?.dispose?.(); (f.obj as any).material?.dispose?.(); this.fx.splice(this.fx.indexOf(f), 1); } }
    if (this.camTarget) { this.camera.position.lerp(this.camTarget, 0.06); if (this.camera.position.distanceTo(this.camTarget) < 0.02) this.camTarget = null; }
    if (this.introT >= 1) this.controls.update(); else this.camera.lookAt(0, 0, 0);
    if (this.composer) this.composer.render(); else this.renderer.render(this.scene, this.camera);
    if ((this.n % 4) === 0) this.declutterLabels();
    this.labels.render(this.scene, this.camera);
  };

  /** Label declutter: hide labels occluded by the planet and resolve overlaps by priority (selected/hovered > services > tenants > businesses > agents). */
  private declutterLabels() {
    const w = this.host.clientWidth, h = this.host.clientHeight; if (!w) return;
    const camPos = this.camera.position; const prio = { service: 4, tenant: 3, business: 2, agent: 1 } as const;
    const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
    const wp = new THREE.Vector3(), dir = new THREE.Vector3(), oc = new THREE.Vector3();
    const items = this.nodeMeshes.filter((m) => m.visible).map((m) => {
      m.getWorldPosition(wp); const dist = camPos.distanceTo(wp);
      // ray (camera → node) vs planet sphere (radius ~1.02 at origin): occluded if it enters the sphere before reaching the node
      dir.copy(wp).sub(camPos).normalize(); oc.copy(camPos); const b = oc.dot(dir), c = oc.lengthSq() - 1.04; const disc = b * b - c;
      const occluded = disc > 0 && (-b - Math.sqrt(disc)) < dist - 0.05 && (-b - Math.sqrt(disc)) > 0;
      const v = wp.clone().project(this.camera);
      const n = m.userData.node as NetNode; const special = m === this.selected || m === this.hovered;
      return { m, x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h, occluded, special, p: (special ? 10 : prio[n.kind]) - dist * 0.01, len: n.label.length };
    }).sort((a, b) => b.p - a.p);
    for (const it of items) {
      const el = (it.m.userData.label as CSS2DObject).element; const half = (it.len * 6.2 + 14) / 2;
      const r = { x0: it.x - half, y0: it.y - 30, x1: it.x + half, y1: it.y - 12 };
      const hit = placed.some((q) => r.x0 < q.x1 && r.x1 > q.x0 && r.y0 < q.y1 && r.y1 > q.y0);
      const show = it.special || (!it.occluded && !hit);
      el.classList.toggle('label-hidden', !show); el.classList.toggle('label-back', it.occluded && it.special);
      if (show) placed.push(r);
    }
  }

  dispose() {
    this.disposed = true; cancelAnimationFrame(this.frame); this.ro.disconnect();
    this.renderer.domElement.removeEventListener('pointermove', this.onPointerMove); this.renderer.domElement.removeEventListener('click', this.onClick); this.renderer.domElement.removeEventListener('webglcontextlost', this.onLost);
    this.controls.dispose();
    this.scene.traverse((o: any) => { o.geometry?.dispose?.(); const m = o.material; (Array.isArray(m) ? m : m ? [m] : []).forEach((x: any) => { x.map?.dispose?.(); x.uniforms?.uMask?.value?.dispose?.(); x.dispose?.(); }); });
    this.sprites.forEach((s) => s.dispose()); this.composer?.dispose(); this.renderer.dispose();
    this.renderer.domElement.remove(); this.labels.domElement.remove();
  }
}
