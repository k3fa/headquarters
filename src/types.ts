export type Page =
  | 'brief'
  | 'attention'
  | 'chat'
  | 'feed'
  | 'calendar'
  | 'plan'
  | 'projects'
  | 'career'
  | 'leadership'
  | 'updates'
  | 'history'
  | 'connections'
  | 'settings'
  | 'notes'
export type Editor = 'task' | 'event' | 'project' | 'note' | 'import' | 'post' | 'search'
export type Modal = {
  suggestionKey?: string
  kind: Editor
  id?: string
  date?: string
  time?: string
  projectId?: string
  title?: string
}
export type Task = {
  id: string
  title: string
  date: string
  time: string
  priority: boolean
  status: 'Next' | 'In progress' | 'Waiting' | 'Done'
  projectId: string
  notes: string
  url: string
}
export type HQEvent = {
  id: string
  title: string
  date: string
  time: string
  duration: number
  color: Color
  location: string
  notes: string
  allDay?: boolean
  uid?: string
}
export type Color = 'blue' | 'violet' | 'orange' | 'green' | 'rose'
export type Project = {
  taskId?: string
  id: string
  title: string
  color: Color
  description: string
  nextAction: string
  url: string
  milestones: { id: string; title: string; date: string; taskId?: string; done: boolean }[]
}
export type Note = { id: string; title: string; text: string; updated: string; source?: string }
export type Profile = { name: string; headline: string; bio: string; location: string; url: string }
export type CareerEntry = {
  id: string
  kind: string
  title: string
  organization: string
  summary: string
  start: string
  end: string
  featured: boolean
  url: string
}
export type Goal = {
  taskId?: string
  id: string
  title: string
  date: string
  milestones: Project['milestones']
}
export type Entry = {
  taskId?: string
  kind?: 'Reflection' | 'Note'
  id: string
  title: string
  text: string
  date: string
  goalId: string
  nextAction: string
  parentId?: string
}
export type Post = {
  id: string
  title: string
  body: string
  source: string
  url: string
  category: 'Personal' | 'Projects' | 'Interests'
  created: string
  saved: boolean
  hidden: boolean
  read: boolean
  comments: { id: string; text: string; created: string }[]
}
export type Activity = { read?: boolean; id: string; title: string; page: Page; created: string }
export type Chat = {
  id: string
  title: string
  updated: string
  messages: {
    role: 'user' | 'assistant'
    content: string
    provider?: 'local' | 'chatgpt' | 'openrouter' | 'ollama'
    scope?: string
    proposal?: { state: 'pending' | 'applied' | 'discarded'; actions: unknown[] }
  }[]
}
export type Data = {
  version: 1
  sample: boolean
  setupStep?: 'profile' | 'provider' | 'data' | 'feed'
  setupReview?: true
  feedPreferences?: Post['category'][]
  profile: Profile
  theme: 'system' | 'light' | 'dark'
  tasks: Task[]
  events: HQEvent[]
  projects: Project[]
  notes: Note[]
  posts: Post[]
  career: CareerEntry[]
  dismissed: string[]
  goals: Goal[]
  entries: Entry[]
  history: Activity[]
  chats: Chat[]
}
export type AppContext = {
  data: Data
  today: string
  now: Date
  page: Page
  target: string
  modal: Modal | null
  go: (page: Page, target?: string) => void
  open: (modal: Modal) => void
  close: () => void
  replaceWorkspace: (
    next: Data,
    expected: Data,
    kind: 'reset' | 'restore',
    active: () => boolean,
  ) => Promise<void>
  ensureCurrent: () => boolean
  registerChatDraft: (text: string) => void
  replacementPending: boolean
  workspaceGeneration: string
  workspaceSaved: boolean
  reloadEditor: () => void
  editorRevision: number
  update: (fn: (draft: Data) => void, description?: string, page?: Page) => void
  guardedUpdate: (fn: (draft: Data) => boolean, description?: string, page?: Page) => Promise<boolean>
  toast: (message: string, undo?: () => void) => void
  briefDraft: string
  setBriefDraft: (value: string) => void
  ask: (prompt: string) => void
  prompt: string
  clearPrompt: () => void
}
