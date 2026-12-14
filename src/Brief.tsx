import { ArrowUp, Cable, ChevronDown, Sun } from 'lucide-react'
import { useMemo } from 'react'
import { useHQ } from './store'
import { useCalendarEvents, useSuggestions } from './plan/connected'
import { eventsOn, priorities } from './plan/logic'
import { PrioritiesPanel, SchedulePanel } from './plan'
import { AttentionPanel, FeedPanel } from './feed'
import { AssistantStatus, useAssistant } from './assistant'
export function Brief() {
  const { data, today, now, ask, go, ensureCurrent, replacementPending } = useHQ()
  const { label } = useAssistant()
  const { briefDraft: text, setBriefDraft: setText } = useHQ()
  const openCount = useMemo(
    () => priorities(data.tasks, today).filter((t) => t.status !== 'Done').length,
    [data.tasks, today],
  )
  const calendar = useCalendarEvents()
  const suggestions = useSuggestions(calendar)
  const events = useMemo(() => eventsOn(calendar, today).length, [calendar, today])
  const first = data.profile.name.trim().split(/\s+/)[0]
  const name = Array.from(first).length <= 20 ? first : ''
  const period = now.getHours() < 12 ? 'morning' : now.getHours() < 18 ? 'afternoon' : 'evening'
  const summary =
    !openCount && !events
      ? suggestions.length
        ? 'You have ' +
          suggestions.length +
          (suggestions.length === 1 ? ' suggestion' : ' suggestions') +
          ' for today.'
        : 'Your day is open. Add a task or event to get started.'
      : 'You have ' +
        (!openCount && suggestions.length
          ? suggestions.length + (suggestions.length === 1 ? ' suggestion' : ' suggestions')
          : openCount + (openCount === 1 ? ' priority' : ' priorities')) +
        ' and ' +
        events +
        (events === 1 ? ' event' : ' events') +
        ' today.'
  return (
    <div className="daybook">
      <section className="alpine" aria-label="Today">
        <div className="alpine-date">
          <Sun size={16} />
          {now.toLocaleDateString('en-US', {
            weekday: 'long',
            month: 'long',
            day: 'numeric',
            year: 'numeric',
          })}
        </div>
        <h1>
          Good {period}
          {name ? ', ' + name : ''}.
        </h1>
        <div className="alpine-summary">
          <AssistantStatus>{summary}</AssistantStatus>
        </div>
        <form
          className="hq-composer"
          onSubmit={(e) => {
            e.preventDefault()
            if (replacementPending || !ensureCurrent()) return
            if (text.trim()) {
              ask(text.trim())
              setText('')
            } else go('chat')
          }}
        >
          <img src="/hq-mark.svg" width="21" height="21" alt="" />
          <input
            aria-label="Ask HQ anything"
            placeholder="Ask HQ anything…"
            value={text}
            maxLength={8000}
            onChange={(e) => setText(e.target.value)}
          />
          <button
            type="button"
            className="provider-link"
            aria-label={'Choose AI provider, current provider is ' + label}
            title={label + ' · Connections'}
            onClick={() => go('connections')}
          >
            <span>{label}</span>
            <ChevronDown size={15} />
            <Cable size={18} />
          </button>
          <button className="hq-send" aria-label={text.trim() ? 'Review in AI chat' : 'Open AI chat'}>
            <ArrowUp size={19} strokeWidth={2.5} />
          </button>
        </form>
      </section>
      <div className="brief-grid">
        <PrioritiesPanel suggestions={suggestions} />
        <SchedulePanel calendar={calendar} />
      </div>
      <div className="brief-grid">
        <AttentionPanel />
        <FeedPanel />
      </div>
    </div>
  )
}
