/** The consent screen an assistant opens. Nothing is shared until "Allow" is pressed. */
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { Mark } from '../components/Layout.tsx'
import { Button, LinkButton, Loaded } from '../components/ui.tsx'
import { useT } from '../i18n/index.ts'
import { api, errorText } from '../lib/api.ts'

const PARAMS = ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource']
const KNOWN = ['chatgpt.com', 'claude.ai', 'claude.com', 'gemini.google.com', 'localhost', '127.0.0.1', '[::1]']

export default function Authorize() {
  const t = useT()
  const [search] = useSearchParams()
  const params = Object.fromEntries(PARAMS.flatMap((k) => (search.has(k) ? [[k, search.get(k)!]] : [])))
  const complete = Boolean(params.client_id && params.redirect_uri)
  const request = useQuery({
    queryKey: ['authorize', search.toString()], enabled: complete, retry: false, gcTime: 0, staleTime: Infinity,
    queryFn: () => api<{ clientName: string; redirectHost: string; error: string | null }>('POST', '/mcp/authorize/inspect', params),
  })
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const decide = async (approve: boolean) => {
    setBusy(approve ? 'allow' : 'deny'); setError(null)
    try { location.assign((await api<{ redirect: string }>('POST', '/mcp/authorize/decide', { params, approve })).redirect) } catch (e) { setError(errorText(e)); setBusy(null) }
  }
  return (
    <main className="safe-x safe-top safe-bottom grid min-h-dvh place-items-center py-10">
      <div className="w-full max-w-md">
        <Mark className="mb-6 size-8" /><h1 className="mb-4 text-2xl">{t('aTitle')}</h1>
        {!complete ? <Invalid text={t('aInvalid')} /> : request.error ? <Invalid text={errorText(request.error)} /> : (
          <Loaded query={request}>{(r) => r.error ? <div className="space-y-5"><p role="alert">{t('aInvalid')}</p><Button busy={busy !== null} onClick={() => void decide(false)}>{t('aBack')}</Button></div> : (
            <div className="space-y-4">
              <p className="[overflow-wrap:anywhere]">{t('aText', { name: r.clientName })}</p>
              <p className="text-muted [overflow-wrap:anywhere]">{t('aHost', { host: r.redirectHost })}</p>
              {!KNOWN.includes(r.redirectHost.replace(/:\d+$/, '')) && <p role="alert" className="rounded-md border border-warn/60 px-4 py-3 text-warn">{t('aUnknown')}</p>}
              {error && <p role="alert" className="text-danger">{error}</p>}
              <div className="flex flex-wrap gap-2 pt-2"><Button variant="primary" busy={busy === 'allow'} disabled={busy !== null} onClick={() => void decide(true)}>{t('aAllow')}</Button><Button busy={busy === 'deny'} disabled={busy !== null} onClick={() => void decide(false)}>{t('aDeny')}</Button></div>
            </div>)}</Loaded>)}
      </div>
    </main>
  )
}
function Invalid({ text }: { text: string }) {
  const t = useT()
  return <div className="space-y-5"><p role="alert">{text}</p><LinkButton to="/">{t('goHome')}</LinkButton></div>
}
