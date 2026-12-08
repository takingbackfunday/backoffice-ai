import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto'

/**
 * Purpose-scoped sealing: each purpose derives its own key, so one purpose's
 * ciphertext can never be opened under another (SDD §7). The default
 * (no purpose) keeps the legacy bank-import derivation so existing sealed
 * values remain openable.
 */
function key(purpose?: string): Buffer {
  const secret = process.env.ENCRYPTION_SECRET
  if (!secret) throw new Error('ENCRYPTION_SECRET is required')
  return createHash('sha256').update(`${purpose ?? 'bank-import'}:${secret}`).digest()
}

export function seal(plaintext: string, purpose?: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(purpose), iv)
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.')
}

export function open(sealed: string, purpose?: string): string {
  const [v, iv, tag, ct] = sealed.split('.')
  if (v !== 'v1' || !iv || !tag || !ct) throw new Error('Invalid sealed value')
  const decipher = createDecipheriv('aes-256-gcm', key(purpose), Buffer.from(iv, 'base64url'))
  decipher.setAuthTag(Buffer.from(tag, 'base64url'))
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8')
}
