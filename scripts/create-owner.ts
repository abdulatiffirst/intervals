/**
 * Makes one Supabase account the owner of this installation. Run: npm run owner:create
 * The account must already exist (Supabase dashboard > Authentication > Users > Add user),
 * so no password and no secret key ever passes through this project.
 */
import { createInterface } from 'node:readline/promises'
import { connect, fail } from './database.ts'

const client = await connect()
const ask = createInterface({ input: process.stdin, output: process.stdout })
try {
  const email = (process.argv[2] ?? (await ask.question('Email of the owner account: '))).trim().toLowerCase()
  const { rows: users } = await client.query<{ id: string }>('select id from auth.users where lower(email) = $1', [email])
  if (users.length !== 1) fail(`No account with the address ${email}. Create it in Supabase first: Authentication > Users > Add user.`)
  const { rows: current } = await client.query<{ user_id: string; email: string }>('select o.user_id, u.email from intervals.app_owner o left join auth.users u on u.id = o.user_id')
  if (current[0]?.user_id === users[0]!.id) console.log('This account is already the owner.')
  else {
    if (current[0]) {
      const answer = await ask.question(`The owner is ${current[0].email}. Give everything to ${email} instead? Type yes: `)
      if (answer.trim().toLowerCase() !== 'yes') fail('Nothing was changed.')
      await client.query('update intervals.app_owner set user_id = $1', [users[0]!.id])
    } else await client.query('insert into intervals.app_owner (user_id) values ($1)', [users[0]!.id])
    console.log(`${email} is now the owner.`)
  }
} catch (e) {
  fail((e as { code?: string }).code === '42P01' ? 'The tables do not exist yet. Run: npm run db:migrate' : (e as Error).message)
} finally {
  ask.close()
  await client.end()
}
