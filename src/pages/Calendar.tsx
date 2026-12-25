import { ChevronLeft, ChevronRight, Plus, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import type { Topic } from '../../shared/types.ts'
import { addDays, localDay, localTime, zonedToUtc } from '../../shared/time.ts'
import { useReschedule } from '../components/Reschedule.tsx'
import { CalendarState, Dot } from '../components/topic.tsx'
import { Button, cx, IconButton, LinkButton, Loaded, Page, Segmented, useToast } from '../components/ui.tsx'
import { useT } from '../i18n/index.ts'
import { api, errorText } from '../lib/api.ts'
import { fmtDay, fmtWhen, startOfWeek } from '../lib/format.ts'
import { useGoogle, useNow, useRefresh, useSettings, useTopics } from '../lib/queries.ts'

type View = 'month' | 'week' | 'day'
const HOUR = 72 // pixels; a 20-minute review is still one readable line
const SNAP = 15

const minutesOf = (iso: string, tz: string) => { const [h, m] = localTime(new Date(iso), tz).split(':').map(Number); return h! * 60 + m! }
const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
const monthStart = (day: string) => `${day.slice(0, 7)}-01`
function shiftMonth(day: string, by: number): string {
  const first = new Date(`${monthStart(day)}T00:00:00Z`)
  first.setUTCMonth(first.getUTCMonth() + by)
  return first.toISOString().slice(0, 10)
}

interface Drop { day: string; time: string | null }
/**
 * Dragging with mouse, pen or touch. A mouse drags at once; a finger has to
 * press and hold, so that scrolling keeps working.
 */
function useDrag(onDrop: (topic: Topic, drop: Drop) => void) {
  const [drag, setDrag] = useState<{ topic: Topic; x: number; y: number; over: Drop | null } | null>(null)
  const active = useRef(false)
  const justDragged = useRef(false)
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => {
    // Registered up front: iOS ignores a blocking listener added after the touch has begun.
    const block = (e: TouchEvent) => { if (active.current) e.preventDefault() }
    document.addEventListener('touchmove', block, { passive: false })
    return () => { document.removeEventListener('touchmove', block); stop.current?.() }
  }, [])

  const start = (e: ReactPointerEvent<HTMLElement>, topic: Topic) => {
    if (e.button !== 0 || stop.current) return
    const { pointerId, clientX, clientY } = e
    const touch = e.pointerType === 'touch'
    const grab = clientY - e.currentTarget.getBoundingClientRect().top
    let over: Drop | null = null
    const locate = (x: number, y: number): Drop | null => {
      const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-day]')
      if (!el) return null
      if (el.dataset.grid === undefined) return { day: el.dataset.day!, time: null }
      const minutes = Math.round(((y - grab - el.getBoundingClientRect().top) / HOUR) * 60 / SNAP) * SNAP
      return { day: el.dataset.day!, time: clock(Math.min(24 * 60 - SNAP, Math.max(0, minutes))) }
    }
    let [px, py] = [clientX, clientY]
    let edge: ReturnType<typeof setInterval> | undefined
    const show = () => { over = locate(px, py); setDrag({ topic, x: px, y: py, over }) }
    /** Held near the top or bottom: scroll there, so that any hour or day can be reached. */
    const scrollAtEdge = () => {
      const box = document.elementFromPoint(px, py)?.closest<HTMLElement>('[data-scroll]')
      const target = box ?? document.scrollingElement!
      const { top, bottom } = box ? box.getBoundingClientRect() : { top: 0, bottom: innerHeight }
      const by = py < top + 56 ? -14 : py > bottom - 40 ? 14 : 0
      const before = target.scrollTop
      if (by) target.scrollTop += by
      if (target.scrollTop !== before) show()
    }
    const begin = () => { active.current = true; show(); navigator.vibrate?.(10); edge = setInterval(scrollAtEdge, 16) }
    const timer = touch ? setTimeout(begin, 350) : undefined
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return
      if (!active.current) {
        const far = Math.hypot(ev.clientX - clientX, ev.clientY - clientY)
        if (touch) { if (far > 10) end(); return }
        if (far < 6) return
        begin()
      }
      px = ev.clientX; py = ev.clientY
      show()
    }
    const end = () => {
      clearTimeout(timer)
      clearInterval(edge)
      removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', end); removeEventListener('keydown', key)
      if (active.current) { justDragged.current = true; setTimeout(() => { justDragged.current = false }, 60) }
      active.current = false
      stop.current = null
      setDrag(null)
    }
    const up = (ev: PointerEvent) => { if (ev.pointerId !== pointerId) return; const dropped = active.current ? over : null; end(); if (dropped) onDrop(topic, dropped) }
    const key = (ev: KeyboardEvent) => { if (ev.key === 'Escape') end() }
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', end); addEventListener('keydown', key)
    stop.current = end
  }
  return { drag, start, wasDragged: () => justDragged.current }
}
type Dragging = ReturnType<typeof useDrag>

