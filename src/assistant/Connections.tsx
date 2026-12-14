import { SourceConnections } from '../SourceDialog'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Check, Cpu, Download, ExternalLink, Monitor, RotateCw } from 'lucide-react'
import { useHQ } from '../store'
import { isMacApp } from '../desktop'
import { Dialog, PageTitle } from '../ui'
import {
  DEFAULT_OPENROUTER_MODEL,
  getChatgptModels,
  getOllamaModels,
  isValidRouterModel,
  ProviderError,
} from '../providers'
import type { ProviderId } from '../providers'
import { ManageUsage, providerNames, useAssistant } from './runtime'
import type { Mode } from './runtime'

function SignIn({ onClick }: { onClick: () => void }) {
  const { busy } = useAssistant()
  return (
    <button className="hq-ai-signin" onClick={onClick} disabled={busy}>
      <img src="/chatgpt-logo-white.svg" width="21" height="21" alt="" />
      Continue with ChatGPT
    </button>
  )
}

function External({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="hq-ai-link" href={href} target="_blank" rel="noopener noreferrer">
      {children} <ExternalLink size={13} aria-hidden />
    </a>
  )
}

function Setup({ close, ollama }: { close: () => void; ollama?: boolean }) {
  const { go, data } = useHQ()
  const { status, busy, connection } = useAssistant()
  return (
    <Dialog title={ollama ? 'Set up Ollama' : 'Set up ChatGPT'} onClose={close}>
      <div className="hq-ai-copy">
        <p>
          {ollama ? 'Ollama' : 'ChatGPT plan sign-in'} needs the Headquarters companion on your own computer.
        </p>
        <ol>
          <li>
            Install <External href="https://nodejs.org/en/download">Node.js</External> 22.18 or later, then
            download and unzip Headquarters.
          </li>
          <li>Run the Start script for your system. Use .command on Mac, .cmd on Windows or .sh on Linux.</li>
          {ollama && (
            <li>
              Open <External href="https://ollama.com/download">Ollama</External> with a local chat model
              installed.
            </li>
          )}
          <li>
            Open <b>http://127.0.0.1:4317</b> and{' '}
            {ollama ? 'connect Ollama' : 'choose “Continue with ChatGPT”'} in Connections.
          </li>
        </ol>
        <p className="muted">
          The local app has separate browser storage. To take your data with you,{' '}
          {data.setupStep ? (
            'export a backup in Settings'
          ) : (
            <button className="hq-ai-link" onClick={() => go('settings')}>
              export a backup in Settings
            </button>
          )}{' '}
          and restore it in the local app.
        </p>
        <div className="actions">
          {location.hostname === '127.0.0.1' ? (
            <button
              className="btn"
              disabled={busy}
              onClick={async () => {
                await connection('refresh', 'chatgpt')
                close()
              }}
            >
              <RotateCw size={15} aria-hidden />
              Check again
            </button>
          ) : (
            <button className="btn" onClick={close}>
              Cancel
            </button>
          )}
          <a className="btn primary" download href="/Headquarters.zip">
            <Download size={15} aria-hidden />
            Download Headquarters
          </a>
        </div>
        {!ollama && status.chatgpt === 'unsupported' && (
          <p role="alert">This companion doesn’t support plan sign-in. Install the latest version.</p>
        )}
      </div>
    </Dialog>
  )
}

function RouterLogin({ close }: { close: () => void }) {
  const { busy, connection } = useAssistant()
  return (
    <Dialog title="Connect OpenRouter" onClose={close}>
      <div className="hq-ai-copy">
        <p>
          Your messages and selected context go to OpenRouter and a third-party model provider. Their privacy
          policies apply.
        </p>
        <p>
          The default free route uses different models depending on availability. Other models can spend your
          OpenRouter credits. Check your key limit before authorizing.
        </p>
        <p className="muted">
          Headquarters keeps the key in memory until you reload or {isMacApp() ? 'quit' : 'close this page'}.
          Disconnecting here clears it locally. Revoke access in{' '}
          <External href="https://openrouter.ai/settings/keys">OpenRouter keys</External>.
        </p>
        <div className="actions">
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={busy}
            onClick={() => {
              close()
              void connection('connect', 'openrouter')
            }}
          >
            Continue to OpenRouter
          </button>
        </div>
      </div>
    </Dialog>
  )
}

