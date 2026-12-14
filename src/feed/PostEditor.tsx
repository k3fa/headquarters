import { useId, useState, type FormEvent } from 'react'
import { useRecordConflict } from '../recordConflict'
import { useHQ } from '../store'
import { Dialog } from '../ui'
import { safeUrl, uid } from '../utils'
import { categories } from './model'
import type { Post } from '../types'

export function PostEditor({ setup = false }: { setup?: boolean } = {}) {
  const { data, modal, update, close, toast, go } = useHQ()
  const [error, setError] = useState('')
  const sourceList = useId()
  const current = data.posts.find((post) => post.id === modal?.id)
  const conflict = useRecordConflict(current, close, 'duplicate')
  // Keep uncontrolled fields anchored to the version the user opened.
  const [existing] = useState(current)
  const [category] = useState(
    () => current?.category ?? (data.feedPreferences?.length === 1 ? data.feedPreferences[0] : 'Personal'),
  )
  if (modal?.id && !existing) {
    return (
      <Dialog title="Entry unavailable" onClose={conflict.dismiss}>
        <p>This entry has been removed.</p>
      </Dialog>
    )
  }
  const title = existing ? 'Edit entry' : 'Add entry'
  const sources = [
    ...new Set(
      data.posts
        .filter((p) => !p.hidden)
        .map((p) => p.source)
        .filter(Boolean),
    ),
  ].sort()

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const copy = conflict.stale
    if (!conflict.check(copy)) return
    const editing = existing && !copy
    const form = new FormData(event.currentTarget)
    const field = (name: string) => String(form.get(name) ?? '').trim()
    const url = safeUrl(field('url'))
    if (!field('title')) return setError('Enter a title.')
    if (field('url') && !url)
      return setError('Use a full http or https address without a username or password.')
    if (url.length > 3000) return setError('Use a shorter source address.')
    if (!editing && data.posts.length >= 10000) return setError('Remove an entry before adding another.')
    const content = {
      title: field('title'),
      body: field('body'),
      category: field('category') as Post['category'],
      source: field('source') || (url ? new URL(url).hostname : 'Local entry'),
      url,
    }
    const id = editing ? existing.id : uid()
    update(
      (draft) => {
        if (editing) {
          const entry = draft.posts.find((p) => p.id === id)
          if (entry) Object.assign(entry, content)
        } else {
          draft.posts.unshift({
            id,
            ...content,
            created: new Date().toISOString(),
            comments: [],
            read: false,
            saved: false,
            hidden: false,
          })
        }
      },
      (editing ? 'Edited' : 'Added') + ' “' + content.title + '”',
      'feed',
    )
    close()
    toast(copy ? 'Saved as a new item.' : editing ? 'Entry updated' : 'Added to your feed')
    if (!editing && !setup) go('feed', id)
  }

  return (
    <Dialog title={title} onClose={conflict.dismiss}>
      <form className="form-grid" onSubmit={submit}>
        <label className="field full">
          Title
          <input name="title" defaultValue={existing?.title ?? modal?.title} maxLength={500} required />
        </label>
        <label className="field">
          Category
          <select name="category" defaultValue={category}>
            {categories.map((category) => (
              <option key={category}>{category}</option>
            ))}
          </select>
        </label>
        <label className="field">
          Source
          <input
            name="source"
            list={sourceList}
            defaultValue={existing?.source}
            placeholder="Local entry"
            maxLength={3000}
          />
          <datalist id={sourceList}>
            {sources.map((source) => (
              <option value={source} key={source} />
            ))}
          </datalist>
        </label>
        <label className="field full">
          Source URL (optional)
          <input name="url" type="url" defaultValue={existing?.url} maxLength={3000} placeholder="https://" />
        </label>
        <label className="field full">
          Text
          <textarea name="body" defaultValue={existing?.body} maxLength={100000} rows={6} />
        </label>
        {error && (
          <p className="feed-error full" role="alert">
            {error}
          </p>
        )}
        {conflict.notice}
        <div className="actions full">
          {!conflict.stale && (
            <button type="button" className="btn" onClick={conflict.dismiss}>
              Cancel
            </button>
          )}
          <button type="submit" className="btn primary">
            {conflict.stale ? 'Save as new' : existing ? 'Save changes' : 'Add entry'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
