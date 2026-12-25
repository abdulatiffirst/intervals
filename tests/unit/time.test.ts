import { describe, expect, it } from 'vitest'
import { addDays, daysBetween, isValidTimezone, localDay, localTime, weekday, zonedToUtc } from '../../shared/time.ts'

describe('timezones', () => {
  it('assigns an instant to the local calendar day, not the UTC day', () => {
    const at = new Date('2026-03-01T20:30:00Z')
    expect(localDay(at, 'UTC')).toBe('2026-03-01')
    expect(localDay(at, 'Asia/Dushanbe')).toBe('2026-03-02')
    expect(localTime(at, 'Asia/Dushanbe')).toBe('01:30')
    expect(localDay(new Date('2026-03-01T03:00:00Z'), 'America/New_York')).toBe('2026-02-28')
  })
  it.each(['UTC', 'Asia/Dushanbe', 'America/New_York', 'Asia/Kathmandu', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Australia/Lord_Howe'])('round-trips every day of a year in %s', (tz) => {
    for (let i = 0; i < 366; i++) {
      const day = addDays('2026-01-01', i)
      const at = zonedToUtc(day, '09:00', tz)
      expect([localDay(at, tz), localTime(at, tz)]).toEqual([day, '09:00'])
    }
  })
  it('keeps 09:00 on both sides of a daylight-saving change', () => {
    expect(zonedToUtc('2026-03-28', '09:00', 'Europe/Berlin').toISOString()).toBe('2026-03-28T08:00:00.000Z')
    expect(zonedToUtc('2026-03-29', '09:00', 'Europe/Berlin').toISOString()).toBe('2026-03-29T07:00:00.000Z')
  })
  it('handles times that do not exist or exist twice', () => {
    expect(localTime(zonedToUtc('2026-03-29', '02:30', 'Europe/Berlin'), 'Europe/Berlin')).toBe('03:30')
    expect(zonedToUtc('2026-10-25', '02:30', 'Europe/Berlin').toISOString()).toBe('2026-10-25T00:30:00.000Z')
  })
  it('does calendar arithmetic', () => {
    expect(addDays('2028-02-28', 2)).toBe('2028-03-01')
    expect(daysBetween('2026-03-01', '2026-03-31')).toBe(30)
    expect(weekday('2026-03-02')).toBe(0)
    expect(isValidTimezone('Mars/Base')).toBe(false)
  })
})
