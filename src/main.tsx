import { createRoot } from 'react-dom/client'
import './style.css'
import { App } from './App'
import { Store } from './store'
import { AssistantProvider } from './assistant'
createRoot(document.getElementById('root')!).render(
  <Store>
    <AssistantProvider>
      <App />
    </AssistantProvider>
  </Store>,
)
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}
