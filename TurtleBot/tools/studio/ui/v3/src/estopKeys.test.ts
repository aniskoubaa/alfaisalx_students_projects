import { describe, expect, it } from 'vitest';
import { isEstopKey } from './logic/estopKeys';

const space = (target: Element) => ({
  key: ' ',
  ctrlKey: false,
  shiftKey: false,
  metaKey: false,
  altKey: false,
  repeat: false,
  target,
});

const make = (html: string) => {
  const host = document.createElement('div');
  host.innerHTML = html;
  return host.querySelector('[data-t]') as Element;
};

describe('Space on controls', () => {
  it('leaves a working button to be pressed', () => {
    expect(isEstopKey(space(make('<button data-t>Plan route</button>')))).toBe(false);
  });

  it('stops on a button that greyed out after the click', () => {
    expect(isEstopKey(space(make('<button data-t disabled>Plan route</button>')))).toBe(true);
    expect(isEstopKey(space(make('<button data-t aria-disabled="true">Plan</button>')))).toBe(true);
    expect(isEstopKey(space(make('<fieldset disabled><button data-t>Go</button></fieldset>')))).toBe(true);
    expect(isEstopKey(space(make('<button disabled><span data-t>Plan</span></button>')))).toBe(true);
  });
});