function ModelChoice({ provider, close }: { provider: ProviderId; close: () => void }) {
  const { models, setModel } = useAssistant()
  const [model, setValue] = useState(models[provider])
  const [choices, setChoices] = useState<{ id: string; name: string }[]>([])
  const [status, setStatus] = useState('')
  const router = provider === 'openrouter'
  useEffect(() => {
    if (router) return
    let mounted = true
    setStatus('Checking available models…')
    getChatgptModels()
      .then((response) => {
        if (mounted) {
          setChoices(response)
          setStatus(response.length ? '' : 'No additional models are available.')
        }
      })
      .catch((error) => {
        if (mounted) setStatus(error instanceof ProviderError ? error.message : 'Couldn’t load models.')
      })
    return () => {
      mounted = false
    }
  }, [router])
  const valid = router ? isValidRouterModel(model) : !model || choices.some((row) => row.id === model)
  return (
    <Dialog title={providerNames[provider] + ' model'} onClose={close}>
      <form
        className="hq-ai-copy"
        onSubmit={(event) => {
          event.preventDefault()
          if (valid) {
            setModel(provider, model.trim())
            close()
          }
        }}
      >
        {router ? (
          <>
            <label className="field">
              OpenRouter model ID
              <input
                value={model}
                maxLength={160}
                spellCheck={false}
                autoComplete="off"
                required
                placeholder={DEFAULT_OPENROUTER_MODEL}
                onChange={(event) => setValue(event.target.value)}
              />
            </label>
            {!valid && <p role="alert">Use an ID in the form provider/model.</p>}
            <p>
              <External href="https://openrouter.ai/models">Browse models and prices</External>. Paid models
              can spend your credits. The free route can use different providers for each request.
            </p>
            <button className="hq-ai-link" type="button" onClick={() => setValue(DEFAULT_OPENROUTER_MODEL)}>
              Use the free route
            </button>
          </>
        ) : (
          <>
            <label className="field">
              ChatGPT model
              <select value={model} onChange={(event) => setValue(event.target.value)}>
                <option value="">Automatic</option>
                {choices.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </select>
            </label>
            {status && <p role="status">{status}</p>}
            <p>Eligible requests use your ChatGPT plan or credits.</p>
            <ManageUsage />
          </>
        )}
        <p className="muted">
          This choice lasts until you reload. Changing models clears the context selection for your next
          message.
        </p>
        <div className="actions">
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={!valid}>
            Save model
          </button>
        </div>
      </form>
    </Dialog>
  )
}

function Accounts({ close }: { close: () => void }) {
  const { busy, status, connection } = useAssistant()
  const accounts = status.chatgptAccounts
  const [id, setId] = useState(accounts.find((item) => item.active)?.id ?? accounts[0]?.id ?? 'new')
  const [confirm, setConfirm] = useState(false)
  const account = accounts.find((item) => item.id === id)
  function change(action: 'connect' | 'disconnect' | 'forget') {
    close()
    void connection(action, 'chatgpt', id)
  }
  if (confirm && account)
    return (
      <Dialog title="Forget this ChatGPT account?" onClose={close}>
        <div className="hq-ai-copy">
          <p>
            This removes the saved registration for <b>{account.label}</b> from this computer. To use it
            again, add the account and sign in.
          </p>
          <div className="actions">
            <button className="btn" onClick={() => setConfirm(false)}>
              Cancel
            </button>
            <button disabled={busy} className="btn danger" onClick={() => change('forget')}>
              Forget account
            </button>
          </div>
        </div>
      </Dialog>
    )
  return (
    <Dialog title="Manage ChatGPT" onClose={close}>
      <div className="hq-ai-copy">
        <label className="field">
          ChatGPT account
          <select value={id} onChange={(event) => setId(event.target.value)}>
            {accounts.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
                {item.active ? ' (active)' : ''}
              </option>
            ))}
            <option value="new">Add account…</option>
          </select>
        </label>
        {account && (
          <>
            <p>
              {account.signedIn ? 'Signed in' : 'Signed out'} · <ManageUsage />
            </p>
            <p className="muted">
              Disconnect to sign out and keep the registration for later. Forget removes the registration from
              this computer.
            </p>
            <div className="hq-ai-row-controls">
              {account.signedIn && (
                <button className="btn" disabled={busy} onClick={() => change('disconnect')}>
                  Disconnect
                </button>
              )}
              <button className="btn danger" disabled={busy} onClick={() => setConfirm(true)}>
                Forget account
              </button>
            </div>
          </>
        )}
        {(!account?.active || !account.signedIn) && (
          <>
            <p>
              Use your ChatGPT plan or credits for eligible requests. OpenAI will ask you to confirm the
              account.
            </p>
            <SignIn onClick={() => change('connect')} />
          </>
        )}
      </div>
    </Dialog>
  )
}

