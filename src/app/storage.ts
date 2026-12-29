/** Remembers small choices between visits. Browsers may refuse, for instance when the visitor
 *  blocks cookies; then every visit is the first. */
export function recall(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Nothing depends on it.
  }
}
