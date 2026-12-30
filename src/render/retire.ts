/** Puts off deleting shaders until the graphics chip is past them.
 *
 *  While a shader compiles, Chrome keeps asking whether it is done. Those questions wait in one
 *  queue with everything the page wants to hear from the chip, such as the light meter's reading.
 *  On a busy chip a question can come up after its shader was deleted. Chrome then logs an error
 *  for it, and the page finds that error when it asks for its own. A marker set later in the same
 *  queue is reached last, so once the chip has passed it, nobody asks for the shader any more. */

/** Shaders stay at least this long. If the next world needs the same ones, as it does after a
 *  change of quality, they need not be compiled again. Its terrain waits for the first tile. */
const KEEP_MS = 5000;

interface Disposable {
  dispose(): void;
}

let retired: Disposable[] = [];
const waiting: { marker: WebGLSync; since: number; materials: Disposable[] }[] = [];

/** Use this in place of `material.dispose()`. */
export function retire(...materials: (Disposable | Disposable[])[]): void {
  retired.push(...materials.flat());
}

/** Call after drawing a frame. */
export function clearRetired(gl: WebGL2RenderingContext, now: number): void {
  while (waiting.length) {
    const { marker, since, materials } = waiting[0];
    const passed = gl.isContextLost() || (now - since >= KEEP_MS && gl.getSyncParameter(marker, gl.SYNC_STATUS) === gl.SIGNALED);
    if (!passed) break;
    waiting.shift();
    gl.deleteSync(marker);
    for (const m of materials) m.dispose();
  }
  if (!retired.length) return;
  const materials = retired;
  retired = [];
  // Chrome still hands out markers when the chip is gone. No one would ever reach them.
  const marker = gl.isContextLost() ? null : gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (marker) waiting.push({ marker, since: now, materials });
  else for (const m of materials) m.dispose();
}