function OllamaDialog({ close, setup }: { close: () => void; setup: boolean }) {
  const { busy, discoverOllama, status, select, setModel, models } = useAssistant()
  const { go } = useHQ()
  const [connected] = useState(status.ollama === 'ready')
  const [choices, setChoices] = useState<{ id: string; name: string }[]>([])
  const [choice, setChoice] = useState(models.ollama)
  const [error, setError] = useState('')
  useEffect(() => {
    if (connected)
      void getOllamaModels()
        .then(setChoices)
        .catch(() => setError('Check installed models to reconnect.'))
  }, [connected])

  async function discover() {
    setError('')
    try {
      const installed = await discoverOllama()
      setChoices(installed)
      setChoice(installed[0].id)
    } catch (error) {
      setError(
        error instanceof ProviderError ? error.message : 'Couldn’t check for local models. Please try again.',
      )
    }
  }

  function useChoice() {
    setModel('ollama', choice)
    select('ollama')
    close()
    if (!setup) go('chat')
  }

  return (
    <Dialog title={connected ? 'Ollama model' : 'Connect Ollama'} onClose={close}>
      <div className="hq-ai-copy">
        {choices.length > 0 ? (
          <>
            <label className="field">
              Installed model
              <select value={choice} onChange={(event) => setChoice(event.target.value)}>
                {choices.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.name}
                  </option>
                ))}
              </select>
            </label>
            <p className="muted">
              This model runs on your computer. Choose what to share under Add context in Chat. Reloading
              clears this connection.
            </p>
          </>
        ) : (
          <>
            <p>
              Headquarters will check the models installed on this computer. It won’t download models or
              contact a cloud provider.
            </p>
            <p className="muted">
              Open <External href="https://ollama.com/download">Ollama</External> with a local chat model
              installed. For extra assurance,{' '}
              <External href="https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features">
                disable Ollama cloud features
              </External>
              .
            </p>
            {error && <p role="alert">{error}</p>}
            {busy && <p role="status">Checking installed models…</p>}
          </>
        )}
        <div className="actions">
          <button className="btn" onClick={close}>
            Cancel
          </button>
          {choices.length > 0 ? (
            <button className="btn primary" disabled={busy || !choice} onClick={useChoice}>
              {setup ? 'Select model' : 'Use in chat'}
            </button>
          ) : (
            <button className="btn primary" disabled={busy} onClick={discover}>
              {error ? 'Retry' : 'Check installed models'}
            </button>
          )}
        </div>
      </div>
    </Dialog>
  )
}