export default function Calendar() {
  const t = useT()
  const topics = useTopics()
  const { timezone, maxReviewsPerDay } = useSettings()
  const today = localDay(useNow(), timezone)
  const [params, setParams] = useSearchParams()
  const view = (['month', 'week', 'day'] as const).find((v) => v === params.get('view')) ?? 'month'
  const day = /^\d{4}-\d{2}-\d{2}$/.test(params.get('date') ?? '') ? params.get('date')! : today
  const go = (next: { view?: View; day?: string }) => setParams({ view: next.view ?? view, date: next.day ?? day }, { replace: true })
  const step = (by: number) => go({ day: view === 'month' ? shiftMonth(day, by) : addDays(day, view === 'week' ? by * 7 : by) })
  const { move, dialog } = useReschedule()
  const dragging = useDrag((topic, drop) => {
    const at = new Date(topic.schedule.nextReviewAt)
    const time = drop.time ?? localTime(at, timezone)
    if (drop.day === localDay(at, timezone) && time === localTime(at, timezone)) return
    void move(topic, zonedToUtc(drop.day, time, timezone).toISOString())
  })

  const byDay = useMemo(() => {
    const map = new Map<string, Topic[]>()
    for (const x of topics.data ?? []) {
      if (x.archivedAt) continue
      const d = localDay(new Date(x.schedule.nextReviewAt), timezone)
      map.set(d, [...(map.get(d) ?? []), x])
    }
    for (const list of map.values()) list.sort((a, b) => a.schedule.nextReviewAt.localeCompare(b.schedule.nextReviewAt) || a.title.localeCompare(b.title))
    return map
  }, [topics.data, timezone])

  const week = Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(day), i))
  const heading = view === 'month' ? fmtDay(monthStart(day), { month: 'long', year: 'numeric' })
    : view === 'week' ? `${fmtDay(week[0]!, { day: 'numeric', month: 'short' })} – ${fmtDay(week[6]!, { day: 'numeric', month: 'short', year: 'numeric' })}`
      : fmtDay(day, { weekday: 'long', day: 'numeric', month: 'long' })
  const shared = { byDay, today, timezone, max: maxReviewsPerDay, dragging }
  return (
    <Page title={t('calendar')} actions={<LinkButton to="/topics/new"><Plus aria-hidden />{t('addTopic')}</LinkButton>}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="flex min-w-0 items-center gap-1">
          <IconButton label={t('previous')} onClick={() => step(-1)} className="-ml-2"><ChevronLeft /></IconButton>
          <IconButton label={t('next')} onClick={() => step(1)}><ChevronRight /></IconButton>
          <h2 aria-live="polite" className="ml-1 text-lg first-letter:uppercase">{heading}</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button className="max-sm:!px-3" onClick={() => go({ day: today })} disabled={day === today}>{t('today')}</Button>
          <Segmented<View> label={t('calendar')} value={view} onChange={(v) => go({ view: v })} options={[{ value: 'month', label: t('month') }, { value: 'week', label: t('week') }, { value: 'day', label: t('day') }]} />
        </div>
      </div>
      <Loaded query={topics}>{() => <>
        {view === 'month' && <Month {...shared} day={day} go={go} />}
        {view === 'week' && <>
          <div className="hidden md:block"><TimeGrid {...shared} days={week} lanes={2} go={go} /></div>
          <div className="space-y-3 md:hidden">{week.map((d) => <DayList key={d} {...shared} day={d} />)}</div>
        </>}
        {view === 'day' && <TimeGrid {...shared} days={[day]} lanes={12} go={go} />}
      </>}</Loaded>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-1 text-sm text-muted"><p>{t('dragHint')}</p><SyncLine /></div>
      {dragging.drag && (
        <div aria-hidden className="pointer-events-none fixed z-50 max-w-52 -translate-x-1/2 -translate-y-full rounded-md border border-line-strong bg-raised px-3 py-1.5 text-sm shadow-xl" style={{ left: dragging.drag.x, top: dragging.drag.y - 8 }}>
          <span className="block truncate font-medium">{dragging.drag.topic.title}</span>
          {dragging.drag.over && <span className="tnum text-muted">{fmtDay(dragging.drag.over.day)}, {dragging.drag.over.time ?? localTime(new Date(dragging.drag.topic.schedule.nextReviewAt), timezone)}</span>}
        </div>
      )}
      {dialog}
    </Page>
  )
}

