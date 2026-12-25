# Architecture

## Application

```
Browser / installed app ──┐
                          ├─ /api ──┐
Assistants ── /mcp ───────┘         ├─ server/services ── PostgreSQL (schema intervals)
Google ── /api/google/webhook ──────┘        │
Daily job ── /api/cron                       └─ Google Calendar API
```

One Hono app handles every request. It runs under Node.js (`server/node.ts`) or as one Vercel function (`server/vercel.ts`). Rules without input or output, such as FSRS-7, scheduling and time, are in `shared/` and are used by both sides. The browser never talks to the database directly; it uses Supabase only for sign-in.

**Modes.** Without Supabase values and outside production, the app runs in local mode with an embedded PostgreSQL in `~/.intervals`. It listens on 127.0.0.1 only. A production server without Supabase values shows what is missing instead of starting in local mode.

## Database

Two migrations in `supabase/migrations`, 19 tables in the private schema `intervals`.

| Table | Content | Relation |
|---|---|---|
| `app_owner` | The one allowed account | |
| `settings` | One row of settings | |
| `categories`, `tags` | Names (unique without regard to case), category colour | |
| `topics` | Title, description, importance, duration, archive date, version | category: set to none when the category is deleted |
| `topic_tags`, `topic_notes` | Tags and ordered notes of a topic | deleted with the topic |
| `fsrs_states` | Memory state, exactly one per topic | deleted with the topic |
| `review_schedules` | Next date, manual flag, reason. Exactly one per topic | deleted with the topic |
| `review_logs` | Every review with the state before and after | deleted with the topic |
| `google_integration`, `google_oauth_states`, `calendar_events`, `sync_logs` | Connection (tokens encrypted), sign-in attempts, topic ↔ event, 90 days of log | event link survives a deleted topic until Google is updated |
| `mcp_clients`, `mcp_auth_codes`, `mcp_grants`, `mcp_tokens` | Assistants and their access. Only hashes of tokens | |
| `rate_limits` | Counters | |

Memory (`fsrs_states`) and dates (`review_schedules`) are separate on purpose: moving a date cannot touch memory.

## FSRS-7

Library: `ts-fsrs` 6.0.1, its FSRS-7 scheduler with the 34 published default weights. The result is stored as "FSRS-7 (ts-fsrs 6.0.1)" with every review.

- Four grades: Again, Hard, Good, Easy.
- FSRS-7 models **two memory traces**, a slow and a fast one. Estimated recall is a weighted mix of both, and the interval is the time after which that mix falls to your desired retention (90 % by default, 70–97 %).
- Intervals are whole days, at least 1 and at most your longest interval. Short same-day steps are off, because topics are reviewed on days. The random spread ("fuzz") is off, so the prediction on each grade button is the date you get.
- The library's complete card is stored unchanged, together with the retention and limits used.
- Correcting or deleting a review recalculates the memory from the whole history, each review with its own parameters.
- Weights are not trained on your history. Importance does not influence FSRS.

## Scheduling engine

FSRS gives the day; the engine finds room. A day is **full** when planned reviews plus today's completed reviews reach the daily maximum (default 10). Automatic placement never exceeds it.

| Event | Result |
|---|---|
| New topic | Now, if today has room. Otherwise the first free day at the default time |
| Review | Review day + interval at the default time, or the first free day after it |
| Missed day (automatic moving on) | Oldest first, to the first free days from today. A manual date keeps its time |
| Missed day (automatic moving off) | Stays overdue |
| A day has too many (lower maximum) | Manual dates and the earliest times stay. The rest go to the first free day after, at the same time |
| You choose a date | Kept until the next actual review, unless the day is missed or over the maximum |
| You choose a full day | Refused, with the next free date offered |
| You choose a past day | Refused |
| Event moved in Google | Like a manual date. If the day is full or past: the next free day |
| Event deleted in Google | First free day after its old one, same time |
| Restored from the archive | Its old date if still ahead and free, otherwise the next free day |
| Default time changed | Only later placements use it |
| Timezone changed | Planned reviews keep their local clock time |

The check runs whenever topics are read, a topic is created or settings change, every five minutes on a running Node server, and in the daily job. Running it twice changes nothing. A database lock stops two devices from filling the same last place.

**Duplicates.** Every review has an operation id, so sending it again returns the stored result. A review based on an outdated state is refused as "already reviewed".

## Google Calendar

A sync first reads changes from Google (with a sync token, or completely if Google asks), then writes ours. Event ids are reserved in the database before an event is created, so an interrupted sync cannot create a second one. ETags prevent overwriting an unseen change, and only one sync runs at a time. On https addresses Google announces changes to `/api/google/webhook`; the subscription is renewed before it ends. The user-visible rules are in [GOOGLE_CALENDAR_SETUP.md](GOOGLE_CALENDAR_SETUP.md#rules).

## MCP

Stateless Streamable HTTP at `/mcp`, protected by the app's own small OAuth 2.1 server: PKCE (S256) required, dynamic registration, one-time codes valid for 5 minutes, access tokens for 1 hour, refresh tokens for 90 days that change with each use. Reusing an old refresh token revokes the connection. Tokens are stored as hashes and are valid only for this server. Unused registrations are limited to 200, and registration and token requests are rate-limited.

## Security

- **One owner.** Every request checks the signature of the Supabase token and compares the account with `app_owner`.
- **Row Level Security** on all tables. The owner's queries run as the restricted role `authenticated` with a policy that asks for the owner. Tables with tokens and secrets have no access for that role.
- **No service-role key** is used anywhere, and one placed in the public variable by mistake is refused.
- Google tokens are encrypted with AES-256-GCM. The browser receives only the project address and the publishable key.
- Strict Content Security Policy, no framing, no referrer. Sign-in to Google uses state, PKCE and a cookie bound to your browser.
- Input is validated on the server, and SQL uses parameters only.
- Local mode answers only to this computer and only to its own address. Everyone who can use your Windows account can open local data.

## PWA and offline use

The service worker (built version only) stores the program files, never API answers. The last loaded data and unsent changes are in IndexedDB and are deleted when you sign out.

| Offline | Behaviour |
|---|---|
| Works | Opening the app, reading topics, notes, calendar and loaded statistics; reviewing; adding and editing topics |
| Sent later | Reviews, new topics and edits, in order, each exactly once. The next date of an offline review is calculated then |
| Needs a connection | Moving dates, deleting, archiving, categories, settings, Google Calendar and MCP |

If the server refuses a stored change, it stays on the device with the reason until you retry or discard it.

**iPhone and iPad.** Installation is only possible through Safari's Share menu; there is no install button. iOS has no background sync, so stored changes are sent when you open the app. iOS may delete website data that is not used for a long time, so do not leave unsent changes waiting for weeks. The installed app and Safari have separate storage and sign-ins. There are no push notifications; use Google Calendar's reminders.
