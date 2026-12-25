import { ArrowDown, ArrowUp, GripVertical, Plus, X } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { useT } from '../i18n/index.ts'
import { Button, cx, IconButton } from './ui.tsx'

export interface NoteDraft { id: string; content: string }
export const emptyNote = (): NoteDraft => ({ id: crypto.randomUUID(), content: '' })

/** An ordered bullet list: every point is its own field and can be added, removed and moved. */
export function NotesEditor({ notes, onChange }: { notes: NoteDraft[]; onChange: (notes: NoteDraft[]) => void }) {
  const t = useT()
  const list = useRef<HTMLUListElement>(null)
  const [focus, setFocus] = useState<{ id: string } | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  useEffect(() => {
    if (!focus) return
    const el = list.current?.querySelector<HTMLTextAreaElement>(`[data-note="${focus.id}"] textarea`)
    el?.focus(); el?.setSelectionRange(el.value.length, el.value.length)
  }, [focus])

  const insert = (index: number) => { const n = emptyNote(); onChange([...notes.slice(0, index), n, ...notes.slice(index)]); setFocus({ id: n.id }) }
  const remove = (index: number) => { onChange(notes.filter((_, i) => i !== index)); const near = notes[index - 1] ?? notes[index + 1]; if (near) setFocus({ id: near.id }) }
  const move = (from: number, to: number) => { if (to < 0 || to >= notes.length || from === to) return; const next = [...notes]; next.splice(to, 0, ...next.splice(from, 1)); onChange(next) }
  const keys = (e: KeyboardEvent<HTMLTextAreaElement>, i: number) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); insert(i + 1) }
    if (e.key === 'Backspace' && notes[i]!.content === '' && notes.length > 1) { e.preventDefault(); remove(i) }
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); move(i, i + (e.key === 'ArrowUp' ? -1 : 1)) }
  }
  const drag = (e: PointerEvent, id: string) => {
    if (!dragging) return
    const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-note]')?.dataset.note
    if (over && over !== id) move(notes.findIndex((n) => n.id === id), notes.findIndex((n) => n.id === over))
  }
  return (
    <div>
      <ul ref={list} className="space-y-2">
        {notes.map((note, i) => (
          <li key={note.id} data-note={note.id} className={cx('flex items-start gap-1 rounded-md', dragging === note.id && 'bg-raised')}>
            <span role="img" aria-label={t('dragNote', { n: i + 1 })} onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setDragging(note.id) }} onPointerMove={(e) => drag(e, note.id)}
              onPointerUp={() => setDragging(null)} onPointerCancel={() => setDragging(null)} className="flex h-[42px] w-7 shrink-0 cursor-grab touch-none items-center justify-center text-faint"><GripVertical className="size-4" aria-hidden /></span>
            <Grow value={note.content} label={`${t('notePlaceholder')} ${i + 1}`} onChange={(content) => onChange(notes.map((n) => (n.id === note.id ? { ...n, content } : n)))} onKeyDown={(e) => keys(e, i)} />
            <div className="flex shrink-0">
              <IconButton label={t('moveUp', { n: i + 1 })} disabled={i === 0} onClick={() => move(i, i - 1)} className="md:!w-8 max-md:not-focus:sr-only"><ArrowUp /></IconButton>
              <IconButton label={t('moveDown', { n: i + 1 })} disabled={i === notes.length - 1} onClick={() => move(i, i + 1)} className="md:!w-8 max-md:not-focus:sr-only"><ArrowDown /></IconButton>
              <IconButton label={t('removeNote', { n: i + 1 })} onClick={() => remove(i)} className="md:!w-8 max-md:-mr-2"><X /></IconButton>
            </div>
          </li>
        ))}
      </ul>
      <Button variant="quiet" className="mt-2" onClick={() => insert(notes.length)}><Plus aria-hidden />{t('addNote')}</Button>
    </div>
  )
}

function Grow({ value, label, onChange, onKeyDown }: { value: string; label: string; onChange: (v: string) => void; onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { const el = ref.current!; el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px` }, [value])
  return <textarea ref={ref} rows={1} maxLength={5000} aria-label={label} placeholder={label} className="field min-w-0 flex-1 resize-none overflow-hidden" value={value} onChange={(e) => onChange(e.target.value.replace(/\r?\n/g, ' '))} onKeyDown={onKeyDown} />
}
