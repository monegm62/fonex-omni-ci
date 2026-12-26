import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useUiStore } from '@/stores/ui.store';

const titles = () => useUiStore.getState().toasts.map((toast) => toast.title);
const push = useUiStore.getState().pushToast;

describe('messages in the corner', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keep an error until the person closes it; the others go away', () => {
    push({ type: 'success', title: 'Saved' });
    const id = push({ type: 'error', title: 'Not sent' });
    vi.advanceTimersByTime(60_000);
    expect(titles()).toEqual(['Not sent']);
    useUiStore.getState().dismissToast(id);
    expect(titles()).toEqual([]);
  });

  it('show the same error once, however often it happens', () => {
    const first = push({ type: 'error', title: 'Not sent', message: 'a' });
    expect(push({ type: 'error', title: 'Not sent', message: 'a' })).toBe(first);
    push({ type: 'error', title: 'Not sent', message: 'b' });
    expect(titles()).toHaveLength(2);
  });

  it('keep the last four errors and every other message', () => {
    push({ type: 'success', title: 'Saved' });
    for (const n of [1, 2, 3, 4, 5]) push({ type: 'error', title: `Error ${n}` });
    expect(titles()).toEqual(['Saved', 'Error 2', 'Error 3', 'Error 4', 'Error 5']);
  });
});
