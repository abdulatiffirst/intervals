/** Timezone-aware date helpers. A "day" is always a calendar day in the owner's timezone, written YYYY-MM-DD. */

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(timezone: string): Intl.DateTimeFormat {
  let f = formatters.get(timezone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    })
    formatters.set(timezone, f)
  }
  return f
}

export function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone })
    return true
  } catch {
    return false
  }
}

function parts(at: Date, timezone: string): Record<string, string> {
  return Object.fromEntries(formatter(timezone).formatToParts(at).map((p) => [p.type, p.value]))
}

export function localDay(at: Date, timezone: string): string {
  const p = parts(at, timezone)
  return `${p.year}-${p.month}-${p.day}`
}

export function localTime(at: Date, timezone: string): string {
  const p = parts(at, timezone)
  return `${p.hour}:${p.minute}`
}

function offsetMs(at: Date, timezone: string): number {
  const p = parts(at, timezone)
  const asUtc = Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!)
  return asUtc - Math.floor(at.getTime() / 1000) * 1000
}

/**
 * The instant at which the wall clock in `timezone` shows `day` `time`.
 * In a spring-forward gap the result moves forward by the gap; in an autumn
 * overlap the first occurrence wins.
 */
export function zonedToUtc(day: string, time: string, timezone: string): Date {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  const [hh, mm] = time.split(':').map(Number) as [number, number]
  const wall = Date.UTC(y, m - 1, d, hh, mm)
  const before = offsetMs(new Date(wall - 86_400_000), timezone)
  const after = offsetMs(new Date(wall + 86_400_000), timezone)
  for (const offset of [before, after]) {
    const candidate = new Date(wall - offset)
    if (offsetMs(candidate, timezone) === offset) return candidate
  }
  return new Date(wall - before)
}

export function addDays(day: string, amount: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + amount)).toISOString().slice(0, 10)
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

/** Monday = 0 … Sunday = 6. */
export function weekday(day: string): number {
  return (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7
}