function SyncLine() {
  const t = useT()
  const toast = useToast()
  const now = useNow()
  const refresh = useRefresh()
  const { timezone } = useSettings()
  const { data } = useGoogle()
  const [busy, setBusy] = useState(false)
  if (!data) return null
  if (data.status !== 'connected') return <p>{t('calNotConnected')} <Link to="/integrations" className="font-medium text-ink underline underline-offset-4">{t('integrations')}</Link></p>
  const sync = async () => {
    setBusy(true)
    try { const r = await api<{ error: string | null; failed: number }>('POST', '/google/sync'); refresh(); if (r.error) toast(t('log_sync_failed', { error: r.error }), 'error'); else if (r.failed === 0) toast(t('gSynced')) } catch (e) { toast(errorText(e), 'error') } finally { setBusy(false) }
  }
  return (
    <p className="flex flex-wrap items-center gap-x-3">
      <span className={cx((data.lastError || data.counts.error > 0) && 'text-danger')}>Google Calendar: {t('gCounts', { ...data.counts })}</span>
      <span>{t('gLast')}: {data.lastSyncedAt ? fmtWhen(data.lastSyncedAt, timezone, now) : t('never')}</span>
      <button type="button" onClick={() => void sync()} disabled={busy} className="inline-flex min-h-8 items-center gap-1.5 font-medium text-ink underline underline-offset-4"><RefreshCw className={cx('size-3.5', busy && 'animate-spin')} aria-hidden />{busy ? t('gSyncing') : t('gSync')}</button>
    </p>
  )
}

interface ViewProps { byDay: Map<string, Topic[]>; today: string; timezone: string; max: number; dragging: Dragging }

function useEvent(topic: Topic, { dragging, timezone }: Pick<ViewProps, 'dragging' | 'timezone'>) {
  const t = useT()
  const navigate = useNavigate()
  const time = localTime(new Date(topic.schedule.nextReviewAt), timezone)
  const label = [`${time} ${topic.title}`, t('minutes', { n: topic.reviewDurationMinutes }), topic.category?.name].filter(Boolean).join(', ')
  return {
    time, moving: dragging.drag?.topic.id === topic.id,
    props: {
      type: 'button' as const, title: label, 'aria-label': label,
      onPointerDown: (e: ReactPointerEvent<HTMLElement>) => dragging.start(e, topic),
      onClick: () => { if (!dragging.wasDragged()) void navigate(`/topics/${topic.id}`) },
      onContextMenu: (e: React.MouseEvent) => { if (matchMedia('(pointer: coarse)').matches) e.preventDefault() },
    },
  }
}
const HANDLE = 'select-none [-webkit-touch-callout:none]'

