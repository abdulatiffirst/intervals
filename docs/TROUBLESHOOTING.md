# Troubleshooting

Start with these two: the page **Integrations** shows the state of Google and MCP, and `npm run db:verify` checks the database. Setup errors have their own tables in [Supabase](SUPABASE_SETUP.md#11-errors), [Google Calendar](GOOGLE_CALENDAR_SETUP.md#10-errors) and [MCP](MCP_SETUP.md#10-errors).

## Starting on this PC

| Problem | Solution |
|---|---|
| "Node.js 24 or newer is needed" | Install it from <https://nodejs.org>, then open a new window |
| "Port 5173 is already in use" | Another Intervals window is open. Use it or close it |
| "Another Intervals process is using…" | The same. Only one program may open the local data |
| The first start seems to hang | Creating the database takes up to half a minute, once |
| `npm start` says "Run npm run build first" | Run `build.bat` |
| "Installation failed" | Pause OneDrive syncing and run `install.bat` again |

## Supabase and migrations

| Problem | Solution |
|---|---|
| "The database cannot be reached" | Resume the project if it is paused. Check `DATABASE_URL` |
| "The database tables do not exist yet" | `npm run db:migrate` |
| A migration stops with an error | Nothing of that file was applied. Correct the cause and run it again |
| `db:verify` shows `FAIL` | The line below it says what to do |

## Signing in

| Problem | Solution |
|---|---|
| "Wrong email or password" | Use **Forgot password?**, or set a new password in Supabase → Authentication → Users |
| "This account is not the owner" | `npm run owner:create` |
| No reset mail | The built-in mail is limited to two an hour and to members of your organisation |
| The reset link opens the sign-in page | A link works once, only in the browser where you asked for it. The address must be in Supabase's Redirect URLs |
| "Your session has ended" | Sign in again. Unsent changes are kept |

## Google Calendar and OAuth

| Problem | Solution |
|---|---|
| Changes in Google arrive late | Instant changes need the hosted app. Press **Sync now** |
| An event returns to its old title | Intended: only date and time are taken from Google |
| An event jumps to another day | The day was full or over. Raise the daily maximum in Settings |
| "failed" under Events | Open the sync log for the reason, then **Sync now** |
| Access is lost after changing `TOKEN_ENCRYPTION_KEY` | Restore the old key, or connect again |

## Installing and offline use

| Problem | Solution |
|---|---|
| No "Add to Home Screen" | Use Safari, not a browser inside another app |
| No install icon on the PC | `start.bat` has no service worker. Use the hosted app, or `npm start` after a build |
| The icon opens Safari with its bars | Remove the icon and add it again |
| Offline, the app does not open | Open it once with a connection first |
| "1 change waiting on this device" | Press **Send now**, or wait for the connection |
| "1 change could not be saved" | **Show** gives the reason. *Save my version* overwrites the other one, *Discard* drops yours |
| An old version is shown | Press **Reload** in the notice, or close and reopen the app |

## Deployment

| Problem | Solution |
|---|---|
| "Intervals is not configured yet" | The page lists the missing variables. Add them for **Production** and deploy again |
| Google returns to the wrong address | `APP_URL` must be exactly the address in the browser |
| 404 for `/api/...` | Run `npm run build`, then deploy with `--prebuilt` |
| Deployment refused because of the cron job | The free plan allows one run a day. Keep `0 3 * * *` |
| Error 500 | Vercel → project → **Logs** |

## Unexpected dates

- A review lands later than FSRS says: that day was full. Topic details show the reason and the FSRS date.
- "Today" is wrong: check the timezone in Settings.
- A wrong grade: topic → Review history → **Correct**.
