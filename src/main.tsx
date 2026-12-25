import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { Toasts } from './components/ui.tsx'
import { startAuth } from './lib/auth.ts'
import { loadOutbox } from './lib/outbox.ts'
import { persister, queryClient } from './lib/queries.ts'
import { registerServiceWorker } from './lib/pwa.ts'
import './styles.css'

void loadOutbox().catch((e) => console.error('Stored changes could not be read:', e))
void startAuth()
registerServiceWorker()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* Stored data is shown at once, but always checked with the server: it may be older than the last change. */}
    <PersistQueryClientProvider client={queryClient} onSuccess={() => queryClient.invalidateQueries()} persistOptions={{
      persister, maxAge: 30 * 86_400_000, buster: '1',
      dehydrateOptions: { shouldDehydrateQuery: (q) => q.state.data !== undefined && !['mcp', 'preview', 'suggestion', 'authorize'].includes(String(q.queryKey[0])) },
    }}>
      <Toasts><App /></Toasts>
    </PersistQueryClientProvider>
  </StrictMode>,
)
