// Random version-4 UUIDs from crypto.getRandomValues, which (unlike randomUUID)
// also exists on pages that are not a secure context.

const UUID_BYTES = 16

/**
 * @param {{ getRandomValues<T extends ArrayBufferView>(array: T): T }} [cryptoLike]
 * @returns {string}
 */
export function createSessionId(cryptoLike = globalThis.crypto) {
  const random = new Uint8Array(UUID_BYTES)
  cryptoLike.getRandomValues(random)
  const bytes = random.map((byte, i) => {
    if (i === 6) return (byte & 0x0f) | 0x40 // version 4
    if (i === 8) return (byte & 0x3f) | 0x80 // RFC 4122 variant
    return byte
  })
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
