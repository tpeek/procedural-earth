/** Shadows of trees. Seen from the sun, a tree is one of the portraits it has anyway, so a map of
 *  thousands costs two triangles each. For every spot the map keeps how densely trees cover it
 *  and how far up the ray the topmost stands. Both are blurred without harm, so one lookup gives
 *  a soft edge. Densities multiply the depths, so that empty spots do not pull at them. */
import * as THREE from 'three';
import { length, sub, dot, type Vec3 } from '../../core/math';
import { LOG_HALF } from '../../world/undergrowth';
import type { Globals } from '../globals';
import { retire } from '../retire';
import type { Caster, PlantArt } from './forest';
import { type PlantKinds, SHAPES } from './plantKinds';
import { SIDES, TIERS } from './portraits';
import { DEPTH, finestSquare, halfWidth, IN_USE, LIFT, outdated, reaches, SQUARES, thinned, type TreeFrame, treeFrame } from './treeFrames';
import { pictured, treeGlsl } from './treeMaterial';
import { AHEAD_GLSL, FADING_GLSL } from './treeShade';

const APPEAR_SECONDS = 0.4;
/** While trees appear or go, wait this long before drawing the same map again. Their shadows lag
 *  behind by as much, which shows as jumps if it is longer. */
const SETTLE_SECONDS = 0.045;
/** Sine of the sun's height below which there is too little light to throw shadows. */
const DARK = -0.03;
/** Half width of the largest square that shows the shadows of low plants, metres. */
const LOW_REACH = 300;

const vertex = (plants: PlantKinds) => /* glsl */ `
precision highp float;
${treeGlsl(plants)}${FADING_GLSL}${AHEAD_GLSL}
/** The grove's centre and the camera, relative to the map's origin. */
uniform vec3 uCenter;
uniform vec3 uEye;
uniform vec4 uX, uY, uZ;
uniform vec3 uSun;
uniform vec3 uUp;
uniform float uCount;
uniform float uFar;
uniform float uGrown;
/** Place in the picture, -1..1, by the lower and by the higher tier. */
out vec3 vAt;
/** Two sides and two rows of pictures, and how far the second of each has faded in. */
flat out vec4 vPick;
flat out vec2 vFade;
flat out float vStrength;
out float vDepth;
void main() {
  vec3 foot = aPlace.xyz + uCenter;
  float shown;
  float d = length(foot - uEye) / uFar;
  float size = grownSize(d, uCount, shown) * uGrown;
  vStrength = shadowLeft(d);
  if (size <= 0.0 || vStrength <= 0.0) {
    gl_Position = vec4(0.0, 0.0, 0.0, -1.0);
    return;
  }
  float height = aPlace.w * size;
  float wide = min(1.5, inversesqrt(max(shown, 0.3)));
  vec3 X, Z;
  axes(uUp, turnOf(), X, Z);
  float rise = dot(uSun, uUp);
  vec3 level = uSun - uUp * rise;
  float upright = length(level);
  level = upright > 1e-3 ? level / upright : X;
  vec3 right = cross(uUp, level);
  vec3 above = cross(uSun, right);
  // A shadow that jumped to the next picture would make the trees around it flicker while the sun
  // moves. So one fades into the next, at a time of its own for each tree.
  float side = atan(dot(uSun, Z), dot(uSun, X)) / 6.2831853 * ${SIDES.toFixed(1)} + 0.8 * fract(float(gl_InstanceID) * 0.618034);
  float tier = clamp(asin(clamp(rise, 0.0, 1.0)) / PITCH + 0.3 * fract(float(gl_InstanceID) * 0.754878), 0.0, ${(TIERS - 1).toFixed(1)});
  vec2 tiers = vec2(floor(tier), min(floor(tier) + 1.0, ${(TIERS - 1).toFixed(1)}));
  vPick = vec4(mod(floor(side) + vec2(0.0, 1.0), ${SIDES.toFixed(1)}) + shapeOf() * ${SIDES.toFixed(1)}, kindOf() * ${TIERS.toFixed(1)} + tiers);
  vFade = smoothstep(0.3, 0.7, vec2(fract(side), tier - tiers.x));
  // The pictures were taken from a little higher or lower than the sun stands. Stretch them to the
  // right length, but not so far that a round crown would show it. Then shift them, so that the
  // shadow begins at the foot of the tree.
  vec2 taken = wide * cos(tiers * PITCH);
  vec2 stretch = clamp(upright / max(taken, 1e-3), 0.8, 1.2);
  vec2 shift = 0.5 * height * (taken * stretch - upright);
  float reach = REACH[int(kindOf())] * height * wide;
  float girth = girthOf();
  vec2 tall = reach * stretch * mix(1.0, girth, clamp(rise, 0.0, 1.0));
  float v = position.y < 0.0 ? min(shift.x - tall.x, shift.y - tall.y) : max(shift.x + tall.x, shift.y + tall.y);
  vAt = vec3(position.x, (v - shift) / tall);
  if (isLying()) {
    // A strip along the trunk, as wide as its roots.
    vec3 along = X * girth;
    vec3 beside = normalize(cross(uSun, along) + 1e-4 * right);
    vec3 at = foot + uUp * height * 0.2 + (along * position.x * ${LOG_HALF.toFixed(2)} + beside * position.y * 0.5) * height;
    vAt = vec3(position.xy, shapeOf());
    vPick = vec4(-1.0);
    gl_Position = vec4(dot(at, uX.xyz) + uX.w, dot(at, uY.xyz) + uY.w, 0.0, 1.0);
    vDepth = dot(at + uSun * aheadOf(height), uZ.xyz) + uZ.w + ${LIFT.toFixed(1)};
    return;
  }
  vec3 center = foot + uUp * height * 0.5;
  vec3 at = center + right * position.x * reach * girth + above * v;
  gl_Position = vec4(dot(at, uX.xyz) + uX.w, dot(at, uY.xyz) + uY.w, 0.0, 1.0);
  // The side of the crown that faces the sun, or the ground at the foot would be too close.
  vDepth = dot(center + uSun * aheadOf(height), uZ.xyz) + uZ.w + ${LIFT.toFixed(1)};
}`;