function Month({ byDay, today, timezone, max, dragging, day, go }: ViewProps & { day: string; go: (next: { view?: View; day?: string }) => void }) {
  const t = useT()
  const first = startOfWeek(monthStart(day))
  const last = addDays(startOfWeek(addDays(shiftMonth(day, 1), -1)), 6)
  const days: string[] = []
  for (let d = first; d <= last; d = addDays(d, 1)) days.push(d)
  const over = dragging.drag?.over?.day
  return (
    <>
      <div className="overflow-hidden rounded-lg border border-line bg-panel">
        <div aria-hidden className="grid grid-cols-7 border-b border-line text-center text-xs text-muted">{days.slice(0, 7).map((d) => <span key={d} className="py-2">{fmtDay(d, { weekday: 'short' })}</span>)}</div>
        <div className="grid grid-cols-7">
          {days.map((d, i) => {
            const list = byDay.get(d) ?? []
            const shown = list.length > 4 ? 3 : 4
            return (
              <div key={d} data-day={d} className={cx('relative min-h-[54px] min-w-0 border-line md:min-h-[122px] md:p-1.5', i % 7 !== 6 && 'border-r', i < days.length - 7 && 'border-b', over === d && 'bg-raised', d.slice(0, 7) !== day.slice(0, 7) && 'text-faint')}>
                <button type="button" onClick={() => go(matchMedia('(min-width: 768px)').matches ? { view: 'day', day: d } : { day: d })} aria-label={`${fmtDay(d, { weekday: 'long', day: 'numeric', month: 'long' })}, ${t('reviewsN', { n: list.length })}`} aria-current={d === today ? 'date' : undefined}
                  className={cx('flex w-full flex-col items-center gap-1 py-1.5 max-md:h-full md:w-auto md:items-start md:py-0', d === day && 'max-md:bg-raised')}>
                  <span className={cx('tnum grid size-7 place-items-center rounded-full text-sm md:size-6', d === today && 'bg-solid font-semibold text-on-solid')}>{Number(d.slice(8))}</span>
                  <span className="flex h-2 gap-[3px] md:hidden">{list.slice(0, 4).map((x) => <span key={x.id} className="size-1.5 rounded-full bg-line-strong" style={x.category ? { background: x.category.color } : undefined} />)}</span>
                </button>
                <div className="mt-1 hidden space-y-0.5 md:block">
                  {list.slice(0, shown).map((x) => <Chip key={x.id} topic={x} dragging={dragging} timezone={timezone} />)}
                  {list.length > shown && <button type="button" onClick={() => go({ view: 'day', day: d })} className="px-1 text-xs text-muted hover:text-ink">{t('moreEvents', { n: list.length - shown })}</button>}
                </div>
              </div>
            )
          })}
        </div>
      </div>
      <div className="mt-4 md:hidden"><DayList byDay={byDay} today={today} timezone={timezone} max={max} dragging={dragging} day={day} /></div>
    </>
  )
}

function Chip({ topic, dragging, timezone }: { topic: Topic; dragging: Dragging; timezone: string }) {
  const { time, moving, props } = useEvent(topic, { dragging, timezone })
  return (
    <button {...props} className={cx(HANDLE, 'flex h-6 w-full items-center gap-1.5 rounded px-1 text-left text-xs text-ink hover:bg-raised', moving && 'opacity-40')}>
      <Dot color={topic.category?.color} /><span className="min-w-0 flex-1 truncate">{topic.title}</span><span className="tnum hidden text-muted lg:inline">{time}</span>
    </button>
  )
}

