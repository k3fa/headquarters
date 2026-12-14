import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  BellDot,
  CalendarDays,
  Check,
  CircleAlert,
  Clock3,
  History,
  Paperclip,
  Square,
  SquarePen,
} from 'lucide-react'
import type { Chat } from '../types'
import { useHQ } from '../store'
import { isMacApp } from '../desktop'
import { displayTime } from '../utils'
import { ProviderError } from '../providers'
import { actionList } from './actions'
import type { Action } from './actions'
import { useCalendarEvents } from '../plan/connected'
import { originOf } from '../sync/plan'
import { conflicts } from './planner'
import { readableDate } from './commands'
import { scopeLabel } from './context'
import { isEdit } from './taskEdits'
import { taskHelp, when } from './taskRequests'
import { AssistantStatus, ManageUsage, providerNames, useAssistant } from './runtime'
import { ChatHistory, ContextPicker, ProviderPicker } from './Pickers'

const quickStarts = [
  ['Plan my day', CalendarDays],
  ['What needs attention?', BellDot],
  ['Find time to focus', Clock3],
] as const

function Change({ action, applied, pending }: { action: Action; applied: boolean; pending: boolean }) {
  // Consult connected calendars for a local overlap warning only. Never
  // add their names, titles or times to the chat or provider context.
  const calendar = useCalendarEvents(pending && action.type === 'event')
  if (isEdit(action)) {
    const complete = action.type === 'complete'
    return (
      <li>
        {applied && <div className="muted">{complete ? 'Task completed' : 'Task rescheduled'}</div>}
        <strong dir="auto">{action.title}</strong>
        <dl className="hq-ai-task-change">
          <dt>Current</dt>
          <dd>{complete ? action.before.status : when(action.before.date, action.before.time)}</dd>
          <dt>Proposed</dt>
          <dd>{complete ? 'Done' : when(action.date, action.time)}</dd>
        </dl>
      </li>
    )
  }
  const title = action.type === 'task' ? 'Task' : action.type === 'event' ? 'Calendar event' : 'Note'
  const overlaps = pending ? conflicts(action, calendar) : []
  const detail =
    action.type === 'note'
      ? action.text
      : [
          action.date ? readableDate(action.date) : 'No due date',
          action.time ? displayTime(action.time) : '',
          action.type === 'event'
            ? action.duration + (action.duration === 1 ? ' minute' : ' minutes')
            : action.priority
              ? 'Priority · Next'
              : 'Next',
        ]
          .filter(Boolean)
          .join(' · ')
  return (
    <li>
      <div className="muted">
        {title}
        {applied ? ' added' : ''}
      </div>
      <strong dir="auto">{action.title}</strong>
      <p dir="auto">{detail}</p>
      {!!overlaps.length && (
        <div className="hq-ai-conflict">
          <CircleAlert size={16} aria-hidden />
          Overlaps{' '}
          {overlaps.map((event) => (originOf(event) ? 'a read-only calendar event' : event.title)).join(', ')}
        </div>
      )}
    </li>
  )
}

function Proposal({
  proposal,
  index,
  focus,
}: {
  proposal: NonNullable<Chat['messages'][number]['proposal']>
  index: number
  focus: () => void
}) {
  const { review, reviewTarget, reviewing, pending, chat, draft, setDraft } = useAssistant()
  const parsed = actionList.safeParse(proposal.actions)
  if (!parsed.success || !parsed.data.length)
    return <p className="hq-ai-alert">This saved proposal could not be verified.</p>
  const applied = proposal.state === 'applied'
  const open = proposal.state === 'pending'
  const first = parsed.data[0]
  const binding = open && isEdit(first) ? reviewTarget(index, first) : undefined
  const stale = open && isEdit(first) && !binding
  const prior = chat?.messages[index - 1]
  const question = prior?.role === 'user' && prior.content.length <= 8000 ? prior.content : ''
  function decide(apply: boolean) {
    if (!parsed.success) return
    void review(index, parsed.data, apply)
    focus()
  }
  return (
    <div className="panel hq-ai-proposal">
      <div className="hq-ai-proposal-title" role="status">
        {applied && <Check size={17} aria-hidden />}
        {applied
          ? 'Changes applied'
          : !open
            ? 'Changes discarded'
            : stale
              ? 'Outdated suggestion'
              : first.type === 'complete'
                ? 'Complete task'
                : first.type === 'reschedule'
                  ? 'Reschedule task'
                  : parsed.data.length > 1
                    ? 'Proposed changes'
                    : parsed.data[0].type === 'event'
                      ? 'Add a calendar event'
                      : 'Add a ' + parsed.data[0].type}
      </div>
      <ul>
        {parsed.data.map((action, i) => (
          <Change key={i} action={action} applied={applied} pending={open} />
        ))}
      </ul>
      {binding && binding.linked.length > 0 && (
        <p className="hq-ai-linked muted">
          Linked work will also show this task as done. {binding.linked.join(', ')}
        </p>
      )}
      {stale && (
        <p className="hq-ai-alert" role="alert">
          This task changed or was removed. Nothing was applied.
        </p>
      )}
      {open && (
        <div className="hq-ai-row-controls">
          {!stale && (
            <button className="btn primary" disabled={pending || reviewing} onClick={() => decide(true)}>
              Apply changes
            </button>
          )}
          {stale && !draft && question && (
            <button
              className="btn"
              disabled={pending || reviewing}
              onClick={() => {
                setDraft(question)
                focus()
              }}
            >
              Ask again
            </button>
          )}
          <button className="btn" disabled={pending || reviewing} onClick={() => decide(false)}>
            Discard
          </button>
        </div>
      )}
    </div>
  )
}

