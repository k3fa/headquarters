import { useEffect, useState, type FormEvent } from 'react'
import { ChevronRight, Download, Pencil, Plus } from 'lucide-react'
import type { Entry, Goal } from '../types'
import { useHQ } from '../store'
import { useRecordConflict } from '../recordConflict'
import { Dialog, PageTitle } from '../ui'
import { download, uid } from '../utils'
import { leadershipMarkdown } from './export'
import { includesQuery, progress, removeEntry, removeGoal } from './logic'
import { Milestones } from './Milestones'
import { TaskLink } from './TaskLink'
import { Back, DateText, Empty, Filters, FormActions, Progress, SearchBox, TitleField } from './shared'

const sections = ['Goals', 'Reflections', 'Notes'] as const
type Section = (typeof sections)[number]
type Kind = NonNullable<Entry['kind']>
type NoteDialog = { entry?: Entry; kind: Kind; goalId?: string }

function notebookSection(kind?: Kind): Section {
  return kind === 'Reflection' ? 'Reflections' : 'Notes'
}

export function Leadership() {
  const { data, target, today, go } = useHQ()
  const [section, setSection] = useState<Section>('Goals')
  const [query, setQuery] = useState('')
  const [goalDialog, setGoalDialog] = useState<{ id?: string } | null>(null)
  const [noteDialog, setNoteDialog] = useState<NoteDialog | null>(null)
  const [revision, setRevision] = useState(0)
  const goal = data.goals.find((item) => item.id === target)
  const routed = data.entries.find((item) => item.id === target)
  const [opened, setOpened] = useState(routed)
  useEffect(() => {
    if (!target || routed || goal) setOpened(routed)
  }, [target, routed, goal])
  const targetEntry = routed ?? (opened?.id === target ? opened : undefined)

  useEffect(() => {
    if (target) window.scrollTo({ top: 0 })
    if (targetEntry) setSection(notebookSection(targetEntry.kind))
  }, [target, targetEntry])

  const isGoals = section === 'Goals'
  const kind = section === 'Reflections' ? 'Reflection' : 'Note'
  const label = isGoals ? 'Goal' : kind
  const goals = data.goals.filter((item) =>
    includesQuery(query, item.title, ...item.milestones.map((step) => step.title)),
  )
  const entries = data.entries
    .filter((item) => {
      const linked = data.goals.find((g) => g.id === item.goalId)
      return goal
        ? item.goalId === goal.id
        : notebookSection(item.kind) === section &&
            includesQuery(query, item.title, item.text, item.nextAction, linked?.title ?? '')
    })
    .sort((a, b) => b.date.localeCompare(a.date))
  const anyResults = isGoals ? goals.length > 0 : entries.length > 0
  const editing = targetEntry ? { entry: targetEntry, kind: targetEntry.kind || 'Note' } : noteDialog

  function add() {
    if (isGoals) setGoalDialog({})
    else setNoteDialog({ kind })
  }
  function reload() {
    setRevision((value) => value + 1)
  }
  function edit(entry: Entry) {
    setNoteDialog({ entry, kind: entry.kind || 'Note' })
  }
  function closeEntry(savedKind?: Kind) {
    if (savedKind && !goal) {
      setSection(notebookSection(savedKind))
      setQuery('')
    }
    if (targetEntry) go('leadership')
    setNoteDialog(null)
  }
  function exportNotebook() {
    download('leadership-' + today + '.md', leadershipMarkdown(data), 'text/markdown')
  }

  // Keep an open editor mounted if a different tab deletes its parent or record.
  if (target && !goal && !editing && !goalDialog)
    return (
      <div className="ws">
        <PageTitle title="Leadership" />
        <Empty title="Item unavailable" label="Back to Leadership" action={() => go('leadership')} />
      </div>
    )

  return (
    <div className="ws">
      {goal ? (
        <>
          <Back label="Leadership" onClick={() => go('leadership')} />
          <PageTitle title={goal.title}>
            <button type="button" className="btn" onClick={() => setGoalDialog({ id: goal.id })}>
              <Pencil size={15} aria-hidden />
              Edit goal
            </button>
          </PageTitle>
          <div className="ws-summary">
            <div className="ws-meta">
              <Progress value={progress(goal, data.tasks)} />
              {goal.date && (
                <span>
                  Target <DateText date={goal.date} />
                </span>
              )}
            </div>
            <TaskLink
              page="leadership"
              title={goal.title}
              due={goal.date}
              resolve={(draft) => draft.goals.find((item) => item.id === goal.id)}
            />
          </div>
          <Milestones key={goal.id} owner={{ kind: 'goal', id: goal.id }} />
          <section className="ws-section">
            <div className="ws-section-title">
              <h2>Notebook</h2>
              <button
                type="button"
                className="btn"
                onClick={() => setNoteDialog({ kind: 'Note', goalId: goal.id })}
              >
                <Plus size={16} aria-hidden />
                Note
              </button>
            </div>
            {entries.length === 0 && <p className="muted">No notebook entries for this goal.</p>}
            {entries.map((entry) => (
              <NotebookRow key={entry.id} entry={entry} edit={edit} inGoal />
            ))}
          </section>
        </>
      ) : (
        <>
          <PageTitle title="Leadership">
            <button
              className="btn"
              type="button"
              onClick={exportNotebook}
              title="Download notebook as Markdown"
            >
              <Download size={16} aria-hidden />
              Export
            </button>
            {(anyResults || query) && (
              <button type="button" className="btn primary" onClick={add}>
                <Plus size={16} aria-hidden />
                {label}
              </button>
            )}
          </PageTitle>
          <div className="ws-toolbar">
            <Filters
              options={sections}
              label="Leadership notebook"
              value={section}
              onChange={(value) => {
                setSection(value)
                setQuery('')
              }}
            />
            <SearchBox label={'Search ' + section.toLowerCase()} value={query} onChange={setQuery} />
          </div>
          {!anyResults &&
            (query ? (
              <Empty
                title={'No matching ' + section.toLowerCase()}
                label="Clear search"
                action={() => setQuery('')}
              />
            ) : (
              <Empty
                title={'No ' + section.toLowerCase() + ' yet'}
                label={'New ' + label.toLowerCase()}
                action={add}
              />
            ))}
          <div className="ws-list">
            {isGoals
              ? goals.map((item) => {
                  const value = progress(item, data.tasks)
                  return (
                    <button
                      type="button"
                      key={item.id}
                      className="ws-goal-row"
                      onClick={() => go('leadership', item.id)}
                    >
                      <span className="ws-row-heading">
                        {item.title}
                        {value.nextTitle && <span className="ws-row-next">{value.nextTitle}</span>}
                      </span>
                      <Progress value={value} />
                      <span className="muted">
                        {item.date ? (
                          <>
                            Target <DateText date={item.date} />
                          </>
                        ) : (
                          'No target'
                        )}
                      </span>
                      <ChevronRight size={17} aria-hidden />
                    </button>
                  )
                })
              : entries.map((entry) => <NotebookRow key={entry.id} entry={entry} edit={edit} />)}
          </div>
        </>
      )}
      {goalDialog && (
        <EditGoal
          key={revision}
          goalId={goalDialog.id}
          onClose={() => setGoalDialog(null)}
          onReload={reload}
        />
      )}
      {editing && (
        <EditEntry
          key={(editing.entry?.id || '') + '@' + revision}
          {...editing}
          onClose={closeEntry}
          onReload={reload}
        />
      )}
    </div>
  )
}

