import { useEffect, useState, type FormEvent } from 'react'
import { ChevronRight, Pencil, Plus } from 'lucide-react'
import type { Color, Project } from '../types'
import { useHQ } from '../store'
import { useRecordConflict } from '../recordConflict'
import { Dialog, PageTitle } from '../ui'
import { uid } from '../utils'
import { getLinkedTask, includesQuery, progress, removeProject } from './logic'
import { Milestones } from './Milestones'
import { TaskLink } from './TaskLink'
import {
  Back,
  DateText,
  Empty,
  Filters,
  FormActions,
  invalidSource,
  Progress,
  SearchBox,
  Source,
  SourceField,
  TitleField,
} from './shared'

const filters = ['All', 'Active', 'Completed'] as const
const colors: Color[] = ['blue', 'violet', 'orange', 'green', 'rose']

export function Projects() {
  const { data, target, go, open } = useHQ()
  const [filter, setFilter] = useState<(typeof filters)[number]>('All')
  const [query, setQuery] = useState('')
  const active = data.projects.find((project) => project.id === target)
  useEffect(() => {
    if (target) window.scrollTo({ top: 0 })
  }, [target])
  if (active) return <ProjectDetails key={active.id} project={active} />
  if (target)
    return (
      <div className="ws">
        <PageTitle title="Projects" />
        <Empty title="Project unavailable" label="Back to Projects" action={() => go('projects')} />
      </div>
    )

  const results = data.projects
    .filter((project) =>
      includesQuery(
        query,
        project.title,
        project.description,
        project.nextAction,
        project.url,
        ...project.milestones.map((m) => m.title),
      ),
    )
    .map((project) => {
      const value = progress(project, data.tasks)
      const action = getLinkedTask(project, data.tasks)?.status === 'Done' ? '' : project.nextAction
      return { project, value, next: action || value.nextTitle }
    })
    .filter(({ value }) => filter === 'All' || value.complete === (filter === 'Completed'))
  function create() {
    open({ kind: 'project' })
  }
  return (
    <div className="ws">
      <PageTitle title="Projects">
        {data.projects.length > 0 && (
          <button type="button" className="btn primary" onClick={create}>
            <Plus size={16} aria-hidden />
            Project
          </button>
        )}
      </PageTitle>
      {data.projects.length === 0 ? (
        <Empty title="No projects yet" label="New project" action={create} />
      ) : (
        <>
          <div className="ws-toolbar">
            <Filters label="Project status" options={filters} value={filter} onChange={setFilter} />
            <SearchBox label="Search projects" value={query} onChange={setQuery} />
          </div>
          {results.length === 0 && (
            <Empty
              title="No matching projects"
              label="Reset filters"
              action={() => {
                setFilter('All')
                setQuery('')
              }}
            />
          )}
          <div className="ws-list">
            {results.map(({ project, value, next }) => (
              <button
                key={project.id}
                className="ws-project-row"
                type="button"
                onClick={() => go('projects', project.id)}
              >
                <span className="ws-project-title">
                  <span className="ws-dot" style={{ background: 'var(--' + project.color + ')' }} />
                  <span className="ws-row-heading">
                    {project.title}
                    {next && <span className="ws-row-next">{next}</span>}
                  </span>
                </span>
                <span className="muted">{value.complete ? 'Completed' : 'Active'}</span>
                <Progress value={value} />
                <span className="muted ws-next-date">
                  {value.next ? (
                    <>
                      Next <DateText date={value.next} />
                    </>
                  ) : value.complete ? (
                    'All done'
                  ) : (
                    'No date'
                  )}
                </span>
                <ChevronRight size={17} aria-hidden />
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function ProjectDetails({ project }: { project: Project }) {
  const { data, go, open } = useHQ()
  const value = progress(project, data.tasks)
  const dates = project.milestones
    .map((m) => m.date)
    .filter(Boolean)
    .sort()
  const tasks = data.tasks.filter((task) => task.projectId === project.id)
  function edit() {
    open({ kind: 'project', id: project.id })
  }
  function createTask() {
    open({ kind: 'task', projectId: project.id })
  }
  return (
    <div className="ws">
      <Back label="Projects" onClick={() => go('projects')} />
      <PageTitle title={project.title}>
        <button type="button" className="btn" onClick={edit}>
          <Pencil size={15} aria-hidden />
          Edit project
        </button>
      </PageTitle>
      <div className="ws-summary">
        <div className="ws-meta">
          <span className="ws-dot" style={{ background: 'var(--' + project.color + ')' }} />
          <span>{value.complete ? 'Completed' : 'Active'}</span>
          <Progress value={value} />
          {dates.length > 0 && (
            <span>
              <DateText date={dates[0]} />
              {dates[0] !== dates.at(-1) && (
                <>
                  {' '}
                  – <DateText date={dates.at(-1)!} />
                </>
              )}
            </span>
          )}
          <Source url={project.url} />
        </div>
        {project.description && <p className="ws-text">{project.description}</p>}
      </div>
      <section className="ws-section">
        <h2>Next action</h2>
        {project.nextAction && <p className="ws-text">{project.nextAction}</p>}
        <TaskLink
          page="projects"
          title={project.nextAction || project.title}
          projectId={project.id}
          resolve={(draft) => draft.projects.find((item) => item.id === project.id)}
        />
      </section>
      <Milestones owner={{ kind: 'project', id: project.id }} />
      <section className="ws-section">
        <div className="ws-section-title">
          <h2>Work plan</h2>
          <button type="button" className="btn" onClick={createTask}>
            <Plus size={16} aria-hidden />
            Task
          </button>
        </div>
        {tasks.length === 0 && <p className="muted">No tasks assigned to this project.</p>}
        {tasks.map((task) => (
          <button type="button" key={task.id} className="ws-work-row" onClick={() => go('plan', task.id)}>
            <span className={task.status === 'Done' ? 'ws-done' : ''}>{task.title}</span>
            <span className="muted">
              {task.status}
              {task.date && (
                <>
                  {' '}
                  · <DateText date={task.date} />
                </>
              )}
            </span>
            <ChevronRight size={16} aria-hidden />
          </button>
        ))}
      </section>
    </div>
  )
}

export function ProjectEditor() {
  const { modal } = useHQ()
  const [revision, setRevision] = useState(0)
  if (modal?.kind !== 'project') return null
  return (
    <EditProject
      key={(modal.id || '') + '@' + revision}
      projectId={modal.id}
      initialTitle={modal.title}
      onReload={() => setRevision((value) => value + 1)}
    />
  )
}

function EditProject({
  projectId,
  initialTitle,
  onReload,
}: {
  projectId?: string
  initialTitle?: string
  onReload: () => void
}) {
  const { data, update, page, target, close, go, toast } = useHQ()
  const current = data.projects.find((item) => item.id === projectId)
  const [project] = useState(current)
  const conflict = useRecordConflict(current, close, undefined, onReload)
  const [title, setTitle] = useState(project?.title || initialTitle || '')
  const [description, setDescription] = useState(project?.description || '')
  const [color, setColor] = useState<Color>(project?.color || 'blue')
  const [nextAction, setNextAction] = useState(project?.nextAction || '')
  const [url, setUrl] = useState(project?.url || '')
  const [error, setError] = useState('')

  if (projectId && !project)
    return (
      <Dialog title="Project unavailable" onClose={close}>
        <p>This project no longer exists.</p>
      </Dialog>
    )

  function save(event: FormEvent) {
    event.preventDefault()
    if (!conflict.check()) return
    if (!title.trim()) return setError('Enter a project name.')
    if (invalidSource(url)) return setError(invalidSource(url))
    const id = project?.id || uid()
    const fields = {
      title: title.trim(),
      color,
      description: description.trim(),
      nextAction: nextAction.trim(),
      url: url.trim(),
    }
    update(
      (draft) => {
        const existing = draft.projects.find((item) => item.id === id)
        if (existing) Object.assign(existing, fields)
        else if (!project) draft.projects.unshift({ id, ...fields, milestones: [] })
      },
      (project ? 'Updated' : 'Created') + ' project “' + fields.title + '”',
      'projects',
    )
    if (!project) go('projects', id)
    else close()
    toast(project ? 'Project saved.' : 'Project created.')
  }

  function remove() {
    if (!project || !conflict.check()) return
    update((draft) => removeProject(draft, project.id), 'Deleted project “' + project.title + '”', 'projects')
    if (page === 'projects' && target === project.id) go('projects')
    else close()
    toast('Project deleted.')
  }

  return (
    <Dialog title={project ? 'Edit project' : 'New project'} onClose={conflict.dismiss} wide>
      <form className="ws-form" onSubmit={save}>
        <TitleField label="Project name" value={title} onChange={setTitle} />
        <label className="field">
          Objective
          <textarea
            rows={3}
            maxLength={20000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <label className="field">
          Next action
          <input maxLength={240} value={nextAction} onChange={(e) => setNextAction(e.target.value)} />
        </label>
        <div className="form-grid">
          <label className="field">
            Color
            <select value={color} onChange={(e) => setColor(e.target.value as Color)}>
              {colors.map((name) => (
                <option key={name} value={name}>
                  {name[0].toUpperCase() + name.slice(1)}
                </option>
              ))}
            </select>
          </label>
          <SourceField value={url} onChange={setUrl} />
        </div>
        {conflict.notice}
        {!conflict.stale && (
          <FormActions
            error={error}
            onClose={conflict.dismiss}
            onDelete={project && remove}
            warning="Delete this project and its milestones? Existing tasks will stay in your work plan."
          />
        )}
      </form>
    </Dialog>
  )
}