function Transcript({ focus, chooseTasks }: { focus: () => void; chooseTasks: () => void }) {
  const { go } = useHQ()
  const { chat, failure, mode, label, pending, send } = useAssistant()
  const last = chat?.messages.at(-1)
  const limit = failure instanceof ProviderError && failure.code === 'usage_limit'
  return (
    <div className="hq-ai-transcript" role="log" aria-label="Conversation" aria-live="polite">
      {chat?.messages.map((message, index) =>
        message.role === 'user' ? (
          <div key={index} className="hq-ai-user" aria-label="You">
            <p dir="auto">{message.content}</p>
          </div>
        ) : (
          <div key={index} className="hq-ai-response">
            <img width="22" height="22" src="/hq-mark.svg" alt="" />
            <div>
              <div className="hq-ai-byline">
                {message.provider ? providerNames[message.provider] : 'Assistant'}
              </div>
              <p dir="auto">{message.content}</p>
              {[taskHelp.excluded, taskHelp.duplicate, taskHelp.missing].includes(message.content) && (
                <button className="hq-ai-link" disabled={pending} onClick={chooseTasks}>
                  Choose tasks
                </button>
              )}
              {message.proposal && <Proposal proposal={message.proposal} index={index} focus={focus} />}
            </div>
          </div>
        ),
      )}
      {pending && (
        <div className="hq-ai-response" role="status">
          <img width="22" height="22" src="/hq-mark.svg" alt="" />
          <div className="muted">Waiting for {label}…</div>
        </div>
      )}
      {!pending && (failure || last?.role === 'user') && (
        <div className="hq-ai-retry">
          <div role={failure ? 'alert' : 'status'}>
            {failure?.message || 'There’s no saved reply to this message.'}
          </div>
          <div className="hq-ai-row-controls">
            {limit && <ManageUsage primary />}
            {last?.role === 'user' && (
              <button className="btn" onClick={() => void send(last.content, true)}>
                {last.provider === mode ? 'Try again' : 'Send again with ' + label}
              </button>
            )}
            <button className="btn" onClick={() => go('connections')}>
              Connections
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function Privacy({ open }: { open: () => void }) {
  const { mode, models, scope, recent, label, pending } = useAssistant()
  const selection = scopeLabel(scope)
  if (mode === 'local')
    return (
      <div className="hq-ai-privacy">
        Works on this device. Chats are saved {isMacApp() ? 'on this Mac' : 'in this browser'}.
      </div>
    )
  const provider = mode === 'chatgpt' ? label : label + ' · ' + models[mode]
  return (
    <div className="hq-ai-privacy">
      <AssistantStatus />
      <span>
        {provider} receives your message, local date and time{recent.length ? ', recent turns' : ''}
        {selection ? ' and ' + selection : ''}.{' '}
        <button type="button" className="hq-ai-link" disabled={pending} onClick={open}>
          Review context
        </button>
      </span>
      {mode === 'ollama' && <span>Runs on this computer.</span>}
      {mode === 'openrouter' && <span>Third-party processing and model pricing apply.</span>}
    </div>
  )
}

export function ChatPage() {
  const { go, prompt } = useHQ()
  const { chat, mode, draft, setDraft, scope, send, pending, stop, openChat, failure, contextVersion } =
    useAssistant()
  const [overlay, setOverlay] = useState<'context' | 'tasks' | 'history' | null>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const bottom = useRef<HTMLDivElement>(null)
  const tail = useRef<HTMLDivElement>(null)
  const focusPrompt = useRef(!!prompt)
  const active = !!chat?.messages.length
  const count = scope.sources.length + scope.noteIds.length + (scope.taskIds?.length || 0)
  const focus = () => textarea.current?.focus()
  const close = () => setOverlay(null)
  useEffect(() => {
    if (prompt) focusPrompt.current = true
    else if (focusPrompt.current && draft) {
      const frame = requestAnimationFrame(() => {
        focusPrompt.current = false
        focus()
      })
      return () => cancelAnimationFrame(frame)
    }
  }, [draft, prompt])
  useLayoutEffect(() => {
    const field = textarea.current
    if (!field) return
    field.style.height = 'auto'
    field.style.height = field.scrollHeight + 'px'
  }, [draft])
  useEffect(() => {
    if (!active) return
    const frame = requestAnimationFrame(() => {
      const element = bottom.current
      if (!element) return
      const reply = element.previousElementSibling?.lastElementChild
      const card = reply?.querySelector('.hq-ai-proposal')
      const footerStyle = getComputedStyle(element)
      const inset = parseFloat(footerStyle.bottom) || 0
      const space = window.innerHeight - element.clientHeight - inset - 24
      // A sticky footer may already be visible even when the latest response
      // sits underneath it. Scroll a static endpoint when its review fits.
      const fitReview = footerStyle.position === 'sticky' && card && card.clientHeight <= space
      if (reply && reply.clientHeight > space && !fitReview) {
        reply.scrollIntoView({ block: 'start' })
      } else tail.current?.scrollIntoView({ block: 'end' })
    })
    return () => cancelAnimationFrame(frame)
  }, [chat?.id, chat?.messages.length, pending, failure])
  function submit() {
    if (!pending && draft.trim()) {
      void send(draft)
      focus()
    }
  }
  function start(prompt: string) {
    if (mode === 'local') void send(prompt)
    else setDraft(prompt)
    focus()
  }
  return (
    <div className={'hq-ai-chat' + (active ? ' has-thread' : '')}>
      <div className="hq-ai-tools">
        <ProviderPicker heading />
        <div className="hq-ai-row-controls">
          <button
            className="icon-btn"
            aria-label="Chat history"
            title="Chat history"
            onClick={() => setOverlay('history')}
          >
            <History size={19} />
          </button>
          <button
            className="icon-btn"
            aria-label="New chat"
            title="New chat"
            onClick={() => {
              openChat()
              go('chat')
              focus()
            }}
          >
            <SquarePen size={19} />
          </button>
        </div>
      </div>
      {active ? (
        <Transcript focus={focus} chooseTasks={() => setOverlay('tasks')} />
      ) : (
        <section className="hq-ai-welcome">
          <img width="42" height="42" src="/hq-mark.svg" alt="" />
          <h1>What’s on your mind?</h1>
          <div className="hq-ai-prompts">
            {quickStarts.map(([prompt, Icon]) => (
              <button key={prompt} className="btn" onClick={() => start(prompt)}>
                <Icon size={17} aria-hidden />
                {prompt}
              </button>
            ))}
          </div>
        </section>
      )}
      <div className="hq-ai-footer" ref={bottom}>
        <form
          className="hq-ai-compose"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <textarea
            aria-label="Message"
            ref={textarea}
            rows={2}
            value={draft}
            maxLength={8000}
            placeholder="Ask HQ anything…"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                submit()
              }
            }}
          />
          <div className="hq-ai-compose-actions">
            <button
              type="button"
              disabled={pending}
              className="hq-ai-attach"
              aria-label={'Add context ' + count + ' selected'}
              title="Add context"
              onClick={() => setOverlay('context')}
            >
              <Paperclip size={17} aria-hidden />
              <span className="hq-ai-context-name">Context </span>
              {count > 0 && <span>{count}</span>}
            </button>
            <ProviderPicker />
            {pending ? (
              <button
                className="hq-ai-send"
                type="button"
                aria-label="Stop response"
                title="Stop response"
                onClick={() => {
                  stop()
                  focus()
                }}
              >
                <Square size={14} fill="currentColor" />
              </button>
            ) : (
              <button
                className="hq-ai-send"
                type="submit"
                aria-label="Send message"
                title="Send message"
                disabled={!draft.trim()}
              >
                <ArrowUp size={19} strokeWidth={2.5} />
              </button>
            )}
          </div>
        </form>
        <Privacy open={() => setOverlay('context')} />
      </div>
      {active && <div ref={tail} aria-hidden className="hq-ai-scroll-end" />}
      {overlay === 'history' && <ChatHistory close={close} />}
      {(overlay === 'context' || overlay === 'tasks') && (
        <ContextPicker key={contextVersion} close={close} tasksOpen={overlay === 'tasks'} />
      )}
    </div>
  )
}
