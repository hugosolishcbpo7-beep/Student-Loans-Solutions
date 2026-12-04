/**
 * Shared 3D stage — ONE WebGL context renders every small dimensional view in the application
 * (module glyphs, 3D data charts). Each view owns a scene + camera and blits into its own 2D canvas.
 * Browsers cap live WebGL contexts (~16); a page with many glyphs/charts would otherwise lose contexts.
 * Views outside the viewport or in hidden tabs are skipped; reduced motion renders a still frame.
 */
import * as THREE from 'three';
import { aetherionEnvironment } from './env';

export interface StageView {
  scene: THREE.Scene; camera: THREE.PerspectiveCamera; tick: (t: number, dt: number) => void;
  host: HTMLElement; canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D | null; bctx: ImageBitmapRenderingContext | null;
  visible: boolean; reducedMotion: boolean; t: number; drawn: boolean; onPointer?: (x: number, y: number) => void;
}

class Stage {
  renderer: THREE.WebGLRenderer; env: THREE.Texture; views = new Set<StageView>(); private raf = 0; private last = performance.now();
  private io: IntersectionObserver;
  /** Zero-copy path: render into an OffscreenCanvas and transfer an ImageBitmap to each view (no GPU→CPU readback). */
  private offscreen = typeof OffscreenCanvas !== 'undefined' && 'transferToImageBitmap' in OffscreenCanvas.prototype;
  constructor() {
    this.renderer = this.offscreen
      ? new THREE.WebGLRenderer({ canvas: new OffscreenCanvas(256, 256) as unknown as HTMLCanvasElement, antialias: true, alpha: true })
      : new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping; this.renderer.toneMappingExposure = 1.05; this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x000000, 0);
    this.env = aetherionEnvironment(this.renderer);
    this.io = new IntersectionObserver((es) => es.forEach((e) => { for (const v of this.views) if (v.host === e.target) v.visible = e.isIntersecting; }));
  }
  add(host: HTMLElement, scene: THREE.Scene, camera: THREE.PerspectiveCamera, tick: StageView['tick'], reducedMotion: boolean): StageView {
    scene.environment = this.env;
    const canvas = document.createElement('canvas'); canvas.className = 'stage-canvas'; host.appendChild(canvas);
    const v: StageView = { scene, camera, tick, host, canvas, ctx: this.offscreen ? null : canvas.getContext('2d'), bctx: this.offscreen ? canvas.getContext('bitmaprenderer') : null, visible: true, reducedMotion, t: Math.random() * 10, drawn: false };
    this.views.add(v); this.io.observe(host);
    if (!this.raf) { this.last = performance.now(); this.raf = requestAnimationFrame(this.loop); }
    return v;
  }
  remove(v: StageView) {
    this.views.delete(v); this.io.unobserve(v.host); v.canvas.remove();
    v.scene.traverse((o: any) => { o.geometry?.dispose?.(); const m = o.material; (Array.isArray(m) ? m : m ? [m] : []).forEach((x: any) => x.dispose?.()); });
    if (!this.views.size) { cancelAnimationFrame(this.raf); this.raf = 0; }
  }
  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now(); const dt = Math.min((now - this.last) / 1000, 0.05); this.last = now;
    if (document.hidden) return;
    const pr = this.renderer.getPixelRatio();
    for (const v of this.views) {
      if (!v.visible || (v.reducedMotion && v.drawn)) continue;
      const w = v.host.clientWidth, h = v.host.clientHeight; if (!w || !h) continue;
      const cw = Math.round(w * pr), ch = Math.round(h * pr);
      if (v.canvas.width !== cw || v.canvas.height !== ch) { v.canvas.width = cw; v.canvas.height = ch; v.camera.aspect = w / h; v.camera.updateProjectionMatrix(); }
      v.t += v.reducedMotion ? 0 : dt; v.tick(v.reducedMotion ? 0.6 : v.t, dt);
      if (this.offscreen && v.bctx) {
        const cur = this.renderer.getSize(new THREE.Vector2());
        if (cur.x !== w || cur.y !== h) this.renderer.setSize(w, h, false);
        this.renderer.render(v.scene, v.camera);
        v.bctx.transferFromImageBitmap((this.renderer.domElement as unknown as OffscreenCanvas).transferToImageBitmap());
      } else if (v.ctx) {
        const size = this.renderer.getSize(new THREE.Vector2());
        if (size.x < w || size.y < h) this.renderer.setSize(Math.max(size.x, w), Math.max(size.y, h), false);
        const full = this.renderer.getSize(new THREE.Vector2());
        this.renderer.setViewport(0, full.y - h, w, h); this.renderer.setScissor(0, full.y - h, w, h); this.renderer.setScissorTest(true);
        this.renderer.clear(); this.renderer.render(v.scene, v.camera);
        v.ctx.clearRect(0, 0, cw, ch); v.ctx.drawImage(this.renderer.domElement, 0, 0, cw, ch, 0, 0, cw, ch);
      }
      v.drawn = true;
    }
  };
}

let stage: Stage | null = null;
export const getStage = () => (stage ??= new Stage());

/** Standard three-point rig shared by all stage views, for one consistent visual language. */
export function lightRig(scene: THREE.Scene) {
  scene.add(new THREE.AmbientLight(0x334466, 0.55));
  const key = new THREE.DirectionalLight(0xfff0cc, 2.2); key.position.set(3, 4, 5); scene.add(key);
  const rim = new THREE.DirectionalLight(0x28e0ff, 1.8); rim.position.set(-4, -1, -3); scene.add(rim);
}
