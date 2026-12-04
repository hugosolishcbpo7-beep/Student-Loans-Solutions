/**
 * Aetherion studio environment — a purpose-built reflection environment for metallic gold and chrome.
 * Replaces the generic white "room" so polished metal picks up a warm key softbox, a cyan rim strip and a
 * gold floor bounce instead of a blown-out white hotspot. Generated locally (no HDR downloads).
 */
import * as THREE from 'three';

export function aetherionEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const scene = new THREE.Scene();
  const dome = new THREE.Mesh(new THREE.SphereGeometry(10, 48, 32), new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: /* glsl */ `varying vec3 vP; void main(){
      float y = vP.y;
      vec3 top = vec3(.035, .07, .16), hor = vec3(.10, .12, .22), bot = vec3(.06, .04, .02);
      vec3 c = y > 0. ? mix(hor, top, pow(y, .6)) : mix(hor, bot, pow(-y, .5));
      c += vec3(.55, .38, .12) * exp(-pow(y + .08, 2.) * 90.) * .6;   // warm horizon line
      gl_FragColor = vec4(c, 1.); }`,
  }));
  scene.add(dome);
  const panel = (w: number, h: number, color: THREE.ColorRepresentation, intensity: number, pos: [number, number, number]) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide }));
    m.position.set(...pos); m.lookAt(0, 0, 0); scene.add(m);
  };
  panel(5, 3, '#ffe3b0', 3.2, [5, 6, 4]);       // warm key softbox
  panel(0.6, 7, '#28e0ff', 2.6, [-7, 1, -2]);    // cyan rim strip
  panel(0.4, 6, '#3a7bff', 2.0, [3, 0.5, -7]);   // blue back strip
  panel(9, 0.5, '#d4a73a', 1.6, [0, -5, 4]);     // gold floor bounce
  panel(2, 2, '#ffffff', 1.2, [-3, 6, 6]);       // small fill
  const pm = new THREE.PMREMGenerator(renderer);
  const tex = pm.fromScene(scene, 0.035).texture; pm.dispose();
  scene.traverse((o: any) => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
  return tex;
}
