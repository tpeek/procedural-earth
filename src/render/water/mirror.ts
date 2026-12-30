/** What water reflects: the last finished picture with its depth. A reflected ray is followed through
 *  it until it passes behind something. Whatever lies outside of the picture cannot be seen in the
 *  water either, and an even sky takes its place. */
import * as THREE from 'three';
import { length, smoothstep, sub, type Vec3 } from '../../core/math';
import { retire } from '../retire';
import { DEPTH_GLSL } from '../clouds/volume';
import type { Globals, ViewUniforms } from '../globals';

/** Most steps along a ray. */
export const MOST_REFLECTION = 24;
/** Below this many metres above the ground water reflects its surroundings, and halfway down in full. */
const FROM = 30_000;
/** A camera that moves farther in one frame, as a share of its height above the ground, has jumped. */
const LEAP = 0.5;

/** Nothing this many metres high stands close to water. */
export const TALLEST = 150;

export const MIRROR_GLSL = /* glsl */ `
/** The last picture, and in alpha one over the distance in metres along its axis of sight. */
uniform highp sampler2D uMirror;
uniform mat4 uMirrorViewProj;
/** From a place in it, -1..1 across, to the way of sight, one metre deep. */
uniform mat3 uMirrorRay;
/** How far the camera has moved since, metres. */
uniform vec3 uMirrorMoved;
/** How much it counts, and the number of steps. */
uniform vec2 uMirrorOn;
/** Light that a ray from the water at rel, dist metres away, brings along rd; how much of it is known
 *  in alpha. px is the width of a pixel there in metres, waves the height of the waves around, and blur
 *  the angle in radians that ripples spread the light over. Only things at least tall metres high are
 *  looked for nearby. Where nothing can be, the way things look from afar is enough. */
vec4 mirrored(vec3 rel, vec3 rd, vec3 up, float dist, float px, float waves, float blur, float tall) {
  if (uMirrorOn.x <= 0.0) return vec4(0.0);
  vec3 from = rel + uMirrorMoved;
  // On the picture a ray is a straight line, from the water to where it ends infinitely far away.
  vec4 a = uMirrorViewProj * vec4(from, 1.0);
  vec4 b = uMirrorViewProj * vec4(rd, 0.0);
  if (a.w <= 0.0) return vec4(0.0);
  vec2 size = vec2(textureSize(uMirror, 0));
  const vec2 EDGE = vec2(0.992);
  // Only what rises out of the water can be seen in it, never the water itself. And things nearer than
  // the water stand in front of it and hide what is behind them.
  float level = dot(from, up) + 0.05 + 3.0 * px + waves;
  vec3 rise = up * uMirrorRay;
  float nearest = 1.0 / (0.97 * a.w);
  float before = 0.0;
  float far = -1.0;
  float was = a.w;
  vec2 hit = vec2(2.0);
  vec2 at = vec2(0.0);
  // Waves blur whatever they reflect, which saves half of the way.
  float pace = (waves > 0.5 ? 2.0 : 1.0) / uMirrorOn.y;
  for (float s = tall < ${TALLEST.toFixed(1)} ? 0.5 * pace : 1.0; s < 1.0; s += pace) {
    // Even steps across the picture.
    float t = dist * s / (1.0 - s);
    vec4 c = a + b * t;
    if (c.w <= 0.0) break;
    float inv = 1.0 / c.w;
    at = c.xy * inv;
    vec2 spot = clamp(at, -EDGE, EDGE);
    float there = texelFetch(uMirror, ivec2((spot * 0.5 + 0.5) * size), 0).a;
    if (there > inv && there < nearest && rise.x * spot.x + rise.y * spot.y + rise.z > (level + tall) * there
      && c.w - 1.0 / there < 1.5 * abs(c.w - was) + 0.08 / there) {
      far = t;
      hit = spot;
      break;
    }
    before = t;
    was = c.w;
  }
  if (far >= 0.0) {
    for (int k = 0; k < 4; k++) {
      float mid = 0.5 * (before + far);
      vec4 m = a + b * mid;
      vec2 q = clamp(m.xy / m.w, -EDGE, EDGE);
      if (texelFetch(uMirror, ivec2((q * 0.5 + 0.5) * size), 0).a * m.w > 1.0) { far = mid; hit = q; } else before = mid;
    }
  } else {
    // Most rays end in the sky or on far hills.
    if (b.w <= 0.0) return vec4(0.0);
    at = b.xy / b.w;
    hit = clamp(at, -EDGE, EDGE);
    float there = texelFetch(uMirror, ivec2((hit * 0.5 + 0.5) * size), 0).a;
    if (there >= nearest || (there > 1e-5 && rise.x * hit.x + rise.y * hit.y + rise.z <= level * there)) return vec4(0.0);
  }
  // Past the edge of the picture, what is at the edge has to do.
  float over = 0.5 * distance(at, clamp(at, -EDGE, EDGE));
  float spread = max(blur, over) / (2.0 * uPixelAngle);
  return vec4(textureLod(uMirror, hit * 0.5 + 0.5, clamp(log2(max(1.0, spread)), 0.0, 5.0)).rgb, uMirrorOn.x * (1.0 - smoothstep(0.1, 0.8, over)));
}
`;

