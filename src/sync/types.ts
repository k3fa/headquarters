export type SyncKind = 'mail' | 'calendar' | 'drive'
export type SyncProvider = 'mac' | 'google' | 'microsoft'
export type Connection = {
  id: string
  provider: SyncProvider
  kind: SyncKind
  accountId: string
  label: string
  paused: boolean
  cursor: string
  generation: string
  revision: string
  count: number
  updated: number
  error: string
}
export type SyncItem = {
  id: string
  title: string
  at: number
  text?: string
  from?: string
  unread?: boolean
  mailbox?: string
  end?: number
  allDay?: boolean
  location?: string
  calendar?: string
  folder?: string
}
export type SyncedItem = SyncItem & { sourceId: string; kind: SyncKind }
