/** Uniforms shared by reference across every material. Update once per frame. */
import * as THREE from 'three';
import { MAX_SHADOW_MAPS } from '../terrain/shadowFrames';
import { SHORE_REACH } from '../world/shoreMap';
import { SQUARES } from './trees/treeFrames';
import { SWELL } from './water/waves';

/** The camera, for passes that cover the whole picture. */
export interface ViewUniforms {
  [key: string]: THREE.IUniform;
  uInvProj: THREE.IUniform<THREE.Matrix4>;
  uCamRot: THREE.IUniform<THREE.Matrix3>;
  uViewProj: THREE.IUniform<THREE.Matrix4>;
  uLogFC: THREE.IUniform<number>;
}

export interface Globals {
  [key: string]: THREE.IUniform;
  /** Ground and atmosphere-top radii, km. */
  uRg: THREE.IUniform<number>;
  uRt: THREE.IUniform<number>;
  uSunDir: THREE.IUniform<THREE.Vector3>;
  uSunE: THREE.IUniform<number>;
  /** Unit vector from planet centre to camera, and camera altitude above the datum in km. */
  uCamUp: THREE.IUniform<THREE.Vector3>;
  uCamH: THREE.IUniform<number>;
  /** Radians subtended by one pixel. */
  uPixelAngle: THREE.IUniform<number>;
  /** Seconds, wrapped; drives waves. */
  uTime: THREE.IUniform<number>;
  /** How far the low and the high clouds have drifted: cosine and sine of each angle. */
  uCloudSpin: THREE.IUniform<THREE.Vector4>;
  /** Slow cloud evolution phase. */
  uCloudPhase: THREE.IUniform<number>;
  uCloudAmount: THREE.IUniform<number>;
  /** Cover removed near the ground, 0..1. */
  uCloudThin: THREE.IUniform<number>;
  /** 0 while low clouds are a blurred sheet, 1 once they have firm edges. */
  uCloudSolid: THREE.IUniform<number>;
  uTransmittance: THREE.IUniform<THREE.Texture | null>;
  uMultiScatter: THREE.IUniform<THREE.Texture | null>;
  uIrradiance: THREE.IUniform<THREE.Texture | null>;
  uCloudMap: THREE.IUniform<THREE.Texture | null>;
  uNoise: THREE.IUniform<THREE.Texture | null>;
  uBillows: THREE.IUniform<THREE.Texture | null>;
  /** Haze near the ground, as a multiple of the clearest air. See `weather/`. */
  uHaze: THREE.IUniform<number>;
  uGloom: THREE.IUniform<THREE.Vector2>;
  uWarmth: THREE.IUniform<number>;
  uFogMap: THREE.IUniform<THREE.Texture | null>;
  uFogX: THREE.IUniform<THREE.Vector4>;
  uFogY: THREE.IUniform<THREE.Vector4>;
  uFog: THREE.IUniform<THREE.Vector4>;
  /** Shadows of mountains; see `shadows.ts`. */
  uShade: THREE.IUniform<THREE.Texture | null>;
  uShadeMaps: THREE.IUniform<number>;
  uShadeStrength: THREE.IUniform<number>;
  uShadeFinest: THREE.IUniform<number>;
  uShadeX: THREE.IUniform<THREE.Vector4[]>;
  uShadeY: THREE.IUniform<THREE.Vector4[]>;
  uShadeInfo: THREE.IUniform<THREE.Vector4[]>;
  uShadeTop: THREE.IUniform<THREE.Texture | null>;
  uShadeZ: THREE.IUniform<THREE.Vector4[]>;
  /** Shadows of trees; see `treeShadows.ts`. */
  uTreeShade: THREE.IUniform<THREE.Texture | null>;
  uTreeMaps: THREE.IUniform<number>;
  uTreeFinest: THREE.IUniform<number>;
  uTreeX: THREE.IUniform<THREE.Vector4[]>;
  uTreeY: THREE.IUniform<THREE.Vector4[]>;
  uTreeZ: THREE.IUniform<THREE.Vector4[]>;
  uTreeInfo: THREE.IUniform<THREE.Vector3[]>;
  uTreeFoot: THREE.IUniform<THREE.Vector3[]>;
  /** Distance at which grass ends, metres; 0 without any. See `cover/`. */
  uCover: THREE.IUniform<number>;
  /** Shores and waves around the camera; see `water/`. */
  uShoreMap: THREE.IUniform<THREE.Texture | null>;
  uShoreX: THREE.IUniform<THREE.Vector4[]>;
  uShoreY: THREE.IUniform<THREE.Vector4[]>;
  uShoreOn: THREE.IUniform<THREE.Vector2>;
  uSwell: THREE.IUniform<THREE.Vector4[]>;
  uMirror: THREE.IUniform<THREE.Texture | null>;
  uMirrorViewProj: THREE.IUniform<THREE.Matrix4>;
  uMirrorRay: THREE.IUniform<THREE.Matrix3>;
  uMirrorMoved: THREE.IUniform<THREE.Vector3>;
  uMirrorOn: THREE.IUniform<THREE.Vector2>;
  /** The breeze; see `wind.ts`. */
  uWind: THREE.IUniform<THREE.Vector3>;
  uGust: THREE.IUniform<THREE.Vector3>;
  /** Daylight around the camera; see `lightProbe.ts`. */
  uProbeSun: THREE.IUniform<THREE.Texture | null>;
  uProbeSky: THREE.IUniform<THREE.Texture | null>;
  uProbeX: THREE.IUniform<THREE.Vector3>;
  uProbeY: THREE.IUniform<THREE.Vector3>;
}

