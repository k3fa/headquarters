import { useEffect, useRef, useState } from 'react'
import { ChevronRight, FileSymlink } from 'lucide-react'
import { readFile } from './imports'
import { useHQ } from './store'
import type { Data } from './types'
import { uid } from './utils'
import { applyFilePlan, planFile, planUnlink } from './fileLinks/model'
import {
  canLinkFiles,
  pickFile,
  readLinks,
  replaceLink,
  withLinkedHandle,
  type LinkedFile,
  type ReadHandle,
} from './fileLinks/storage'
import { FileDialog, LinkedRow, type FileAction, type Prepared, type RowStatus } from './fileLinks/components'
import './fileLinks/links.css'

export { clearFileLinks } from './fileLinks/storage'

function explain(reason: unknown) {
  if (reason instanceof DOMException) {
    if (reason.name === 'NotFoundError') return 'File not found. Check its location, then retry or unlink it.'
    if (reason.name === 'SecurityError' || reason.name === 'NotAllowedError') {
      return 'File access was denied. Retry after allowing access or import a copy.'
    }
    return 'Could not access the file. Check browser permissions and try again.'
  }
  return reason instanceof Error ? reason.message : 'Could not read this file. Try again.'
}

async function prepare(data: Data, handle: ReadHandle, previous?: LinkedFile): Promise<Prepared> {
  // Permission prompts can outlive an unlink or a workspace reset in another tab.
  const file = previous
    ? await withLinkedHandle(previous, (current) => current.getFile())
    : await handle.getFile()
  if (/\.json$/i.test(file.name)) throw new Error('Use Restore backup for JSON workspace backups.')
  if (/\.eml$/i.test(file.name)) throw new Error('Use Import email to save a copy of a message.')
  const source = await readFile(file)
  if (source.kind === 'backup' || source.kind === 'encrypted')
    throw new Error('Choose a calendar, Markdown, text or CSV file.')
  const plan = await planFile(data, source, previous)
  const next: LinkedFile = {
    ...plan.tracking,
    id: previous?.id ?? uid(),
    handle,
    revision: uid(),
    name: file.name,
    checked: new Date().toISOString(),
  }
  return { source, next, plan }
}

async function checkDuplicate(handle: ReadHandle) {
  for (const file of await readLinks()) {
    if (await withLinkedHandle(file, (current) => current.isSameEntry(handle)))
      throw new Error('This file is already linked. Use Refresh to check it for changes.')
  }
}

