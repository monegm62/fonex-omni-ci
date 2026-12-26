/** Longer after every failure, and random, so that all visitors do not come back in the same moment. */
export function growingDelay(failures: number, first: number, most: number): number {
  return 1_000 + Math.random() * Math.min(most, first * 2 ** failures);
}
