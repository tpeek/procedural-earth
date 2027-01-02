/** Shadows that mountains, ridges and canyon walls throw on the ground and on trees.
 *
 *  For every spot of a map the graphics chip works out how high the shadow reaches above the
 *  ground there. Ground is in shadow where that is more than nothing, a tree up to that height.
 *  It takes three steps: draw the heights of the loaded tiles from above; let every spot look
 *  towards the sun, in a few passes of which each looks four times as far as the one before;
 *  then subtract the ground again. All of it is done twice, for the lower and the upper edge of
 *  the sun, and between the two lies the half-shadow, wider the further its cause is away. */
import * as THREE from 'three';
import { addScaled, dot, length, scale, smoothstep, sub, type Vec3 } from '../core/math';
import type { TileNode } from '../terrain/quadtree';
import { anchorFor, climbed, DRIFT, elsewhere, finestPower, LARGEST, makeFrame, MAX_SHADOW_MAPS, type ShadowFrame, SMALLEST, staleness, tilesFor, USABLE } from '../terrain/shadowFrames';
import type { Globals } from './globals';
import { retire } from './retire';

export interface ShadowSettings {
  /** Texels along a side of each map, a power of two. */
  texels: number;
  /** Number of maps, each twice as wide as the one before. */
  maps: number;
}

/** From these heights in metres on, shadows are too small to see from above. */
const FADE_FROM = 1.2e6;
const FADE_TO = 3e6;
const APPEAR_SECONDS = 0.4;
/** Height where there is no ground at all, in metres. */
const NOTHING = -1e6;
/** Clouds have no small features, so maps for them have this many times fewer texels along a side. */
const ALOFT = 4;
/** While tiles are arriving, wait this long before drawing the same map again. */
const SETTLE_SECONDS = 0.4;

export const SHADOW_GLSL = /* glsl */ `
precision highp sampler2DArray;
uniform sampler2DArray uShade;
uniform int uShadeMaps;
/** 1 / size in metres of the finest texel. */
uniform float uShadeFinest;
/** From a place relative to the camera to -1..1 on the map. */
uniform vec4 uShadeX[${MAX_SHADOW_MAPS}];
uniform vec4 uShadeY[${MAX_SHADOW_MAPS}];
/** Layer, how far the map has faded in, height ignored in metres, and how far the sun has climbed
 *  since the map was made, in widths of the sun. */
uniform vec4 uShadeInfo[${MAX_SHADOW_MAPS}];
uniform float uShadeStrength;
float shadeIn(vec4 info, vec2 at, float above) {
  // The further away the mountain, the wider the half-shadow, and the faster it moves.
  vec2 d = textureLod(uShade, vec3(at * 0.5 + 0.5, info.x), 0.0).rg;
  float wide = max(0.0, d.x - d.y);
  return smoothstep(0.0, 1.0, (above + info.z + wide * info.w - d.y) / max(wide, info.z * 0.4));
}
vec2 shadeSpot(int i, vec3 rel) {
  return vec2(dot(rel, uShadeX[i].xyz) + uShadeX[i].w, dot(rel, uShadeY[i].xyz) + uShadeY[i].w);
}
/** Share of the sun that mountains leave to a place at rel from the camera, above metres over the
 *  ground. px is the size of the spot in metres. */
float sunShare(vec3 rel, float above, float px) {
  if (uShadeMaps == 0) return 1.0;
  // Each map is twice as wide as the one before, so the finest tells which one to use. They are
  // not quite concentric: this is the first that may reach here, and the next one surely does.
  // Texels smaller than a pixel would only flicker.
  vec2 at = abs(shadeSpot(0, rel));
  int last = uShadeMaps - 1;
  int i = clamp(int(log2(max(px * uShadeFinest * 0.5, max(at.x, at.y) * ${(1 / (USABLE + 2 * DRIFT)).toFixed(4)})) + 1.0), 0, last);
  at = shadeSpot(i, rel);
  float inside = uShadeInfo[i].y * (1.0 - smoothstep(${(USABLE - 0.16).toFixed(2)}, ${USABLE.toFixed(2)}, max(abs(at.x), abs(at.y))));
  float lit = inside > 0.0 ? shadeIn(uShadeInfo[i], at, above) : 1.0;
  if (inside < 1.0) {
    // Near its edge, or while it fades in, a map gives way to the next.
    float next = 1.0;
    if (i < last) next = mix(1.0, shadeIn(uShadeInfo[i + 1], shadeSpot(i + 1, rel), above), uShadeInfo[i + 1].y);
    lit = mix(next, lit, inside);
  }
  return mix(1.0, lit, uShadeStrength);
}
`;

