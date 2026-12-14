import { useMemo, useRef, useState } from 'react'
import { Check, Plus, Search } from 'lucide-react'
import { searchKey } from '../searchKey'
import { useHQ } from '../store'
import { textSlice } from '../textSlice'
import type { Data, Note, Post } from '../types'
import { Dialog } from '../ui'
import { alreadyInFeed, categories, feedPostFromNote } from './model'
import { CategoryIcon } from './shared'

type Choices = Post['category'][]
const descriptions = {
  Personal: 'Notes and reminders',
  Projects: 'Work and project updates',
  Interests: 'Articles and links',
}

function applyChoices(draft: Data, choices: Choices) {
  if (choices.length) draft.feedPreferences = choices
  else delete draft.feedPreferences
}

function CategoryChoices({
  choices,
  change,
  disabled,
}: {
  choices: Choices
  change: (next: Choices) => void
  disabled?: boolean
}) {
  return (
    <>
      <div className="panel feed-preferences" role="group" aria-label="Preferred categories">
        {categories.map((category) => {
          const selected = choices.includes(category)
          return (
            <label key={category} className={selected ? 'selected' : undefined}>
              <CategoryIcon category={category} />
              <span>
                <b>{category}</b>
                <small className="muted">{descriptions[category]}</small>
              </span>
              <input
                type="checkbox"
                aria-label={category}
                checked={selected}
                disabled={disabled}
                onChange={(event) => {
                  const checked = event.target.checked
                  change(categories.filter((item) => (item === category ? checked : choices.includes(item))))
                }}
              />
            </label>
          )
        })}
      </div>
      <p className="muted feed-preference-status" role="status">
        {choices.length
          ? 'Unread entries in your chosen categories appear first.'
          : 'No preference. Unread entries appear first.'}
      </p>
    </>
  )
}

// Regular Feed visits use a cancellable draft. Setup saves each selection
// immediately, so leaving a step or reopening the app cannot lose it.
export function CustomizeFeed({ close }: { close: () => void }) {
  const { data, ensureCurrent, replacementPending, update } = useHQ()
  const current = data.feedPreferences ?? []
  const [baseline, setBaseline] = useState(current)
  const [choices, change] = useState(current)
  const stale = categories.some((item) => baseline.includes(item) !== current.includes(item))
  return (
    <Dialog title="Customize feed" onClose={close}>
      <form
        className="feed-customize"
        onSubmit={(event) => {
          event.preventDefault()
          if (stale || replacementPending || !ensureCurrent()) return
          update((draft) => applyChoices(draft, choices))
          close()
        }}
      >
        <CategoryChoices {...{ choices, change }} disabled={stale || replacementPending} />
        {stale && !replacementPending && (
          <p role="alert" className="feed-error">
            Feed preferences changed elsewhere. Load the latest choices before editing.
          </p>
        )}
        <div className="actions">
          <button className="btn" type="button" onClick={close}>
            Cancel
          </button>
          {stale && !replacementPending ? (
            <button
              type="button"
              className="btn"
              onClick={(event) => {
                // Reconciliation turns this element back into the submit button
                // before the browser runs the click's default action.
                event.preventDefault()
                if (!ensureCurrent()) return
                setBaseline(current)
                change(current)
              }}
            >
              Load latest
            </button>
          ) : (
            <button type="submit" className="btn primary" disabled={replacementPending}>
              Save changes
            </button>
          )}
        </div>
      </form>
    </Dialog>
  )
}

function AddFromNotes({ close }: { close: () => void }) {
  const { data, ensureCurrent, replacementPending, update } = useHQ()
  const [query, setQuery] = useState('')
  const done = useRef<HTMLButtonElement>(null)
  const [visible, setVisible] = useState(50)
  const needle = searchKey(query.trim())
  const notes = useMemo(
    () =>
      needle
        ? data.notes.filter((note) => searchKey(note.title + ' ' + note.text).includes(needle))
        : data.notes,
    [needle, data.notes],
  )
  const copied = useMemo(() => alreadyInFeed(data.posts), [data.posts])
  const full = data.posts.length >= 10000
  function add(note: Note, keyboard: boolean) {
    if (full || replacementPending || copied(note) || !ensureCurrent()) return
    update((draft) => draft.posts.unshift(feedPostFromNote(note)), 'Added a note to your feed', 'feed')
    if (keyboard) done.current?.focus()
  }
  return (
    <Dialog title="Add from notes" onClose={close}>
      <div className="feed-add-notes">
        <p className="muted">Add a copy to Personal. The original note stays in Notes and files.</p>
        {(data.notes.length > 5 || query) && (
          <label className="hq-search">
            <Search size={18} />
            <input
              type="search"
              placeholder="Search notes"
              aria-label="Search notes"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setVisible(50)
              }}
            />
          </label>
        )}
        {full && (
          <p className="feed-error" role="alert">
            Remove an entry before adding another.
          </p>
        )}
        <div className="panel">
          {!notes.length && (
            <p className="empty">{needle ? 'No notes match your search.' : 'No notes available.'}</p>
          )}
          {notes.slice(0, visible).map((note) => {
            const added = copied(note)
            return (
              <div key={note.id} className="hq-note">
                <div>
                  <b>{note.title}</b>
                  <span className="muted">{textSlice(note.text, 0, 200)}</span>
                </div>
                <button
                  type="button"
                  className="btn"
                  aria-label={(added ? 'Added ' : 'Add to feed — ') + note.title}
                  disabled={added || full || replacementPending}
                  onClick={(event) => add(note, event.detail === 0)}
                >
                  {added ? (
                    <>
                      <Check size={16} /> Added
                    </>
                  ) : (
                    'Add to feed'
                  )}
                </button>
              </div>
            )
          })}
        </div>
        <div className="actions">
          {notes.length > visible && (
            <button className="btn" type="button" onClick={() => setVisible(visible + 50)}>
              Show more
            </button>
          )}
          <button ref={done} className="btn primary" type="button" onClick={close}>
            Done
          </button>
        </div>
      </div>
    </Dialog>
  )
}

export function FeedPreferences() {
  const { data, open, ensureCurrent, replacementPending, update } = useHQ()
  const [adding, setAdding] = useState(false)
  const count = data.posts.filter((post) => !post.hidden).length
  return (
    <div className="feed-setup">
      <CategoryChoices
        choices={data.feedPreferences ?? []}
        disabled={replacementPending}
        change={(choices) => {
          if (ensureCurrent()) update((draft) => applyChoices(draft, choices))
        }}
      />
      <div className="feed-setup-actions">
        <button className="btn" type="button" onClick={() => open({ kind: 'post' })}>
          <Plus size={17} />
          Add entry
        </button>
        {data.notes.length > 0 && (
          <button className="btn" type="button" onClick={() => setAdding(true)}>
            Add from notes
          </button>
        )}
        <small role="status" className="muted">
          {count
            ? count + (count === 1 ? ' entry' : ' entries') + ' in your feed.'
            : 'Save a link or write an update.'}
        </small>
      </div>
      {adding && <AddFromNotes close={() => setAdding(false)} />}
    </div>
  )
}
