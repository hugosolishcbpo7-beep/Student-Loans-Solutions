/**
 * Holographic backdrop — a single low-cost WebGL layer behind every workspace page:
 *  • a deep-space gradient with a slow aurora band (shader)
 *  • a receding gold/cyan hex-lattice floor in perspective
 *  • ~1,600 drifting "data dust" particles with depth parallax that follows the pointer
 *  • a shockwave ring on navigation (route change) — the environment reacts to the user
 * Runs at 30 fps, at reduced resolution, pauses in hidden tabs; reduced motion renders one still frame.
 */
import * as THREE from 'three';

export class Backdrop {
  private renderer: THREE.WebGLRenderer; private scene = new THREE.Scene(); private camera = new THREE.PerspectiveCamera(55, 1, 0.1, 200);
  private raf = 0; private t = 0; private last = 0; private u: Record<string, { value: any }>; private ro: ResizeObserver;
  private target = new THREE.Vector2(); private look = new THREE.Vector2(); private dust: THREE.Points;
  constructor(private host: HTMLElement, private reducedMotion = false) {
    this.renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, powerPreference: 'low-power' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1) * 0.75);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.className = 'backdrop-canvas'; host.appendChild(this.renderer.domElement);
    this.u = { uTime: { value: 0 }, uPulse: { value: -10 }, uPR: { value: this.renderer.getPixelRatio() } };

    // sky dome with aurora
    const sky = new THREE.Mesh(new THREE.SphereGeometry(120, 32, 16), new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, uniforms: this.u,
      vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: /* glsl */ `uniform float uTime; varying vec3 vP;
        float n(vec2 p){ return sin(p.x*1.7 + sin(p.y*1.3 + uTime*.05)*2.) * sin(p.y*2.1 + uTime*.04); }
        void main(){ float y = vP.y; vec3 c = mix(vec3(.012,.02,.05), vec3(.02,.05,.12), smoothstep(-.2,.6,y));
          float band = exp(-pow((y - .28 - n(vP.xz*3.)*.06) * 7., 2.));
          c += vec3(.05,.25,.45) * band * .35 + vec3(.45,.3,.08) * exp(-pow((y - .05) * 18., 2.)) * .18;
          gl_FragColor = vec4(c, 1.); }` }));
    this.scene.add(sky);

    // hex lattice floor
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(220, 220, 1, 1), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: this.u,
      vertexShader: 'varying vec2 vW; void main(){ vec4 w = modelMatrix*vec4(position,1.); vW = w.xz; gl_Position = projectionMatrix*viewMatrix*w; }',
      fragmentShader: /* glsl */ `uniform float uTime; uniform float uPulse; varying vec2 vW;
        float hd(vec2 p){ p=abs(p); return max(dot(p, normalize(vec2(1.,1.732))), p.x); }
        void main(){ vec2 r=vec2(1.,1.732), h=r*.5; vec2 uv = vW*.35 + vec2(0., uTime*.12); vec2 a=mod(uv,r)-h, b=mod(uv-h,r)-h; vec2 g = dot(a,a)<dot(b,b)?a:b;
          float e = smoothstep(.5,.47,hd(g)) - smoothstep(.47,.43,hd(g)); float d = length(vW);
          float fade = smoothstep(90., 8., d) * smoothstep(0., 6., d + 4.);
          float wave = exp(-pow(d - (uTime - uPulse) * 22., 2.) * .08) * step(0., uTime - uPulse) * exp(-(uTime - uPulse) * .9);
          vec3 c = mix(vec3(.16,.88,1.), vec3(.83,.65,.23), smoothstep(10., 40., d)) * e;
          gl_FragColor = vec4(c * (.55 + wave * 3.), e * fade * (.16 + wave * .8)); }` }));
    floor.rotation.x = -Math.PI / 2; floor.position.y = -6; this.scene.add(floor);

    // data dust
    const N = 1600, pos = new Float32Array(N * 3), seed = new Float32Array(N);
    for (let i = 0; i < N; i++) { pos[i * 3] = (Math.random() - .5) * 90; pos[i * 3 + 1] = (Math.random() - .3) * 40; pos[i * 3 + 2] = -Math.random() * 80 + 10; seed[i] = Math.random(); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aS', new THREE.BufferAttribute(seed, 1));
    this.dust = new THREE.Points(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: this.u,
      vertexShader: /* glsl */ `uniform float uTime; uniform float uPR; attribute float aS; varying float vA; varying vec3 vC;
        void main(){ vec3 p = position; p.y += mod(uTime * (.3 + aS * .6) + aS * 40., 40.) - 20.; p.x += sin(uTime*.2 + aS*30.) * 1.5;
          vec4 mv = modelViewMatrix*vec4(p,1.); vA = (.25 + .75*pow(.5+.5*sin(uTime*1.5 + aS*60.), 4.)) * smoothstep(90., 10., -mv.z);
          vC = mix(vec3(1.,.78,.35), vec3(.2,.85,1.), step(.55, aS)); gl_PointSize = uPR * (40. + aS * 60.) / -mv.z; gl_Position = projectionMatrix*mv; }`,
      fragmentShader: 'varying float vA; varying vec3 vC; void main(){ float d = length(gl_PointCoord-.5); if(d>.5) discard; gl_FragColor = vec4(vC, pow(1.-d*2., 2.) * vA * .7); }' }));
    this.dust.frustumCulled = false; this.scene.add(this.dust);

    this.camera.position.set(0, 2, 18);
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(host); this.resize();
    window.addEventListener('pointermove', this.onMove, { passive: true });
    if (reducedMotion) this.render(); else this.raf = requestAnimationFrame(this.loop);
  }
  /** Navigation shockwave across the lattice floor. */
  pulse() { this.u.uPulse.value = this.t; if (this.reducedMotion) this.render(); }
  private onMove = (e: PointerEvent) => { this.target.set(e.clientX / window.innerWidth - .5, e.clientY / window.innerHeight - .5); };
  private resize() { const w = this.host.clientWidth || 1, h = this.host.clientHeight || 1; this.renderer.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); if (this.reducedMotion) this.render(); }
  private render() {
    this.look.lerp(this.target, 0.04);
    this.camera.position.x = this.look.x * 3; this.camera.position.y = 2 - this.look.y * 1.5; this.camera.lookAt(0, -1, -20);
    this.u.uTime.value = this.t; this.renderer.render(this.scene, this.camera);
  }
  private loop = (now: number) => {
    this.raf = requestAnimationFrame(this.loop);
    if (document.hidden || now - this.last < 33) return; // ~30 fps
    this.t += Math.min((now - (this.last || now)) / 1000, 0.1); this.last = now; this.render();
  };
  dispose() { cancelAnimationFrame(this.raf); this.ro.disconnect(); window.removeEventListener('pointermove', this.onMove);
    this.scene.traverse((o: any) => { o.geometry?.dispose?.(); o.material?.dispose?.(); }); this.renderer.dispose(); this.renderer.domElement.remove(); }
}