const COPY = /* glsl */ `
precision highp float;
uniform sampler2D uScene;
uniform float uRatio;
${DEPTH_GLSL}
out vec4 outColor;
void main() {
  vec2 at = gl_FragCoord.xy * uRatio;
  // Glare on wet leaves and waves would turn into sparks.
  vec3 c = min(textureLod(uScene, at / vec2(textureSize(uScene, 0)), 0.0).rgb, vec3(60.0));
  float km = depthKm(ivec2(at));
  outColor = vec4(c, km >= SKY ? 0.0 : 0.001 / max(km, 1e-5));
}`;

export class Mirror {
  /** Whether it has been drawn at all, so that its shader is ready. */
  rehearsed = false;
  steps = 12;
  private readonly target: THREE.WebGLRenderTarget;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly old: Vec3 = [0, 0, 0];
  private ready = false;

  constructor(private readonly globals: Globals, private readonly view: ViewUniforms) {
    this.target = new THREE.WebGLRenderTarget(4, 4, {
      type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false,
      vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }', fragmentShader: COPY,
      uniforms: { uScene: { value: null }, uDepth: { value: null }, uDepthRange: { value: new THREE.Vector2() }, uLogFC: view.uLogFC, uRatio: { value: 2 } },
    }));
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
    globals.uMirror.value = this.target.texture;
  }

  setSize(width: number, height: number): void {
    this.target.setSize(Math.max(1, Math.ceil(width / 2)), Math.max(1, Math.ceil(height / 2)));
    this.ready = false;
  }

  /** Whether water this far below the camera reflects its surroundings. */
  wanted(height: number): boolean {
    return this.steps > 0 && height < FROM;
  }

  /** Before drawing: how the camera has moved since the last picture. */
  aim(eye: Vec3, height: number): void {
    const g = this.globals;
    const moved = sub(eye, this.old);
    const on = this.ready && this.wanted(height) && length(moved) < LEAP * Math.max(20, height);
    g.uMirrorOn.value.set(on ? smoothstep(FROM, FROM / 2, height) : 0, Math.min(MOST_REFLECTION, this.steps));
    g.uMirrorMoved.value.set(...moved);
  }

  /** After drawing: keeps the picture for the next one. */
  keep(renderer: THREE.WebGLRenderer, picture: THREE.Texture, depth: THREE.Texture | null, camera: THREE.PerspectiveCamera, eye: Vec3): void {
    const u = this.quad.material.uniforms;
    const e = camera.projectionMatrix.elements;
    u.uScene.value = picture;
    u.uDepth.value = depth;
    u.uDepthRange.value.set(e[10], e[14]);
    renderer.setRenderTarget(this.target);
    renderer.render(this.scene, this.camera);
    const m = this.globals.uMirrorViewProj.value.copy(this.view.uViewProj.value).elements;
    this.globals.uMirrorRay.value.set(m[0], m[4], m[8], m[1], m[5], m[9], m[3], m[7], m[11]).invert();
    this.old.splice(0, 3, ...eye);
    this.ready = this.rehearsed = true;
  }

  /** Forgets the last picture, as when nothing asks for it any more. */
  reset(): void {
    this.ready = false;
  }

  dispose(): void {
    this.target.dispose();
    this.quad.geometry.dispose();
    retire(this.quad.material);
  }
}
