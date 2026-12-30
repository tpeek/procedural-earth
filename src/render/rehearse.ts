/** Makes the browser compile shaders before they are needed. Compiling holds up a frame for a tenth
 *  of a second or more, which is hidden while the planet loads but not during a descent. */
import * as THREE from 'three';

/** One corner is enough, since no instance of it is ever drawn. Shared, and kept for good. */
const nothing = new THREE.InstancedBufferGeometry();
nothing.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
nothing.instanceCount = 0;

/** Adds a mesh for each material that takes part in one picture, without showing anything. */
export function rehearse(group: THREE.Group, materials: readonly THREE.Material[]): void {
  for (const m of materials) {
    const mesh = new THREE.Mesh(nothing, m);
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
    mesh.onAfterRender = () => {
      mesh.visible = false;
    };
    group.add(mesh);
  }
}
