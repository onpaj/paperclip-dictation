// Puts phrases that arrive out of order back in `index` order.

/** @typedef {{ index: number, text: string, failed?: true }} Phrase */

/**
 * @returns {{ add(phrases: Phrase[]): Phrase[], drain(): Phrase[] }} add returns the phrases now
 *   in order, earliest first; drain returns every phrase still held, in index order, and forgets them
 */
export function createPhraseOrder() {
  let nextIndex = 0
  /** @type {Map<number, Phrase>} phrases that arrived ahead of nextIndex */
  let held = new Map()
  return {
    add(phrases) {
      held = new Map([...held, ...phrases.filter((phrase) => phrase.index >= nextIndex).map((p) => [p.index, p])])
      const ready = []
      while (held.has(nextIndex)) {
        ready.push(held.get(nextIndex))
        held.delete(nextIndex)
        nextIndex += 1
      }
      return ready
    },
    drain() {
      const rest = [...held.values()].sort((a, b) => a.index - b.index)
      held = new Map()
      nextIndex = rest.length > 0 ? rest[rest.length - 1].index + 1 : nextIndex
      return rest
    },
  }
}
