import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

// R2: the new sign-in controls use the existing palette and tokens only. The
// stylesheet is read as text: every colour must come from a var(--…) token,
// and the passkey button must carry the card's own surface, border, radius,
// height and face. (M3's Google "G" will be the one hex exception, inside its
// SVG, not in this file.)

const css = readFileSync(new URL('../../../styles/auth-providers.css', import.meta.url), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

/** Every `property: value` in the file, with its selector. */
function declarations() {
  const out: { selector: string; prop: string; value: string }[] = [];
  for (const block of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = block[1].trim();
    for (const decl of block[2].split(';')) {
      const i = decl.indexOf(':');
      if (i < 0) continue;
      out.push({ selector, prop: decl.slice(0, i).trim(), value: decl.slice(i + 1).trim() });
    }
  }
  return out;
}

const COLOUR_PROPS = /^(color|background(-color)?|border(-(top|right|bottom|left))?(-color)?|outline(-color)?|fill|stroke|box-shadow)$/;
const NOT_A_COLOUR = /^(\d+(\.\d+)?(px|em|rem|%)?|solid|none|inherit|currentColor)$/;

describe('auth-providers.css', () => {
  it('has no literal colour anywhere', () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(rgba?|hsla?|oklch|lab|lch)\(/i);
  });

  it('takes every colour-bearing value from a token', () => {
    const offenders = declarations()
      .filter(d => COLOUR_PROPS.test(d.prop))
      .filter(d => d.value.replace(/var\(--[a-z0-9-]+\)/g, ' ').split(/\s+/).some(t => t && !NOT_A_COLOUR.test(t)))
      .map(d => `${d.selector} { ${d.prop}: ${d.value} }`);
    expect(offenders).toEqual([]);
  });

  it('gives the passkey button the card\'s surface, border, radius, height and face', () => {
    const button = Object.fromEntries(declarations().filter(d => d.selector === '.auth-provider').map(d => [d.prop, d.value]));
    expect(button).toMatchObject({
      background: 'var(--bg-surface)',
      border: '1px solid var(--border-subtle)',
      color: 'var(--text-primary)',
      'border-radius': 'var(--radius-md)',
      height: '40px',
      'font-family': 'var(--font-display)',
    });
  });
});
