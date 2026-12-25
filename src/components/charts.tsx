import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { useT } from '../i18n/index.ts'
import { fmtNumber } from '../lib/format.ts'

export interface Bar { key: string; label: string; short: string; value: number }

/** The element's width in pixels, kept up to date. */
export function useWidth(ref: RefObject<HTMLElement | null>, initial: number): number {
  const [width, setWidth] = useState(initial)
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width))
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [ref])
  return width
}

/** Top of the scale: an even number, because the middle line is labelled too and half a review does not exist. */
function niceMax(max: number): number {
  if (max <= 10) return Math.max(4, Math.ceil(max / 2) * 2)
  const step = 10 ** Math.floor(Math.log10(max))
  return [1, 2, 4, 6, 8, 10].map((k) => k * step).find((v) => v >= max)!
}

/** Columns over time, one series. Hover, touch or arrow keys read a value; a table is always available. */
export function Bars({ title, data, height = 180 }: { title: string; data: Bar[]; height?: number }) {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<number | null>(null)
  const top = niceMax(Math.max(0, ...data.map((d) => d.value)))
  const every = Math.ceil(data.length / Math.max(2, Math.min(data.length, Math.floor(useWidth(ref, 400) / 64))))
  const hover = (e: PointerEvent) => {
    const box = ref.current!.getBoundingClientRect()
    setAt(Math.min(data.length - 1, Math.max(0, Math.floor(((e.clientX - box.left) / box.width) * data.length))))
  }
  const key = (e: KeyboardEvent) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (d) { e.preventDefault(); setAt((x) => Math.min(data.length - 1, Math.max(0, (x ?? (d > 0 ? -1 : data.length)) + d))) }
  }
  const shown = at === null ? null : data[at]
  return (
    <figure>
      <figcaption className="mb-2 flex min-h-[22px] flex-wrap items-baseline justify-between gap-x-3 text-sm text-muted"><span>{title}</span>
        <span aria-live="polite" className="tnum text-ink">{shown && `${shown.label}: ${fmtNumber(shown.value)}`}</span></figcaption>
      <div className="flex gap-2">
        <div aria-hidden className="tnum flex w-5 flex-col justify-between text-right text-xs leading-none text-faint" style={{ height }}><span>{top}</span><span>{top / 2}</span><span>0</span></div>
        <div className="min-w-0 flex-1">
          <div ref={ref} tabIndex={0} role="img" aria-label={`${title}. ${t('reviewsN', { n: data.reduce((n, d) => n + d.value, 0) })}`} className="relative flex touch-pan-y items-end border-b border-line-strong/60"
            style={{ height, backgroundImage: 'linear-gradient(var(--c-line) 1px, transparent 1px)', backgroundSize: '100% 50%' }}
            onPointerMove={hover} onPointerDown={hover} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)} onKeyDown={key}>
            {data.map((d, i) => (
              <div key={d.key} className="flex h-full flex-1 items-end justify-center px-px">
                <div className="w-full max-w-6 rounded-t bg-now" style={{ height: `${(d.value / top) * 100}%`, opacity: at === null || at === i ? 1 : 0.45 }} />
              </div>
            ))}
          </div>
          <div aria-hidden className="tnum relative h-6 text-xs text-faint">{data.map((d, i) => (data.length - 1 - i) % every === 0 && (
            // The last label ends with the chart instead of running past it.
            <span key={d.key} className="absolute top-1.5 whitespace-nowrap" style={i === data.length - 1 && data.length > 7 ? { right: 0 } : { left: `${((i + 0.5) / data.length) * 100}%`, transform: 'translateX(-50%)' }}>{d.short}</span>
          ))}</div>
        </div>
      </div>
    </figure>
  )
}

/** Horizontal bars for the four grades, each named and counted, so colour is never the only cue. */
export function GradeBars({ data }: { data: { label: string; value: number; color: string }[] }) {
  const total = data.reduce((n, d) => n + d.value, 0)
  const max = Math.max(1, ...data.map((d) => d.value))
  return (
    <ul className="space-y-3">
      {data.map((d) => (
        <li key={d.label} className="grid grid-cols-[4.5rem_1fr_5.5rem] items-center gap-3 text-sm" title={`${d.label}: ${d.value}`}>
          <span>{d.label}</span>
          <span className="h-4"><span className="block h-full rounded-r" style={{ width: `${(d.value / max) * 100}%`, background: d.color }} /></span>
          <span className="tnum text-right text-muted"><span className="font-medium text-ink">{fmtNumber(d.value)}</span>{total > 0 && ` (${Math.round((d.value / total) * 100)}%)`}</span>
        </li>
      ))}
    </ul>
  )
}
