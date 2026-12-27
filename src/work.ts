import { availableParallelism } from 'node:os'

/** Encoding uses several cores for each file. */
export const CORES = Math.max(1, Math.min(8, Math.ceil(availableParallelism() / 2)))

/** Runs a function for each item, but only for some at the same time. The results keep their order. */
export async function each<T, R>(
  items: readonly T[],
  most: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = []
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++
      results[index] = await run(items[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(most, items.length) }, worker))
  return results
}