/** One day as a list: the phone's month and week. */
function DayList({ byDay, timezone, max, dragging, day, today }: ViewProps & { day: string }) {
  const t = useT()
  const list = byDay.get(day) ?? []
  return (
    <section data-day={day} className={cx('rounded-lg border border-line', dragging.drag?.over?.day === day ? 'bg-raised' : 'bg-panel')}>
      <h3 className="flex items-baseline justify-between px-4 py-2.5 text-[15px]"><span className="first-letter:uppercase">{day === today ? `${t('today')}, ${fmtDay(day, { day: 'numeric', month: 'long' })}` : fmtDay(day, { weekday: 'long', day: 'numeric', month: 'long' })}</span>
        <span className="tnum text-sm font-normal text-muted">{t('capacity', { n: list.length, max })}</span></h3>
      {list.length > 0 ? <div className="border-t border-line">{list.map((x) => <Row key={x.id} topic={x} dragging={dragging} timezone={timezone} />)}</div> : <p className="px-4 pb-3 text-sm text-muted">{t('noEvents')}</p>}
    </section>
  )
}
function Row({ topic, dragging, timezone }: { topic: Topic; dragging: Dragging; timezone: string }) {
  const t = useT()
  const { time, moving, props } = useEvent(topic, { dragging, timezone })
  return (
    <button {...props} className={cx(HANDLE, 'flex min-h-[52px] w-full items-center gap-3 border-b border-line px-4 py-2 text-left last:border-0', moving && 'opacity-40')}>
      <span className="tnum w-11 shrink-0 text-sm text-muted">{time}</span><Dot color={topic.category?.color} />
      <span className="min-w-0 flex-1"><span className="block truncate font-medium">{topic.title}</span><span className="text-sm text-muted">{t('minutes', { n: topic.reviewDurationMinutes })}{topic.category && `, ${topic.category.name}`}</span></span>
      <CalendarState topic={topic} />
    </button>
  )
}

interface Placed { topic: Topic; start: number; end: number; lane: number; lanes: number }
/** Reviews that overlap are placed side by side; those beyond the last lane are counted. */
export function place(list: Topic[], timezone: string, maxLanes: number): { placed: Placed[]; hidden: { start: number; count: number }[] } {
  const placed: Placed[] = []
  const hidden: { start: number; count: number }[] = []
  let group: Placed[] = []
  let groupEnd = -1
  const close = () => {
    const lanes = Math.max(0, ...group.map((g) => g.lane + 1))
    const shown = Math.min(lanes, maxLanes)
    for (const g of group) if (g.lane < shown) placed.push({ ...g, lanes: shown })
    const rest = group.filter((g) => g.lane >= shown)
    if (rest.length > 0) hidden.push({ start: group[0]!.start, count: rest.length })
    group = []
  }
  for (const topic of list) {
    const start = minutesOf(topic.schedule.nextReviewAt, timezone)
    const end = Math.min(24 * 60, start + Math.max(20, topic.reviewDurationMinutes))
    if (start >= groupEnd) { close(); groupEnd = -1 }
    const taken = new Set(group.filter((g) => g.end > start).map((g) => g.lane))
    let lane = 0
    while (taken.has(lane)) lane++
    group.push({ topic, start, end, lane, lanes: 0 })
    groupEnd = Math.max(groupEnd, end)
  }
  close()
  return { placed, hidden }
}

