import { useState, type FormEvent } from 'react'
import { CalendarRange, Pencil, Plus } from 'lucide-react'
import { useHQ } from '../store'
import { Dialog } from '../ui'
import { addDays, uid } from '../utils'
import { getOwner, milestoneDone, toggleMilestone, type Milestone, type Owner } from './logic'
import { milestoneDates } from './planning'
import { DateText, FormActions, TitleField } from './shared'
import { TaskLink } from './TaskLink'

function pageFor(owner: Owner) {
  return owner.kind === 'goal' ? 'leadership' : 'projects'
}

export function Milestones({ owner }: { owner: Owner }) {
  const { data, today, update, toast } = useHQ()
  const [editing, setEditing] = useState<Milestone | 'add' | 'plan' | null>(null)
  const item = getOwner(data, owner)
  if (!item) return null
  const steps = item.milestones
    .slice()
    .sort((a, b) => (a.date || '9999-12-31').localeCompare(b.date || '9999-12-31'))
  function toggle(step: Milestone, done: boolean) {
    let undo: ReturnType<typeof toggleMilestone>
    update(
      (draft) => {
        undo = toggleMilestone(draft, owner, step.id, done)
      },
      (done ? 'Completed' : 'Reopened') + ' “' + step.title + '”',
      pageFor(owner),
    )
    toast(done ? 'Milestone completed.' : 'Milestone reopened.', () => {
      if (undo) update(undo, 'Restored progress on “' + step.title + '”', pageFor(owner))
    })
  }
  function close() {
    setEditing(null)
  }

  return (
    <section className="ws-section">
      <div className="ws-section-title">
        <h2>Milestones</h2>
        <div className="ws-tools">
          <button type="button" className="btn" onClick={() => setEditing('plan')}>
            <CalendarRange size={16} aria-hidden />
            Reverse plan
          </button>
          <button type="button" className="btn" onClick={() => setEditing('add')}>
            <Plus size={16} aria-hidden />
            Milestone
          </button>
        </div>
      </div>
      {steps.length === 0 && <p className="muted">No milestones yet.</p>}
      {steps.map((step) => {
        const done = milestoneDone(step, data.tasks)
        return (
          <div className="ws-step" key={step.id}>
            <label className="ws-step-check">
              <input
                type="checkbox"
                checked={done}
                aria-label={'Complete ' + step.title}
                onChange={(event) => toggle(step, event.target.checked)}
              />
            </label>
            <button
              type="button"
              className="ws-step-title"
              onClick={() => setEditing(step)}
              aria-label={'Edit milestone ' + step.title}
            >
              <span className={done ? 'ws-done' : ''}>{step.title}</span>
              <Pencil size={14} aria-hidden />
            </button>
            <span className={step.date && step.date < today && !done ? 'ws-overdue' : 'muted'}>
              {step.date ? <DateText date={step.date} /> : 'No date'}
            </span>
            <div className="ws-step-task">
              <TaskLink
                title={step.title}
                due={step.date}
                page={pageFor(owner)}
                projectId={owner.kind === 'project' ? owner.id : undefined}
                resolve={(draft) => getOwner(draft, owner)?.milestones.find((m) => m.id === step.id)}
              />
            </div>
          </div>
        )
      })}
      {editing &&
        (editing === 'plan' ? (
          <ReversePlan
            owner={owner}
            deadline={'date' in item ? item.date : ''}
            existing={steps.length}
            onClose={close}
          />
        ) : (
          <EditMilestone owner={owner} step={editing === 'add' ? undefined : editing} onClose={close} />
        ))}
    </section>
  )
}

function EditMilestone({ owner, step, onClose }: { owner: Owner; step?: Milestone; onClose: () => void }) {
  const { today, update, toast } = useHQ()
  const [title, setTitle] = useState(step?.title || '')
  const [date, setDate] = useState(step?.date ?? today)
  const [error, setError] = useState('')
  function save(event: FormEvent) {
    event.preventDefault()
    if (!title.trim()) return setError('Enter a milestone title.')
    const fields = { title: title.trim(), date }
    update(
      (draft) => {
        const item = getOwner(draft, owner)
        if (!item) return
        if (!step) item.milestones.push({ ...fields, id: uid(), done: false })
        else {
          const target = item.milestones.find((m) => m.id === step.id)
          if (target) Object.assign(target, fields)
        }
      },
      (step ? 'Updated' : 'Added') + ' “' + fields.title + '”',
      pageFor(owner),
    )
    onClose()
    toast(step ? 'Milestone saved.' : 'Milestone added.')
  }
  function remove() {
    if (!step) return
    update(
      (draft) => {
        const item = getOwner(draft, owner)
        if (item) item.milestones = item.milestones.filter((m) => m.id !== step.id)
      },
      'Deleted “' + step.title + '”',
      pageFor(owner),
    )
    onClose()
    toast('Milestone deleted.')
  }
  return (
    <Dialog title={step ? 'Edit milestone' : 'New milestone'} onClose={onClose}>
      <form className="ws-form" onSubmit={save}>
        <TitleField value={title} onChange={setTitle} />
        <label className="field">
          Due date
          <input type="date" max="9999-12-31" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        {step?.taskId && (
          <p className="muted">Changes here leave the linked task’s title and date unchanged.</p>
        )}
        <FormActions
          onClose={onClose}
          error={error}
          onDelete={step && remove}
          warning="Delete this milestone? Any linked task will stay in your work plan."
        />
      </form>
    </Dialog>
  )
}

