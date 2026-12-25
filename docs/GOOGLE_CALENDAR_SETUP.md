# Connect Google Calendar

Every planned review becomes an event in a calendar of its own, named **Intervals** (or `Intervals-1`, `-2`… if that name is taken). Moving an event in Google moves the review, and the other way round. Your other calendars are never touched.

> **Awaiting your Google account:** the synchronisation is implemented and tested against a simulated Google. It has not run against the real service, because that needs your authorization.

## 1. Create a project

Sign in with the Google Account whose calendar you want to use. Then choose one:

**Personal app (recommended).** Open <https://console.cloud.google.com/auth/overview/personal> and create the app. Only your own account can authorize it, there is no verification, and access does not expire after a week. The choice is permanent for that project.

**External app.** If the personal option is not offered: <https://console.cloud.google.com> → new project → **Google Auth platform** → **Get started** → app name, your email, audience **External**. See the note in step 3.

## 2. Enable the API

**APIs & Services → Library** → search *Google Calendar API* → **Enable**. Check that your project is selected at the top.

## 3. Consent screen

*Personal app:* nothing more to do.

*External app:* in **Audience**, press **Publish app**. While the status is "Testing", Google ends the access after 7 days, and you would have to reconnect every week. After publishing without verification, Google shows a warning when you connect; as the developer of the app you can continue through *Advanced*.

## 4 and 5. Create the client and register the address

**Google Auth platform → Clients → Create client → Web application.** Under **Authorized redirect URIs** add both, exactly:

```
http://localhost:5173/api/google/callback
```

```
https://<your-address>/api/google/callback
```

The page **Integrations** in Intervals shows the right value for the current address. Press **Create** and copy the client ID **and the client secret at once**: the secret is shown only this time. If you lose it, add a second one.

## 6. Scopes

For an external app, add these under **Data access**. The app requests them itself; nothing else is requested.

| Scope | Purpose |
|---|---|
| `openid`, `email` | Show which account is connected |
| `https://www.googleapis.com/auth/calendar.calendars` | Create and check the Intervals calendar |
| `https://www.googleapis.com/auth/calendar.events` | Create, move and delete its events |
| `https://www.googleapis.com/auth/calendar.calendarlist.readonly` | See which calendar names are taken |

## 7. Environment variables

In `.env`, and in Vercel for the hosted app:

```
GOOGLE_CLIENT_ID=....apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=...
TOKEN_ENCRYPTION_KEY=<already set in the Supabase guide>
```

`TOKEN_ENCRYPTION_KEY` must be the same everywhere that uses the same database. Restart `start.bat`, or deploy again. In local mode without Supabase, Google Calendar works too: create the key with `npm run secrets`.

## 8. Connect

**Integrations → Connect Google Calendar** → choose the account → **tick every permission** → Continue. You return to Intervals, which shows the account, the calendar name and the number of events.

## 9. Verify both directions

1. Add a topic in Intervals. Its event appears in Google in the calendar *Intervals*.
2. Drag the event to another day in Google. On the hosted app the review follows within seconds; on localhost press **Sync now**.
3. Change a date in the Intervals calendar. The event moves in Google.
4. Delete an event in Google. The topic stays, its review moves to the next free day, and a new event appears.
5. **Integrations → Sync log** lists what was done.

### Rules

- One event per topic. After a review it moves to the next date.
- Only date and time are taken from Google. A changed title, text or length is restored from the topic.
- If both sides changed, the later change wins. An automatic move never beats a move you made in Google.
- An event moved to a full or past day is placed on the next free day.
- Reviews and memory are never changed by Google.
- **Disconnect** ends the access and keeps the calendar. Connecting the same account again continues with it, without duplicates.
- Instant changes need a public https address. Otherwise Intervals checks every 5 minutes while it is open, and once a day on the server.

## 10. Errors

| Problem | Solution |
|---|---|
| `redirect_uri_mismatch` | The address must match exactly, including http/https and port. Google may need 5 minutes to a few hours after a change |
| `client_user_mismatch` | A personal app accepts only the Google Account that created it |
| "Tick every calendar permission" | Connect again and tick all boxes |
| "Google did not grant lasting access" | Remove Intervals at <https://myaccount.google.com/connections>, then connect again |
| "Access expired or was revoked" | Press **Connect again**. If it happens weekly, the app is still in "Testing" (step 3) |
| "The calendar was deleted in Google" | Press **Create a new calendar** |
| `Google Calendar API has not been used in project …` | Do step 2, wait a few minutes |
| Not configured, although the values are set | Restart or deploy again, and check `TOKEN_ENCRYPTION_KEY` |

Sources: [personal apps and publishing status](https://support.google.com/cloud/answer/15549945), [clients](https://support.google.com/cloud/answer/15549257), [change notifications](https://developers.google.com/workspace/calendar/api/guides/push).
