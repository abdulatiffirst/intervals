# Intervals

A personal spaced-repetition app for one owner. You review whole **topics** (a title, bullet notes and a description), not flashcards. FSRS-7 decides when each topic comes back.

It works in the browser on this PC, and can be installed on an iPhone once it is hosted. English and Russian, dark and light.

## Start

1. Install [Node.js 24 or newer](https://nodejs.org).
2. Double-click `install.bat` (once).
3. Double-click `start.bat`. The browser opens `http://localhost:5173`. The very first start creates the database and can take half a minute.
4. Press **Open Intervals**.

Without any configuration the app runs in **local mode**: no password, reachable only from this computer, data in `C:\Users\<you>\.intervals`. This is a complete app, but a phone, Google notifications and online assistants need the hosted setup below. Local data is **not** transferred to Supabase when you connect it.

## Guides

Follow them in this order. Each one ends with a check and solutions for errors.

| Guide | What you get |
|---|---|
| [SUPABASE_SETUP.md](SUPABASE_SETUP.md) | Online database and sign-in |
| [DEPLOYMENT.md](DEPLOYMENT.md) | A public https address, and the app on your iPhone |
| [GOOGLE_CALENDAR_SETUP.md](GOOGLE_CALENDAR_SETUP.md) | Reviews as calendar events, synchronised both ways |
| [MCP_SETUP.md](MCP_SETUP.md) | ChatGPT, Claude and Gemini can read and change your topics |
| [ARCHITECTURE.md](ARCHITECTURE.md) | How it works, including the exact scheduling rules |
| [TROUBLESHOOTING.md](TROUBLESHOOTING.md) | Problems and solutions |

## Commands

Run them in the project folder.

| Command | File to double-click | Purpose |
|---|---|---|
| `npm ci` | `install.bat` | Install dependencies |
| `npm run dev` | `start.bat` | Development environment on port 5173. Restarts when code changes. No service worker, so no offline use |
| `npm run check` | – | Types, lint, unit and integration tests |
| `npm run test:e2e` | – | Browser tests in Microsoft Edge. Needs a build |
| all of the above | `test.bat` | Every check, then the build, then the browser tests |
| `npm run build` | `build.bat` | Production build in `dist` and `.vercel/output` |
| `npm start` | – | Run the production build, including offline support. Address: `APP_URL` |
| `npm run db:migrate` | – | Create or update the tables in Supabase |
| `npm run db:verify` | – | Check tables, access rules and owner. Changes nothing |
| `npm run owner:create` | – | Make one Supabase account the owner |
| `npm run secrets` | – | Print new random secrets |

## Technology

React 19, TypeScript (strict), Vite, Tailwind CSS, Hono (server API), PostgreSQL through Supabase, ts-fsrs 6 (FSRS-7), Google Calendar API, Model Context Protocol over Streamable HTTP. Local mode and the tests use PGlite, which is PostgreSQL inside Node.js, with the same migrations.

```
src/        pages, translations, offline storage, service worker
shared/     rules used by browser and server: FSRS-7, scheduling, time, validation
server/     API, services, Google sync, MCP server, database access
supabase/   SQL migrations
scripts/    build, development, database and owner tools
tests/      unit, integration and browser tests
```

The web API and the MCP server call the same functions in `server/services`, so a rule cannot differ between them. See [ARCHITECTURE.md](ARCHITECTURE.md).

## Good to know

- The project is on a OneDrive desktop, so OneDrive also copies `node_modules`. If that is slow, move the folder outside OneDrive; nothing depends on its location.
- To back up local data, close Intervals and copy `C:\Users\<you>\.intervals`.
- `.env` holds your secrets. Git ignores it. Do not send it to anyone.
