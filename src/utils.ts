export const uid = () => crypto.randomUUID() as string
export const pad = (value: number) => String(value).padStart(2, '0')
export function dateKey(date = new Date()) {
  return [String(date.getFullYear()).padStart(4, '0'), pad(date.getMonth() + 1), pad(date.getDate())].join(
    '-',
  )
}
export const asDate = (date: string) => new Date(date + 'T12:00:00')
export function addDays(date: string, n: number) {
  const result = asDate(date)
  result.setDate(result.getDate() + n)
  return dateKey(result)
}
export function displayTime(time: string) {
  if (!time) return 'All day'
  const [hour, minutes] = time.split(':')
  return (+hour % 12 || 12) + ':' + minutes + (+hour >= 12 ? ' PM' : ' AM')
}
export function safeUrl(value: string) {
  if (!value || !/^https?:\/\//i.test(value.trim())) return ''
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : ''
  } catch {
    return ''
  }
}
export function download(name: string, content: string, type = 'text/plain') {
  const href = URL.createObjectURL(new Blob([content], { type: type + ';charset=utf-8' }))
  const link = document.createElement('a')
  link.href = href
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(href), 30_000)
}
export const pageNames = {
  brief: 'Daily brief',
  attention: 'Daily attention',
  chat: 'AI chat',
  feed: 'Feed',
  calendar: 'Calendar',
  plan: 'Work plan',
  projects: 'Projects',
  career: 'Career',
  leadership: 'Leadership',
  updates: 'Updates',
  history: 'History',
  connections: 'Connections',
  settings: 'Settings',
  notes: 'Notes',
}

export async function copyDraft(container: HTMLElement | null, text = '') {
  const fields = container?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    'textarea, input:not([type]), input[type=text], input[type=date], input[type=month], input[type=time], input[type=url], select',
  )
  const value =
    text ||
    Array.from(fields ?? [])
      .map((el) => el.value)
      .filter(Boolean)
      .join('\n')
  try {
    if (!value) throw new Error()
    await navigator.clipboard.writeText(value)
    return 'Draft copied.'
  } catch {
    return 'Couldn’t copy the draft. Select the text and copy it manually.'
  }
}
