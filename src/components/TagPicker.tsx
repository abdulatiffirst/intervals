import { X } from 'lucide-react'
import { useId, useState, type KeyboardEvent } from 'react'
import { useT } from '../i18n/index.ts'
import { useTags } from '../lib/queries.ts'
import { cx } from './ui.tsx'

/** Pick existing tags or type new ones. */
export function TagPicker({ value, onChange, inputProps }: { value: string[]; onChange: (tags: string[]) => void; inputProps: { id: string; 'aria-describedby'?: string } }) {
  const t = useT()
  const known = useTags().data ?? []
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState(0)
  const listId = useId()
  const has = (name: string) => value.some((v) => v.toLowerCase() === name.toLowerCase())
  const query = text.trim()
  const options = known.map((g) => g.name).filter((n) => !has(n) && n.toLowerCase().includes(query.toLowerCase())).slice(0, 8)
  const isNew = query !== '' && !has(query) && !known.some((g) => g.name.toLowerCase() === query.toLowerCase())
  const items = [...options.map((name) => ({ name, create: false })), ...(isNew ? [{ name: query, create: true }] : [])]
  const add = (name: string) => { if (name && !has(name)) onChange([...value, name.slice(0, 60)]); setText(''); setAt(0) }
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setOpen(true); setAt((i) => (items.length ? (i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length : 0)) }
    else if ((e.key === 'Enter' || e.key === ',') && !e.nativeEvent.isComposing) { if (e.key === ',' || query || open) e.preventDefault(); if (query) add(items[at]?.name ?? '') }
    else if (e.key === 'Escape') setOpen(false)
    else if (e.key === 'Backspace' && !text) onChange(value.slice(0, -1))
  }
  const visible = open && items.length > 0
  return (
    <div className="relative">
      <div className="field flex flex-wrap items-center gap-1.5 !py-1.5 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-now">
        {value.map((name) => (
          <span key={name} className="inline-flex items-center rounded bg-raised pl-2.5 text-sm">{name}
            <button type="button" aria-label={t('removeTag', { name })} onClick={() => onChange(value.filter((v) => v !== name))} className="grid size-8 place-items-center text-muted hover:text-ink"><X className="size-3.5" aria-hidden /></button></span>
        ))}
        <input {...inputProps} role="combobox" aria-expanded={visible} aria-controls={listId} aria-activedescendant={visible ? `${listId}-${at}` : undefined} aria-autocomplete="list" autoComplete="off" maxLength={60}
          className="min-h-8 min-w-32 flex-1 bg-transparent outline-none placeholder:text-faint" placeholder={value.length ? '' : t('tagsPlaceholder')} value={text}
          onChange={(e) => { setText(e.target.value); setOpen(true); setAt(0) }} onFocus={() => setOpen(true)} onBlur={() => { setOpen(false); if (query) add(items.find((i) => i.name.toLowerCase() === query.toLowerCase())?.name ?? query) }} onKeyDown={keys} />
      </div>
      {visible && (
        <ul id={listId} role="listbox" className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-md border border-line-strong/60 bg-panel py-1 shadow-xl">
          {items.map((o, i) => <li key={o.name} id={`${listId}-${i}`} role="option" aria-selected={i === at} onPointerDown={(e) => { e.preventDefault(); add(o.name) }} onPointerEnter={() => setAt(i)}
            className={cx('cursor-pointer px-3 py-2.5 md:py-2', i === at && 'bg-raised')}>{o.create ? t('createTag', { name: o.name }) : o.name}</li>)}
        </ul>
      )}
    </div>
  )
}
