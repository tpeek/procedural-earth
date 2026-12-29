/** Uniforms shared by reference across every material. Update once per frame. */
import * as THREE from 'three';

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
  /** Radians each cloud deck has drifted. */
  uCloudSpin: THREE.IUniform<THREE.Vector2>;
  /** Slow cloud evolution phase. */
  uCloudPhase: THREE.IUniform<number>;
  uCloudAmount: THREE.IUniform<number>;
  /** Cover removed near the ground, 0..1. */
  uCloudThin: THREE.IUniform<number>;
  uTransmittance: THREE.IUniform<THREE.Texture | null>;
  uMultiScatter: THREE.IUniform<THREE.Texture | null>;
  uIrradiance: THREE.IUniform<THREE.Texture | null>;
  uCloudMap: THREE.IUniform<THREE.Texture | null>;
  uNoise: THREE.IUniform<THREE.Texture | null>;
}

export function createGlobals(radius: number): Globals {
  const rg = radius / 1000;
  return {
    uRg: { value: rg },
    uRt: { value: rg + 100 },
    uSunDir: { value: new THREE.Vector3(1, 0, 0) },
    uSunE: { value: 10 },
    uCamUp: { value: new THREE.Vector3(0, 0, 1) },
    uCamH: { value: 10000 },
    uPixelAngle: { value: 0.001 },
    uTime: { value: 0 },
    uCloudSpin: { value: new THREE.Vector2() },
    uCloudPhase: { value: 0 },
    uCloudAmount: { value: 1 },
    uCloudThin: { value: 0 },
    uTransmittance: { value: null },
    uMultiScatter: { value: null },
    uIrradiance: { value: null },
    uCloudMap: { value: null },
    uNoise: { value: null },
  };
}
