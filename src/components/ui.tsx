import { Loader2, X } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { Link, type LinkProps } from 'react-router'
import { useT } from '../i18n/index.ts'
import { errorText } from '../lib/api.ts'

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ')

const BASE = 'inline-flex min-h-[42px] items-center justify-center gap-2 rounded-md px-4 text-[15px] font-medium transition-colors disabled:opacity-50 md:min-h-[38px] md:px-3.5 [&_svg]:size-[17px] [&_svg]:shrink-0'
const VARIANTS = {
  primary: 'bg-solid text-on-solid hover:opacity-90',
  secondary: 'border border-line-strong/60 bg-panel text-ink hover:bg-raised',
  quiet: 'text-muted hover:bg-raised hover:text-ink',
  danger: 'border border-danger/60 text-danger hover:bg-danger/10',
}
type Variant = keyof typeof VARIANTS

export function Button({ variant = 'secondary', busy, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; busy?: boolean }) {
  return (
    <button type="button" {...rest} disabled={rest.disabled || busy} className={cx(BASE, VARIANTS[variant], className)}>
      {busy && <Loader2 className="animate-spin" aria-hidden />}{children}
    </button>
  )
}
export const LinkButton = ({ variant = 'secondary', className, ...rest }: LinkProps & { variant?: Variant }) => <Link {...rest} className={cx(BASE, VARIANTS[variant], className as string)} />

export function IconButton({ label, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button type="button" aria-label={label} title={label} {...rest}
    className={cx('inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted hover:bg-raised hover:text-ink disabled:opacity-35 md:size-9 [&_svg]:size-[18px]', className)} />
}

export function Field({ label, help, error, note, children }: { label: string; help?: ReactNode; error?: string | null; note?: string; children: (p: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => ReactNode }) {
  const id = useId()
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium">{label}{note && <span className="ml-1.5 font-normal text-faint">{note}</span>}</label>
      {children({ id, ...(help || error ? { 'aria-describedby': `${id}-d` } : {}), ...(error ? { 'aria-invalid': true } : {}) })}
      {(error || help) && <p id={`${id}-d`} className={cx('mt-1.5 text-sm', error ? 'text-danger' : 'text-muted')}>{error ?? help}</p>}
    </div>
  )
}

export function Switch({ checked, onChange, label, help, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; help?: string; disabled?: boolean }) {
  const id = useId()
  return (
    <div className="flex items-start justify-between gap-4">
      <div><label htmlFor={id} className="text-sm font-medium">{label}</label>{help && <p className="mt-1 text-sm text-muted">{help}</p>}</div>
      <button id={id} type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}
        className={cx('relative mt-0.5 h-7 w-12 shrink-0 rounded-full border transition-colors', checked ? 'border-ok bg-ok' : 'border-line-strong bg-raised')}>
        <span className={cx('absolute top-[3px] size-5 rounded-full transition-[left]', checked ? 'left-[23px] bg-panel' : 'left-[3px] bg-line-strong')} />
      </button>
    </div>
  )
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex max-w-full rounded-md border border-line bg-panel p-0.5">
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}
          className={cx('min-h-[38px] rounded px-2.5 text-sm sm:px-3 md:min-h-[32px]', o.value === value ? 'bg-raised font-medium text-ink' : 'text-muted hover:text-ink')}>{o.label}</button>
      ))}
    </div>
  )
}

export function Dialog({ title, onClose, children, footer }: { title: string; onClose: () => void; children?: ReactNode; footer?: ReactNode }) {
  const t = useT()
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close() }, [])
  return (
    <dialog ref={ref} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose() }} onMouseDown={(e) => { if (e.target === ref.current) onClose() }}
      className="m-auto w-[min(30rem,calc(100vw-2rem))] rounded-lg border border-line bg-panel p-0 text-ink shadow-2xl">
      <div className="p-5">
        <div className="mb-3 flex items-start justify-between gap-3">
          <h2 id={id} className="pt-1 text-lg leading-snug">{title}</h2>
          <IconButton label={t('close')} onClick={onClose} className="-mr-2 -mt-1"><X /></IconButton>
        </div>
        {children}
        {footer && <div className="mt-5 flex flex-wrap justify-end gap-2">{footer}</div>}
      </div>
    </dialog>
  )
}

