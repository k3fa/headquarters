import { emailFile } from './emailFile'
import { messageNote } from './importSources'
import { textSlice } from './textSlice'
import type { Data, Note } from './types'
import { uid } from './utils'
import { inspectBackup, maxEnvelopeBytes, type Encrypted } from './backup'
import type { calendarImport } from './calendarImport'
type CalendarResult = ReturnType<typeof calendarImport>
export type FileImport =
  { kind: 'backup'; data: Data } | { kind: 'calendar'; result: CalendarResult } | { kind: 'note'; note: Note }

function calendar(text: string): Promise<CalendarResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./calendar.worker.ts', import.meta.url), { type: 'module' })
    const stop = () => {
      clearTimeout(timer)
      worker.terminate()
    }
    const fail = () => {
      stop()
      reject(new Error('Could not read this calendar. Check the file or try a smaller export.'))
    }
    const timer = setTimeout(fail, 7000)
    worker.onmessage = (e) => {
      if (!e.data) return fail()
      stop()
      resolve(e.data)
    }
    worker.onerror = fail
    worker.postMessage(text)
  })
}
export async function readFile(file: File): Promise<FileImport | Encrypted> {
  const ext = file.name.split('.').pop()?.toLowerCase()
  if (file.size > (ext === 'json' ? maxEnvelopeBytes : 4_000_000))
    throw new Error('This file exceeds the import limit.')
  const bytes = await file.arrayBuffer()
  if (ext === 'eml') return { kind: 'note', note: await messageNote(emailFile(bytes)) }
  let raw: string
  try {
    raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error(
      ext === 'json'
        ? 'This file isn’t valid UTF-8. Choose a UTF-8 JSON backup.'
        : ext === 'ics'
          ? 'This file isn’t valid UTF-8. Choose a UTF-8 calendar file.'
          : 'This file isn’t valid UTF-8. Choose a UTF-8 text file.',
    )
  }
  if (!raw.trim() || raw.includes('\x00')) throw new Error('Choose a non-empty text file.')
  if (ext === 'json') return inspectBackup(raw)
  if (ext === 'ics') return { kind: 'calendar', result: await calendar(raw) }
  if (!['md', 'txt', 'markdown', 'csv'].includes(ext ?? ''))
    throw new Error('This file type is not supported.')
  if (raw.length > 100000) throw new Error('Text imports can contain up to 100,000 characters.')
  return {
    kind: 'note',
    note: {
      id: uid(),
      source: file.name,
      title: textSlice(file.name.replace(/\.[^.]+$/, ''), 0, 240).trim() || 'Imported note',
      text: raw.trim(),
      updated: new Date().toISOString(),
    },
  }
}
