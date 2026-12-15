import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react'
import { ExternalLink, FileArchive } from 'lucide-react'
import { z } from 'zod'
import { macBridge, nativeRequest } from './desktop'
import { useHQ } from './store'
import { useAssistant } from './assistant'
import { Dialog } from './ui'

const version = z.string().regex(/^\d{1,8}\.\d{1,8}\.\d{1,8}$/)
const metadata = z.object({
  version,
  build: z.string().regex(/^\d{1,10}$/),
  arch: z.enum(['arm64', 'x86_64']),
  releases: z.boolean(),
  autoUpdate: z.boolean().optional(),
})
type Info = z.infer<typeof metadata>
// Menu intent is ephemeral. Loading a saved Settings URL never starts a request.
export const UpdateIntent = createContext<((pending: boolean) => void) | null>(null)
type Phase = 'check' | 'cancel' | 'idle' | 'link' | 'verify' | 'confirm' | 'install'
const verificationFailure =
  'This update couldn’t be verified. Download the ZIP again from the latest release.'
const linkFailure = 'Couldn’t open GitHub. Try again or choose a ZIP you already downloaded.'
const saveFirst = 'Finish saving your workspace before updating.'

const retryLink = 'Couldn’t open GitHub. Try View releases again.'

function recoveryMessage(code: unknown, installed: Info) {
  const silicon = installed.arch === 'arm64'
  const file = silicon ? 'Headquarters-Mac-Apple-Silicon.zip' : 'Headquarters-Mac-Intel.zip'
  const source = installed.releases
    ? 'Click View releases and download ' + file + '.'
    : 'Ask whoever provided this build for a signed ' + (silicon ? 'Apple silicon' : 'Intel') + ' ZIP.'
  const replace =
    source +
    ' Quit Headquarters and unzip the download. In Finder, replace Headquarters.app in Applications with the new copy, then open it from Applications.'
  switch (code) {
    case 'mounted':
      return 'Headquarters is running from a mounted disk. Quit the app. In Finder, copy Headquarters.app to Applications on this Mac, then open it there and try again.'
    case 'temporaryApp':
      return 'macOS opened Headquarters from a temporary location. Quit the app. In Finder, move the original Headquarters.app to Applications, then open it there and try again.'
    case 'outside':
      return 'Headquarters is running outside Applications. Quit the app. In Finder, move Headquarters.app to Applications, then open it there and try again.'
    case 'name':
      return 'This copy has a different name. Quit the app. In Finder, rename the app Headquarters, keeping the .app extension, then open it there and try again.'
    case 'temporary':
      return (
        'Headquarters couldn’t save the update in a private folder. ' +
        source +
        ' Then click Choose update ZIP… and select the downloaded file.'
      )
    case 'installed':
      return 'Headquarters couldn’t verify the installed app. ' + replace
    case 'replace':
    case 'readonly':
      return (
        'Headquarters couldn’t replace the app in this folder. ' +
        replace +
        (code === 'readonly'
          ? ' If Finder can’t replace it, put the new copy in the Applications folder in your home folder and open it there.'
          : '')
      )
    case 'location':
      return 'Headquarters couldn’t update this copy. ' + replace
    default:
      return ''
  }
}

