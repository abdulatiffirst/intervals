import { useSyncExternalStore } from 'react'

let waiting: ServiceWorker | null = null
const listeners = new Set<() => void>()

export function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return
  addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then((registration) => {
      const found = () => { if (registration.waiting && navigator.serviceWorker.controller) { waiting = registration.waiting; listeners.forEach((l) => l()) } }
      found()
      registration.addEventListener('updatefound', () => registration.installing?.addEventListener('statechange', found))
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void registration.update().catch(() => undefined) })
    }).catch((e) => console.error('Offline support could not start:', e))
  })
}
export const useUpdateReady = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => waiting !== null)
export function applyUpdate(): void {
  navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true })
  waiting?.postMessage('activate')
}
