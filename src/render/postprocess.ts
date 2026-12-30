/** HDR scene target, light bloom, exposure and tone mapping. */
import * as THREE from 'three';
import { retire } from './retire';

const VERT = /* glsl */ `
out vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.5, 1.0); }`;

const DOWN = /* glsl */ `
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uStep;
uniform float uClamp;
in vec2 vUv;
out vec4 outColor;
void main() {
  vec3 s = texture(uSrc, vUv).rgb * 4.0;
  s += texture(uSrc, vUv + uStep * vec2(-1, -1)).rgb + texture(uSrc, vUv + uStep * vec2(1, -1)).rgb;
  s += texture(uSrc, vUv + uStep * vec2(-1, 1)).rgb + texture(uSrc, vUv + uStep * vec2(1, 1)).rgb;
  outColor = vec4(min(s / 8.0, vec3(uClamp)), 1.0);
}`;

const UP = /* glsl */ `
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uStep;
in vec2 vUv;
out vec4 outColor;
void main() {
  vec3 s = vec3(0.0);
  s += texture(uSrc, vUv + uStep * vec2(-2, 0)).rgb + texture(uSrc, vUv + uStep * vec2(2, 0)).rgb;
  s += texture(uSrc, vUv + uStep * vec2(0, -2)).rgb + texture(uSrc, vUv + uStep * vec2(0, 2)).rgb;
  s += 2.0 * (texture(uSrc, vUv + uStep * vec2(-1, 1)).rgb + texture(uSrc, vUv + uStep * vec2(1, 1)).rgb);
  s += 2.0 * (texture(uSrc, vUv + uStep * vec2(-1, -1)).rgb + texture(uSrc, vUv + uStep * vec2(1, -1)).rgb);
  outColor = vec4(s / 12.0, 1.0);
}`;

const FINISH = /* glsl */ `
precision highp float;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform float uExposure;
uniform float uBloomAmount;
in vec2 vUv;
out vec4 outColor;
/** Stephen Hill's fit of the ACES reference transform. */
vec3 aces(vec3 c) {
  c = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777) * c;
  vec3 a = c * (c + 0.0245786) - 0.000090537;
  vec3 b = c * (0.983729 * c + 0.4329510) + 0.238081;
  c = a / b;
  return clamp(mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602) * c, 0.0, 1.0);
}
void main() {
  vec3 c = (texture(uScene, vUv).rgb * (1.0 - uBloomAmount * 5.0) + texture(uBloom, vUv).rgb * uBloomAmount) * uExposure;
  c = aces(c);
  c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  // Half a code value of noise hides banding in skies and night-side gradients.
  float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  outColor = vec4(c + (n - 0.5) / 255.0, 1.0);
}`;

const LEVELS = 5;
/** Frames between light readings; the eye adapts far more slowly than this. */
const METER_INTERVAL = 12;

const fromHalf = (h: number): number => {
  const e = (h >> 10) & 31;
  const m = h & 1023;
  if (h & 0x8000) return 0;
  return e === 0 ? (m / 1024) * 2 ** -14 : e === 31 ? 65504 : (1 + m / 1024) * 2 ** (e - 15);
};

export class PostProcess {
  readonly target: THREE.WebGLRenderTarget;
  exposure = 1;
  /** Geometric mean luminance of recent frames, before exposure. Null until measured. */
  sceneLight: number | null = null;
  private frame = 0;
  private reading = false;
  private readonly chain: THREE.WebGLRenderTarget[] = [];
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: THREE.Mesh;
  private readonly down: THREE.ShaderMaterial;
  private readonly up: THREE.ShaderMaterial;
  private readonly finish: THREE.ShaderMaterial;

