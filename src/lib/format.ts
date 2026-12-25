import { addDays, daysBetween, localDay, localTime, zonedToUtc } from '../../shared/time.ts'
import { getLanguage, t } from '../i18n/index.ts'

const locale = () => (getLanguage() === 'ru' ? 'ru-RU' : 'en-GB')

/** Format a calendar day (YYYY-MM-DD) without any timezone shift. */
export const fmtDay = (day: string, options: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' }) =>
  new Intl.DateTimeFormat(locale(), { ...options, timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`))

export function fmtWhen(iso: string, timezone: string, now: Date, withTime = true): string {
  const at = new Date(iso)
  const day = localDay(at, timezone)
  const today = localDay(now, timezone)
  const diff = daysBetween(today, day)
  const name = diff === 0 ? t('today') : diff === 1 ? t('tomorrow') : diff === -1 ? t('yesterday')
    : fmtDay(day, { weekday: 'short', day: 'numeric', month: 'short', ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) })
  return withTime ? `${name}, ${localTime(at, timezone)}` : name
}

export const fmtNumber = (n: number, digits = 0) => n.toLocaleString(locale(), { maximumFractionDigits: digits, minimumFractionDigits: 0 })
export const fmtPercent = (x: number) => new Intl.NumberFormat(locale(), { style: 'percent', maximumFractionDigits: 0 }).format(x)
export function fmtDuration(seconds: number): string {
  if (seconds < 60) return t('seconds', { n: Math.round(seconds) })
  const m = Math.round(seconds / 60)
  const [h, rest] = [Math.floor(m / 60), m % 60]
  return [h > 0 && t('hours', { n: h }), rest > 0 && t('minutes', { n: rest })].filter(Boolean).join(' ')
}
export const fmtDays = (n: number) => { const r = n >= 10 ? Math.round(n) : Math.round(n * 10) / 10; return t('days', { n: r }) }

/** For <input type="datetime-local">, always in the app's timezone. */
export const toInput = (iso: string, timezone: string) => `${localDay(new Date(iso), timezone)}T${localTime(new Date(iso), timezone)}`
export function fromInput(value: string, timezone: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(value)
  return m ? zonedToUtc(m[1]!, m[2]!, timezone).toISOString() : null
}
export const startOfWeek = (day: string) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7))
