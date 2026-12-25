/** A stand-in for Google's token and Calendar endpoints that keeps the rules our sync depends on. For tests only. */
interface FakeEvent { id: string; status: string; etag: string; updated: string; summary?: string; description?: string; start: any; end: any; seq: number }
interface FakeCalendar { id: string; summary: string; events: Map<string, FakeEvent> }

export class FakeGoogle {
  calendars = new Map<string, FakeCalendar>()
  requests: { method: string; path: string; body: any }[] = []
  seq = 0
  tokenEpoch = 0
  account = { sub: 'g-1', email: 'me@example.com' }
  revoked = false
  grantedScopes: string | null = null
  now: () => Date
  /** Called before each calendar request; return a Response to replace the answer, or "lose" to do the work and drop the answer. */
  intercept: ((method: string, path: string) => Response | 'lose' | undefined) | null = null
  constructor(now: () => Date) { this.now = now }

  addCalendar(summary: string): FakeCalendar {
    const c = { id: `cal${this.calendars.size + 1}@group`, summary, events: new Map() }
    this.calendars.set(c.id, c)
    return c
  }
  get calendar(): FakeCalendar { return [...this.calendars.values()].at(-1)! }
  live(): FakeEvent[] { return [...this.calendar.events.values()].filter((e) => e.status !== 'cancelled') }
  eventFor(title: string): FakeEvent { return this.live().find((e) => e.summary === title)! }
  private stamp(e: FakeEvent) { e.seq = ++this.seq; e.etag = `"${this.seq}"`; e.updated = this.now().toISOString() }
  /** Something the person does in Google Calendar. */
  edit(id: string, change: Partial<FakeEvent>) { const e = this.calendar.events.get(id)!; Object.assign(e, change); this.stamp(e) }
  move(id: string, iso: string) { this.edit(id, { start: { dateTime: iso.replace('.000Z', 'Z') }, end: { dateTime: iso } }) }
  remove(id: string) { this.edit(id, { status: 'cancelled' }) }
  expireSyncTokens() { this.tokenEpoch++ }

  fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const method = init.method ?? 'GET'
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    const fail = (status: number, reason: string) => json({ error: { message: reason, errors: [{ reason }] } }, status)
    if (url.hostname === 'oauth2.googleapis.com') {
      const form = new URLSearchParams(String(init.body))
      this.requests.push({ method, path: url.pathname, body: Object.fromEntries(form) })
      if (url.pathname === '/revoke') { this.revoked = true; return json({}) }
      if (form.get('grant_type') === 'refresh_token' && this.revoked) return json({ error: 'invalid_grant' }, 400)
      this.revoked = false
      return json({
        access_token: 'at', expires_in: 3600, scope: this.grantedScopes ?? 'openid email https://www.googleapis.com/auth/calendar.calendars https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly',
        ...(form.get('grant_type') === 'authorization_code' ? { refresh_token: 'rt', id_token: `h.${Buffer.from(JSON.stringify(this.account)).toString('base64url')}.s` } : {}),
      })
    }
    const path = decodeURIComponent(url.pathname.replace('/calendar/v3', ''))
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    this.requests.push({ method, path, body })
    const special = this.intercept?.(method, path)
    if (special instanceof Response) return special
    const answer = this.handle(method, path, url.searchParams, body, new Headers(init.headers).get('if-match'), json, fail)
    if (special === 'lose') throw new TypeError('connection reset')
    return answer
  }) as typeof fetch

  private handle(method: string, path: string, q: URLSearchParams, body: any, ifMatch: string | null, json: (b: unknown, s?: number) => Response, fail: (s: number, r: string) => Response): Response {
    if (path === '/users/me/calendarList') return json({ items: [...this.calendars.values()].map((c) => ({ id: c.id, summary: c.summary })) })
    if (path === '/calendars' && method === 'POST') return json(this.addCalendar(body.summary))
    if (path === '/channels/stop') return new Response(null, { status: 204 })
    const [, , calId, , eventId] = path.split('/')
    const cal = this.calendars.get(calId!)
    if (!cal) return fail(404, 'notFound')
    if (path.endsWith('/events/watch')) return json({ resourceId: 'res', expiration: String(this.now().getTime() + 7 * 86_400_000) })
    if (!path.includes('/events')) return json(cal)
    if (method === 'GET' && !eventId) {
      const token = q.get('syncToken')
      let after = 0
      if (token) { const [epoch, seq] = token.split(':').map(Number); if (epoch !== this.tokenEpoch) return fail(410, 'fullSyncRequired'); after = seq! }
      const changed = [...cal.events.values()].filter((e) => e.seq > after).sort((a, b) => a.seq - b.seq)
      const page = Number(q.get('pageToken') ?? 0)
      const items = changed.slice(page, page + 3) // small pages, so paging is exercised
      return json({ items, ...(page + 3 < changed.length ? { nextPageToken: String(page + 3) } : { nextSyncToken: `${this.tokenEpoch}:${this.seq}` }) })
    }
    const clean = (t: any) => (t?.dateTime ? { dateTime: t.dateTime.replace(/\.\d+Z$/, 'Z'), timeZone: t.timeZone } : t) // Google drops milliseconds
    if (method === 'POST') {
      if (cal.events.has(body.id)) return fail(409, 'duplicate')
      if (!/^[a-v0-9]{5,1024}$/.test(body.id)) return fail(400, 'invalid')
      const e: FakeEvent = { ...body, start: clean(body.start), end: clean(body.end) }
      this.stamp(e); cal.events.set(e.id, e)
      return json(e)
    }
    const e = cal.events.get(eventId!)
    if (!e) return fail(404, 'notFound')
    if (e.status === 'cancelled') return fail(410, 'deleted')
    if (ifMatch && ifMatch !== e.etag) return fail(412, 'conditionNotMet')
    if (method === 'DELETE') { e.status = 'cancelled'; this.stamp(e); return new Response(null, { status: 204 }) }
    Object.assign(e, body, { start: clean(body.start), end: clean(body.end) })
    this.stamp(e)
    return json(e)
  }
}
