import { useLayoutEffect, useRef, useState } from 'react'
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
})
type Info = z.infer<typeof metadata>
type Phase = 'idle' | 'link' | 'verify' | 'confirm' | 'install'
const verificationFailure =
  'This update couldn’t be verified. Download the ZIP again from the private release.'
const linkFailure = 'Couldn’t open GitHub. Try again or choose a ZIP you already downloaded.'
const saveFirst = 'Finish saving your workspace before updating.'

export function AppUpdates({ editing }: { editing: boolean }) {
  const { target, ensureCurrent, workspaceSaved, briefDraft, prompt } = useHQ()
  const { draft, pending, reviewing } = useAssistant()
  const [info, setInfo] = useState<Info>()
  const [phase, change] = useState<Phase>('idle')
  const [error, fail] = useState('')
  const [status, announce] = useState('')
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
    }
  }, [])
  useLayoutEffect(() => {
    if (!info || target !== 'updates') return
    const frame = requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true })
      heading.current?.closest('section')?.scrollIntoView({ block: 'center' })
    })
    return () => cancelAnimationFrame(frame)
  }, [target, info])
  useLayoutEffect(() => {
    if (!error && !status) return
    const section = heading.current?.closest('section')
    const notice = section?.querySelector<HTMLElement>('[role="alert"],[role="status"]')
    if (!notice || !section) return
    const rect = notice.getBoundingClientRect()
    if (rect.bottom > innerHeight - 80 || rect.top < 0) {
      const target = section.getBoundingClientRect().height < innerHeight - 100 ? section : notice
      target.scrollIntoView({ block: 'center' })
    }
  }, [error, status])
  useLayoutEffect(() => {
    if (phase !== 'idle' || !restoreFocus.current) return
    const previous = restoreFocus.current
    restoreFocus.current = null
    const id = requestAnimationFrame(() => {
      if (!active.current && previous.isConnected && !previous.disabled)
        previous.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(id)
  })
  if (!info) return null
  const silicon = info.arch === 'arm64'
  const chip = silicon ? 'Apple silicon' : 'Intel'
  const filename = silicon ? 'Headquarters-Mac-Apple-Silicon.zip' : 'Headquarters-Mac-Intel.zip'
  const busy = phase !== 'idle'

  async function update(link: boolean, installed: Info) {
    if (active.current || (!link && blocked.current)) return
    if (!link && !ensureCurrent()) {
      fail(saveFirst)
      return
    }
    const attempt = ++token.current
    active.current = true
    fail('')
    announce('')
    change(link ? 'link' : 'verify')
    let installing = false
    try {
      if (link) {
        const result = await nativeRequest({ action: 'releases' })
        if (!z.object({ opened: z.literal(true) }).safeParse(result).success) throw Error('link')
        return
      }
      const choice = z.object({ version }).parse(await nativeRequest({ action: 'chooseUpdate' }))
      if (token.current !== attempt) return
      if (blocked.current || !ensureCurrent()) {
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
      if (link) fail(linkFailure)
      else if (code === 'cancelled') {
        if (installing) announce('Update canceled. You’re still using version ' + installed.version + '.')
      } else if (code === 'current') fail('This version is already installed.')
      else if (code === 'older')
        fail('This ZIP is older than your installed version. Choose a newer release.')
      else if (code === 'architecture') fail('Choose the ' + chip + ' ZIP for this Mac.')
      else if (code === 'location') fail('Move Headquarters to Applications, reopen it and try again.')
      else
        fail(
          installed.releases
            ? verificationFailure
            : 'This update couldn’t be verified. Choose a signed ZIP from the person who provided this build.',
        )
    } finally {
      if (token.current === attempt) {
        active.current = false
        restoreFocus.current = link ? linkButton.current : button.current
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
        {info.releases ? (
          <>
            Download <b>{filename}</b> from the latest private release, then choose the ZIP here. Sign in to
            GitHub in your browser if asked.
          </>
        ) : (
          'Choose a signed update ZIP for this Mac. This build has no download link.'
        )}
      </p>
      <div className="page-tools">
        {info.releases && (
          <button ref={linkButton} className="btn" disabled={busy} onClick={() => update(true, info)}>
            <ExternalLink size={16} aria-hidden />
            View releases
          </button>
        )}
        <button
          className="btn primary"
          ref={button}
          disabled={busy || !!guard}
          onClick={() => update(false, info)}
        >
          <FileArchive size={16} aria-hidden />
          Choose update ZIP…
        </button>
      </div>
      <p className="muted">Headquarters verifies the file before you decide whether to install.</p>
      {guard && <p role="status">{guard}</p>}
      {error && (
        <p className="error" role="alert">
          {error}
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
