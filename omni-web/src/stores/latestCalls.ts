/**
 * Answers come back in any order. `begin` says whether the answer of this call still counts when it is here: not
 * after a newer call of the same name, and not after `forget`, which a store calls in `reset` (another company was
 * chosen, or the person signed out).
 */
export function latestCalls() {
  const last = new Map<string, number>();
  let count = 0;
  return {
    begin(name: string): () => boolean {
      const mine = ++count;
      last.set(name, mine);
      return () => last.get(name) === mine;
    },
    forget(): void {
      last.clear();
    },
  };
}
