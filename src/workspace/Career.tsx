import { useEffect, useState, type FormEvent } from 'react'
import { Pencil, Plus, Star } from 'lucide-react'
import { Dialog, PageTitle } from '../ui'
import { useHQ } from '../store'
import { useRecordConflict } from '../recordConflict'
import type { CareerEntry } from '../types'
import { asDate, uid } from '../utils'
import { careerSuggestions, categories, dismissSuggestion, includesQuery, type Suggestion } from './logic'
import {
  Empty,
  Filters,
  FormActions,
  invalidSource,
  SearchBox,
  Source,
  SourceField,
  TitleField,
} from './shared'

type EntryDialog = { entry?: CareerEntry; suggestion?: Suggestion; category?: string }
const filters = ['All', 'Featured'] as const
const monthLabel = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric' })

function displayMonth(date: string) {
  if (!date || date.length < 7) return date
  return monthLabel.format(asDate(date.slice(0, 7) + '-01'))
}

export function Career() {
  const { data, target, go, update, toast } = useHQ()
  const [filter, setFilter] = useState<(typeof filters)[number]>('All')
  const [category, setCategory] = useState('')
  const [query, setQuery] = useState('')
  const [showProfile, setShowProfile] = useState(false)
  const [dialog, setDialog] = useState<EntryDialog | null>(null)
  const [revision, setRevision] = useState(0)
  const { profile, career } = data
  const hasProfile = Object.values(profile).some(Boolean)
  const suggested = careerSuggestions(data)
  // A deleted deep link must not unmount an editor that still holds a local draft.
  const routed = career.find((item) => item.id === target)
  const [opened, setOpened] = useState(routed)
  useEffect(() => {
    if (!target || routed) setOpened(routed)
  }, [target, routed])
  const targetEntry = routed ?? (opened?.id === target ? opened : undefined)
  const editing: EntryDialog | null = targetEntry ? { entry: targetEntry } : dialog
  const choices = [...new Set([...categories, ...career.map((entry) => entry.kind).filter(Boolean)])]

  const results = career.filter(
    (item) =>
      (filter === 'All' || item.featured) &&
      (!category || item.kind === category) &&
      includesQuery(query, item.title, item.organization, item.summary, item.kind, item.start, item.end),
  )
  function reset() {
    setFilter('All')
    setQuery('')
    setCategory('')
  }
  function create() {
    setDialog({ category })
  }
  function reload() {
    setRevision((value) => value + 1)
  }
  function close(saved = false) {
    if (targetEntry) go('career')
    if (saved) reset()
    setDialog(null)
  }
  function toggleFeatured(entry: CareerEntry) {
    const featured = !entry.featured
    update(
      (draft) => {
        const item = draft.career.find((current) => current.id === entry.id)
        if (item) item.featured = featured
      },
      (featured ? 'Featured' : 'Unfeatured') + ' “' + entry.title + '”',
      'career',
    )
    toast(featured ? 'Added to Featured.' : 'Removed from Featured.', () =>
      update(
        (draft) => {
          const item = draft.career.find((current) => current.id === entry.id)
          if (item?.featured === featured) item.featured = !featured
        },
        'Restored featured status for “' + entry.title + '”',
        'career',
      ),
    )
  }
  function dismiss(suggestion: Suggestion) {
    update((draft) => dismissSuggestion(draft, suggestion.key))
    toast('Suggestion dismissed.', () =>
      update((draft) => {
        draft.dismissed = draft.dismissed.filter((key) => key !== suggestion.key)
      }),
    )
  }

  if (target && !targetEntry)
    return (
      <div className="ws">
        <PageTitle title="Career" />
        <Empty title="Career entry unavailable" label="Back to Career" action={() => go('career')} />
      </div>
    )

  return (
    <div className="ws">
      <PageTitle title="Career">
        {career.length > 0 && (
          <button type="button" className="btn primary" onClick={create}>
            <Plus size={16} aria-hidden />
            Entry
          </button>
        )}
      </PageTitle>
      <div className="ws-archive">
        <div>
          <section className="ws-profile">
            <div className="ws-section-title">
              <h2>{profile.name || 'Profile'}</h2>
              <button type="button" className="btn" onClick={() => setShowProfile(true)}>
                <Pencil size={15} aria-hidden />
                {hasProfile ? 'Edit profile' : 'Add profile'}
              </button>
            </div>
            {(profile.headline || profile.location) && (
              <p className="muted">{[profile.headline, profile.location].filter(Boolean).join(' · ')}</p>
            )}
            {profile.bio && <p className="ws-text">{profile.bio}</p>}
            <Source url={profile.url} label="Website" />
          </section>
          {career.length > 0 && (
            <div className="ws-toolbar">
              <Filters label="Career entries" options={filters} value={filter} onChange={setFilter} />
              <select
                className="ws-category"
                aria-label="Category"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                <option value="">All categories</option>
                {choices.map((kind) => (
                  <option key={kind}>{kind}</option>
                ))}
              </select>
              <SearchBox label="Search career" value={query} onChange={setQuery} />
            </div>
          )}
          {!career.length ? (
            <Empty title="No career entries yet" label="New entry" action={create} />
          ) : (
            !results.length && <Empty title="No matching entries" label="Reset filters" action={reset} />
          )}
          <div className="ws-list">
            {results.map((item) => (
              <article key={item.id} className="ws-entry">
                <div className="ws-career-title">
                  <button
                    type="button"
                    className="icon-btn ws-star"
                    aria-pressed={item.featured}
                    aria-label={'Feature ' + item.title}
                    title={item.featured ? 'Remove from Featured' : 'Feature entry'}
                    onClick={() => toggleFeatured(item)}
                  >
                    <Star size={18} fill={item.featured ? 'currentColor' : 'none'} />
                  </button>
                  <h3>
                    <button
                      type="button"
                      className="ws-step-title"
                      onClick={() => setDialog({ entry: item })}
                    >
                      {item.title}
                      <Pencil size={14} aria-hidden />
                    </button>
                  </h3>
                </div>
                <p className="muted">
                  {[
                    item.kind,
                    item.organization,
                    [displayMonth(item.start), displayMonth(item.end)].filter(Boolean).join(' – '),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                {item.summary && <p className="ws-text">{item.summary}</p>}
                <Source url={item.url} />
              </article>
            ))}
          </div>
        </div>
        <aside className="ws-suggestions">
          <h2>Suggestions</h2>
          {suggested.length === 0 && (
            <p className="muted">New suggestions appear when you complete project or goal milestones.</p>
          )}
          {suggested.map((item) => (
            <article className="ws-entry" key={item.key}>
              <h3>{item.draft.title}</h3>
              <p className="muted">{item.reason}</p>
              <div className="ws-tools">
                <button type="button" className="btn" onClick={() => setDialog({ suggestion: item })}>
                  Preview
                </button>
                <button type="button" className="ws-link" onClick={() => dismiss(item)}>
                  Dismiss
                </button>
              </div>
            </article>
          ))}
        </aside>
      </div>
      {showProfile && (
        <ProfileEditor key={revision} onClose={() => setShowProfile(false)} onReload={reload} />
      )}
      {editing && (
        <EditCareerEntry
          key={(editing.entry?.id || '') + '@' + revision}
          {...editing}
          onClose={close}
          onReload={reload}
        />
      )}
    </div>
  )
}

export function ProfileEditor({ onClose, onReload }: { onClose: () => void; onReload?: () => void }) {
  const { data, update, toast, page } = useHQ()
  const conflict = useRecordConflict(data.profile, onClose, undefined, onReload)
  const [name, setName] = useState(data.profile.name)
  const [headline, setHeadline] = useState(data.profile.headline)
  const [location, setLocation] = useState(data.profile.location)
  const [bio, setBio] = useState(data.profile.bio)
  const [url, setUrl] = useState(data.profile.url)
  const [error, setError] = useState('')

  function save(event: FormEvent) {
    event.preventDefault()
    if (!conflict.check()) return
    if (invalidSource(url)) return setError(invalidSource(url))
    update(
      (draft) => {
        draft.profile = {
          name: name.trim(),
          headline: headline.trim(),
          location: location.trim(),
          bio: bio.trim(),
          url: url.trim(),
        }
      },
      'Updated profile',
      page,
    )
    onClose()
    toast('Profile saved.')
  }

  return (
    <Dialog title="Edit profile" onClose={conflict.dismiss} wide>
      <form className="ws-form" onSubmit={save}>
        <label className="field">
          Name
          <input autoFocus maxLength={240} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="form-grid">
          <label className="field">
            Role
            <input maxLength={500} value={headline} onChange={(e) => setHeadline(e.target.value)} />
          </label>
          <label className="field">
            Location
            <input maxLength={500} value={location} onChange={(e) => setLocation(e.target.value)} />
          </label>
        </div>
        <SourceField value={url} onChange={setUrl} label="Website" />
        <label className="field">
          Bio
          <textarea rows={5} maxLength={20000} value={bio} onChange={(e) => setBio(e.target.value)} />
        </label>
        {conflict.notice}
        {!conflict.stale && <FormActions error={error} onClose={conflict.dismiss} />}
      </form>
    </Dialog>
  )
}

function EditCareerEntry({
  entry,
  suggestion,
  category,
  onClose,
  onReload,
}: EntryDialog & { onClose: (saved?: boolean) => void; onReload: () => void }) {
  const { data, update, toast } = useHQ()
  const current = data.career.find((item) => item.id === entry?.id)
  const conflict = useRecordConflict(current, cancel, undefined, onReload)
  const initial = current || entry || suggestion?.draft
  const [title, setTitle] = useState(initial?.title || '')
  const [kind, setKind] = useState(initial?.kind || category || 'Experience')
  const [organization, setOrganization] = useState(initial?.organization || '')
  const [summary, setSummary] = useState(initial?.summary || '')
  const [url, setUrl] = useState(initial?.url || '')
  const [start, setStart] = useState(initial?.start || '')
  const [end, setEnd] = useState(initial?.end || '')
  const [featured, setFeatured] = useState(initial?.featured || false)
  const [error, setError] = useState('')
  const choices = [...new Set([...categories, kind])]

  function save(event: FormEvent) {
    event.preventDefault()
    if (!conflict.check()) return
    if (!title.trim()) return setError('Enter an entry title.')
    if (invalidSource(url)) return setError(invalidSource(url))
    if (start && end && start.slice(0, 7) > end.slice(0, 7)) {
      return setError('The end month must be the same as or later than the start month.')
    }
    const fields = {
      title: title.trim(),
      kind,
      organization: organization.trim(),
      start,
      end,
      summary: summary.trim(),
      url: url.trim(),
      featured,
    }
    update(
      (draft) => {
        const existing = draft.career.find((item) => item.id === entry?.id)
        if (existing) Object.assign(existing, fields)
        else if (!entry) draft.career.unshift({ id: uid(), ...fields })
        if (suggestion) dismissSuggestion(draft, suggestion.key)
      },
      (entry ? 'Updated' : 'Added') + ' career entry “' + fields.title + '”',
      'career',
    )
    onClose(true)
    toast(entry ? 'Career entry saved.' : 'Career entry added.')
  }
  function remove() {
    if (!entry || !conflict.check()) return
    update(
      (draft) => {
        draft.career = draft.career.filter((item) => item.id !== entry.id)
      },
      'Deleted career entry “' + entry.title + '”',
      'career',
    )
    onClose()
    toast('Career entry deleted.')
  }
  function cancel() {
    onClose()
  }

  return (
    <Dialog
      title={entry ? 'Edit career entry' : suggestion ? 'Preview suggestion' : 'New career entry'}
      onClose={conflict.dismiss}
      wide
    >
      <form className="ws-form" onSubmit={save}>
        {suggestion && <p className="muted">{suggestion.reason}</p>}
        <TitleField value={title} onChange={setTitle} />
        <div className="form-grid">
          <label className="field">
            Category
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              {choices.map((choice) => (
                <option key={choice}>{choice}</option>
              ))}
            </select>
          </label>
          <label className="field">
            Organization
            <input maxLength={500} value={organization} onChange={(e) => setOrganization(e.target.value)} />
          </label>
          <label className="field">
            Start month
            <input
              type="month"
              value={start.slice(0, 7)}
              placeholder="YYYY-MM"
              pattern="[0-9]{4}-(0[1-9]|1[0-2])"
              max="9999-12"
              onChange={(e) => setStart(e.target.value)}
            />
          </label>
          <label className="field">
            End month
            <input
              type="month"
              value={end.slice(0, 7)}
              placeholder="YYYY-MM"
              pattern="[0-9]{4}-(0[1-9]|1[0-2])"
              max="9999-12"
              onChange={(e) => setEnd(e.target.value)}
            />
          </label>
        </div>
        <label className="field">
          Summary
          <textarea rows={4} maxLength={20000} value={summary} onChange={(e) => setSummary(e.target.value)} />
        </label>
        <SourceField value={url} onChange={setUrl} />
        <label className="ws-checkbox">
          <input type="checkbox" checked={featured} onChange={(e) => setFeatured(e.target.checked)} />
          Featured
        </label>
        {conflict.notice}
        {!conflict.stale && (
          <FormActions
            error={error}
            saveLabel={suggestion ? 'Apply' : 'Save'}
            onClose={conflict.dismiss}
            onDelete={entry && remove}
            warning="Delete this career entry?"
          />
        )}
      </form>
    </Dialog>
  )
}
