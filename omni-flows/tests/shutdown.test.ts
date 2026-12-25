import { describe, expect, it } from 'vitest';
import { settleWithin } from '../src/engine/shutdown.js';

describe('shutdown', () => {
  it('waits for running work, a failure included', async () => {
    let done = false;
    const work = new Promise<void>((resolve) => setTimeout(() => ((done = true), resolve()), 20));
    await settleWithin(1_000, [work, Promise.reject(new Error('x'))]);
    expect(done).toBe(true);
  });

  it('does not wait longer than the limit', async () => {
    const started = Date.now();
    await settleWithin(30, [new Promise(() => {})]);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