function Row({ id, children, detail }: { id: Mode; children: ReactNode; detail: ReactNode }) {
  const Heading = useHQ().data.setupStep ? 'h2' : 'h3'
  return (
    <div className="hq-ai-row" role="group" aria-label={providerNames[id]}>
      <div className={'hq-ai-logo hq-ai-logo-' + id} aria-hidden>
        {id === 'local' ? (
          <Monitor size={20} />
        ) : id === 'ollama' ? (
          <Cpu size={20} />
        ) : id === 'chatgpt' ? (
          <img src="/chatgpt-logo-white.svg" alt="" width="21" height="21" />
        ) : (
          <img src="/openrouter.svg" width="24" alt="" />
        )}
      </div>
      <div className="hq-ai-provider">
        <Heading>{providerNames[id]}</Heading>
        <div className="muted">{detail}</div>
      </div>
      <div className="hq-ai-row-controls">{children}</div>
    </div>
  )
}

type Panel =
  'setup' | 'ollama-setup' | 'ollama' | 'openrouter' | 'accounts' | 'chatgpt-model' | 'router-model'

export function Connections({ children, setup = false }: { children?: ReactNode; setup?: boolean }) {
  const { go } = useHQ()
  const { mode, models, connection, connectionError, busy, select, status, cancelSignIn } = useAssistant()
  const [panel, setPanel] = useState<Panel | null>(null)
  const close = () => setPanel(null)
  const alert = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (connectionError && !busy && document.activeElement === document.body) alert.current?.focus()
  }, [connectionError, busy])
  const needsSetup = status.chatgpt === 'offline' || status.chatgpt === 'unsupported'
  const ready = status.chatgpt === 'ready'
  const routerReady = status.openrouter === 'ready'
  const ollamaReady = status.ollama === 'ready'
  const activeAccount = status.chatgptAccounts.find((item) => item.active)
  const native = isMacApp()
  const unreachable =
    'Headquarters couldn’t reach its built-in companion. Quit and reopen Headquarters, then try again.'
  function setupButton(ollama = false) {
    return native ? (
      <button className="btn" disabled={busy} onClick={() => void connection('refresh', 'chatgpt')}>
        <RotateCw size={15} aria-hidden />
        Check again
      </button>
    ) : (
      <button className="btn" disabled={busy} onClick={() => setPanel(ollama ? 'ollama-setup' : 'setup')}>
        {ollama ? 'Set up Ollama' : 'Set up ChatGPT'}
      </button>
    )
  }
  function useButton(id: Mode) {
    if (setup && mode === id)
      return (
        <span role="status" className="hq-ai-selected">
          <Check size={15} aria-hidden />
          Selected
        </span>
      )
    return mode === id ? (
      <button className="btn" disabled={busy} onClick={() => go('chat')}>
        <Check size={15} aria-hidden />
        Open chat
      </button>
    ) : (
      <button
        className="btn"
        disabled={busy}
        onClick={() => {
          select(id)
          if (!setup) go('chat')
        }}
      >
        {setup ? 'Select' : 'Use in chat'}
      </button>
    )
  }
  return (
    <div className={setup ? 'hq-ai-connections hq-ai-setup' : 'hq-ai-connections'}>
      {!setup && <PageTitle title="Connections" />}
      {!setup && <SourceConnections />}
      <section
        aria-labelledby={setup ? undefined : 'hq-ai-heading'}
        aria-label={setup ? 'AI providers' : undefined}
      >
        {!setup && (
          <>
            <h2 id="hq-ai-heading">AI providers</h2>
            <p className="muted">
              Choose who answers in Chat. You control the context shared with each provider.
            </p>
          </>
        )}
        {cancelSignIn && (
          <div className="hq-ai-row-controls">
            <p role="status">Sign in through your browser, then return here.</p>
            <button className="btn" onClick={cancelSignIn}>
              Cancel sign-in
            </button>
          </div>
        )}
        {connectionError && (
          <div className="hq-ai-alert" role="alert" ref={alert} tabIndex={-1}>
            {connectionError}
          </div>
        )}
        <div className="panel hq-ai-provider-list">
          <Row
            id="local"
            detail={
              mode === 'local'
                ? setup
                  ? 'Works on this device'
                  : 'Active · Works on this device'
                : 'Available offline for planning'
            }
          >
            {useButton('local')}
          </Row>
          <Row
            id="chatgpt"
            detail={
              busy ? (
                'Checking connection…'
              ) : needsSetup ? (
                native ? (
                  status.chatgpt === 'unsupported' ? (
                    'Update Headquarters to use ChatGPT plan sign-in.'
                  ) : (
                    unreachable
                  )
                ) : (
                  'Requires the local companion on your computer'
                )
              ) : ready ? (
                <>
                  <div>
                    {mode === 'chatgpt' ? 'Using ChatGPT plan' : 'Connected'}
                    {activeAccount && ' · ' + activeAccount.label}
                  </div>
                  <ManageUsage />{' '}
                  <button className="hq-ai-link" onClick={() => setPanel('chatgpt-model')}>
                    Model · {models.chatgpt || 'Automatic'}
                  </button>
                </>
              ) : (
                'Sign in to use your ChatGPT plan or credits'
              )
            }
          >
            {needsSetup ? (
              setupButton()
            ) : ready ? (
              useButton('chatgpt')
            ) : (
              <SignIn onClick={() => void connection('connect', 'chatgpt')} />
            )}
            {status.hasChatgptRegistration && (
              <button className="btn" disabled={busy} onClick={() => setPanel('accounts')}>
                Manage
              </button>
            )}
          </Row>
          <Row
            id="openrouter"
            detail={
              routerReady ? (
                <>
                  <div>
                    {mode === 'openrouter' ? 'Active' : 'Connected'} ·{' '}
                    {native ? 'Until you reload or quit' : 'Until this page reloads'}
                  </div>
                  <button className="hq-ai-link" disabled={busy} onClick={() => setPanel('router-model')}>
                    Model · {models.openrouter}
                  </button>
                </>
              ) : (
                'Sign in for free and paid third-party models'
              )
            }
          >
            {routerReady ? (
              <>
                {useButton('openrouter')}
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => void connection('disconnect', 'openrouter')}
                >
                  Disconnect
                </button>
              </>
            ) : (
              <button className="btn" disabled={busy} onClick={() => setPanel('openrouter')}>
                Connect
              </button>
            )}
          </Row>
          <Row
            id="ollama"
            detail={
              native && status.ollama === 'offline' ? (
                busy ? (
                  'Checking connection…'
                ) : (
                  unreachable
                )
              ) : ollamaReady ? (
                <>
                  <div>
                    {mode === 'ollama' ? 'Active' : 'Connected'} · {models.ollama}
                  </div>
                  <button className="hq-ai-link" disabled={busy} onClick={() => setPanel('ollama')}>
                    Change model
                  </button>
                </>
              ) : (
                'Use a model installed on this computer.'
              )
            }
          >
            {status.ollama === 'offline' ? (
              setupButton(true)
            ) : ollamaReady ? (
              <>
                {useButton('ollama')}
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => void connection('disconnect', 'ollama')}
                >
                  Disconnect
                </button>
              </>
            ) : (
              <button className="btn" disabled={busy} onClick={() => setPanel('ollama')}>
                Connect
              </button>
            )}
          </Row>
        </div>
        {routerReady && (
          <p className="muted">
            Disconnecting clears {native ? 'the key from this app' : 'this tab’s key'}. Revoke it separately
            in <External href="https://openrouter.ai/settings/keys">OpenRouter keys</External>.
          </p>
        )}
      </section>
      {children}
      {(panel === 'setup' || panel === 'ollama-setup') && (
        <Setup close={close} ollama={panel === 'ollama-setup'} />
      )}
      {panel === 'ollama' && <OllamaDialog close={close} setup={setup} />}
      {panel === 'openrouter' && <RouterLogin close={close} />}
      {panel === 'accounts' && <Accounts close={close} />}
      {(panel === 'router-model' || panel === 'chatgpt-model') && (
        <ModelChoice provider={panel === 'router-model' ? 'openrouter' : 'chatgpt'} close={close} />
      )}
    </div>
  )
}
