import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, HardDrive, RotateCcw } from 'lucide-react'
import { useHQ } from './store'
import { Connections } from './assistant'
import { DataConnections, NoteEditor, ImportDialog } from './DataTools'
import { FeedPreferences, PostEditor } from './feed'
import { isMacApp } from './desktop'
import { recordVersion, useRecordConflict } from './recordConflict'
import './setup.css'

const steps = ['profile', 'provider', 'data', 'feed'] as const
type Step = (typeof steps)[number]
const names = { profile: 'Profile', provider: 'AI provider', data: 'Your data', feed: 'Feed' }
const descriptions = {
  profile: [
    'Welcome to Headquarters',
    'Set up your daily brief, connect a chat provider and choose what comes first in your feed.',
  ],
  review: [
    'Your profile',
    'Update your display name, connections and feed preferences. Your records stay in place.',
  ],
  provider: [
    'Choose a chat provider',
    'The local planner works offline. Connect an AI provider if you want one, then choose what to share in Chat.',
  ],
  data: [
    'Bring in your information',
    'Connect accounts to build your work plan and feed, or bring in a file or note. You can skip this step.',
  ],
  feed: [
    'Curate your feed',
    'Choose which categories appear first in For you and your daily brief. You can change this anytime in Feed.',
  ],
}

export function Setup({ step }: { step: Step }) {
  const { data, go, update, modal, open, ensureCurrent, editorRevision } = useHQ()
  const index = steps.indexOf(step)
  const heading = useRef<HTMLHeadingElement>(null)
  const review = data.setupReview
  const [title, copy] = descriptions[review && step === 'profile' ? 'review' : step]
  const [draft, edit] = useState<{ name: string; initial: string }>()
  const reset = () => edit(undefined)
  const conflict = useRecordConflict(
    data.profile.name,
    reset,
    undefined,
    reset,
    recordVersion(draft?.initial ?? data.profile.name),
  )
  useLayoutEffect(() => {
    window.scrollTo({ top: 0 })
    heading.current?.focus({ preventScroll: true })
    edit(undefined)
  }, [step])

  function move(next?: Step) {
    if (modal || document.querySelector('dialog[open]') || !ensureCurrent()) return
    if (step === 'profile' && !conflict.check()) return
    update((d) => {
      if (step === 'profile' && draft) d.profile.name = draft.name.trim()
      if (next) d.setupStep = next
      else {
        delete d.setupStep
        delete d.setupReview
      }
    })
    if (!next) go(review ? 'settings' : 'brief')
  }
  return (
    <div className="setup">
      <aside className="setup-guide" aria-label="Setup progress">
        <div className="hq-brand">
          <img width="29" height="29" alt="" src="/hq-mark.svg" />
          Headquarters
        </div>
        <ol>
          {steps.map((key, i) => (
            <li key={key} aria-current={i === index ? 'step' : undefined}>
              <span aria-hidden="true">{i < index ? <Check size={15} /> : i + 1}</span>
              {names[key]}
            </li>
          ))}
        </ol>
      </aside>
      <button className="setup-skip" onClick={() => move()}>
        {review ? 'Close setup' : 'Skip setup'}
      </button>
      <main aria-labelledby="setup-heading" className="setup-body">
        <p className="setup-step">
          Step {index + 1} of {steps.length}
        </p>
        <h1 ref={heading} tabIndex={-1} id="setup-heading">
          {title}
        </h1>
        <p className="setup-lede">{copy}</p>
        {step === 'profile' && (
          <form
            id="setup-profile"
            data-draft={draft ? 'profile' : undefined}
            onSubmit={(event) => {
              event.preventDefault()
              move('provider')
            }}
          >
            <label className="field">
              Display name (optional)
              <input
                autoComplete="nickname"
                maxLength={240}
                placeholder="Your name"
                value={draft?.name ?? data.profile.name}
                onChange={(e) =>
                  edit(
                    e.target.value === data.profile.name
                      ? undefined
                      : { name: e.target.value, initial: draft?.initial ?? data.profile.name },
                  )
                }
              />
            </label>
            {conflict.notice}
            <p className="setup-local">
              <HardDrive size={17} />
              {isMacApp() ? 'Your workspace stays on this Mac.' : 'Your workspace lives in this browser.'} No
              Headquarters account needed.
            </p>
          </form>
        )}
        {step === 'provider' && <Connections setup />}
        {step === 'data' && <DataConnections setup />}
        {step === 'feed' && <FeedPreferences />}
        <footer>
          {index > 0 ? (
            <button onClick={() => move(steps[index - 1])}>
              <ArrowLeft size={17} /> Back
            </button>
          ) : (
            !review && (
              <button onClick={() => open({ kind: 'import', id: 'restore' })}>
                <RotateCcw size={16} /> Restore backup
              </button>
            )
          )}
          <button className="btn primary" onClick={() => move(steps[index + 1])}>
            {step === 'feed' ? (review ? 'Done' : 'Open my brief') : 'Continue'} <ArrowRight size={17} />
          </button>
        </footer>
      </main>
      {modal?.kind === 'import' && <ImportDialog key={editorRevision} />}
      {modal?.kind === 'note' && <NoteEditor key={editorRevision} />}
      {modal?.kind === 'post' && <PostEditor setup key={editorRevision} />}
    </div>
  )
}
