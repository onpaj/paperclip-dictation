// Sends items in order with a limited number of requests in flight.

/**
 * @template T
 * @param {{ send: (item: T) => Promise<void>, maxInFlight: number }} options send must not reject
 * @returns {{ push(item: T): void, drained(): Promise<void>, close(): void }}
 *   drained resolves once every pushed item has been answered, or the queue is closed;
 *   close drops the items not sent yet
 */
export function createFeedQueue({ send, maxInFlight }) {
  /** @type {T[]} */
  let waiting = []
  let inFlight = 0
  let isClosed = false
  /** @type {Array<() => void>} */
  let idleWaiters = []

  const notifyIdle = () => {
    if (!isClosed && (waiting.length > 0 || inFlight > 0)) return
    const waiters = idleWaiters
    idleWaiters = []
    waiters.forEach((resolve) => resolve())
  }

  const pump = () => {
    while (!isClosed && inFlight < maxInFlight && waiting.length > 0) {
      const [next, ...rest] = waiting
      waiting = rest
      inFlight += 1
      send(next).finally(() => {
        inFlight -= 1
        pump()
        notifyIdle()
      })
    }
  }

  return {
    push(item) {
      if (isClosed) return
      waiting = [...waiting, item]
      pump()
    },
    drained() {
      return new Promise((resolve) => {
        idleWaiters = [...idleWaiters, resolve]
        notifyIdle()
      })
    },
    close() {
      isClosed = true
      waiting = []
      notifyIdle()
    },
  }
}
