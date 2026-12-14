import { useEffect, useId, useRef, useState } from 'react'
import { Cable, Check, ChevronDown, FileUp, MessageSquare, Trash2 } from 'lucide-react'
import { useHQ } from '../store'
import { isMacApp } from '../desktop'
import { searchKey } from '../searchKey'
import { Dialog } from '../ui'
import { providerNames, useAssistant } from './runtime'
import type { Mode } from './runtime'
import { emptyScope, localScope, sources, workspaceText } from './context'
import type { Source } from './context'
import { when } from './taskRequests'

export function ProviderPicker({ heading = false }: { heading?: boolean }) {
  const { go } = useHQ()
  const { mode, status, busy, select, pending } = useAssistant()
  const [visible, setVisible] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  useEffect(() => {
    if (!visible) return
    function dismiss(event: PointerEvent) {
      if (!wrap.current?.contains(event.target as Node)) setVisible(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [visible])
  function close() {
    setVisible(false)
    trigger.current?.focus()
  }
  return (
    <div
      className="hq-ai-picker"
      ref={wrap}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && visible) {
          event.preventDefault()
          close()
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setVisible(false)
      }}
    >
      <button
        type="button"
        ref={trigger}
        className="hq-ai-picker-toggle"
        aria-expanded={visible}
        aria-controls={visible ? menuId : undefined}
        disabled={pending}
        aria-label={(heading ? 'Choose provider' : 'Provider for this message') + ', ' + providerNames[mode]}
        onClick={() => setVisible((current) => !current)}
      >
        {providerNames[mode]} <ChevronDown size={15} aria-hidden />
      </button>
      {visible && (
        <div id={menuId} className="hq-ai-options" role="group" aria-label="AI providers">
          {(Object.keys(providerNames) as Mode[]).map((id) => {
            const usable = id === 'local' || status[id] === 'ready'
            return (
              <button
                key={id}
                type="button"
                disabled={id !== 'local' && busy}
                aria-pressed={mode === id}
                onClick={() => {
                  close()
                  if (!usable) go('connections')
                  else if (mode !== id) select(id)
                }}
              >
                <span>{providerNames[id]}</span>
                {id === mode ? (
                  <Check size={16} aria-hidden />
                ) : (
                  !usable && <span className="muted">{busy ? 'Checking…' : 'Connect'}</span>
                )}
              </button>
            )
          })}
          <button
            type="button"
            onClick={() => {
              close()
              go('connections')
            }}
          >
            <Cable size={16} aria-hidden />
            Manage connections
          </button>
        </div>
      )}
    </div>
  )
}

export function ContextPicker({ close, tasksOpen = false }: { close: () => void; tasksOpen?: boolean }) {
  const { data, today, open } = useHQ()
  const { scope, label, mode, changeContext, chat, recent, retainRecent } = useAssistant()
  const [next, setNext] = useState(scope)
  const [retain, setRetain] = useState(retainRecent)
  const [taskSearch, setTaskSearch] = useState('')
  const remote = mode !== 'local'
  const has = (key: Source) => next.sources.includes(key)
  const changed = JSON.stringify(next) !== JSON.stringify(scope)
  const preview = remote ? workspaceText(data, next, today, chat) : ''
  const previous = !changed && retain && !has('history') ? recent : []
  const individual = data.notes.slice().sort((a, b) => b.updated.localeCompare(a.updated))
  const taskIds = next.taskIds ?? []
  const projects = new Map(data.projects.map((project) => [project.id, project.title]))
  const tasks = data.tasks.filter((task) => task.status !== 'Done')
  const query = taskSearch.toLowerCase().trim()
  const visibleTasks = query
    ? tasks.filter((task) =>
        (task.title + ' ' + (projects.get(task.projectId) || '')).toLowerCase().includes(query),
      )
    : tasks
  function toggle(key: Source) {
    const sources = has(key) ? next.sources.filter((id) => id !== key) : [...next.sources, key]
    setNext({
      ...next,
      sources,
      noteIds: key === 'notes' ? [] : next.noteIds,
      taskIds: key === 'tasks' ? [] : next.taskIds,
    })
  }
  function note(id: string) {
    const noteIds = next.noteIds.includes(id)
      ? next.noteIds.filter((value) => value !== id)
      : [...next.noteIds, id]
    setNext({ ...next, sources: next.sources.filter((key) => key !== 'notes'), noteIds })
  }
  function task(id: string) {
    const chosen = taskIds.includes(id) ? taskIds.filter((value) => value !== id) : [...taskIds, id]
    setNext({ ...next, sources: next.sources.filter((key) => key !== 'tasks'), taskIds: chosen })
  }
  return (
    <Dialog title="Add context" onClose={close}>
      <div className="hq-ai-copy">
        <p>
          {remote
            ? 'Choose what goes to ' +
              label +
              ' with each message in this chat. New chats and provider changes reset sharing.'
            : 'Choose what the local planner can read on this device. Nothing is sent to a provider.'}
        </p>
        <div className="hq-ai-checklist">
          {(Object.keys(sources) as Source[])
            .filter((key) => key !== 'history' || (remote && chat?.messages.length))
            .map((key) => (
              <div key={key}>
                <label>
                  <input type="checkbox" checked={has(key)} onChange={() => toggle(key)} />
                  {key === 'tasks' && remote ? 'Share up to 25 open tasks' : sources[key]}
                </label>
                {key === 'tasks' && (
                  <details open={tasksOpen || !!taskIds.length}>
                    <summary>
                      Choose individual tasks{taskIds.length ? ' (' + taskIds.length + ')' : ''}
                    </summary>
                    {tasks.length > 0 && (
                      <p className="muted">
                        {remote
                          ? 'Pick up to 25 tasks instead of the broader selection.'
                          : 'Pick specific tasks instead of all open tasks.'}
                      </p>
                    )}
                    {tasks.length > 8 && (
                      <input
                        type="search"
                        aria-label="Find a task"
                        placeholder="Find a task"
                        value={taskSearch}
                        onChange={(event) => setTaskSearch(event.target.value)}
                      />
                    )}
                    <div className="hq-ai-tasks">
                      {visibleTasks.map((item) => (
                        <label key={item.id}>
                          <input
                            type="checkbox"
                            checked={taskIds.includes(item.id)}
                            disabled={remote && taskIds.length >= 25 && !taskIds.includes(item.id)}
                            onChange={() => task(item.id)}
                          />
                          <span>
                            {item.title}
                            <small>
                              {when(item.date, item.time)}
                              {projects.has(item.projectId) && ' · ' + projects.get(item.projectId)}
                            </small>
                          </span>
                        </label>
                      ))}
                      {!tasks.length ? (
                        <p className="muted">No open tasks.</p>
                      ) : (
                        !visibleTasks.length && (
                          <p className="muted">
                            No matching tasks.{' '}
                            <button className="hq-ai-link" onClick={() => setTaskSearch('')}>
                              Clear search
                            </button>
                          </p>
                        )
                      )}
                    </div>
                  </details>
                )}
                {key === 'notes' && individual.length > 0 && (
                  <details>
                    <summary>
                      Choose individual notes{next.noteIds.length ? ' (' + next.noteIds.length + ')' : ''}
                    </summary>
                    <p className="muted">
                      {remote
                        ? 'Pick up to eight notes instead of the most recent eight.'
                        : 'Pick notes instead of the full collection.'}
                    </p>
                    <div className="hq-ai-notes">
                      {individual.map((item) => (
                        <label key={item.id}>
                          <input
                            type="checkbox"
                            checked={next.noteIds.includes(item.id)}
                            disabled={remote && next.noteIds.length >= 8 && !next.noteIds.includes(item.id)}
                            onChange={() => note(item.id)}
                          />
                          {item.title}
                        </label>
                      ))}
                    </div>
                  </details>
                )}
              </div>
            ))}
          {remote && (!!recent.length || !retainRecent || !retain) && !has('history') && (
            <label>
              <input type="checkbox" checked={retain} onChange={(event) => setRetain(event.target.checked)} />
              Recent messages to {label} in this {isMacApp() ? 'window' : 'tab'}
            </label>
          )}
        </div>
        <div className="hq-ai-row-controls">
          <button
            className="hq-ai-link"
            onClick={() => {
              setNext(emptyScope)
              setRetain(false)
            }}
          >
            Clear all
          </button>
          {!remote && (
            <button className="hq-ai-link" onClick={() => setNext(localScope)}>
              Use all
            </button>
          )}
          <button
            className="hq-ai-link"
            onClick={() => {
              close()
              open({ kind: 'import' })
            }}
          >
            <FileUp size={15} aria-hidden />
            Import file
          </button>
        </div>
        {remote && (
          <>
            <p className="muted">
              Selections include excerpts and limited lists. Earlier messages include up to 10 turns. Check
              the preview for exact details.
            </p>
            <details className="hq-ai-preview" open={!!preview || !!previous.length}>
              <summary>Context preview</summary>
              <pre tabIndex={0}>
                {[previous.length ? JSON.stringify(previous, null, 2) : '', preview]
                  .filter(Boolean)
                  .join('\n\n') || 'Only your message and the local date and time will be shared.'}
              </pre>
            </details>
          </>
        )}
        <div className="actions">
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button
            className="btn primary"
            onClick={() => {
              if (changed || retainRecent !== retain) changeContext(next, retain)
              close()
            }}
          >
            Use selection
          </button>
        </div>
      </div>
    </Dialog>
  )
}

export function ChatHistory({ close }: { close: () => void }) {
  const { data, go } = useHQ()
  const { openChat, removeChat, chat } = useAssistant()
  const [confirm, setConfirm] = useState('')
  const [query, setQuery] = useState('')
  const selected = data.chats.find((item) => item.id === confirm)
  const needle = searchKey(query.trim())
  const items = data.chats
    .filter((item) => !needle || item.messages.some((message) => searchKey(message.content).includes(needle)))
    .sort((a, b) => b.updated.localeCompare(a.updated))
  if (selected)
    return (
      <Dialog title="Delete this chat?" onClose={close}>
        <div className="hq-ai-copy">
          <p>
            “{selected.title}” and its messages will be deleted from this workspace. Changes already applied
            will stay in place.
          </p>
          <p className="muted">Deleting a chat here does not remove provider records.</p>
          <div className="actions">
            <button className="btn" onClick={() => setConfirm('')}>
              Cancel
            </button>
            <button
              className="btn danger"
              onClick={() => {
                removeChat(confirm)
                setConfirm('')
              }}
            >
              Delete chat
            </button>
          </div>
        </div>
      </Dialog>
    )
  return (
    <Dialog title="Chat history" onClose={close}>
      <div className="hq-ai-copy">
        <p className="muted">
          Saved {isMacApp() ? 'on this Mac' : 'in this browser'} and included in workspace backups. Opening a
          chat doesn’t send its messages anywhere.
        </p>
        {!!data.chats.length && (
          <input
            type="search"
            aria-label="Search chats"
            placeholder="Search chats…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        )}
        <div className="hq-ai-history">
          {items.map((item) => (
            <div key={item.id}>
              <button
                aria-current={item.id === chat?.id ? 'true' : undefined}
                onClick={() => {
                  if (item.id !== chat?.id) openChat(item.id)
                  go('chat', item.id)
                  close()
                }}
              >
                <MessageSquare size={17} aria-hidden />
                <span>
                  {item.title}
                  <small className="muted">{new Date(item.updated).toLocaleString()}</small>
                </span>
              </button>
              <button
                className="icon-btn"
                onClick={() => setConfirm(item.id)}
                aria-label={'Delete chat ' + item.title}
              >
                <Trash2 size={16} />
              </button>
            </div>
          ))}
          {!items.length && (
            <p className="muted">
              {data.chats.length
                ? 'No chats match that search.'
                : 'Your saved conversations will appear here.'}
            </p>
          )}
        </div>
      </div>
    </Dialog>
  )
}
