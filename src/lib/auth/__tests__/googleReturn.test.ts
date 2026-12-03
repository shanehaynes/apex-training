import { describe, it, expect } from 'vitest';
import { markGoogleStart, takeGoogleStart } from '../googleReturn';

function memoryStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); },
  };
}

describe('googleReturn', () => {
  it('reports a Google start exactly once', () => {
    const store = memoryStore();
    expect(takeGoogleStart(store)).toBe(false);
    markGoogleStart(store);
    expect(takeGoogleStart(store)).toBe(true);
    expect(takeGoogleStart(store)).toBe(false);
  });

  it('reads as no start when storage refuses', () => {
    const refusing = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
      removeItem: () => { throw new Error('denied'); },
    };
    expect(() => markGoogleStart(refusing)).not.toThrow();
    expect(takeGoogleStart(refusing)).toBe(false);
    expect(takeGoogleStart(null)).toBe(false);
  });
});