type PreviewRow = Pick<Milestone, 'title' | 'date'>

function ReversePlan({
  owner,
  deadline,
  existing,
  onClose,
}: {
  owner: Owner
  deadline: string
  existing: number
  onClose: () => void
}) {
  const { today, update, toast } = useHQ()
  const [target, setTarget] = useState(deadline || addDays(today, 21))
  const [count, setCount] = useState('3')
  const [interval, setInterval] = useState('7')
  const [rows, setRows] = useState<PreviewRow[]>([])
  const [preview, setPreview] = useState(false)
  const [error, setError] = useState('')
  const past = rows.filter((row) => row.date && row.date < today).length

  function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    if (!preview) {
      try {
        const dates = milestoneDates(target, Number(count), Number(interval))
        setRows(
          dates.map((date, i) => ({ title: rows[i]?.title ?? 'Milestone ' + (existing + i + 1), date })),
        )
        setPreview(true)
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : 'Check your dates and spacing.')
      }
      return
    }
    if (rows.some((row) => !row.title.trim())) return setError('Enter a title for each milestone.')
    const milestones = rows.map((row) => ({ ...row, title: row.title.trim(), id: uid(), done: false }))
    const label = milestones.length === 1 ? '1 milestone' : milestones.length + ' milestones'
    update(
      (draft) => {
        getOwner(draft, owner)?.milestones.push(...milestones)
      },
      'Added ' + label + ' from a reverse plan',
      pageFor(owner),
    )
    onClose()
    toast('Added ' + label + '.')
  }

  function change(index: number, partial: Partial<PreviewRow>) {
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...partial } : row)))
  }

  return (
    <Dialog title="Reverse plan" onClose={onClose} wide>
      <form className="ws-form" onSubmit={submit}>
        {!preview ? (
          <>
            <p className="muted">
              Work back from your target date. You can edit each milestone before adding it.
            </p>
            <div className="form-grid">
              <label className="field full">
                Target date
                <input
                  type="date"
                  required
                  value={target}
                  min="0001-01-01"
                  max="9999-12-31"
                  onChange={(e) => setTarget(e.target.value)}
                />
              </label>
              <label className="field">
                Number of steps
                <input
                  type="number"
                  required
                  min={1}
                  max={100}
                  step={1}
                  value={count}
                  onChange={(e) => setCount(e.target.value)}
                />
              </label>
              <label className="field">
                Days between steps
                <input
                  type="number"
                  required
                  min={1}
                  step={1}
                  value={interval}
                  onChange={(e) => setInterval(e.target.value)}
                />
              </label>
            </div>
          </>
        ) : (
          <>
            <div className="ws-section-title">
              <h3>Preview</h3>
              <button
                type="button"
                className="ws-link"
                onClick={() => {
                  setPreview(false)
                  setError('')
                }}
              >
                Change dates and spacing
              </button>
            </div>
            {existing > 0 && <p className="muted">Your existing milestones will stay in place.</p>}
            {rows.map((row, index) => (
              <div key={index} className="ws-preview-row">
                <label className="field">
                  Step {index + 1}
                  <input
                    type="text"
                    maxLength={240}
                    value={row.title}
                    required
                    onChange={(e) => change(index, { title: e.target.value })}
                  />
                </label>
                <label className="field">
                  Due date
                  <input
                    type="date"
                    max="9999-12-31"
                    aria-label={'Due date for step ' + (index + 1)}
                    value={row.date}
                    required
                    onChange={(e) => change(index, { date: e.target.value })}
                  />
                </label>
              </div>
            ))}
            {past > 0 && (
              <p className="ws-overdue" role="status">
                {past === 1 ? '1 milestone has' : past + ' milestones have'} a due date in the past.
              </p>
            )}
          </>
        )}
        <FormActions onClose={onClose} error={error} saveLabel={preview ? 'Apply' : 'Preview'} />
      </form>
    </Dialog>
  )
}