/** For what floats above the ground. */
export const ALOFT_GLSL = /* glsl */ `
/** How high the shadow reaches, for the upper and the lower edge of the sun, in metres above the plane on
 *  which the map lies, and the place relative to the camera in that measure. */
uniform sampler2DArray uShadeTop;
uniform vec4 uShadeZ[${MAX_SHADOW_MAPS}];
float aloftIn(int i, vec3 rel, vec2 at) {
  vec2 top = textureLod(uShadeTop, vec3(at * 0.5 + 0.5, uShadeInfo[i].x), 0.0).rg;
  float wide = max(0.0, top.x - top.y);
  float soft = uShadeInfo[i].z * ${ALOFT.toFixed(1)};
  return smoothstep(0.0, 1.0, (dot(rel, uShadeZ[i].xyz) + uShadeZ[i].w + soft * 2.0 + wide * uShadeInfo[i].w - top.y) / max(wide, soft));
}
/** Share of the sun that mountains leave to a place in the air at rel from the camera, in metres. px is
 *  the size of the spot. */
float sunShareAloft(vec3 rel, float px) {
  if (uShadeMaps == 0) return 1.0;
  vec2 at = abs(shadeSpot(0, rel));
  int last = uShadeMaps - 1;
  int i = clamp(int(log2(max(px * uShadeFinest * ${(0.5 / ALOFT).toFixed(4)}, max(at.x, at.y) * ${(1 / (USABLE + 2 * DRIFT)).toFixed(4)})) + 1.0), 0, last);
  at = shadeSpot(i, rel);
  float inside = uShadeInfo[i].y * (1.0 - smoothstep(${(USABLE - 0.16).toFixed(2)}, ${USABLE.toFixed(2)}, max(abs(at.x), abs(at.y))));
  float lit = inside > 0.0 ? aloftIn(i, rel, at) : 1.0;
  if (inside < 1.0) lit = mix(i < last ? mix(1.0, aloftIn(i + 1, rel, shadeSpot(i + 1, rel)), uShadeInfo[i + 1].y) : 1.0, lit, inside);
  return mix(1.0, lit, uShadeStrength);
}
`;

const HEIGHT_VERTEX = /* glsl */ `
precision highp float;
uniform vec4 uX, uY, uUp;
uniform int uSkirt;
out float vHeight;
out float vSkirt;
void main() {
  vHeight = dot(position, uUp.xyz) + uUp.w;
  vSkirt = gl_VertexID >= uSkirt ? 1.0 : 0.0;
  gl_Position = vec4(dot(position, uX.xyz) + uX.w, dot(position, uY.xyz) + uY.w, 0.0, 1.0);
}`;

const HEIGHT_FRAGMENT = /* glsl */ `
precision highp float;
uniform float uDeepest;
in float vHeight;
in float vSkirt;
out vec4 outHeight;
void main() {
  if (vSkirt > 0.0 || vHeight < uDeepest) discard;
  outHeight = vec4(vHeight, 0.0, 0.0, 1.0);
}`;

/** Height of a spot. Hairline cracks between tiles are filled from what lies beside them, or they
 *  would throw shadows like needles. */
