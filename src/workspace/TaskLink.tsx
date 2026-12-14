import { textSlice } from '../textSlice'
import { useState, type FormEvent } from 'react'
import { Link2, Unlink } from 'lucide-react'
import { Dialog } from '../ui'
import { useHQ } from '../store'
import { uid } from '../utils'
import type { Data, Task } from '../types'
import { getLinkedTask, unlinkTask, type TaskRef } from './logic'
import { DateText, Filters, FormActions, TitleField } from './shared'

type Props = {
  resolve: (data: Data) => TaskRef | undefined
  page: 'projects' | 'leadership'
  title: string
  due?: string
  projectId?: string
}

export function TaskLink(props: Props) {
  const { data, go, update, toast } = useHQ()
  const [editing, setEditing] = useState(false)
  const ref = props.resolve(data)
  if (!ref) return null
  const task = getLinkedTask(ref, data.tasks)

  function detach() {
    if (!task) return
    update(
      (draft) => {
        const item = props.resolve(draft)
        if (item) unlinkTask(item, draft.tasks)
      },
      'Unlinked “' + task.title + '”',
      props.page,
    )
    toast('Task unlinked. It stays in your work plan.', () =>
      update(
        (draft) => {
          const item = props.resolve(draft)
          if (item && !item.taskId && draft.tasks.some((current) => current.id === task.id))
            item.taskId = task.id
        },
        'Restored link to “' + task.title + '”',
        props.page,
      ),
    )
  }

  if (task)
    return (
      <div className="ws-task-link">
        <button type="button" className="ws-link" onClick={() => go('plan', task.id)}>
          <Link2 size={15} aria-hidden />
          {task.title}
        </button>
        <span className="muted">
          {task.status}
          {task.date && (
            <>
              {' '}
              · <DateText date={task.date} />
            </>
          )}
        </span>
        <button
          type="button"
          className="icon-btn"
          title="Unlink task"
          aria-label={'Unlink ' + task.title}
          onClick={detach}
        >
          <Unlink size={15} />
        </button>
      </div>
    )

  return (
    <>
      <button type="button" className="ws-link" onClick={() => setEditing(true)}>
        <Link2 size={15} aria-hidden />
        Link task
      </button>
      {editing && <TaskLinkDialog {...props} onClose={() => setEditing(false)} />}
    </>
  )
}

function TaskLinkDialog({ resolve, page, title, due, projectId, onClose }: Props & { onClose: () => void }) {
  const { data, update, today, toast } = useHQ()
  const [mode, setMode] = useState<'Existing task' | 'New task'>(
    data.tasks.length ? 'Existing task' : 'New task',
  )
  const [selected, setSelected] = useState('')
  const [name, setName] = useState(textSlice(title, 0, 240))
  const [date, setDate] = useState(due || today)
  const [error, setError] = useState('')
  const ref = resolve(data)
  const tasks = data.tasks
    .slice()
    .sort(
      (a, b) =>
        Number(b.projectId === projectId) - Number(a.projectId === projectId) ||
        Number(a.status === 'Done') - Number(b.status === 'Done') ||
        a.title.localeCompare(b.title),
    )
  const isNew = mode === 'New task'
  const linkedProject = projectId && data.projects.find((project) => project.id === projectId)

  function save(event: FormEvent) {
    event.preventDefault()
    if (isNew && !name.trim()) return setError('Enter a task title.')
    const task: Task | undefined = isNew
      ? {
          id: uid(),
          title: name.trim(),
          date,
          time: '',
          notes: '',
          priority: false,
          url: '',
          status: ref?.done ? 'Done' : 'Next',
          projectId: projectId || '',
        }
      : data.tasks.find((item) => item.id === selected)
    if (!task) return setError('Choose an existing task or create a new one.')
    update(
      (draft) => {
        const item = resolve(draft)
        if (!item) return
        if (isNew) draft.tasks.unshift(task)
        item.taskId = task.id
        if ('done' in item) item.done = task.status === 'Done'
      },
      'Linked “' + task.title + '”',
      page,
    )
    onClose()
    toast(isNew ? 'Task added to your work plan and linked.' : 'Task linked.')
  }

  return (
    <Dialog title="Link task" onClose={onClose}>
      <form onSubmit={save} className="ws-form">
        {data.tasks.length > 0 && (
          <Filters
            label="Task source"
            options={['Existing task', 'New task'] as const}
            value={mode}
            onChange={(value) => {
              setMode(value)
              setError('')
            }}
          />
        )}
        {isNew ? (
          <>
            <TitleField label="Task title" value={name} onChange={setName} />
            <label className="field">
              Date
              <input type="date" value={date} max="9999-12-31" onChange={(e) => setDate(e.target.value)} />
            </label>
            {linkedProject && <p className="muted">Project · {linkedProject.title}</p>}
          </>
        ) : (
          <label className="field">
            Work plan task
            <select value={selected} required onChange={(e) => setSelected(e.target.value)}>
              <option value="">Choose a task</option>
              {tasks.map((task) => (
                <option key={task.id} value={task.id}>
                  {[task.title, task.date, task.status].filter(Boolean).join(' · ')}
                </option>
              ))}
            </select>
          </label>
        )}
        {ref && 'done' in ref && (
          <p className="muted">The task and milestone will share completion status.</p>
        )}
        <FormActions error={error} onClose={onClose} saveLabel={isNew ? 'Create and link' : 'Link task'} />
      </form>
    </Dialog>
  )
}
