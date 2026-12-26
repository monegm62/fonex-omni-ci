import { readdirSync, readFileSync } from 'node:fs';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InfoTip } from '@/design-system/InfoTip';

const box = (left: number, right: number) => ({ left, right, top: 0, bottom: 0, width: right - left, height: 0 }) as DOMRect;

/** The panel is drawn at `panel`; everything around it ends at 400 px. */
function place(panel: DOMRect) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.getAttribute('role') === 'tooltip' ? panel : box(0, 400);
  });
}

function open() {
  render(
    <div style={{ overflowX: 'hidden' }}>
      <InfoTip text="What it counts" testId="tip" />
    </div>
  );
  fireEvent.focus(screen.getByTestId('tip'));
  return screen.getByRole('tooltip');
}

describe('the (i)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('moves its box back inside when it would be cut off, on either side', () => {
    place(box(300, 556));
    expect(open().style.transform).toBe('translateX(-164px)');
  });

  it('does the same at the start of the page', () => {
    place(box(-60, 196));
    expect(open().style.transform).toBe('translateX(68px)');
  });

  it('leaves a box that fits where it is', () => {
    place(box(100, 356));
    expect(open().style.transform).toBe('');
  });

  it('says its text once: no second box from the browser', () => {
    open();
    expect(screen.getByTestId('tip')).toHaveAccessibleName('What it counts');
    expect(screen.getByTestId('tip')).not.toHaveAttribute('title');
  });

  it('is drawn in one way: no screen makes its own', () => {
    const own = (readdirSync('src/modules', { recursive: true }) as string[]).filter(
      (file) => file.endsWith('.tsx') && /<Tooltip(?=[\s>])[^>]*\/>/.test(readFileSync(`src/modules/${file}`, 'utf8'))
    );
    expect(own).toEqual([]);
  });
});
