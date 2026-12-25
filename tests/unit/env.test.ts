import { describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { readEnv } from '../../server/env.ts'
import { decrypt, encrypt } from '../../server/crypto.ts'
import { freeCalendarName } from '../../server/google/connect.ts'
import { redirectAllowed } from '../../server/mcp/oauth.ts'

const full = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_a', DATABASE_URL: 'postgresql://u:p@h/db', APP_URL: 'https://a.example' }

describe('configuration', () => {
  it('uses local mode only in development without Supabase', () => {
    expect(readEnv({}, '/h')).toMatchObject({ mode: 'local', problems: [], appUrl: 'http://localhost:5173' })
    expect(readEnv({ NODE_ENV: 'production', APP_URL: 'https://a.example' }, '/h')).toMatchObject({ mode: 'supabase', supabase: null })
    expect(readEnv({ VERCEL: '1' }, '/h').problems.join()).toMatch(/SUPABASE_URL.*DATABASE_URL.*APP_URL/)
  })
  it('accepts a complete configuration', () => {
    expect(readEnv(full, '/h').problems).toEqual([])
  })
  it('refuses a secret key where the public one belongs, without repeating it', () => {
    const jwt = `a.${Buffer.from('{"role":"service_role"}').toString('base64url')}.c`
    for (const key of ['sb_secret_abc', jwt]) {
      const { problems, supabase } = readEnv({ ...full, SUPABASE_PUBLISHABLE_KEY: key }, '/h')
      expect(problems.join()).toMatch(/publishable/)
      expect(problems.join()).not.toContain(key)
      expect(supabase).toBeNull()
    }
  })
})

describe('secrets at rest', () => {
  it('encrypts with a fresh nonce and detects tampering', () => {
    const key = randomBytes(32)
    const a = encrypt(key, 'token')
    expect(a).not.toBe(encrypt(key, 'token'))
    expect(decrypt(key, a)).toBe('token')
    expect(() => decrypt(randomBytes(32), a)).toThrow()
    expect(() => decrypt(key, a.slice(0, -2) + (a.endsWith('AA') ? 'BB' : 'AA'))).toThrow()
  })
})

describe('names and addresses', () => {
  it('finds a free calendar name', () => {
    expect(freeCalendarName(['Work'])).toBe('Intervals')
    expect(freeCalendarName(['Intervals'])).toBe('Intervals-1')
    expect(freeCalendarName(['Intervals', 'intervals-1', 'Intervals-3'])).toBe('Intervals-2')
  })
  it('matches redirect addresses exactly, except loopback ports', () => {
    const reg = ['https://claude.ai/api/mcp/auth_callback', 'http://localhost:1/callback']
    expect(redirectAllowed(reg, reg[0]!)).toBe(true)
    expect(redirectAllowed(reg, 'http://localhost:5555/callback')).toBe(true)
    for (const bad of ['https://claude.ai/api/mcp/auth_callback/x', 'https://claude.ai:444/api/mcp/auth_callback', 'http://localhost:5555/other', 'http://localhost.evil.com/callback', 'http://127.0.0.1:5/callback', 'javascript:alert(1)']) {
      expect(redirectAllowed(reg, bad)).toBe(false)
    }
  })
})