export function Confirm({ title, text, action, danger, onConfirm, onClose, cancel }: { title: string; text?: string; action: string; danger?: boolean; onConfirm: () => Promise<unknown> | void; onClose: () => void; cancel?: string }) {
  const t = useT()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    try { await onConfirm(); onClose() } catch (e) { toast(errorText(e), 'error'); setBusy(false) }
  }
  return (
    <Dialog title={title} onClose={onClose} footer={<><Button onClick={onClose}>{cancel ?? t('cancel')}</Button><Button variant={danger ? 'danger' : 'primary'} busy={busy} onClick={() => void run()}>{action}</Button></>}>
      {text && <p className="text-muted">{text}</p>}
    </Dialog>
  )
}

type Tone = 'info' | 'error'
const ToastContext = createContext<(text: string, tone?: Tone) => void>(() => {})
export const useToast = () => useContext(ToastContext)
export function Toasts({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<{ id: number; text: string; tone: Tone }[]>([])
  const n = useRef(0)
  const show = useCallback((text: string, tone: Tone = 'info') => {
    const id = ++n.current
    setItems((x) => [...x.slice(-2), { id, text, tone }])
    setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), tone === 'error' ? 8000 : 4000)
  }, [])
  const list = useMemo(() => items, [items])
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-50 flex flex-col items-center gap-2 px-4 md:bottom-6">
        {list.map((i) => <div key={i.id} className={cx('pointer-events-auto max-w-md rounded-md border bg-raised px-4 py-2.5 text-sm shadow-lg', i.tone === 'error' ? 'border-danger/70' : 'border-line-strong/60')}>{i.text}</div>)}
      </div>
    </ToastContext.Provider>
  )
}

export function Page({ title, actions, children, back }: { title: string; actions?: ReactNode; children: ReactNode; back?: ReactNode }) {
  useEffect(() => { document.title = `${title} · Intervals` }, [title])
  return (
    <div className="mx-auto w-full max-w-5xl pb-10 pt-5 md:pt-8">
      {back}
      <header className="mb-5 flex flex-wrap items-center justify-between gap-3 md:mb-7">
        <h1 className="min-w-0 text-2xl leading-tight [overflow-wrap:anywhere]">{title}</h1>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </header>
      {children}
    </div>
  )
}
export const Panel = ({ title, actions, children, className }: { title?: string; actions?: ReactNode; children: ReactNode; className?: string }) => (
  <section className={cx('rounded-lg border border-line bg-panel', className)}>
    {title && <div className="flex min-h-[46px] items-center justify-between gap-3 border-b border-line px-4 py-1.5"><h2 className="text-[15px]">{title}</h2>{actions}</div>}
    {children}
  </section>
)
export const Empty = ({ children, action }: { children: ReactNode; action?: ReactNode }) => (
  <div className="flex flex-col items-start gap-3 px-4 py-6 text-muted">{typeof children === 'string' ? <p>{children}</p> : children}{action}</div>
)

/** Loading and error states for a query; renders children once there is data, even if a refresh failed. */
export function Loaded<T>({ query, children }: { query: { data: T | undefined; error: unknown; refetch: () => unknown }; children: (data: T) => ReactNode }) {
  const t = useT()
  if (query.data !== undefined) return <>{children(query.data)}</>
  if (query.error) return <Empty action={<Button onClick={() => void query.refetch()}>{t('retry')}</Button>}><p role="alert">{t('loadFailed')} {errorText(query.error)}</p></Empty>
  return <div role="status" className="flex items-center gap-2 px-4 py-8 text-muted"><Loader2 className="size-4 animate-spin" aria-hidden />{t('loading')}</div>
}