const fragment = (plants: PlantKinds) => /* glsl */ `
precision highp float;
uniform sampler2D uPortraits;
in vec3 vAt;
flat in vec4 vPick;
flat in vec2 vFade;
flat in float vStrength;
in float vDepth;
out vec4 outShade;
const vec2 CELL = 1.0 / vec2(${(SIDES * SHAPES).toFixed(1)}, ${(pictured(plants) * TIERS).toFixed(1)});
/** Both sides of one tier. */
float seen(vec2 at, vec2 dx, vec2 dy, float row) {
  if (abs(at.y) > 1.0) return 0.0;
  vec2 in01 = at * 0.5 + 0.5;
  float a = vFade.x < 1.0 ? textureGrad(uPortraits, (vec2(vPick.x, row) + in01) * CELL, dx, dy).a : 0.0;
  float b = vFade.x > 0.0 ? textureGrad(uPortraits, (vec2(vPick.y, row) + in01) * CELL, dx, dy).a : 0.0;
  return mix(a, b, vFade.x);
}
void main() {
  vec3 dx = dFdx(vAt) * 0.5, dy = dFdy(vAt) * 0.5;
  if (vPick.x < 0.0) {
    // The trunk gets thinner towards the top. One sort has its roots still on.
    float wide = vAt.z < 0.5 && vAt.x < -0.86 ? 0.85 : 0.33 - 0.1 * vAt.x;
    float shade = 0.94 * vStrength * clamp((wide - abs(vAt.y)) / max(fwidth(vAt.y), 1e-3) + 0.5, 0.0, 1.0);
    if (shade < 0.02) discard;
    outShade = vec4(shade, shade * vDepth, 0.0, 1.0);
    return;
  }
  float low = vFade.y < 1.0 ? seen(vAt.xy, dx.xy * CELL, dy.xy * CELL, vPick.z) : 0.0;
  float high = vFade.y > 0.0 ? seen(vAt.xz, dx.xz * CELL, dy.xz * CELL, vPick.w) : 0.0;
  // Some light always finds its way through the leaves.
  float cover = 0.94 * vStrength * smoothstep(0.1, 0.75, mix(low, high, vFade.y));
  if (cover < 0.02) discard;
  outShade = vec4(cover, cover * vDepth, 0.0, 1.0);
}`;

interface TreeMap {
  frame: TreeFrame;
  /** The camera at that time. */
  eye: Vec3;
  /** Which trees there were, by the forest's count of changes. */
  changes: number;
  age: number;
  strength: number;
}