function NotebookRow({
  entry,
  edit,
  inGoal,
}: {
  entry: Entry
  edit: (item: Entry) => void
  inGoal?: boolean
}) {
  const { data, go } = useHQ()
  const goal = data.goals.find((g) => g.id === entry.goalId)
  const parent = data.entries.find((note) => note.id === entry.parentId)
  return (
    <article className="ws-entry">
      <div className="ws-section-title">
        <h3>
          <button type="button" className="ws-step-title" onClick={() => edit(entry)}>
            {entry.title}
            <Pencil size={14} aria-hidden />
          </button>
        </h3>
        <span className="muted">
          <DateText date={entry.date} />
        </span>
      </div>
      {inGoal && <span className="muted">{entry.kind || 'Note'}</span>}
      {!inGoal && goal && (
        <button className="ws-link" type="button" onClick={() => go('leadership', goal.id)}>
          {goal.title}
        </button>
      )}
      {parent && (
        <button type="button" className="ws-link" onClick={() => edit(parent)}>
          Following up on “{parent.title}”
        </button>
      )}
      {entry.text && <p className="ws-text">{entry.text}</p>}
      {entry.nextAction && (
        <p className="ws-text">
          <strong>Next action</strong> · {entry.nextAction}
        </p>
      )}
      <TaskLink
        page="leadership"
        title={entry.nextAction || entry.title}
        resolve={(draft) => draft.entries.find((note) => note.id === entry.id)}
      />
    </article>
  )
}

