import { textSlice } from '../textSlice'
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ExternalLink } from 'lucide-react'
import { z } from 'zod'
import { useHQ } from '../store'
import { isMacApp } from '../desktop'
import { Dialog } from '../ui'
import { dateKey, uid } from '../utils'
import { timeOf } from '../plan/logic'
import type { Chat } from '../types'
import {
  askProvider,
  connectProvider,
  DEFAULT_OPENROUTER_MODEL,
  disconnectProvider,
  finishProviderLogin,
  forgetChatgptRegistration,
  getProviderStatus,
  getOllamaModels,
  ProviderError,
} from '../providers'
import type { ProviderId, ProviderStatus } from '../providers'
import {
  conversation,
  emptyScope,
  localScope,
  providerMessages,
  recentTurns,
  sameTranscript,
  scopeLabel,
  workspaceText,
} from './context'
import type { ContextSelection, RecentTurns } from './context'
import { readReply, settleProposal, reply, taskReview } from './actions'
import { taskRequest } from './taskRequests'
import { approvalValid, isEdit, taskUnchanged } from './taskEdits'
import type { TaskApproval, TaskEdit, TaskRequest } from './taskEdits'
import type { Action } from './actions'
import { localReply } from './planner'

export const providerNames = {
  local: 'Local planner',
  chatgpt: 'ChatGPT',
  openrouter: 'OpenRouter',
  ollama: 'Ollama',
}
export type Mode = keyof typeof providerNames

const welcomeKey = 'headquarters.chatgpt.introduction.v1'
const draftKey = 'headquarters.login.drafts.v1'
const loginDraft = z.strictObject({
  savedAt: z.number(),
  chatId: z.string().max(256),
  briefDraft: z.string().max(8000),
  draft: z.string().max(8000),
})

function removeDrafts() {
  try {
    sessionStorage.removeItem(draftKey)
  } catch {
    /* Storage may be unavailable. */
  }
}

// The same tab carries unsent text only through the sign-in redirect. Never
// include a provider, context selection, credential or workspace snapshot.
function consumeDrafts() {
  try {
    const raw = sessionStorage.getItem(draftKey)
    removeDrafts()
    if (!raw) return
    const saved = loginDraft.parse(JSON.parse(raw))
    const age = Date.now() - saved.savedAt
    if (age >= 0 && age < 10 * 60_000) return saved
  } catch {
    /* A malformed or expired transfer must not block sign-in. */
  }
}
const initialStatus: ProviderStatus = {
  chatgpt: 'offline',
  openrouter: 'signed-out',
  ollama: 'offline',
  hasChatgptRegistration: false,
  chatgptAccounts: [],
}

function safeError(error: unknown) {
  return error instanceof ProviderError
    ? error
    : new Error('Something interrupted the request. Please try again.')
}

function signInMessage(error: unknown) {
  if (error instanceof DOMException && error.name === 'AbortError')
    return new ProviderError('login_cancelled').message
  return error instanceof ProviderError && error.code === 'timeout'
    ? 'Sign-in timed out. Start again when you’re ready.'
    : safeError(error).message
}