export class TreeShadows {
  enabled = true;
  /** Maps drawn since the start, for measurements. */
  drawn = 0;
  /** True when no map is missing, out of date or still fading in. */
  settled = true;
  private readonly maps = new Array<TreeMap | null>(SQUARES).fill(null);
  private readonly target: THREE.WebGLArrayRenderTarget;
  private readonly materials = new Map<PlantArt, THREE.ShaderMaterial>();
  private readonly scene = new THREE.Scene();
  private readonly pool: THREE.Mesh[] = [];
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly supported: boolean;
  private first = 0;
  private warm = false;
  private origin: Vec3 | null = null;

  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly globals: Globals, arts: readonly PlantArt[], private readonly texels: number, private readonly radius: number) {
    this.supported = !!renderer.getContext().getExtension('EXT_color_buffer_float');
    this.target = new THREE.WebGLArrayRenderTarget(texels, texels, SQUARES, {
      type: THREE.HalfFloatType, format: THREE.RGFormat, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
    });
    for (const art of arts) this.materials.set(art, this.createMaterial(art));
    this.scene.matrixWorldAutoUpdate = false;
    globals.uTreeShade.value = this.target.texture;
    globals.uTreeMaps.value = 0;
  }

  private createMaterial(art: PlantArt): THREE.ShaderMaterial {
    const vec = () => ({ value: new THREE.Vector4() });
    return new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: vertex(art.plants), fragmentShader: fragment(art.plants), side: THREE.DoubleSide, depthTest: false, depthWrite: false,
      // The topmost tree counts, in whatever order they are drawn.
      transparent: true, blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      uniforms: {
        uPortraits: { value: art.portraits.textures[0] }, uCenter: { value: new THREE.Vector3() }, uEye: { value: new THREE.Vector3() }, uX: vec(), uY: vec(), uZ: vec(),
        uSun: { value: new THREE.Vector3() }, uUp: { value: new THREE.Vector3() }, uCount: { value: 1 }, uFar: { value: 1 }, uGrown: { value: 1 },
      },
    });
  }

  /** Call once a frame before drawing the world.
   *  @param casters groves whose trees may throw shadows
   *  @param changes grows whenever one of them changes
   *  @param busy whether this frame has already drawn another shadow map */
  update(eye: Vec3, ground: number, sun: Vec3, casters: readonly Caster[], changes: number, busy: boolean, dt: number): void {
    const g = this.globals;
    const r = length(eye);
    this.settled = true;
    if (this.supported && !this.warm) this.warmUp();
    if (!this.enabled || !this.supported || !casters.length || dot(eye, sun) / r < DARK) {
      g.uTreeMaps.value = 0;
      return;
    }
    const foot: Vec3 = [0, 1, 2].map((k) => (eye[k] * (this.radius + ground)) / r) as Vec3;
    this.first = finestSquare(Math.max(0, r - this.radius - ground), this.first);
    const count = Math.min(IN_USE, SQUARES - this.first);
    // Texels stay where they are on the ground for as long as the origin does.
    if (!this.origin || length(sub(foot, this.origin)) > 8 * halfWidth(this.first)) this.origin = foot;

    const far = casters.reduce((a, c) => Math.max(a, c.far), 0);
    let worst = 1;
    let next = -1;
    for (let i = this.first + count - 1; i >= this.first; i--) {
      const m = this.maps[i];
      if (m) m.age += dt;
      const need = !m ? 1000 : Math.max(outdated(m.frame, foot, sun), m.age > SETTLE_SECONDS && (m.changes !== changes || thinned(m.eye, eye, far) > 1) ? 1 + Math.min(1, m.age) : 0);
      if (need >= worst) {
        worst = need;
        next = i;
      }
    }
    if (next >= 0) {
      this.settled = false;
      // One map per frame is enough, unless this one is badly needed.
      if (!busy || worst > 3) this.make(next, eye, foot, sun, casters, changes);
    }

    g.uTreeMaps.value = count;
    g.uTreeFinest.value = this.texels / (2 * halfWidth(this.first));
    for (let k = 0; k < count; k++) {
      const m = this.maps[this.first + k];
      const info = g.uTreeInfo.value[k];
      if (!m || m.strength < 1 || m.changes !== changes) this.settled = false;
      if (!m) {
        info.set(0, 0, 1);
        continue;
      }
      m.strength = Math.min(1, m.strength + dt / APPEAR_SECONDS);
      const { frame: f } = m;
      const texel = (2 * f.half) / this.texels;
      info.set(f.index, m.strength, (0.5 + 1.5 * texel) / (DEPTH * f.half));
      const rel = sub(eye, f.origin);
      this.axis(g.uTreeX.value[k], f.x, rel, f.middle[0], f.half);
      this.axis(g.uTreeY.value[k], f.y, rel, f.middle[1], f.half);
      this.axis(g.uTreeZ.value[k], f.sun, rel, f.middle[2], DEPTH * f.half);
      const below = sub(foot, f.origin);
      g.uTreeFoot.value[k].set((dot(below, f.x) - f.middle[0]) / f.half, (dot(below, f.y) - f.middle[1]) / f.half, (dot(below, f.sun) - f.middle[2]) / (DEPTH * f.half));
    }
  }

  /** Draws a tree of no size, so that the browser compiles the shader now and not when the first
   *  trees come into view, in the middle of a flight. */
  private warmUp(): void {
    this.warm = true;
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    for (const name of ['aPlace', 'aLook']) geometry.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(4), 4));
    geometry.instanceCount = 1;
    let n = 0;
    for (const art of this.materials.keys()) this.place({ art, low: false, geometry, center: [0, 0, 0], up: [0, 1, 0], radius: 0, total: 1, far: 1, grown: 1 }, n++, [0, 0, 0]);
    this.render(0);
    for (const m of this.pool) m.visible = false;
    geometry.dispose();
  }

  private render(layer: number): void {
    this.renderer.setRenderTarget(this.target, layer);
    this.renderer.render(this.scene, this.camera);
    this.renderer.setRenderTarget(null);
  }

  private axis(to: THREE.Vector4, a: Vec3, rel: Vec3, middle: number, half: number): void {
    to.set(a[0] / half, a[1] / half, a[2] / half, (dot(rel, a) - middle) / half);
  }

  private make(index: number, eye: Vec3, foot: Vec3, sun: Vec3, casters: readonly Caster[], changes: number): void {
    const f = treeFrame(index, this.texels, this.origin!, foot, sun);
    const none: Vec3 = [0, 0, 0];
    for (const { uniforms: u } of this.materials.values()) {
      this.axis(u.uX.value, f.x, none, f.middle[0], f.half);
      this.axis(u.uY.value, f.y, none, f.middle[1], f.half);
      this.axis(u.uZ.value, f.sun, none, f.middle[2], DEPTH * f.half);
      u.uSun.value.set(...sun);
      u.uEye.value.set(...sub(eye, f.origin));
    }
    let n = 0;
    for (const c of casters) if ((!c.low || f.half <= LOW_REACH) && reaches(f, c.center, c.radius)) this.place(c, n++, f.origin);
    for (let i = n; i < this.pool.length; i++) this.pool[i].visible = false;
    this.render(index);
    // Another place fades in like a new map.
    const old = this.maps[index];
    const same = old && outdated(old.frame, foot, old.frame.sun) < 5;
    this.maps[index] = { frame: f, eye, changes, age: 0, strength: same ? old.strength : 0 };
    this.drawn++;
  }

  private place(c: Caster, i: number, origin: Vec3): void {
    const material = this.materials.get(c.art)!;
    let mesh = this.pool[i];
    if (!mesh) {
      mesh = this.pool[i] = new THREE.Mesh();
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
      this.scene.add(mesh);
    }
    mesh.visible = true;
    mesh.geometry = c.geometry;
    mesh.material = material;
    const u = material.uniforms;
    const rel = sub(c.center, origin);
    mesh.onBeforeRender = () => {
      u.uCenter.value.set(...rel);
      u.uUp.value.set(...c.up);
      u.uCount.value = c.total;
      u.uFar.value = c.far;
      u.uGrown.value = c.grown;
      material.uniformsNeedUpdate = true;
    };
  }

  dispose(): void {
    if (this.globals.uTreeShade.value === this.target.texture) {
      this.globals.uTreeShade.value = null;
      this.globals.uTreeMaps.value = 0;
    }
    this.target.dispose();
    this.scene.clear();
    retire(...this.materials.values());
  }
}
