/** Checks tables, Row Level Security and the owner on the configured database. Changes nothing. Run: npm run db:verify */
import { connect } from './database.ts'

const TABLES = ['app_owner', 'settings', 'categories', 'tags', 'topics', 'topic_tags', 'topic_notes', 'fsrs_states', 'review_schedules', 'review_logs',
  'google_integration', 'google_oauth_states', 'calendar_events', 'sync_logs', 'mcp_clients', 'mcp_auth_codes', 'mcp_grants', 'mcp_tokens', 'rate_limits']
const SERVER_ONLY = ['google_integration', 'google_oauth_states', 'mcp_clients', 'mcp_auth_codes', 'mcp_grants', 'mcp_tokens', 'rate_limits']

const client = await connect()
let failed = false
const check = (ok: boolean, text: string, hint = '') => { console.log(`  ${ok ? 'OK  ' : 'FAIL'}  ${text}${ok || !hint ? '' : `\n        ${hint}`}`); failed ||= !ok }
try {
  if (!process.env.DATABASE_CA_CERT?.trim()) console.log('  Note  The connection is encrypted, but the server certificate is not checked. Set DATABASE_CA_CERT to check it.')
  await client.query('begin read only')
  const { rows: tables } = await client.query<{ relname: string; relrowsecurity: boolean }>(
    `select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'intervals' and c.relkind = 'r'`)
  const missing = TABLES.filter((name) => !tables.some((x) => x.relname === name))
  check(missing.length === 0, `${TABLES.length} tables exist`, `Missing: ${missing.join(', ')}. Run: npm run db:migrate`)
  if (missing.length === 0) {
    const open = tables.filter((x) => !x.relrowsecurity).map((x) => x.relname)
    check(open.length === 0, 'Row Level Security is on for every table', `Off for: ${open.join(', ')}`)
    const { rows: grants } = await client.query<{ relname: string; role: string }>(
      `select c.relname, r.rolname as role from pg_class c join pg_namespace n on n.oid = c.relnamespace cross join pg_roles r
       where n.nspname = 'intervals' and c.relkind = 'r' and r.rolname in ('anon', 'authenticated') and has_table_privilege(r.oid, c.oid, 'select')`)
    check(!grants.some((g) => g.role === 'anon'), 'Visitors who are not signed in can read nothing')
    check(!grants.some((g) => SERVER_ONLY.includes(g.relname)), 'Tokens and secrets are readable by the server only', grants.filter((g) => SERVER_ONLY.includes(g.relname)).map((g) => `${g.role}: ${g.relname}`).join(', '))
    const { rows: owner } = await client.query<{ email: string }>('select u.email from intervals.app_owner o join auth.users u on u.id = o.user_id')
    check(owner.length === 1, 'The owner account is set', 'Run: npm run owner:create')
    const { rows: users } = await client.query<{ n: number }>('select count(*)::int as n from auth.users')
    if (users[0]!.n > 1) console.log(`  Note  ${users[0]!.n} accounts exist in Supabase Auth. Only the owner can open Intervals.`)
    // The server switches to this role for every request made on the owner's behalf.
    const { rows: role } = await client.query<{ ok: boolean }>(`select pg_has_role(current_user, 'authenticated', 'member') as ok`)
    check(role[0]!.ok, 'The server can switch to the restricted "authenticated" role')
  }
} finally {
  await client.query('rollback').catch(() => undefined)
  await client.end()
}
console.log(failed ? '\n  Some checks failed.' : '\n  The database is ready.')
process.exitCode = failed ? 1 : 0
