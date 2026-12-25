# Connect Supabase

Time needed: a few forms and three commands. You do not write SQL or create tables by hand.

Labels in the Supabase dashboard change now and then. If a name differs, look for the closest one.

## 1. Create a project

1. Sign in at <https://supabase.com/dashboard> and create a new project.
2. Choose the region nearest to you.
3. **Save the database password.** Supabase does not show it again. A password of letters and digits only avoids an encoding step later.

A free project pauses after a week without activity. Open the dashboard to resume it.

## 2. Copy the address, the key and the connection string

| Value | Where |
|---|---|
| Project URL, `https://<ref>.supabase.co` | **Connect** button at the top of the project |
| Publishable key, `sb_publishable_…` | Settings → API Keys |
| Connection string | **Connect** → **Transaction pooler** (port 6543) |

Do not use the direct connection: on free projects it works only over IPv6. Never copy a key that starts with `sb_secret_`; Intervals does not need one and refuses it.

## 3. Fill in `.env`

In the project folder, copy `.env.example` to `.env`:

```powershell
Copy-Item .env.example .env
```

Create your own secrets:

```powershell
npm run secrets
```

Open `.env` in Notepad and fill in:

```
APP_URL=http://localhost:5173
SUPABASE_URL=https://<ref>.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
DATABASE_URL=postgresql://postgres.<ref>:<password>@<host copied from the dialog>:6543/postgres
TOKEN_ENCRYPTION_KEY=<printed by npm run secrets>
CRON_SECRET=<printed by npm run secrets>
```

Special characters in the password must be encoded: `@` → `%40`, `#` → `%23`, `/` → `%2F`, `:` → `%3A`, `?` → `%3F`, `%` → `%25`.

Optional, stricter: the connection is always encrypted, but the server's identity is checked only if you add Supabase's certificate. Download it under Database Settings → SSL Configuration, put its text into `DATABASE_CA_CERT` in one line, and write `\n` where a line ended.

## 4. Create the tables

```powershell
npm run db:migrate
```

It lists two applied files. Running it again is safe and says that the database is up to date.

## 5. Configure sign-in

1. **Authentication → Sign In / Providers**: turn off **Allow new users to sign up**. (Even if it stayed on, other accounts could not open Intervals.)
2. **Authentication → URL Configuration**: set **Site URL** to `http://localhost:5173`. Under **Redirect URLs** add `http://localhost:5173/**`. After deployment, replace the Site URL with your public address and add `https://<your-address>/**`.

## 6. Create the owner account

1. **Authentication → Users → Add user**: enter your email and a password. If there is an option to confirm the email automatically, use it.
2. Make this account the owner, and type the same email when asked:

```powershell
npm run owner:create
```

Exactly one account can be the owner.

## 7 and 8. Verify tables and access rules

```powershell
npm run db:verify
```

Every line must say `OK`. It checks that all 19 tables exist, that Row Level Security is on for each of them, that visitors can read nothing, that tokens and secrets are hidden from the browser's role, and that the owner is set. In the Supabase table editor, choose the schema `intervals` to see the tables.

Leave the schema `intervals` out of **API settings → Exposed schemas**. The app does not use Supabase's data API.

## 9. Connect the app

Close the Intervals window if it is open, then run `start.bat`. It prints `Mode: Supabase`.

## 10. Test

1. Sign in with the owner account.
2. Add a topic and reload the page. It is still there.
3. In **Settings**, check your timezone.

**Forgot password?** sends mail through Supabase. The built-in mail service sends about two messages an hour, and only to members of your Supabase organisation. For your own address in your own organisation that is enough. Otherwise set up custom SMTP under Authentication.

## 11. Errors

| Message | Solution |
|---|---|
| `DATABASE_URL still contains the placeholder` | Replace `[YOUR-PASSWORD]`, including the brackets |
| `DATABASE_URL is not a valid address` | Encode special characters in the password (step 3) |
| `The database could not be reached … ENOTFOUND` or a timeout | Copy the pooler string again, and check that the project is not paused |
| `password authentication failed` | Reset the password under Database Settings and update `.env` |
| `Tenant or user not found` | The user must be `postgres.<ref>`, not `postgres`, and the host must be from your own dialog |
| `No account with the address …` | Do step 6.1 first, with the same email |
| "The database tables do not exist yet" | Run step 4 |
| "This account is not the owner" | Run `npm run owner:create` with the email you sign in with |
| "Intervals is not configured yet" | The page lists what is wrong in `.env`. Correct it and restart |

Next: [DEPLOYMENT.md](DEPLOYMENT.md).

Sources: [connection strings](https://supabase.com/docs/guides/database/connecting-to-postgres), [mail limits](https://supabase.com/docs/guides/auth/auth-smtp).