function useRuntime() {
  const {
    data,
    today: workspaceDay,
    prompt,
    page,
    target,
    go,
    clearPrompt,
    toast,
    update,
    guardedUpdate,
    briefDraft,
    setBriefDraft,
    registerChatDraft,
    replacementPending,
    ensureCurrent,
  } = useHQ()
  const [status, setStatus] = useState(initialStatus)
  const [busy, setBusy] = useState(true)
  const signIn = useRef<AbortController | null>(null)
  const [waitingForBrowser, setWaitingForBrowser] = useState(false)
  const [connectionError, setConnectionError] = useState('')
  const [mode, setMode] = useState<Mode>('local')
  const [models, setModels] = useState({ chatgpt: '', openrouter: DEFAULT_OPENROUTER_MODEL, ollama: '' })
  const [showWelcome, setShowWelcome] = useState(false)
  const [chatId, setChatId] = useState('')
  const [draft, setDraft] = useState('')
  const [scope, setScope] = useState<ContextSelection>(localScope)
  const [prior, setPrior] = useState<RecentTurns | null>(null)
  const [retainRecent, setRetainRecent] = useState(true)
  const [contextVersion, setContextVersion] = useState(0)
  const [failure, setFailure] = useState<Error | null>(null)
  const [pending, setPending] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const pendingEdit = useRef<TaskRequest | null>(null)
  const bindings = useRef(new Map<number, TaskApproval>())
  const settling = useRef(false)
  const [reviewing, setReviewing] = useState(false)
  // Only the native flow waits for a separate browser. Leaving the current
  // step or screen must prevent its eventual callback from interrupting edits.
  const onProviderScreen = data.setupStep === 'provider' || (!data.setupStep && page === 'connections')
  useLayoutEffect(() => {
    if (onProviderScreen) return () => signIn.current?.abort()
  }, [onProviderScreen])
  useLayoutEffect(() => {
    registerChatDraft(draft)
    return () => registerChatDraft('')
  }, [draft, registerChatDraft])

  useLayoutEffect(() => {
    if (replacementPending) {
      // Keep the text available to copy without carrying over context or redirect drafts.
      removeDrafts()
      changeContext(emptyScope, false)
      setFailure(null)
    }
    // A replacement with no draft can remount the chat immediately.
    return () => controller.current?.abort()
  }, [replacementPending])

  useEffect(() => {
    // Invalidate a review on its first observed change, even if the task
    // subsequently returns to the same visible status and schedule.
    if (pendingEdit.current && !taskUnchanged(data, pendingEdit.current)) pendingEdit.current = null
    for (const [index, item] of bindings.current) {
      if (!approvalValid(data, item.chatId, index, item.action, item)) bindings.current.delete(index)
    }
  }, [data])
  const chat = data.chats.find((item) => item.id === chatId)
  const label = providerNames[mode]
  const connected = status.chatgpt === 'ready' || status.openrouter === 'ready' || status.ollama === 'ready'

  function stop() {
    controller.current?.abort()
    pendingEdit.current = null
    controller.current = null
    setPending(false)
  }

  function changeContext(next: ContextSelection, retain: boolean) {
    stop()
    bindings.current.clear()
    setScope(replacementPending ? emptyScope : next)
    setPrior(null)
    setRetainRecent(retain)
    setContextVersion((version) => version + 1)
  }

  function select(next: Mode) {
    setFailure(null)
    setMode(next)
    changeContext(next === 'local' ? localScope : emptyScope, true)
  }

  function openChat(id = '', text = '') {
    if (replacementPending) return
    setChatId(id)
    setDraft(text)
    setFailure(null)
    changeContext(mode === 'local' ? localScope : emptyScope, true)
  }

  function setModel(provider: ProviderId, model: string) {
    if (models[provider] === model) return
    if (mode === provider) select(provider)
    setModels((current) => ({ ...current, [provider]: model }))
  }

  function updateStatus(next: ProviderStatus) {
    const active = (value: ProviderStatus) => value.chatgptAccounts.find((account) => account.active)?.id
    const changedAccount = active(status) !== active(next)
    if (changedAccount) setModels((current) => ({ ...current, chatgpt: '' }))
    if (mode !== 'local' && (next[mode] !== 'ready' || (mode === 'chatgpt' && changedAccount)))
      select('local')
    setStatus(next)
  }

  useEffect(() => {
    const saved = consumeDrafts()
    if (saved && (!saved.chatId || data.chats.some((item) => item.id === saved.chatId))) {
      setChatId(saved.chatId)
      setDraft(saved.draft)
      setBriefDraft(saved.briefDraft)
    }
    let alive = true
    void (async () => {
      let signedIn: ProviderId | null = null
      // ChatGPT may need to repeat authorization during callback completion.
      const retry =
        isMacApp() && new URLSearchParams(location.search).has('hq_callback') ? new AbortController() : null
      signIn.current = retry
      try {
        signedIn = await finishProviderLogin(retry?.signal, () => {
          if (alive && retry && !retry.signal.aborted) {
            // A callback starts at / and restores the hash without a navigation
            // event. Keep the second browser prompt and its cancel action visible.
            if (!data.setupStep) go('connections')
            setWaitingForBrowser(true)
          }
        })
      } catch (error) {
        if (alive) {
          setConnectionError(signInMessage(error))
          if (!data.setupStep && !retry?.signal.aborted) go('connections')
        }
      } finally {
        if (alive && retry) {
          signIn.current = null
          setWaitingForBrowser(false)
        }
      }
      if (!alive) return
      const current = await getProviderStatus()
      if (!alive) return
      setStatus(current)
      setBusy(false)
      if (signedIn && current[signedIn] === 'ready') {
        select(signedIn)
        if (!data.setupStep) go('connections')
        if (signedIn === 'chatgpt') {
          let seen = false
          try {
            seen = localStorage.getItem(welcomeKey) === '1'
          } catch {
            /* Show once per session. */
          }
          if (!seen) setShowWelcome(true)
        }
        toast(providerNames[signedIn] + ' connected')
      }
    })()
    return () => {
      alive = false
      signIn.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (page === 'chat' && prompt) {
      openChat('', prompt)
      clearPrompt()
    } else if (page === 'chat' && target && target !== chatId) {
      if (data.chats.some((item) => item.id === target)) openChat(target)
      else {
        openChat()
        toast('That chat is no longer saved. Open chat history to find another.')
        go('chat')
      }
    }
  }, [page, target, prompt, clearPrompt])

  useEffect(() => {
    if (chatId && !chat) openChat()
  }, [chatId, !!chat])

  // Only turns actually sent in this tab may be attached automatically.
  // A restored chat has to be selected explicitly in the context picker.
  const recent = useMemo(
    () => (prior ? recentTurns(prior, chat, workspaceText(data, scope, workspaceDay, chat)) : []),
    [prior, chat, data, scope, workspaceDay],
  )
  useEffect(() => {
    if (prior && !recent.length) setPrior((saved) => (saved === prior ? null : saved))
  }, [prior, recent])

  async function send(text: string, retry = false) {
    const question = text.trim()
    const last = chat?.messages.at(-1)
    if (
      replacementPending ||
      !question ||
      (retry && (last?.role !== 'user' || last.content !== question)) ||
      (chatId && !chat) ||
      controller.current ||
      settling.current ||
      question.length > 8000 ||
      (mode !== 'local' && (status[mode] !== 'ready' || busy)) ||
      !ensureCurrent()
    )
      return
    if ((chat?.messages.length ?? 0) > 4998) {
      setFailure(new Error('This conversation is full. Start a new chat to continue.'))
      return
    }
    const id = chat?.id || uid()
    const now = new Date()
    const today = dateKey(now)
    const source = scopeLabel(scope)
    const requested = taskRequest(question, data, now, scope, mode !== 'local')
    const correction = typeof requested === 'string' ? requested : ''
    const edit = requested && typeof requested !== 'string' ? requested : undefined
    const remote = mode !== 'local' && !correction
    const context = remote ? workspaceText(data, scope, today, chat) : ''
    const previous = remote && prior?.context === context ? recent : []
    const userMessage: Chat['messages'][number] = {
      role: 'user',
      content: question,
      provider: mode,
      scope: source,
    }
    const index = (chat?.messages.length || 0) - (retry ? 1 : 0)
    const requestChat: Chat = {
      id,
      title: chat?.title ?? textSlice(question.replace(/\s+/g, ' '), 0, 76),
      updated: now.toISOString(),
      messages: [...(chat?.messages.slice(0, index) ?? []), userMessage],
    }
    let started = false
    update((draft) => {
      const position = draft.chats.findIndex((item) => item.id === id)
      const current = draft.chats[position]
      if (!sameTranscript(chat, current)) return
      if (remote && workspaceText(draft, scope, today, current) !== context) return
      if (current) draft.chats[position] = requestChat
      else draft.chats.unshift(requestChat)
      started = true
    })
    if (!started) return
    const active = new AbortController()
    controller.current = active
    pendingEdit.current = edit ?? null
    setPending(true)
    setFailure(null)
    setChatId(id)
    if (!retry) setDraft('')
    try {
      const result = correction
        ? reply(correction)
        : mode === 'local'
          ? edit
            ? taskReview(edit)
            : localReply(question, data, now, scope)
          : readReply(
              await askProvider(
                mode,
                providerMessages(
                  question,
                  today,
                  timeOf(now.getHours() * 60 + now.getMinutes()),
                  context,
                  previous,
                  mode === 'ollama',
                  edit?.wire,
                ),
                active.signal,
                models[mode] || undefined,
                mode === 'chatgpt' ? status.chatgptAccounts.find((account) => account.active)?.id : undefined,
              ),
              edit,
            )
      if (active.signal.aborted || !ensureCurrent()) return
      const response: Chat['messages'][number] = {
        role: 'assistant',
        content: textSlice(result.content, 0, 40_000),
        provider: correction ? 'local' : mode,
        scope: source,
        proposal: result.actions.length ? { state: 'pending', actions: result.actions } : undefined,
      }
      let accepted: Chat | undefined
      update((draft) => {
        const thread = draft.chats.find((item) => item.id === id)
        if (!thread || !sameTranscript(requestChat, thread)) return
        if (
          edit &&
          pendingEdit.current === edit &&
          result.actions.some(isEdit) &&
          taskUnchanged(draft, edit)
        ) {
          bindings.current.set(index + 1, { ...edit, chatId: id, index: index + 1 })
        }
        thread.messages.push(response)
        thread.updated = new Date().toISOString()
        accepted = thread
      })
      if (accepted && remote && retainRecent && !scope.sources.includes('history'))
        setPrior({
          chat: accepted,
          context,
          messages: [...previous, ...conversation([userMessage, response])].slice(-10),
        })
    } catch (error) {
      if (active.signal.aborted) return
      if (
        error instanceof ProviderError &&
        [
          'signed_out',
          'offline',
          'account_changed',
          'plan_disabled',
          'ollama_changed',
          'ollama_disconnected',
          'ollama_offline',
        ].includes(error.code)
      ) {
        const current = await getProviderStatus()
        if (active.signal.aborted) return
        updateStatus(current)
      }
      setFailure(safeError(error))
    } finally {
      if (controller.current === active) {
        pendingEdit.current = null
        controller.current = null
        setPending(false)
      }
    }
  }

  function reviewTarget(index: number, action: TaskEdit) {
    const binding = bindings.current.get(index)
    return approvalValid(data, chatId, index, action, binding) ? binding : undefined
  }

  async function review(index: number, expected: Action[], apply: boolean) {
    if (replacementPending || settling.current || controller.current) return
    settling.current = true
    setReviewing(true)
    const binding = bindings.current.get(index)
    try {
      const committed = await guardedUpdate(
        (draft) => {
          if (apply && binding && binding !== bindings.current.get(index)) return false
          return settleProposal(draft, chatId, index, expected, apply, uid, new Date(), binding)
        },
        apply
          ? 'Applied ' + expected.length + (expected.length === 1 ? ' change' : ' changes') + ' from Chat'
          : undefined,
        'chat',
      )
      if (committed) setPrior(null)
      else toast('Couldn’t save that review. Check for workspace changes and try again.')
    } finally {
      if (binding && binding === bindings.current.get(index)) bindings.current.delete(index)
      settling.current = false
      setReviewing(false)
    }
  }

  function removeChat(id: string) {
    if (replacementPending) return
    if (id === chatId) {
      openChat()
      go('chat')
    }
    update((data) => {
      data.chats = data.chats.filter((item) => item.id !== id)
    })
    toast('Chat deleted')
  }

  async function connection(
    action: 'connect' | 'disconnect' | 'forget' | 'refresh',
    provider: ProviderId,
    accountId?: string,
  ) {
    if (busy || (action === 'connect' && (replacementPending || !ensureCurrent()))) return
    setConnectionError('')
    setBusy(true)
    try {
      if (action === 'connect') {
        stop()
        if (chatId || draft || briefDraft) {
          try {
            sessionStorage.setItem(
              draftKey,
              JSON.stringify({ chatId, draft, briefDraft, savedAt: Date.now() }),
            )
          } catch {
            throw new ProviderError('storage')
          }
        }
        if (isMacApp()) {
          signIn.current = new AbortController()
          setWaitingForBrowser(true)
        }
        await connectProvider(provider, accountId, signIn.current?.signal)
        return
      }
      if (action !== 'refresh') {
        if (mode === provider) select('local')
        if (action === 'forget') await forgetChatgptRegistration(accountId)
        else await disconnectProvider(provider, accountId)
        toast(
          action === 'forget'
            ? 'ChatGPT account forgotten on this device'
            : providerNames[provider] + ' disconnected',
        )
      }
    } catch (error) {
      if (action === 'connect') removeDrafts()
      setConnectionError(action === 'connect' ? signInMessage(error) : safeError(error).message)
    } finally {
      if (action === 'connect') {
        signIn.current = null
        setWaitingForBrowser(false)
      } else updateStatus(await getProviderStatus())
      setBusy(false)
    }
  }

  async function discoverOllama() {
    setBusy(true)
    setConnectionError('')
    try {
      await connectProvider('ollama')
      const installed = await getOllamaModels()
      const next = await getProviderStatus()
      if (next.ollama !== 'ready') throw new ProviderError('ollama_offline')
      setModel('ollama', installed[0].id)
      updateStatus(next)
      return installed
    } finally {
      setBusy(false)
    }
  }

  function welcomeDone() {
    try {
      localStorage.setItem(welcomeKey, '1')
    } catch {
      /* Browser storage may be disabled. */
    }
    setShowWelcome(false)
  }

  return {
    mode,
    label,
    connected,
    status,
    busy,
    cancelSignIn: waitingForBrowser ? () => signIn.current?.abort() : null,
    connectionError,
    connection,
    select,
    showWelcome,
    welcomeDone,
    models,
    setModel,
    discoverOllama,
    chat,
    openChat,
    removeChat,
    resetChat: () => {
      removeDrafts()
      openChat()
    },
    draft,
    setDraft,
    pending,
    failure,
    scope,
    changeContext,
    contextVersion,
    retainRecent,
    recent,
    send,
    stop,
    reviewing,
    reviewTarget,
    review,
  }
}

const Assistant = createContext<ReturnType<typeof useRuntime> | null>(null)
export function useAssistant() {
  const state = useContext(Assistant)
  if (!state) throw new Error('Missing assistant provider')
  return state
}

export function AssistantProvider({ children }: { children: ReactNode }) {
  const state = useRuntime()
  return (
    <Assistant.Provider value={state}>
      {children}
      {state.showWelcome && (
        <Dialog title="You’re using your ChatGPT plan" onClose={state.welcomeDone}>
          <div className="hq-ai-copy">
            <p>
              Eligible requests in Headquarters use your ChatGPT plan or credits. You can check your usage and
              limits at any time.
            </p>
            <ManageUsage />
            <div className="actions">
              <button className="btn primary" onClick={state.welcomeDone}>
                Got it
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </Assistant.Provider>
  )
}

export function ManageUsage({ primary = false }: { primary?: boolean }) {
  return (
    <a
      className={primary ? 'btn primary' : 'hq-ai-link'}
      href="https://chatgpt.com/settings/usage"
      target="_blank"
      rel="noopener noreferrer"
    >
      Manage usage <ExternalLink size={13} aria-hidden />
    </a>
  )
}

export function AssistantStatus({ children }: { children?: ReactNode }) {
  const { mode } = useAssistant()
  return mode === 'chatgpt' ? (
    <span className="hq-ai-usage">
      <span>Using ChatGPT plan</span>
      <ManageUsage />
    </span>
  ) : (
    children
  )
}