export function createGlobals(radius: number): Globals {
  const rg = radius / 1000;
  const perMap = (n = MAX_SHADOW_MAPS) => ({ value: Array.from({ length: n }, () => new THREE.Vector4()) });
  return {
    uRg: { value: rg },
    uRt: { value: rg + 100 },
    uSunDir: { value: new THREE.Vector3(1, 0, 0) },
    uSunE: { value: 10 },
    uCamUp: { value: new THREE.Vector3(0, 0, 1) },
    uCamH: { value: 10000 },
    uPixelAngle: { value: 0.001 },
    uTime: { value: 0 },
    uCloudSpin: { value: new THREE.Vector4(1, 0, 1, 0) },
    uCloudPhase: { value: 0 },
    uCloudAmount: { value: 1 },
    uCloudThin: { value: 0 },
    uCloudSolid: { value: 0 },
    uTransmittance: { value: null },
    uMultiScatter: { value: null },
    uIrradiance: { value: null },
    uCloudMap: { value: null },
    uNoise: { value: null },
    uBillows: { value: null },
    uHaze: { value: 1 },
    uGloom: { value: new THREE.Vector2() },
    uWarmth: { value: 15 },
    uFogMap: { value: null },
    uFogX: { value: new THREE.Vector4() },
    uFogY: { value: new THREE.Vector4() },
    uFog: { value: new THREE.Vector4() },
    uShade: { value: null },
    uShadeMaps: { value: 0 },
    uShadeStrength: { value: 1 },
    uShadeFinest: { value: 1 },
    uShadeX: perMap(),
    uShadeY: perMap(),
    uShadeInfo: perMap(),
    uShadeTop: { value: null },
    uShadeZ: perMap(),
    uTreeShade: { value: null },
    uTreeMaps: { value: 0 },
    uTreeFinest: { value: 1 },
    uTreeX: perMap(SQUARES),
    uTreeY: perMap(SQUARES),
    uTreeZ: perMap(SQUARES),
    uTreeInfo: { value: Array.from({ length: SQUARES }, () => new THREE.Vector3()) },
    uTreeFoot: { value: Array.from({ length: SQUARES }, () => new THREE.Vector3()) },
    uCover: { value: 0 },
    uShoreMap: { value: null },
    uShoreX: perMap(SHORE_REACH.length),
    uShoreY: perMap(SHORE_REACH.length),
    uShoreOn: { value: new THREE.Vector2() },
    uSwell: perMap(SWELL.length),
    uMirror: { value: null },
    uMirrorViewProj: { value: new THREE.Matrix4() },
    uMirrorRay: { value: new THREE.Matrix3() },
    uMirrorMoved: { value: new THREE.Vector3() },
    uMirrorOn: { value: new THREE.Vector2() },
    uWind: { value: new THREE.Vector3(1, 0, 0) },
    uGust: { value: new THREE.Vector3() },
    uProbeSun: { value: null },
    uProbeSky: { value: null },
    uProbeX: { value: new THREE.Vector3() },
    uProbeY: { value: new THREE.Vector3() },
  };
}
