const NEAR_THE_END = 40;

export interface ViewChange {
  /** The visitor wrote something: show the end of the conversation. */
  toEnd?: boolean;
  /** Length of a text put before the one in the box. */
  shift?: number;
}

/** Draws the panel anew, but leaves the focus, the cursor and the place in the conversation as they were. */
export function keepView(shadow: ShadowRoot, draw: () => void, { toEnd = false, shift = 0 }: ViewChange = {}): void {
  const messages = () => shadow.querySelector<HTMLElement>('.body');
  const before = messages();
  const top = before?.scrollTop ?? 0;
  const atEnd = toEnd || !before || before.scrollHeight - top - before.clientHeight < NEAR_THE_END;
  const focused = shadow.activeElement;

  draw();

  const after = messages();
  if (after) after.scrollTop = atEnd ? after.scrollHeight : top;
  const again = focused instanceof HTMLElement ? sameElement(shadow, focused) : undefined;
  again?.focus({ preventScroll: true });
  if (focused instanceof HTMLTextAreaElement && again instanceof HTMLTextAreaElement) {
    again.setSelectionRange(focused.selectionStart + shift, focused.selectionEnd + shift);
  }
}

function sameElement(shadow: ShadowRoot, old: HTMLElement): HTMLElement | undefined {
  const name = ['el', 'file'].find((key) => old.dataset[key]);
  if (!name) return undefined;
  return Array.from(shadow.querySelectorAll<HTMLElement>(`[data-${name}]`)).find(
    (element) => element.dataset[name] === old.dataset[name],
  );
}
