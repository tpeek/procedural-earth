import { afterEach, expect, it, vi } from 'vitest';
import { recall, remember } from '../src/app/storage';

afterEach(() => vi.unstubAllGlobals());

it('remembers choices, and does without where the browser refuses', () => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  remember('a', '1');
  expect(recall('a')).toBe('1');
  expect(recall('b')).toBeNull();
  // Reading `localStorage` itself throws when cookies are blocked.
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => { throw new Error('SecurityError'); } });
  expect(() => remember('a', '2')).not.toThrow();
  expect(recall('a')).toBeNull();
});