function TimeGrid({ byDay, today, timezone, max, dragging, days, lanes, go }: ViewProps & { days: string[]; lanes: number; go: (next: { view?: View; day?: string }) => void }) {
  const t = useT()
  const now = useNow()
  const scroller = useRef<HTMLDivElement>(null)
  const key = days.join()
  useEffect(() => {
    const starts = key.split(',').flatMap((d) => (byDay.get(d) ?? []).map((x) => minutesOf(x.schedule.nextReviewAt, timezone)))
    scroller.current!.scrollTop = ((Math.min(...starts, 9 * 60) - 60) / 60) * HOUR
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when other days are shown, never while reading
  }, [key])
  const columns = { gridTemplateColumns: `3.25rem repeat(${days.length}, minmax(0, 1fr))` }
  const nowAt = (minutesOf(now.toISOString(), timezone) / 60) * HOUR
  const over = dragging.drag?.over
  return (
    <div ref={scroller} data-scroll="" className="h-[max(20rem,calc(100dvh-23rem))] md:h-[max(24rem,calc(100dvh-16rem))] overflow-y-auto overscroll-contain rounded-lg border border-line bg-panel">
      <div className="sticky top-0 z-20 grid border-b border-line bg-panel" style={columns}>
        <span />
        {days.map((d) => (
          <button key={d} type="button" data-day={d} onClick={() => go({ view: 'day', day: d })} disabled={days.length === 1} className="min-w-0 border-l border-line px-2 py-2 text-left disabled:cursor-default">
            <span className={cx('block truncate text-sm first-letter:uppercase', d === today ? 'font-semibold' : 'text-muted')}>{fmtDay(d, { weekday: 'short', day: 'numeric' })}</span>
            <span className="tnum text-xs text-faint">{t('capacity', { n: byDay.get(d)?.length ?? 0, max })}</span>
          </button>
        ))}
      </div>
      <div className="relative grid" style={{ ...columns, height: 24 * HOUR }}>
        <div aria-hidden className="tnum relative text-xs text-faint">{Array.from({ length: 23 }, (_, i) => <span key={i} className="absolute right-2 -translate-y-1/2" style={{ top: (i + 1) * HOUR }}>{clock((i + 1) * 60)}</span>)}</div>
        {days.map((d) => {
          const { placed, hidden } = place(byDay.get(d) ?? [], timezone, lanes)
          return (
            <div key={d} data-day={d} data-grid="" className="relative min-w-0 border-l border-line" style={{ backgroundImage: 'linear-gradient(var(--c-line) 1px, transparent 1px)', backgroundSize: `100% ${HOUR}px`, backgroundPosition: '0 -1px' }}>
              {placed.map((p) => <Block key={p.topic.id} item={p} dragging={dragging} timezone={timezone} />)}
              {hidden.map((h) => <button key={h.start} type="button" onClick={() => go({ view: 'day', day: d })} className="absolute right-1 z-10 h-5 -translate-y-full rounded bg-raised px-1.5 text-xs" style={{ top: (h.start / 60) * HOUR - 1 }}>{t('moreEvents', { n: h.count })}</button>)}
              {over?.day === d && over.time && dragging.drag && <div aria-hidden className="pointer-events-none absolute inset-x-1 rounded border-2 border-dashed border-now" style={{ top: ((Number(over.time.slice(0, 2)) * 60 + Number(over.time.slice(3))) / 60) * HOUR, height: Math.max(24, (dragging.drag.topic.reviewDurationMinutes / 60) * HOUR) }} />}
              {d === today && <div aria-hidden className="pointer-events-none absolute inset-x-0 z-10 h-0.5 bg-now" style={{ top: nowAt }} />}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function Block({ item, dragging, timezone }: { item: Placed; dragging: Dragging; timezone: string }) {
  const t = useT()
  const { topic, start, end, lane, lanes } = item
  const { time, moving, props } = useEvent(topic, { dragging, timezone })
  const height = Math.max(22, ((end - start) / 60) * HOUR - 2)
  return (
    <button {...props} className={cx(HANDLE, 'absolute overflow-hidden rounded border border-l-4 border-line-strong/60 bg-raised px-1.5 text-left text-xs leading-[20px] hover:border-ink', moving && 'opacity-40')}
      style={{ top: (start / 60) * HOUR, height, left: `calc(${(lane / lanes) * 100}% + 2px)`, width: `calc(${100 / lanes}% - 4px)`, ...(topic.category ? { borderLeftColor: topic.category.color } : {}) }}>
      <span className="block truncate"><span className="font-medium">{topic.title}</span>{height < 40 && lanes < 3 && <span className="tnum text-muted"> {time}</span>}</span>
      {height >= 40 && <span className="tnum block truncate text-muted">{time}, {t('minutes', { n: topic.reviewDurationMinutes })}{topic.category && `, ${topic.category.name}`}</span>}
    </button>
  )
}
