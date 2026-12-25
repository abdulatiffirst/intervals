import { LinkButton, Page } from '../components/ui.tsx'
import { useT } from '../i18n/index.ts'

export function NotFound() {
  const t = useT()
  return <Page title={t('notFound')}><LinkButton to="/">{t('goHome')}</LinkButton></Page>
}
