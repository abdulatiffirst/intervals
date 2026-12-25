import { Loader2 } from 'lucide-react'
import { lazy, Suspense, useEffect } from 'react'
import { createBrowserRouter, RouterProvider, useRouteError } from 'react-router'
import { Layout } from './components/Layout.tsx'
import { Button } from './components/ui.tsx'
import { useT } from './i18n/index.ts'
import { startAuth, useAuth } from './lib/auth.ts'
import { NewPassword, SetupProblems, SignIn } from './pages/Auth.tsx'
import { Dashboard } from './pages/Dashboard.tsx'
import { NotFound } from './pages/NotFound.tsx'
import { ReviewQueue, ReviewSession } from './pages/Review.tsx'
import { TopicDetails } from './pages/TopicDetails.tsx'
import { TopicForm } from './pages/TopicForm.tsx'
import { Topics } from './pages/Topics.tsx'

const Calendar = lazy(() => import('./pages/Calendar.tsx'))
const Statistics = lazy(() => import('./pages/Statistics.tsx'))
const Labels = lazy(() => import('./pages/Labels.tsx'))
const Integrations = lazy(() => import('./pages/Integrations.tsx'))
const Settings = lazy(() => import('./pages/Settings.tsx'))
const Authorize = lazy(() => import('./pages/Authorize.tsx'))

function Failed() {
  const t = useT()
  console.error(useRouteError())
  return <div className="p-8" role="alert"><p className="mb-4">{t('e_internal')}</p><Button onClick={() => location.assign('/')}>{t('reload')}</Button></div>
}

const router = createBrowserRouter([
  { path: '/authorize', element: <Suspense fallback={<Splash />}><Authorize /></Suspense>, errorElement: <Failed /> },
  {
    element: <Layout />, errorElement: <Failed />,
    children: [
      { path: '/', element: <Dashboard /> },
      { path: '/review', element: <ReviewQueue /> },
      { path: '/review/:id', element: <ReviewSession /> },
      { path: '/calendar', element: <Calendar /> },
      { path: '/topics', element: <Topics /> },
      { path: '/topics/new', element: <TopicForm key="new" /> },
      { path: '/topics/:id', element: <TopicDetails /> },
      { path: '/topics/:id/edit', element: <TopicForm key="edit" /> },
      { path: '/labels', element: <Labels /> },
      { path: '/statistics', element: <Statistics /> },
      { path: '/integrations', element: <Integrations /> },
      { path: '/settings', element: <Settings /> },
      { path: '*', element: <NotFound /> },
    ],
  },
])

export function Splash() {
  const t = useT()
  return <div role="status" className="grid min-h-dvh place-items-center text-muted"><span className="flex items-center gap-2"><Loader2 className="size-4 animate-spin" aria-hidden />{t('loading')}</span></div>
}

export function App() {
  const t = useT()
  const auth = useAuth()
  useEffect(() => {
    if (auth.phase !== 'unreachable') return
    const again = () => void startAuth()
    const id = setInterval(again, 3_000)
    addEventListener('online', again)
    return () => { clearInterval(id); removeEventListener('online', again) }
  }, [auth.phase])
  switch (auth.phase) {
    case 'loading': return <Splash />
    case 'unreachable': return <div className="grid min-h-dvh place-items-center p-6"><div role="alert"><p className="mb-4">{t('e_network')}</p><Button onClick={() => void startAuth()}>{t('retry')}</Button></div></div>
    case 'unconfigured': return <SetupProblems problems={auth.problems} />
    case 'signedOut': return <SignIn mode={auth.mode} notice={auth.notice} />
    case 'recovery': return <NewPassword />
    case 'signedIn': return <RouterProvider router={router} />
  }
}
