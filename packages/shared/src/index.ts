export * from './schema.ts'
export * from './time.ts'

/** 生成业务 ID：前缀 + 128 位随机（Crockford base32，便于排序与日志识别） */
export function newId(prefix: string): string {
  const alphabet = '0123456789abcdefghjkmnpqrstvwxyz'
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(13))
  let out = ''
  for (const b of bytes) out += alphabet[b % 32]
  return `${prefix}_${out}`
}
export * from './nl.ts'
export * from './recurrence.ts'
