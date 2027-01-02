/** Pictures of every shape of plant from all around and from above. Beyond a stone's throw they
 *  stand in for the models: a wood of thousands costs two triangles a tree, and still looks
 *  right from the air, where a single flat picture would lie down. */
import * as THREE from 'three';
import { retire } from '../retire';
import { type PlantKinds, SHAPES } from './plantKinds';

/** Views around the tree, and the heights they are taken from, in degrees above level. */
export const SIDES = 8;
export const PITCH = 28;
export const TIERS = 4;

const VERTEX = /* glsl */ `
in float aOpen;
out vec2 vTwig;
out vec3 vNormal;
out float vOpen;
out float vHigh;
void main() {
  vHigh = position.y;
  vTwig = uv;
  vNormal = normal;
  vOpen = aOpen;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D uTwigs;
uniform float uSunk;
in float vHigh;
in vec2 vTwig;
in vec3 vNormal;
in float vOpen;
layout(location = 0) out vec4 outLook;
layout(location = 1) out vec4 outNormal;
void main() {
  bool bark = vTwig.x < 0.0;
  vec4 t = texture(uTwigs, vTwig);
  if ((!bark && t.a < 0.4) || vHigh < -uSunk) discard;
  outLook = bark ? vec4(0.6, 1.0, vOpen, 1.0) : vec4(t.r, mix(t.g * 0.5, 1.0, t.b), vOpen, 1.0);
  outNormal = vec4(normalize(vNormal) * 0.5 + 0.5, 1.0);
}`;

/** What lies between the trees must not bleed into them as another colour. */
const BLANK = /* glsl */ `
precision highp float;
layout(location = 0) out vec4 outLook;
layout(location = 1) out vec4 outNormal;
void main() {
  outLook = vec4(0.7, 0.22, 0.6, 0.0);
  outNormal = vec4(0.5, 0.85, 0.5, 1.0);
}`;

/** Shapes of a kind stand side by side, its tiers and the next kinds above each other. */
export function takePortraits(renderer: THREE.WebGLRenderer, plants: PlantKinds, models: THREE.BufferGeometry[], twigs: THREE.Texture, cell: number): THREE.WebGLRenderTarget {
  const columns = SIDES * SHAPES;
  const rows = Math.min(plants.kinds, plants.lying) * TIERS;
  const target = new THREE.WebGLRenderTarget(columns * cell, rows * cell, {
    count: 2, samples: 4, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
  });
  // One picture of a whole wall of trees, each turned to show the side that belongs there.
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(0, columns, rows, 0, 0, 4);
  camera.position.z = 2;
  const materials = plants.sunk.map((sunk) => new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms: { uTwigs: { value: twigs }, uSunk: { value: sunk } }, side: THREE.DoubleSide,
  }));
  const blank = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }', fragmentShader: BLANK, depthTest: false, depthWrite: false,
  });
  const back = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), blank);
  back.renderOrder = -1;
  back.frustumCulled = false;
  scene.add(back);
  const toCenter = new THREE.Matrix4().makeTranslation(0, -0.5, 0);
  models.forEach((model, m) => {
    const kind = Math.floor(m / SHAPES);
    const shape = m % SHAPES;
    if (kind >= plants.lying) return;
    for (let tier = 0; tier < TIERS; tier++) {
      for (let side = 0; side < SIDES; side++) {
        const a = (side / SIDES) * 2 * Math.PI;
        const e = (tier * PITCH * Math.PI) / 180;
        // The way to the viewer, then the viewer's right and up. The shader repeats this.
        const to = new THREE.Vector3(Math.cos(e) * Math.cos(a), Math.sin(e), Math.cos(e) * Math.sin(a));
        const right = new THREE.Vector3(Math.sin(a), 0, -Math.cos(a));
        const up = new THREE.Vector3().crossVectors(to, right);
        const mesh = new THREE.Mesh(model, materials[kind]);
        mesh.matrixAutoUpdate = false;
        mesh.frustumCulled = false;
        const s = 0.5 / plants.reach[kind];
        mesh.matrix.set(right.x, right.y, right.z, 0, up.x, up.y, up.z, 0, to.x, to.y, to.z, 0, 0, 0, 0, 1)
          .multiply(toCenter)
          .premultiply(new THREE.Matrix4().makeScale(s, s, s))
          .premultiply(new THREE.Matrix4().makeTranslation(shape * SIDES + side + 0.5, kind * TIERS + tier + 0.5, 0));
        scene.add(mesh);
      }
    }
  });
  const before = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  renderer.render(scene, camera);
  renderer.setRenderTarget(before);
  back.geometry.dispose();
  retire(...materials, blank);
  return target;
}
