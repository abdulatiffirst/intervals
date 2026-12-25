/** Reads and validates configuration. Problems are collected, not thrown, so the app can explain them. */

export interface GoogleConfig { clientId: string; clientSecret: string }

export interface Env {
  mode: 'supabase' | 'local'
  production: boolean
  /** Public origin of the app, without a trailing slash. */
  appUrl: string
  supabase: { url: string; publishableKey: string; databaseUrl: string; databaseCa: string | null } | null
  google: GoogleConfig | null
  googleMissing: string[]
  /** 32 bytes; encrypts Google tokens at rest. */
  encryptionKey: Buffer | null
  cronSecret: string | null
  localDataDir: string
  /** Problems that stop the app from working. Never contains values. */
  problems: string[]
}

type Vars = Record<string, string | undefined>

export function readEnv(vars: Vars, homeDir: string): Env {
  const get = (name: string) => vars[name]?.trim() || null
  const problems: string[] = []
  const production = vars.NODE_ENV === 'production' || Boolean(vars.VERCEL)

  const url = get('SUPABASE_URL')
  const publishableKey = get('SUPABASE_PUBLISHABLE_KEY')
  const databaseUrl = get('DATABASE_URL')
  const anySupabase = Boolean(url || publishableKey || databaseUrl)
  const mode = !production && !anySupabase ? 'local' : 'supabase'

  let supabase: Env['supabase'] = null
  if (mode === 'supabase') {
    if (!url) problems.push('SUPABASE_URL is missing')
    // Plain http is accepted only for a Supabase running on this same computer.
    else if (!/^(https:\/\/[^/]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/.test(url.replace(/\/$/, ''))) problems.push('SUPABASE_URL must look like https://<project>.supabase.co')
    if (!publishableKey) problems.push('SUPABASE_PUBLISHABLE_KEY is missing')
    else if (isPrivilegedKey(publishableKey)) problems.push('SUPABASE_PUBLISHABLE_KEY holds a secret key. Use the publishable (anon) key: this value is sent to the browser')
    if (!databaseUrl) problems.push('DATABASE_URL is missing')
    else { const problem = databaseUrlProblem(databaseUrl); if (problem) problems.push(problem) }
    if (url && publishableKey && databaseUrl && problems.length === 0) {
      supabase = {
        url: url.replace(/\/$/, ''), publishableKey, databaseUrl,
        databaseCa: get('DATABASE_CA_CERT')?.replaceAll('\\n', '\n') ?? null,
      }
    }
  }

  let appUrl = (get('APP_URL') ?? (production ? '' : 'http://localhost:5173')).replace(/\/+$/, '')
  try {
    const parsed = new URL(appUrl)
    if (parsed.origin !== appUrl) problems.push('APP_URL must be only the origin, for example https://intervals.example.com')
    if (production && parsed.protocol !== 'https:' && !isLoopback(parsed.hostname)) problems.push('APP_URL must use https in production')
    appUrl = parsed.origin
  } catch {
    problems.push('APP_URL is missing or is not a valid address')
    appUrl = 'http://localhost:5173'
  }

  let encryptionKey: Buffer | null = null
  const rawKey = get('TOKEN_ENCRYPTION_KEY')
  if (rawKey) {
    const bytes = Buffer.from(rawKey, 'base64')
    if (bytes.length === 32) encryptionKey = bytes
    else problems.push('TOKEN_ENCRYPTION_KEY must be 32 bytes in base64 (run: npm run secrets)')
  }

  const clientId = get('GOOGLE_CLIENT_ID')
  const clientSecret = get('GOOGLE_CLIENT_SECRET')
  const googleMissing = [
    !clientId && 'GOOGLE_CLIENT_ID',
    !clientSecret && 'GOOGLE_CLIENT_SECRET',
    !encryptionKey && 'TOKEN_ENCRYPTION_KEY',
  ].filter((x): x is string => Boolean(x))

  return {
    mode, production, appUrl, supabase, encryptionKey, googleMissing, problems,
    google: clientId && clientSecret && encryptionKey ? { clientId, clientSecret } : null,
    cronSecret: get('CRON_SECRET'),
    localDataDir: get('INTERVALS_LOCAL_DATA') ?? `${homeDir}/.intervals`,
  }
}

export function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
}

function databaseUrlProblem(value: string): string | null {
  if (!/^postgres(ql)?:\/\//.test(value)) return 'DATABASE_URL must start with postgresql://'
  if (/\[YOUR[^\]]*PASSWORD\]/i.test(value)) return 'DATABASE_URL still contains the placeholder instead of your database password'
  try {
    const url = new URL(value)
    decodeURIComponent(url.password)
    if (url.hostname && url.username && !url.hash) return null
  } catch { /* the usual reason is an unencoded password */ }
  return 'DATABASE_URL is not a valid address. Special characters in the password must be percent-encoded, for example # as %23 and / as %2F'
}

function isPrivilegedKey(key: string): boolean {
  if (key.startsWith('sb_secret_')) return true
  try {
    return JSON.parse(Buffer.from(key.split('.')[1] ?? '', 'base64url').toString()).role === 'service_role'
  } catch {
    return false
  }
}
