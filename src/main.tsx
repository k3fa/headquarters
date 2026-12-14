import { createRoot } from 'react-dom/client'
import './style.css'
import { isMacApp } from './desktop'
import { SyncProvider } from './sync/context'
import { App } from './App'
import { Store } from './store'
import { AssistantProvider } from './assistant'
createRoot(document.getElementById('root')!).render(
  <Store>
    <AssistantProvider>
      <SyncProvider>
        <App />
      </SyncProvider>
    </AssistantProvider>
  </Store>,
)
if (import.meta.env.PROD && !isMacApp() && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}
