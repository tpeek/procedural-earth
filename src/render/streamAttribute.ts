/** Per-instance numbers that change in every frame.
 *
 *  three.js updates its buffers in place. If the graphics chip still reads a small one for the frame
 *  before, Chrome makes it wait until that is over, which cost 3 to 6 ms a frame for a few hundred
 *  bytes. This one hands over new memory each time. */
import * as THREE from 'three';

export class StreamAttribute<T extends Float32Array | Uint16Array | Uint8Array> extends THREE.GLBufferAttribute {
  readonly isInstancedBufferAttribute = true;
  readonly meshPerAttribute = 1;

  /** @param array what the owner writes to  @param itemSize numbers per instance */
  constructor(private readonly gl: WebGL2RenderingContext, readonly array: T, itemSize: number, normalized = false) {
    const type = array instanceof Float32Array ? gl.FLOAT : array instanceof Uint16Array ? gl.UNSIGNED_SHORT : gl.UNSIGNED_BYTE;
    super(gl.createBuffer()!, type, itemSize, array.BYTES_PER_ELEMENT as 1 | 2 | 4, array.length / itemSize, normalized);
    this.send(1);
  }

  /** Hands over the numbers of the first `instances`. */
  send(instances: number): void {
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.array, gl.STREAM_DRAW, 0, instances * this.itemSize);
  }
}