  constructor() {
    const depth = new THREE.DepthTexture(4, 4, THREE.FloatType);
    // Copying the depth out takes time. The engine asks for it only while clouds need it.
    this.target = new THREE.WebGLRenderTarget(4, 4, {
      type: THREE.HalfFloatType, depthTexture: depth, resolveDepthBuffer: false, storeMultisampledDepthBuffer: false,
    });
    for (let i = 0; i < LEVELS; i++) {
      this.chain.push(new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false }));
    }
    const make = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>, additive = false) =>
      new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false,
        ...(additive ? { transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor } : {}),
      });
    this.down = make(DOWN, { uSrc: { value: null }, uStep: { value: new THREE.Vector2() }, uClamp: { value: 400 } });
    this.up = make(UP, { uSrc: { value: null }, uStep: { value: new THREE.Vector2() } }, true);
    this.finish = make(FINISH, { uScene: { value: null }, uBloom: { value: null }, uExposure: { value: 1 }, uBloomAmount: { value: 0.035 } });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.finish);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  setSize(w: number, h: number, samples: number): void {
    if (samples !== this.target.samples) {
      this.target.samples = samples;
      this.target.dispose();
    }
    this.target.setSize(w, h);
    this.chain.forEach((t, i) => t.setSize(Math.max(2, w >> (i + 1)), Math.max(2, h >> (i + 1))));
  }

  /** Reads the smallest bloom level back without stalling the GPU. */
  private meter(renderer: THREE.WebGLRenderer): void {
    if (this.reading || this.frame++ % METER_INTERVAL !== 0) return;
    const t = this.chain[LEVELS - 1];
    const { width, height } = t;
    const px = new Uint16Array(width * height * 4);
    this.reading = true;
    renderer.readRenderTargetPixelsAsync(t, 0, 0, width, height, px).then(() => {
      // The shader always writes full alpha. Without it the GPU refused the read, as some
      // do for this format, and the zeros would pass for darkness.
      if (fromHalf(px[3]) < 0.5) {
        this.sceneLight = null;
        return;
      }
      let sum = 0;
      let weight = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const o = (y * width + x) * 4;
          const l = 0.25 * fromHalf(px[o]) + 0.65 * fromHalf(px[o + 1]) + 0.1 * fromHalf(px[o + 2]);
          // Centre-weighted, like a camera meter.
          const u = (x + 0.5) / width - 0.5;
          const v = (y + 0.5) / height - 0.5;
          const w = 1 - 1.4 * (u * u + v * v);
          sum += w * Math.log(l + 1e-4);
          weight += w;
        }
      }
      this.sceneLight = Math.exp(sum / weight);
    }).catch(() => { this.sceneLight = null; }).finally(() => { this.reading = false; });
  }

  /** source: the picture to finish, which is `target` unless something was laid over it. */
  render(renderer: THREE.WebGLRenderer, source: THREE.WebGLRenderTarget = this.target): void {
    const pass = (mat: THREE.ShaderMaterial, src: THREE.WebGLRenderTarget, dst: THREE.WebGLRenderTarget) => {
      mat.uniforms.uSrc.value = src.texture;
      mat.uniforms.uStep.value.set(1 / src.width, 1 / src.height);
      this.quad.material = mat;
      renderer.setRenderTarget(dst);
      renderer.render(this.scene, this.camera);
    };
    this.chain.forEach((t, i) => pass(this.down, i ? this.chain[i - 1] : source, t));
    this.meter(renderer);
    for (let i = LEVELS - 1; i > 0; i--) pass(this.up, this.chain[i], this.chain[i - 1]);
    const u = this.finish.uniforms;
    u.uScene.value = source.texture;
    u.uBloom.value = this.chain[0].texture;
    u.uExposure.value = this.exposure;
    // Each upsample adds a level, so the chain sums LEVELS copies of the image.
    u.uBloomAmount.value = 0.045 / LEVELS;
    this.quad.material = this.finish;
    renderer.setRenderTarget(null);
    renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    for (const t of [this.target, ...this.chain]) t.dispose();
    this.quad.geometry.dispose();
    retire(this.down, this.up, this.finish);
  }
}