export function useLinkedFiles() {
  const { data, guardedUpdate, open, toast } = useHQ()
  const [links, setLinks] = useState<LinkedFile[]>([])
  const [statuses, setStatuses] = useState<Record<string, RowStatus>>({})
  const [loadError, setLoadError] = useState('')
  const [reload, setReload] = useState(0)
  const [action, setAction] = useState<FileAction>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState('')
  const revision = useRef(0)
  const supported = canLinkFiles()

  useEffect(() => {
    let active = true
    if (supported)
      readLinks()
        .then((files) => {
          if (active) {
            setLinks(files)
            setLoadError('')
          }
        })
        .catch((reason) => {
          if (active) setLoadError(explain(reason))
        })
    return () => {
      active = false
      revision.current++
    }
  }, [reload, supported])

  function status(file: LinkedFile, kind: RowStatus['kind'], message: string) {
    setStatuses((values) => ({ ...values, [file.id]: { kind, message } }))
  }

  function close() {
    if (pending === 'save') return
    revision.current++
    setAction(undefined)
    setError('')
    setPending('')
  }

  async function choose() {
    const request = ++revision.current
    setPending('choose')
    setError('')
    setAction({ mode: 'link' })
    try {
      const handle = await pickFile()
      if (!handle || request !== revision.current) return
      await checkDuplicate(handle)
      if (request !== revision.current) return
      const preview = await prepare(data, handle)
      if (request === revision.current) setAction({ mode: 'link', preview })
    } catch (reason) {
      if (request === revision.current && !(reason instanceof DOMException && reason.name === 'AbortError')) {
        setError(explain(reason))
      }
    } finally {
      if (request === revision.current) setPending('')
    }
  }

  async function inspect(file: LinkedFile, intent: 'refresh' | 'grant' | 'unlink') {
    const request = ++revision.current
    setPending(file.id)
    setError('')
    try {
      if (intent === 'unlink') {
        const plan = await planUnlink(data, file)
        if (request === revision.current) setAction({ mode: 'unlink', file, plan })
        return
      }
      const permission = await withLinkedHandle(file, (handle) =>
        intent === 'grant'
          ? handle.requestPermission?.({ mode: 'read' })
          : handle.queryPermission?.({ mode: 'read' }),
      )
      if (request !== revision.current) return
      if (permission === 'prompt') {
        status(file, 'grant', 'Allow read access to check this file again.')
        return
      }
      if (permission === 'denied') {
        status(
          file,
          'error',
          'Access denied. Allow read access in your browser, then retry or unlink this file.',
        )
        return
      }
      const preview = await prepare(data, file.handle, file)
      if (request !== revision.current) return
      // A check updates the timestamp only. New bindings are committed with
      // Apply, even if the user closes the preview without accepting the edits.
      const checked = { ...file, checked: preview.next.checked, revision: uid() }
      await replaceLink(file, checked)
      if (request !== revision.current) return
      setLinks((files) => files.map((row) => (row.id === file.id ? checked : row)))
      const { plan, source } = preview
      if (
        !plan.writes.length &&
        !plan.edited &&
        !plan.deleted &&
        !plan.absent &&
        !(source.kind === 'calendar' && (source.result.skipped || source.result.truncated))
      ) {
        status(
          file,
          'success',
          'Already up to date' + (plan.duplicates ? ' · ' + plan.duplicates + ' duplicates skipped' : ''),
        )
        return
      }
      setStatuses((values) => {
        const next = { ...values }
        delete next[file.id]
        return next
      })
      setAction({ mode: 'refresh', file: checked, preview })
    } catch (reason) {
      if (request === revision.current) status(file, 'error', explain(reason))
    } finally {
      if (request === revision.current) setPending('')
    }
  }

  async function confirm(remove: boolean) {
    if (!action || pending) return
    const before = action.mode === 'link' ? undefined : action.file
    const after = action.mode === 'unlink' ? undefined : action.preview?.next
    const file = after ?? before
    if (!file) return
    const plan = action.mode === 'unlink' ? (remove ? action.plan : undefined) : action.preview?.plan
    const changes = plan && ('writes' in plan ? plan.writes.length : plan.removable.length)
    const message =
      action.mode === 'unlink' ? 'File unlinked' : action.mode === 'link' ? 'File linked' : 'Changes applied'
    const request = ++revision.current
    setError('')
    setPending('save')
    try {
      if (!before) await checkDuplicate(file.handle)
      if (plan && changes) {
        const projected = { ...data, events: [...data.events], notes: [...data.notes] }
        applyFilePlan(projected, plan)
        if (JSON.stringify(projected).length > 4_000_000)
          throw new Error('This file would exceed workspace storage. Choose a smaller file.')
      }
      if (request !== revision.current) return
      await replaceLink(before, after)
      try {
        if (plan && changes) {
          const committed = await guardedUpdate(
            (draft) => {
              if (request !== revision.current) return false
              applyFilePlan(draft, plan)
              return true
            },
            message + ' · ' + file.name,
            file.kind === 'calendar' ? 'calendar' : 'notes',
          )
          if (!committed)
            throw new Error('Your workspace changed or could not be saved. Close the preview and try again.')
        }
      } catch (reason) {
        // The workspace could have changed while IndexedDB was writing. Never
        // overwrite those edits or leave a new handle pointing at absent data.
        if (after) await replaceLink(after, before)
        else {
          setLinks((files) => files.filter((row) => row.id !== file.id))
          setAction(undefined)
          toast('File unlinked. Workspace changed, so all copies were kept.')
          return
        }
        throw reason
      }
      setLinks((files) => {
        if (!after) return files.filter((row) => row.id !== file.id)
        if (!before) return [...files, after]
        return files.map((row) => (row.id === file.id ? after : row))
      })
      setAction(undefined)
      toast(message)
    } catch (reason) {
      if (request === revision.current) setError(explain(reason))
    } finally {
      if (request === revision.current) setPending('')
    }
  }

  const available = supported && !loadError
  const button = (
    <button
      disabled={!!pending}
      onClick={() => (available ? setAction({ mode: 'link' }) : open({ kind: 'import' }))}
    >
      <FileSymlink />
      <span>
        <b>{available ? 'Link a file' : 'Import a copy'}</b>
        <small>
          {available ? 'Read changes on this device when you refresh.' : 'File linking isn’t available here.'}
        </small>
      </span>
      <ChevronRight />
    </button>
  )
  const list = (
    <>
      {loadError && (
        <div className="linked-load-error">
          <p role="alert" className="error">
            {loadError}
          </p>
          <button className="btn" onClick={() => setReload((n) => n + 1)}>
            Retry
          </button>
        </div>
      )}
      {links.length > 0 && (
        <section className="linked-files" aria-label="Linked files">
          <h3>Linked files</h3>
          <ul className="panel">
            {links.map((file) => (
              <LinkedRow
                key={file.id}
                file={file}
                pending={pending}
                status={statuses[file.id]}
                refresh={(grant) => inspect(file, grant ? 'grant' : 'refresh')}
                unlink={() => inspect(file, 'unlink')}
              />
            ))}
          </ul>
        </section>
      )}
      {action && <FileDialog {...{ action, pending, error, close, choose, confirm }} />}
    </>
  )
  return { button, list, available }
}
