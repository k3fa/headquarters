import { useCallback, useRef, useSyncExternalStore } from 'react'
import { Download, FileArchive, MonitorDown } from 'lucide-react'
import { Dialog } from './ui'

type Choice = { outcome: 'accepted' | 'dismissed' }
type InstallEvent = Event & { prompt: () => Promise<void | Choice>; userChoice?: Promise<Choice> }
type Phase = 'manual' | 'available' | 'prompting' | 'failed' | 'accepted' | 'installed'

// The Settings section and download dialog share one browser-issued, single-use
// offer. Keep listening even while neither surface is mounted.
const display = matchMedia('(display-mode: standalone)')
const seen = new WeakSet<Event>()
let offer: InstallEvent | undefined
let active: InstallEvent | undefined
let phase: Phase = 'manual'
function snapshot() {
  return display.matches || (navigator as Navigator & { standalone?: boolean }).standalone
    ? 'standalone'
    : phase
}
function publish(next: Phase) {
  phase = next
  window.dispatchEvent(new Event('hq:install'))
}
function retire(next: 'installed' | 'manual') {
  active = offer = undefined
  publish(next)
}
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault()
  if (seen.has(event)) return
  seen.add(event)
  if (snapshot() === 'standalone' || phase === 'installed') return
  offer = event as InstallEvent
  if (!active) publish('available')
})
window.addEventListener('appinstalled', () => retire('installed'))
display.addEventListener('change', () => retire(phase === 'installed' ? 'installed' : 'manual'))

async function install() {
  if (active || !offer || snapshot() !== 'available') return
  const current = offer
  active = current
  offer = undefined
  publish('prompting')
  let result: Phase
  try {
    // Some browsers expose the choice via prompt(), others via userChoice.
    const [response, choice] = await Promise.all([current.prompt(), current.userChoice])
    result = (choice ?? response)?.outcome === 'accepted' ? 'accepted' : 'manual'
  } catch {
    result = 'failed'
  }
  // appinstalled or a display-mode change can win the race with userChoice.
  if (active !== current) return
  active = undefined
  if (result === 'accepted') offer = undefined
  publish(offer ? 'available' : result)
}

function platformHelp() {
  const ua = navigator.userAgent
  if (/iP(hone|ad|od)/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))
    return 'In Safari, tap Share, then Add to Home Screen.'
  if (/Android/.test(ua)) return 'Open your browser menu and look for Install app or Add to Home screen.'
  if (/Chrome|Chromium|Edg/.test(ua)) return 'Look for the install option in the address bar or browser menu.'
  if (/Macintosh|Mac OS X/.test(ua) && /Safari/.test(ua))
    return 'In Safari, choose File → Add to Dock if available.'
  return 'To install Headquarters, open this page in Chrome or Edge and look for the install option.'
}

export function Install({ onClose }: { onClose?: () => void }) {
  const action = useRef<HTMLButtonElement>(null)
  const body = useRef<HTMLParagraphElement>(null)
  const subscribe = useCallback((notify: () => void) => {
    const refresh = () => {
      if (action.current && action.current === document.activeElement && snapshot() !== 'available')
        body.current?.focus({ preventScroll: true })
      notify()
    }
    window.addEventListener('hq:install', refresh)
    return () => window.removeEventListener('hq:install', refresh)
  }, [])
  const status = useSyncExternalStore(subscribe, snapshot)
  const desktop = location.hostname === '127.0.0.1' && location.port === '4317'
  const installed = status === 'installed' || status === 'standalone'
  const help = platformHelp()
  const message = {
    available: 'Open Headquarters in its own window on this device.',
    manual: help,
    prompting: 'Finish installing Headquarters in your browser.',
    failed: 'The install prompt couldn’t open. ' + help,
    accepted: 'Your browser is installing Headquarters.',
    installed: 'Headquarters is installed on this device.',
    standalone: 'You’re using the installed web app.',
  }[status]
  const options = (
    <div className="install-choices">
      <div>
        <MonitorDown />
        <div>
          <h3>
            {installed
              ? 'App installed'
              : status === 'accepted'
                ? 'Installation accepted'
                : 'Install on this device'}
          </h3>
          <p ref={body} tabIndex={-1} aria-live="polite">
            {message}
          </p>
          {(status === 'available' || status === 'prompting') && (
            <button
              ref={action}
              className="btn"
              type="button"
              onClick={install}
              disabled={status === 'prompting'}
            >
              Install
            </button>
          )}
        </div>
      </div>
      <div>
        <FileArchive />
        <div>
          <h3>Desktop package</h3>
          {desktop ? (
            <p>You’re using the local companion. Keep the launcher running for ChatGPT sign-in.</p>
          ) : (
            <>
              <p>
                For ChatGPT plan access, run the local companion on macOS, Windows or Linux. Requires Node.js
                22.18 or newer. Use a backup to move data between installations.
              </p>
              <a className="btn primary" href="/Headquarters.zip" download>
                <Download size={16} />
                Download ZIP
              </a>
            </>
          )}
        </div>
      </div>
    </div>
  )
  return onClose ? (
    <Dialog title="Get Headquarters" onClose={onClose}>
      {options}
    </Dialog>
  ) : (
    <section className="panel">
      <h2>Get Headquarters</h2>
      {options}
    </section>
  )
}
