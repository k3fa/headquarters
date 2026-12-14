import type { Tracking } from './model'

export type ReadHandle = FileSystemFileHandle & {
  queryPermission?: (options: { mode: 'read' }) => Promise<PermissionState>
  requestPermission?: (options: { mode: 'read' }) => Promise<PermissionState>
}

type FilePicker = (options: {
  multiple: false
  types: { description: string; accept: Record<string, string[]> }[]
}) => Promise<ReadHandle[]>

export type LinkedFile = Tracking & {
  id: string
  revision: string
  name: string
  checked: string
  handle: ReadHandle
}

const dbName = 'headquarters.linked-files.v1'
const storeName = 'files'
const storageIssue = 'This browser could not store file links. Check site storage or import a copy.'
const staleLink = 'This file link changed in another tab. Reload the workspace and try again.'

export function canLinkFiles() {
  try {
    return (
      window.isSecureContext &&
      !!window.indexedDB &&
      !!crypto.subtle &&
      typeof (window as Window & { showOpenFilePicker?: FilePicker }).showOpenFilePicker === 'function'
    )
  } catch {
    return false
  }
}

export async function pickFile(): Promise<ReadHandle | undefined> {
  const browser = window as Window & { showOpenFilePicker?: FilePicker }
  if (!browser.showOpenFilePicker) throw new Error('File linking is unavailable. Import a copy instead.')
  const handles = await browser.showOpenFilePicker({
    multiple: false,
    types: [
      {
        description: 'Calendar and text files',
        accept: {
          'text/calendar': ['.ics'],
          'text/plain': ['.txt', '.md', '.markdown', '.csv'],
        },
      },
    ],
  })
  return handles[0]
}

function openFiles() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(dbName, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: 'id' })
    request.onerror = () => reject(new Error(storageIssue))
    request.onblocked = () => reject(new Error('Close other Headquarters tabs and try again.'))
    request.onsuccess = () => resolve(request.result)
  })
}

async function transaction<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore, finish: (result: T) => void, fail: (reason: unknown) => void) => void,
) {
  const database = await openFiles()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = database.transaction(storeName, mode)
      let result: T
      let error: unknown = new Error(storageIssue)
      tx.oncomplete = () => resolve(result)
      tx.onabort = () => reject(error)
      const fail = (reason: unknown) => {
        error = reason
        tx.abort()
      }
      run(
        tx.objectStore(storeName),
        (value) => {
          result = value
        },
        fail,
      )
    })
  } finally {
    database.close()
  }
}

export function readLinks() {
  return transaction<LinkedFile[]>('readonly', (store, finish) => {
    const request = store.getAll()
    request.onsuccess = () => finish(request.result)
  })
}

// Start each handle operation while the matching revision is still under
// the readonly transaction. Never wait for a permission prompt inside it.
export function withLinkedHandle<T>(file: LinkedFile, use: (handle: ReadHandle) => T | Promise<T>) {
  return new Promise<T>((resolve, reject) => {
    transaction<void>('readonly', (store, finish, fail) => {
      const request = store.get(file.id)
      request.onsuccess = () => {
        const current: LinkedFile | undefined = request.result
        if (!current || current.revision !== file.revision) {
          fail(new Error(staleLink))
          return
        }
        try {
          resolve(use(current.handle))
          finish()
        } catch (reason) {
          fail(reason)
        }
      }
    }).catch(reject)
  })
}

// One read-write transaction prevents a stale dialog from replacing a newer
// link or bringing back a link cleared in a different tab.
export function replaceLink(previous: LinkedFile | undefined, next: LinkedFile | undefined) {
  const id = previous?.id ?? next?.id
  if (!id || (next && id !== next.id)) throw new Error('Invalid file link.')
  return transaction<void>('readwrite', (store, finish, fail) => {
    const request = store.get(id)
    request.onsuccess = () => {
      if (request.result?.revision !== previous?.revision) {
        fail(new Error(staleLink))
        return
      }
      try {
        if (next) store.put(next)
        else store.delete(id)
        finish()
      } catch {
        fail(new Error(storageIssue))
      }
    }
  })
}

export async function clearFileLinks(commit?: () => void): Promise<void> {
  if (!globalThis.indexedDB) {
    commit?.()
    return
  }
  await transaction<void>('readwrite', (store, finish, fail) => {
    const cleared = store.clear()
    cleared.onsuccess = () => {
      try {
        // The workspace commit must be synchronous so a rejected write can
        // still abort this transaction and keep the previous links intact.
        commit?.()
        finish()
      } catch (reason) {
        fail(reason)
      }
    }
  })
}