export function AppUpdates({ editing }: { editing: boolean }) {
  const { target, ensureCurrent, workspaceSaved, briefDraft, prompt } = useHQ()
  const { draft, pending, reviewing } = useAssistant()
  const [info, setInfo] = useState<Info>()
  const [phase, change] = useState<Phase>('idle')
  const [error, fail] = useState('')
  const [recovery, recover] = useState('')
  const [status, announce] = useState('')
  const menu = useContext(UpdateIntent)
  const checking = useRef(false)
  const autoButton = useRef<HTMLButtonElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const linkButton = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef<HTMLButtonElement | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const token = useRef(0)
  const active = useRef(false)
  const guard = editing
    ? 'Save or discard your changes before updating.'
    : !workspaceSaved
      ? saveFirst
      : pending || reviewing
        ? 'Wait for the reply to finish or choose Stop response in AI chat before updating.'
        : draft || prompt
          ? 'Copy any text you want to keep, then clear your draft in AI chat before updating.'
          : briefDraft
            ? 'Copy any text you want to keep, then clear your draft in Daily brief before updating.'
            : ''
  const blocked = useRef(guard)
  useLayoutEffect(() => {
    blocked.current = guard
  }, [guard])

  useLayoutEffect(() => {
    if (!macBridge()) return
    let alive = true
    // Local bundle metadata only. Checking Settings never requests an account,
    // reaches the network or sends the selected file to the renderer.
    nativeRequest({ action: 'updateInfo' })
      .then((value) => {
        const parsed = metadata.safeParse(value)
        if (alive && parsed.success) setInfo(parsed.data)
      })
      .catch(() => {})
    return () => {
      alive = false
      token.current++
      if (checking.current) void nativeRequest({ action: 'cancelUpdate' }).catch(() => {})
    }
  }, [])
  useLayoutEffect(() => {
    if (!info || target !== 'updates') return
    // The native menu can open Settings while WebKit is throttling frames.
    // The heading is mounted as soon as the local metadata arrives.
    heading.current?.focus({ preventScroll: true })
    heading.current?.closest('section')?.scrollIntoView({ block: 'center' })
  }, [target, info])
  useLayoutEffect(() => {
    if (!recovery && !error && !status) return
    const section = heading.current?.closest('section')
    const notice = section?.querySelector<HTMLElement>('[role="alert"],[role="status"]')
    if (!notice || !section) return
    const rect = notice.getBoundingClientRect()
    if (rect.bottom > innerHeight - 80 || rect.top < 0) {
      const target = section.getBoundingClientRect().height < innerHeight - 100 ? section : notice
      target.scrollIntoView({ block: 'center' })
    }
  }, [error, recovery, status])
  useLayoutEffect(() => {
    if (phase !== 'idle' || !restoreFocus.current) return
    const previous = restoreFocus.current
    restoreFocus.current = null
    if (!active.current && previous.isConnected && !previous.disabled) previous.focus({ preventScroll: true })
  })
  useLayoutEffect(() => {
    if (!menu || !info) return
    menu(false)
    if (!document.querySelector('dialog[open]')) autoButton.current?.click()
  }, [menu, info])
  if (!info) return null
  const silicon = info.arch === 'arm64'
  const chip = silicon ? 'Apple silicon' : 'Intel'
  const filename = silicon ? 'Headquarters-Mac-Apple-Silicon.zip' : 'Headquarters-Mac-Intel.zip'
  const busy = phase !== 'idle'

  async function cancelCheck() {
    if (!checking.current) return
    checking.current = false
    const attempt = ++token.current
    change('cancel')
    try {
      await nativeRequest({ action: 'cancelUpdate' })
    } catch {
      /* An already-settled download still cannot authorize an install. */
    } finally {
      if (attempt === token.current) {
        active.current = false
        restoreFocus.current = autoButton.current
        change('idle')
        announce('Update check canceled.')
      }
    }
  }
  async function update(mode: 'manual' | 'check' | 'link', installed: Info) {
    const link = mode === 'link'
    const auto = mode === 'check'
    if (active.current || (!link && blocked.current)) return
    if (!link && !ensureCurrent()) {
      fail(saveFirst)
      return
    }
    const attempt = ++token.current
    active.current = true
    if (!link) recover('')
    fail('')
    announce('')
    checking.current = auto
    change(link ? 'link' : auto ? 'check' : 'verify')
    let installing = false
    try {
      if (link) {
        const result = await nativeRequest({ action: 'releases' })
        if (!z.object({ opened: z.literal(true) }).safeParse(result).success) throw Error('link')
        return
      }
      const choice = z
        .object({ version })
        .parse(await nativeRequest({ action: auto ? 'downloadUpdate' : 'chooseUpdate' }))
      if (token.current !== attempt) return
      checking.current = false
      if (blocked.current || !ensureCurrent()) {
        if (auto) void nativeRequest({ action: 'cancelUpdate' }).catch(() => {})
        fail(blocked.current || saveFirst)
        return
      }
      // The host retains the path and digest. It presents the only approval
      // prompt and checks the same file again before staging a replacement.
      installing = true
      change('confirm')
      const result = await nativeRequest({ action: 'installUpdate', version: choice.version })
      if (!z.object({ installing: z.literal(true) }).safeParse(result).success) throw Error('invalid')
      change('install')
      // A successful install exits the app immediately. Recover if macOS
      // canceled termination and the original window remains alive.
      await new Promise((resolve) => setTimeout(resolve, 12000))
      if (token.current === attempt) fail('Headquarters couldn’t finish updating. Try again.')
    } catch (reason) {
      if (token.current !== attempt) return
      const code = reason instanceof Error ? reason.message : reason
      const repair = recoveryMessage(code, installed)
      if (link) fail(recovery ? retryLink : linkFailure)
      else if (code === 'cancelled') {
        if (installing) announce('Update canceled. You’re still using version ' + installed.version + '.')
        else if (auto) announce('Update check canceled.')
      } else if (repair) recover(repair)
      else if (auto) {
        if (code === 'current')
          announce('You’re up to date. Headquarters ' + installed.version + ' is installed.')
        else if (code === 'network' || code === 'timeout')
          fail('Couldn’t reach GitHub. Check your connection and try again.')
        else if (code === 'rate_limited')
          fail('GitHub is temporarily limiting update checks. Try again later.')
        else if (code === 'architecture' || code === 'missing')
          fail('The latest release doesn’t include an update for this Mac.')
        else if (code === 'download' || code === 'unavailable' || code === 'busy')
          fail('The download didn’t finish. Try again or choose an update ZIP.')
        else fail('Headquarters couldn’t verify the update. Nothing was installed.')
      } else if (code === 'current') fail('This version is already installed.')
      else if (code === 'older')
        fail('This ZIP is older than your installed version. Choose a newer release.')
      else if (code === 'architecture') fail('Choose the ' + chip + ' ZIP for this Mac.')
      else
        fail(
          installed.releases
            ? verificationFailure
            : 'This update couldn’t be verified. Choose a signed ZIP from the person who provided this build.',
        )
    } finally {
      if (token.current === attempt) {
        active.current = false
        checking.current = false
        restoreFocus.current = link ? linkButton.current : auto ? autoButton.current : button.current
        change('idle')
      }
    }
  }
  return (
    <section className="panel hq-app-updates" aria-labelledby="app-updates">
      <h2 id="app-updates" ref={heading} tabIndex={-1}>
        App updates
      </h2>
      <p>
        Version {info.version} (build {info.build}) · {chip}
      </p>
      <p>
        {info.autoUpdate ? (
          'Headquarters downloads and verifies any available update. You decide when to install.'
        ) : info.releases ? (
          <>
            Download <b>{filename}</b> from the latest release, then choose the ZIP here.
          </>
        ) : (
          'Choose a signed update ZIP for this Mac.'
        )}
      </p>
      <div className="page-tools">
        {info.autoUpdate && (
          <button
            ref={autoButton}
            className="btn primary"
            disabled={busy || !!guard}
            onClick={() => void update('check', info)}
          >
            Check for updates
          </button>
        )}
        <button
          className={info.autoUpdate ? 'btn' : 'btn primary'}
          ref={button}
          disabled={busy || !!guard}
          onClick={() => update('manual', info)}
        >
          <FileArchive size={16} aria-hidden />
          Choose update ZIP…
        </button>
        {info.releases && (
          <button
            ref={linkButton}
            className={info.autoUpdate ? 'hq-ai-link' : 'btn'}
            disabled={busy}
            onClick={() => update('link', info)}
          >
            <ExternalLink size={16} aria-hidden />
            View releases
          </button>
        )}
      </div>
      {!info.autoUpdate && (
        <p className="muted">Headquarters verifies the file before you decide whether to install.</p>
      )}
      {(phase === 'check' || phase === 'cancel') && (
        <Dialog title="Checking for updates…" blocking onClose={() => {}} onEscape={() => void cancelCheck()}>
          <p role="status">
            If a newer version is available, Headquarters will download and verify it for this Mac.
          </p>
          <div className="actions">
            <button className="btn" disabled={phase === 'cancel'} onClick={() => void cancelCheck()}>
              {phase === 'cancel' ? 'Canceling…' : 'Cancel'}
            </button>
          </div>
        </Dialog>
      )}
      {guard && <p role="status">{guard}</p>}
      {(recovery || error) && (
        <p className="error" role="alert">
          {[recovery, error].filter(Boolean).join(' ')}
        </p>
      )}
      {status && <p role="status">{status}</p>}
      {(phase === 'verify' || phase === 'confirm' || phase === 'install') && (
        <Dialog
          title={
            phase === 'verify'
              ? 'Verifying update…'
              : phase === 'confirm'
                ? 'Update verified'
                : 'Installing update…'
          }
          blocking
          onClose={() => {}}
        >
          <p role="status">
            {phase === 'verify'
              ? 'Checking the ZIP on this Mac. This can take about a minute.'
              : phase === 'confirm'
                ? 'If you choose Install and Reopen, keep Headquarters open until it restarts.'
                : 'Keep Headquarters open. It will quit and reopen when the update is ready.'}
          </p>
        </Dialog>
      )}
    </section>
  )
}
