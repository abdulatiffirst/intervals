# Put Intervals online

You need this for the iPhone, for online assistants, and for instant changes from Google Calendar. Finish [SUPABASE_SETUP.md](SUPABASE_SETUP.md) first.

> **Not tried yet:** the build and the server function are tested on this PC, but nothing has been uploaded to Vercel, because that needs your account.

## How it is hosted

One Vercel project serves everything from one address: the pages as static files, and one Node.js 24 function for `/api`, `/oauth`, `/mcp` and `/.well-known`. The data stays in Supabase. A daily job at 03:00 UTC moves missed reviews and checks Google.

## 1. Create the project

The Vercel tool runs through `npx`, so nothing is installed permanently. The first command opens the browser to sign in:

```powershell
npx vercel login
```

```powershell
npx vercel link
```

Accept the suggestions and choose a new project. This does not upload anything.

## 2. Decide the address

In the Vercel dashboard, open the project → **Settings → Domains**. Use the `….vercel.app` name shown there, or add your own domain and create the DNS record Vercel asks for. Choose now: Google and the assistants must be told if it changes.

## 3. Environment variables

**Settings → Environment Variables**, for **Production**:

| Name | Value |
|---|---|
| `APP_URL` | `https://<your-address>`, no slash at the end |
| `SUPABASE_URL` | as in `.env` |
| `SUPABASE_PUBLISHABLE_KEY` | as in `.env` |
| `DATABASE_URL` | as in `.env` (transaction pooler, port 6543) |
| `DATABASE_CA_CERT` | optional, as in `.env` |
| `TOKEN_ENCRYPTION_KEY` | **the same** as in `.env` |
| `CRON_SECRET` | as in `.env` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | later, from the Google guide |

Mark the database address and the secrets as sensitive. After changing a variable, deploy again: running versions keep the old values.

## 4. Build and upload

Tables must be up to date before the new version runs:

```powershell
npm run db:migrate
```

```powershell
npm run build
```

```powershell
npx vercel deploy --prebuilt --prod
```

This uploads exactly the files built on your PC (`.vercel/output`). Repeat these three commands for every update. `vercel.json` also contains the build command for building on Vercel's side, if you later connect a Git repository.

## 5. Callback addresses

| Where | Value |
|---|---|
| Supabase → Authentication → URL Configuration → Site URL | `https://<your-address>` |
| Supabase → the same page → Redirect URLs | `https://<your-address>/**` |
| Google → OAuth client → Authorized redirect URIs | `https://<your-address>/api/google/callback` |
| Assistants | `https://<your-address>/mcp` |

## 6. Verify

1. `https://<your-address>/api/health` answers without an error.
2. Open the address, sign in, add a topic.
3. In a private window, the same address shows only the sign-in page.
4. Vercel → **Settings → Cron Jobs** shows `/api/cron`, once a day.

## 7. Install on the iPhone

1. Open the address in **Safari** and sign in.
2. **Share → Add to Home Screen → Add**. If there is an *Open as Web App* switch, leave it on.
3. Open Intervals from its icon. It starts without browser bars. Sign in once more: the installed app has its own storage.

Android: Chrome menu → **Install app**. Windows: the install icon in the address bar of Edge or Chrome.

What works offline, and what iOS does not allow, is in [ARCHITECTURE.md](ARCHITECTURE.md#pwa-and-offline-use).

## Good to know

- On Vercel's free plan a cron job runs at most once a day, at some point within its hour. This is enough: missed reviews are also moved each time you or an assistant open the topics.
- Anywhere else with Node.js 24, `npm ci`, `npm run build` and `npm start` with `NODE_ENV=production` run the same app behind an https proxy. Port: `PORT`, otherwise 3000.
- To go back to an earlier version: Vercel → Deployments → the version → **Promote**. Migrations only add things, so older versions keep working.

Sources: [build output](https://vercel.com/docs/build-output-api/configuration), [cron limits](https://vercel.com/docs/cron-jobs/usage-and-pricing), [environment variables](https://vercel.com/docs/environment-variables).