function EditGoal({
  goalId,
  onClose,
  onReload,
}: {
  goalId?: string
  onClose: () => void
  onReload: () => void
}) {
  const { data, update, go, toast } = useHQ()
  const current = data.goals.find((item) => item.id === goalId)
  const [goal] = useState(current)
  const conflict = useRecordConflict(current, onClose, undefined, onReload)
  const [title, setTitle] = useState(goal?.title || '')
  const [date, setDate] = useState(goal?.date || '')
  const [error, setError] = useState('')

  function save(event: FormEvent) {
    event.preventDefault()
    if (!conflict.check()) return
    if (!title.trim()) return setError('Enter a goal title.')
    const id = goal?.id || uid()
    const fields = { title: title.trim(), date }
    update(
      (draft) => {
        const existing = draft.goals.find((item) => item.id === id)
        if (existing) Object.assign(existing, fields)
        else if (!goal) draft.goals.unshift({ id, ...fields, milestones: [] })
      },
      (goal ? 'Updated' : 'Created') + ' goal “' + fields.title + '”',
      'leadership',
    )
    onClose()
    if (!goal) go('leadership', id)
    toast(goal ? 'Goal saved.' : 'Goal created.')
  }
  function remove() {
    if (!goal || !conflict.check()) return
    update((draft) => removeGoal(draft, goal.id), 'Deleted goal “' + goal.title + '”', 'leadership')
    onClose()
    go('leadership')
    toast('Goal deleted.')
  }
  return (
    <Dialog title={goal ? 'Edit goal' : 'New goal'} onClose={conflict.dismiss}>
      <form className="ws-form" onSubmit={save}>
        <TitleField label="Goal" value={title} onChange={setTitle} />
        <label className="field">
          Target date
          <input type="date" max="9999-12-31" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        {conflict.notice}
        {!conflict.stale && (
          <FormActions
            onClose={conflict.dismiss}
            error={error}
            onDelete={goal && remove}
            warning="Delete this goal and its milestones? Your notebook entries and tasks will stay in place."
          />
        )}
      </form>
    </Dialog>
  )
}

function EditEntry({
  entry: openedEntry,
  goalId,
  kind,
  onClose,
  onReload,
}: NoteDialog & { onClose: (savedKind?: Kind) => void; onReload: () => void }) {
  const { data, today, update, toast } = useHQ()
  const current = data.entries.find((item) => item.id === openedEntry?.id)
  const [entry] = useState(current || openedEntry)
  const conflict = useRecordConflict(current, cancel, undefined, onReload)
  const [title, setTitle] = useState(entry?.title || '')
  const [text, setText] = useState(entry?.text || '')
  const [date, setDate] = useState(entry?.date || today)
  const [category, setCategory] = useState(entry?.kind || kind)
  const [linkedGoal, setLinkedGoal] = useState(entry?.goalId || goalId || '')
  const [nextAction, setNextAction] = useState(entry?.nextAction || '')
  const [error, setError] = useState('')

  function save(event: FormEvent) {
    event.preventDefault()
    if (!conflict.check()) return
    if (!title.trim()) return setError('Enter an entry title.')
    const fields = {
      title: title.trim(),
      text: text.trim(),
      date,
      kind: category,
      goalId: data.goals.some((item) => item.id === linkedGoal) ? linkedGoal : '',
      nextAction: nextAction.trim(),
    }
    update(
      (draft) => {
        const existing = draft.entries.find((note) => note.id === entry?.id)
        if (existing) Object.assign(existing, fields)
        else if (!entry) draft.entries.unshift({ ...fields, id: uid() })
      },
      (entry ? 'Updated ' : 'Added ') + category.toLowerCase() + ' “' + fields.title + '”',
      'leadership',
    )
    onClose(category)
    toast(category + ' saved.')
  }
  function remove() {
    if (!entry || !conflict.check()) return
    update((draft) => removeEntry(draft, entry.id), 'Deleted “' + entry.title + '”', 'leadership')
    onClose()
    toast('Entry deleted.')
  }
  function cancel() {
    onClose()
  }

  return (
    <Dialog title={(entry ? 'Edit ' : 'New ') + category.toLowerCase()} onClose={conflict.dismiss} wide>
      <form className="ws-form" onSubmit={save}>
        <TitleField value={title} onChange={setTitle} />
        <div className="form-grid">
          <label className="field">
            Type
            <select value={category} onChange={(e) => setCategory(e.target.value as Kind)}>
              <option>Note</option>
              <option>Reflection</option>
            </select>
          </label>
          <label className="field">
            Date
            <input
              type="date"
              max="9999-12-31"
              value={date}
              required
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
        </div>
        <label className="field">
          {category}
          <textarea rows={5} maxLength={20000} value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        {data.goals.length > 0 && (
          <label className="field">
            Goal
            <select value={linkedGoal} onChange={(e) => setLinkedGoal(e.target.value)}>
              <option value="">No goal</option>
              {data.goals.map((goal) => (
                <option key={goal.id} value={goal.id}>
                  {goal.title}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field">
          Next action
          <input maxLength={240} value={nextAction} onChange={(e) => setNextAction(e.target.value)} />
        </label>
        {conflict.notice}
        {!conflict.stale && (
          <FormActions
            error={error}
            onClose={conflict.dismiss}
            onDelete={entry && remove}
            warning="Delete this entry? Any linked task will stay in your work plan."
          />
        )}
      </form>
    </Dialog>
  )
}