const GROUND = /* glsl */ `
precision highp float;
uniform sampler2D uHeight;
float ground(ivec2 p) {
  float h = texelFetch(uHeight, p, 0).r;
  if (h > ${(NOTHING / 2).toFixed(1)}) return h;
  ivec2 last = textureSize(uHeight, 0) - 1;
  for (int k = 0; k < 9; k++) h = max(h, texelFetch(uHeight, clamp(p + ivec2(k % 3, k / 3) - 1, ivec2(0), last), 0).r);
  return h;
}`;

const FULLSCREEN = /* glsl */ `
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/** What comes in from beyond the map's edge is taken from the next larger one. */
const START = GROUND + /* glsl */ `
precision highp sampler2DArray;
uniform sampler2DArray uWide;
uniform float uWideLayer;
/** From x, y (-1..1) and height on this map to x and y on the wider one. */
uniform vec4 uToWideX, uToWideY;
uniform int uTexels;
out vec4 outColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float h = ground(p);
  vec2 top = vec2(h);
  if (p.y == uTexels - 1 && uWideLayer >= 0.0) {
    vec4 at = vec4((vec2(p) + 0.5) / float(uTexels) * 2.0 - 1.0, h, 1.0);
    top = max(top, h + textureLod(uWide, vec3(vec2(dot(at, uToWideX), dot(at, uToWideY)) * 0.5 + 0.5, uWideLayer), 0.0).rg);
  }
  outColor = vec4(top, 0.0, 1.0);
}`;

const LOOK = /* glsl */ `
precision highp float;
uniform sampler2D uTop;
uniform int uTexels;
uniform int uStep;
uniform float uTexel;
uniform vec2 uRise;
out vec4 outColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 top = texelFetch(uTop, p, 0).rg;
  for (int j = 1; j < 4; j++) {
    int y = p.y + j * uStep;
    if (y >= uTexels) break;
    top = max(top, texelFetch(uTop, ivec2(p.x, y), 0).rg - float(j * uStep) * uTexel * uRise);
  }
  outColor = vec4(top, 0.0, 1.0);
}`;

/** The spot's own height is left out: below zero, the result says by how much the sun clears. */
const FINISH = GROUND + /* glsl */ `
uniform sampler2D uTop;
uniform int uTexels;
uniform float uTexel;
uniform vec2 uRise;
out vec4 outColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 top = p.y == uTexels - 1 ? vec2(-1e5) : texelFetch(uTop, p + ivec2(0, 1), 0).rg - uTexel * uRise;
  outColor = vec4(clamp(top - ground(p), -3e4, 3e4), 0.0, 1.0);
}`;

/** The same before the ground is left out, and coarser. Of several heights it keeps the lowest, or clouds
 *  that touch a slope would lie in the shadow of its upper part. */
const ABOVE = /* glsl */ `
precision highp float;
uniform sampler2D uTop;
out vec4 outColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) * ${ALOFT};
  vec2 top = vec2(3e4);
  for (int k = 0; k < ${ALOFT * ALOFT}; k++) top = min(top, max(vec2(-3e4), texelFetch(uTop, p + ivec2(k % ${ALOFT}, k / ${ALOFT}), 0).rg));
  outColor = vec4(top, 0.0, 1.0);
}`;

interface ShadowMap {
  frame: ShadowFrame;
  tiles: TileNode[];
  /** Which tiles there were to choose from, by the terrain's count of changes. */
  changes: number;
  /** Seconds since it was drawn, and how far it has faded in. */
  age: number;
  strength: number;
}

export class GroundShadows {
  enabled = true;
  /** Maps drawn since the start, for measurements. */
  drawn = 0;
  /** By power, modulo the number of maps: zooming then replaces one map and keeps the others. */
  private readonly maps: (ShadowMap | null)[];
  private readonly target: THREE.WebGLArrayRenderTarget;
  private readonly aloft: THREE.WebGLArrayRenderTarget;
  private readonly height: THREE.WebGLRenderTarget;
  private readonly tops: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private readonly heights = new THREE.Scene();
  private readonly pool: THREE.Mesh[] = [];
  private readonly pass = new THREE.Scene();
  private readonly quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly nothing = new THREE.Color(NOTHING, 0, 0);
  private readonly clearColor = new THREE.Color();
  private readonly draw: THREE.ShaderMaterial;
  private readonly start: THREE.ShaderMaterial;
  private readonly look: THREE.ShaderMaterial;
  private readonly finish: THREE.ShaderMaterial;
  private readonly above: THREE.ShaderMaterial;
  private readonly supported: boolean;
  /** True when no map is missing, out of date or still fading in. */
  settled = false;
  private warm = false;
  private power = 0;
  private origin: Vec3 | null = null;
  private turn = 0;
  private readonly wanted: TileNode[] = [];

  constructor(
    private readonly renderer: THREE.WebGLRenderer, private readonly globals: Globals,
    private readonly settings: ShadowSettings, private readonly radius: number, private readonly quads: number,
  ) {
    const { texels, maps } = settings;
    this.maps = new Array<ShadowMap | null>(maps).fill(null);
    // Heights need all 32 bits. A chip that cannot draw them goes without shadows.
    this.supported = !!renderer.getContext().getExtension('EXT_color_buffer_float');
    const make = (format: THREE.PixelFormat) => new THREE.WebGLRenderTarget(texels, texels, {
      type: THREE.FloatType, format, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false,
    });
    this.height = make(THREE.RedFormat);
    this.tops = [make(THREE.RGFormat), make(THREE.RGFormat)];
    const stack = (size: number) => new THREE.WebGLArrayRenderTarget(size, size, maps, {
      type: THREE.HalfFloatType, format: THREE.RGFormat, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
    });
    this.target = stack(texels);
    this.aloft = stack(texels / ALOFT);
    const material = (vertexShader: string, fragmentShader: string, uniforms: Record<string, THREE.IUniform>) => new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader, fragmentShader, uniforms, depthTest: false, depthWrite: false, blending: THREE.NoBlending, side: THREE.DoubleSide,
    });
    const common = { uTexels: { value: texels }, uTexel: { value: 1 }, uRise: { value: new THREE.Vector2() } };
    const uHeight = { value: this.height.texture };
    this.draw = material(HEIGHT_VERTEX, HEIGHT_FRAGMENT, {
      uX: { value: new THREE.Vector4() }, uY: { value: new THREE.Vector4() }, uUp: { value: new THREE.Vector4() },
      uSkirt: { value: (quads + 1) ** 2 }, uDeepest: { value: -0.7 * radius },
    });
    this.start = material(FULLSCREEN, START, {
      ...common, uHeight, uWide: { value: this.target.texture }, uWideLayer: { value: -1 },
      uToWideX: { value: new THREE.Vector4() }, uToWideY: { value: new THREE.Vector4() },
    });
    this.look = material(FULLSCREEN, LOOK, { ...common, uTop: { value: null }, uStep: { value: 1 } });
    this.finish = material(FULLSCREEN, FINISH, { ...common, uHeight, uTop: { value: null } });
    this.above = material(FULLSCREEN, ABOVE, { uTop: { value: null } });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.start);
    this.quad.frustumCulled = false;
    this.pass.add(this.quad);
    for (const s of [this.heights, this.pass]) s.matrixWorldAutoUpdate = false;
    globals.uShade.value = this.target.texture;
    globals.uShadeTop.value = this.aloft.texture;
    globals.uShadeMaps.value = 0;
  }

  /** Call once a frame before drawing the world.
   *  @param ground elevation of the ground below the camera
   *  @param changes grows whenever a tile comes or goes */
  update(eye: Vec3, ground: number, sun: Vec3, roots: readonly TileNode[], changes: number, dt: number): void {
    const g = this.globals;
    const r = length(eye);
    const height = Math.max(0, r - this.radius - ground);
    const visible = 1 - smoothstep(FADE_FROM, FADE_TO, height);
    this.power = finestPower(height, this.power);
    const count = Math.min(this.settings.maps, LARGEST - this.power + 1);
    const widest = SMALLEST * 2 ** (this.power + count - 1);
    // Past dusk on all of the map there is no sunlight to take away.
    const night = dot(eye, sun) / r < -widest / this.radius - 0.03;
    if (this.supported && !this.warm && roots.every((n) => n.slot)) {
      // The first map makes the browser compile the shaders. That must not wait until the camera
      // comes down, when every frame counts.
      this.warm = true;
      this.origin = scale(eye, this.radius / r);
      this.make(LARGEST, this.origin, sun, roots, changes);
    }
    if (!this.enabled || !this.supported || visible <= 0 || night) {
      g.uShadeMaps.value = 0;
      this.settled = true;
      return;
    }
    const foot = scale(eye, (this.radius + ground) / r);
    // Texels stay where they are on the ground for as long as the origin does.
    this.origin = anchorFor(this.origin, foot, this.power);

    for (const m of this.maps) if (m) m.age += dt;
    this.turn = (this.turn + 1) % count;
    let worst = 1;
    let next = -1;
    for (let i = count - 1; i >= 0; i--) {
      const power = this.power + i;
      const m = this.mapAt(power);
      // Missing ones come first, and of those the widest: each takes from the next wider one what
      // comes in over its edge.
      let need = m && !elsewhere(m.frame, foot) ? Math.min(999, staleness(m.frame, foot, sun)) : 1000 + i;
      if (m && need < 1 && i === this.turn && m.age > SETTLE_SECONDS && m.changes !== changes) {
        // Is any of the new tiles of use here?
        m.changes = changes;
        tilesFor(m.frame, this.settings.texels, this.quads, roots, this.radius, this.wanted);
        if (this.wanted.length !== m.tiles.length || this.wanted.some((n, j) => n !== m.tiles[j])) need = 1;
      }
      if (need >= worst) {
        worst = need;
        next = power;
      }
    }
    if (next >= 0) this.make(next, foot, sun, roots, changes);
    this.settled = next < 0;

    g.uShadeMaps.value = count;
    g.uShadeStrength.value = visible;
    g.uShadeFinest.value = this.settings.texels / (2 * SMALLEST * 2 ** this.power);
    for (let i = 0; i < count; i++) {
      const m = this.mapAt(this.power + i);
      const info = g.uShadeInfo.value[i];
      if (!m || m.strength < 1 || m.changes !== changes) this.settled = false;
      if (!m || elsewhere(m.frame, foot)) {
        info.set(0, 0, 0, 1);
        g.uShadeX.value[i].set(0, 0, 0, 0);
        g.uShadeY.value[i].set(0, 0, 0, 0);
        g.uShadeZ.value[i].set(0, 0, 0, 0);
        continue;
      }
      m.strength = Math.min(1, m.strength + dt / APPEAR_SECONDS);
      const { frame: f } = m;
      const texel = (2 * f.half) / this.settings.texels;
      info.set((this.power + i) % this.maps.length, m.strength, 0.12 * texel, climbed(f, sun));
      const rel = sub(eye, f.origin);
      g.uShadeX.value[i].set(f.x[0] / f.half, f.x[1] / f.half, f.x[2] / f.half, (dot(rel, f.x) - f.middle[0]) / f.half);
      g.uShadeY.value[i].set(f.y[0] / f.half, f.y[1] / f.half, f.y[2] / f.half, (dot(rel, f.y) - f.middle[1]) / f.half);
      g.uShadeZ.value[i].set(f.up[0], f.up[1], f.up[2], dot(rel, f.up));
    }
  }

  private mapAt(power: number): ShadowMap | null {
    const m = this.maps[power % this.maps.length];
    return m?.frame.power === power ? m : null;
  }

  private make(power: number, foot: Vec3, sun: Vec3, roots: readonly TileNode[], changes: number): void {
    const { texels } = this.settings;
    const { renderer } = this;
    const f = makeFrame(power, texels, this.origin!, foot, sun);
    const tiles: TileNode[] = [];
    tilesFor(f, texels, this.quads, roots, this.radius, tiles);
    if (!tiles.length) return;
    const texel = (2 * f.half) / texels;

    tiles.forEach((n, i) => this.place(n, i, f));
    for (let i = tiles.length; i < this.pool.length; i++) this.pool[i].visible = false;
    renderer.setRenderTarget(this.height);
    renderer.getClearColor(this.clearColor);
    renderer.setClearColor(this.nothing, 1);
    renderer.render(this.heights, this.camera);
    renderer.setClearColor(this.clearColor, 1);

    const wide = this.mapAt(power + 1);
    for (const m of [this.start, this.look, this.finish]) {
      m.uniforms.uTexel.value = texel;
      m.uniforms.uRise.value.set(f.rise[0], f.rise[1]);
    }
    const u = this.start.uniforms;
    u.uWideLayer.value = wide ? (power + 1) % this.maps.length : -1;
    if (wide) {
      const w = wide.frame;
      const middle = addScaled(addScaled(sub(f.origin, w.origin), f.x, f.middle[0]), f.y, f.middle[1]);
      const row = (axis: Vec3, at: number, to: THREE.Vector4) =>
        to.set((dot(f.x, axis) * f.half) / w.half, (dot(f.y, axis) * f.half) / w.half, dot(f.up, axis) / w.half, (dot(middle, axis) - at) / w.half);
      row(w.x, w.middle[0], u.uToWideX.value);
      row(w.y, w.middle[1], u.uToWideY.value);
    }
    let [to, from] = this.tops;
    this.run(this.start, to);
    for (let step = 1; step < texels; step *= 4) {
      [from, to] = [to, from];
      this.look.uniforms.uTop.value = from.texture;
      this.look.uniforms.uStep.value = step;
      this.run(this.look, to);
    }
    this.finish.uniforms.uTop.value = to.texture;
    const layer = power % this.maps.length;
    this.run(this.finish, this.target, layer);
    this.above.uniforms.uTop.value = to.texture;
    this.run(this.above, this.aloft, layer);
    renderer.setRenderTarget(null);

    // Another place fades in like a new map.
    const old = this.mapAt(power);
    this.maps[layer] = { frame: f, tiles, changes, age: 0, strength: old && !elsewhere(old.frame, foot) ? old.strength : 0 };
    this.drawn++;
  }

  private run(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget, layer = 0): void {
    this.quad.material = material;
    this.renderer.setRenderTarget(target, layer);
    this.renderer.render(this.pass, this.camera);
  }

  private place(n: TileNode, i: number, f: ShadowFrame): void {
    let mesh = this.pool[i];
    if (!mesh) {
      mesh = this.pool[i] = new THREE.Mesh(undefined, this.draw);
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
      mesh.renderOrder = i;
      this.heights.add(mesh);
    }
    mesh.visible = true;
    mesh.geometry = n.slot!.mesh.geometry;
    const rel = sub(n.center, f.origin);
    const u = this.draw.uniforms;
    const k = 1 / f.half;
    mesh.onBeforeRender = () => {
      u.uX.value.set(f.x[0] * k, f.x[1] * k, f.x[2] * k, (dot(rel, f.x) - f.middle[0]) * k);
      u.uY.value.set(f.y[0] * k, f.y[1] * k, f.y[2] * k, (dot(rel, f.y) - f.middle[1]) * k);
      u.uUp.value.set(f.up[0], f.up[1], f.up[2], dot(rel, f.up));
      this.draw.uniformsNeedUpdate = true;
    };
  }

  dispose(): void {
    if (this.globals.uShade.value === this.target.texture) {
      this.globals.uShade.value = this.globals.uShadeTop.value = null;
      this.globals.uShadeMaps.value = 0;
    }
    this.target.dispose();
    this.aloft.dispose();
    this.height.dispose();
    for (const t of this.tops) t.dispose();
    this.quad.geometry.dispose();
    retire(this.draw, this.start, this.look, this.finish, this.above);
  }
}
