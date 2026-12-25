import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import type { Category, Tag } from '../../shared/types.ts'
import { Dot } from '../components/topic.tsx'
import { Button, Confirm, cx, Dialog, Empty, Field, IconButton, Loaded, Page, Panel, useToast } from '../components/ui.tsx'
import { useT } from '../i18n/index.ts'
import { api, errorText } from '../lib/api.ts'
import { useCategories, useRefresh, useTags } from '../lib/queries.ts'

const PRESETS = ['#3498DB', '#1ABC9C', '#7CB342', '#F1C40F', '#E67E22', '#E74C3C', '#EC6EAD', '#9B59B6', '#95A5A6']
type Editing = { kind: 'category'; item: Category | null } | { kind: 'tag'; item: Tag | null }

export default function Labels() {
  const t = useT()
  const refresh = useRefresh()
  const categories = useCategories()
  const tags = useTags()
  const [editing, setEditing] = useState<Editing | null>(null)
  const [deleting, setDeleting] = useState<{ kind: 'category' | 'tag'; id: string; name: string; topics: string } | null>(null)
  const row = (kind: 'category' | 'tag', x: Category | Tag) => (
    <li key={x.id} className="flex min-h-[52px] items-center gap-3 border-b border-line px-4 py-1.5 last:border-0">
      {'color' in x ? <Dot color={x.color} /> : <span aria-hidden className="text-faint">#</span>}
      <Link to={`/topics?${kind}=${x.id}&status=all`} className="min-w-0 flex-1 truncate font-medium hover:underline">{x.name}</Link>
      <span className="tnum text-sm text-muted">{t('topicsN', { n: x.topicCount })}</span>
      <span className="-mr-2 flex"><IconButton label={`${t('edit')}: ${x.name}`} onClick={() => setEditing({ kind, item: x } as Editing)}><Pencil /></IconButton>
        <IconButton label={`${t('delete')}: ${x.name}`} onClick={() => setDeleting({ kind, id: x.id, name: x.name, topics: t('topicsN', { n: x.topicCount }) })}><Trash2 /></IconButton></span>
    </li>
  )
  return (
    <Page title={t('labels')}>
      <div className="grid grid-cols-1 items-start gap-5 md:grid-cols-2">
        <Panel title={t('categories')} actions={<Button variant="quiet" className="-mr-2" onClick={() => setEditing({ kind: 'category', item: null })}><Plus aria-hidden />{t('newCategory')}</Button>}>
          <Loaded query={categories}>{(list) => list.length ? <ul>{list.map((x) => row('category', x))}</ul> : <Empty>{t('noCategories')}</Empty>}</Loaded>
        </Panel>
        <Panel title={t('tags')} actions={<Button variant="quiet" className="-mr-2" onClick={() => setEditing({ kind: 'tag', item: null })}><Plus aria-hidden />{t('newTag')}</Button>}>
          <Loaded query={tags}>{(list) => list.length ? <ul>{list.map((x) => row('tag', x))}</ul> : <Empty>{t('noTags')}</Empty>}</Loaded>
        </Panel>
      </div>
      {editing && <Editor key={`${editing.kind}${editing.item?.id}`} editing={editing} onClose={() => setEditing(null)} />}
      {deleting && <Confirm danger title={`${t('delete')}: ${deleting.name}`} text={t(deleting.kind === 'category' ? 'deleteCategoryAsk' : 'deleteTagAsk', deleting)} action={t('delete')} onClose={() => setDeleting(null)}
        onConfirm={async () => { await api('DELETE', `/${deleting.kind === 'category' ? 'categories' : 'tags'}/${deleting.id}`); refresh() }} />}
    </Page>
  )
}

function Editor({ editing, onClose }: { editing: Editing; onClose: () => void }) {
  const t = useT()
  const toast = useToast()
  const refresh = useRefresh()
  const { kind, item } = editing
  const [name, setName] = useState(item?.name ?? '')
  const [color, setColor] = useState(item && 'color' in item ? item.color : PRESETS[0]!)
  const [error, setError] = useState<{ name?: string; color?: string }>({})
  const [busy, setBusy] = useState(false)
  const valid = /^#[0-9a-f]{6}$/i.test(color)
  const save = async (e: FormEvent) => {
    e.preventDefault()
    const found = { ...(name.trim() ? {} : { name: t('nameRequired') }), ...(kind === 'tag' || valid ? {} : { color: t('colorInvalid') }) }
    setError(found)
    if (Object.keys(found).length > 0) return
    setBusy(true)
    const path = kind === 'category' ? '/categories' : '/tags'
    const body = kind === 'category' ? { name: name.trim(), color: color.toUpperCase() } : { name: name.trim() }
    try { await (item ? api('PUT', `${path}/${item.id}`, body) : api('POST', path, body)); refresh(); onClose() } catch (err) {
      setBusy(false)
      if ((err as { code?: string }).code === 'name_taken') setError({ name: errorText(err) }); else toast(errorText(err), 'error')
    }
  }
  return (
    <Dialog title={t(kind === 'category' ? (item ? 'editCategory' : 'newCategory') : item ? 'renameTag' : 'newTag')} onClose={onClose}>
      <form noValidate onSubmit={(e) => void save(e)} className="space-y-4">
        <Field label={t('name')} error={error.name}>{(p) => <input {...p} autoFocus className="field" maxLength={kind === 'category' ? 80 : 60} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        {kind === 'category' && <>
          <Field label={t('color')} error={error.color}>{(p) => (
            <div className="flex gap-2"><input type="color" aria-label={t('color')} className="h-[42px] w-14 shrink-0 cursor-pointer rounded-md border border-line-strong/60 bg-bg p-1" value={valid ? color : '#000000'} onChange={(e) => setColor(e.target.value.toUpperCase())} />
              <input {...p} className="field tnum" maxLength={7} spellCheck={false} value={color} onChange={(e) => setColor(e.target.value.trim())} /></div>)}</Field>
          <div className="flex flex-wrap gap-1.5">{PRESETS.map((c) => <button key={c} type="button" aria-label={c} aria-pressed={c === color.toUpperCase()} onClick={() => setColor(c)} className={cx('size-9 rounded-md border-2', c === color.toUpperCase() ? 'border-ink' : 'border-transparent')} style={{ background: c, backgroundClip: 'content-box', padding: 3 }} />)}</div>
        </>}
        <div className="flex justify-end gap-2 pt-1"><Button onClick={onClose}>{t('cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('save')}</Button></div>
      </form>
    </Dialog>
  )
}
