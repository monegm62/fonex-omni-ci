import { describe, expect, it } from 'vitest';
import { hexColor } from '../src/shadow-widget';

describe('hexColor', () => {
  it('keeps a #RRGGBB colour', () => {
    expect(hexColor('#1a2B3c', '#000000')).toBe('#1a2B3c');
  });

  it('drops anything that could leave the style sheet', () => {
    expect(hexColor('red}</style><img src=x onerror=alert(1)>', '#0C646E')).toBe('#0C646E');
    expect(hexColor('#fff', '#0C646E')).toBe('#0C646E');
    expect(hexColor(undefined, '#0C646E')).toBe('#0C646E');
  });
});
