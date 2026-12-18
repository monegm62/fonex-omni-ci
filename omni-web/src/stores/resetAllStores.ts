type ResetFn = () => void;

const storeResetters = new Set<ResetFn>();

export function registerStoreReset(fn: ResetFn): void {
  storeResetters.add(fn);
}

export function resetAllFeatureStores(): void {
  for (const fn of storeResetters) {
    fn();
  }
}
