/**
 * Non-repeating shuffle-bag selector shared by Trivia, Impostor, and Draw & Guess.
 * Never repeats an item ID until the entire filtered pool has been used, then reshuffles cleanly.
 */
export function pickFromShuffleBag<T extends { id: string }>(
  pool: ReadonlyArray<T>,
  usedIds: ReadonlySet<string> | ReadonlyArray<string>,
  count: number,
  rand: () => number = Math.random
): { picked: T[]; nextUsed: string[] } {
  if (pool.length === 0 || count <= 0) {
    return { picked: [], nextUsed: Array.isArray(usedIds) ? [...usedIds] : [...usedIds] };
  }

  const usedSet = new Set(usedIds);
  const picked: T[] = [];
  const usedList = new Set<string>(usedSet);

  const pickShuffled = (items: ReadonlyArray<T>): T[] => {
    const arr = [...items];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  };

  let fresh = pickShuffled(pool.filter((item) => !usedList.has(item.id)));
  const poolIds = new Set(pool.map((item) => item.id));

  while (picked.length < count) {
    if (fresh.length === 0) {
      // Selected pool is exhausted — clear ONLY this pool's IDs and reshuffle cleanly
      for (const id of poolIds) usedList.delete(id);
      const pickedIds = new Set(picked.map((p) => p.id));
      fresh = pickShuffled(pool.filter((item) => !pickedIds.has(item.id)));
      if (fresh.length === 0) break;
    }
    const next = fresh.shift()!;
    picked.push(next);
    usedList.add(next.id);
  }

  return { picked, nextUsed: [...usedList] };
}
