import { textSlice } from '../textSlice'
import { addDays, asDate, dateKey, displayTime, pad } from '../utils'
import { minutes, validDate } from '../plan/logic'
import { actionList, reply } from './actions'
import type { Action, Reply } from './actions'

export const readableDate = (date: string) =>
  asDate(date).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })

const weekdays = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const weekday =
  /\b(?:next\s+|this\s+)?(?:sun(?:day)?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?)\b(?!['’])/i
const monthDay =
  /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/i

export function parseDay(text: string, today: string) {
  const iso = text.match(/\b\d{4}-\d{2}-\d{2}\b/)
  if (iso) return { date: iso[0], token: iso[0] }
  const relative = text.match(/\b(today|tomorrow|tonight|yesterday|in \d{1,3} days?)\b(?!['’])/i)
  if (relative) {
    const word = relative[0].toLowerCase()
    const offset =
      word === 'tomorrow'
        ? 1
        : word === 'yesterday'
          ? -1
          : word.startsWith('in ')
            ? parseInt(word.slice(3), 10)
            : 0
    return { date: addDays(today, offset), token: relative[0] }
  }
  const day = text.match(weekday)
  if (day) {
    const last = day[0].toLowerCase().split(/\s+/).at(-1)!
    const offset = (weekdays.indexOf(last.slice(0, 3)) - asDate(today).getDay() + 7) % 7
    return { date: addDays(today, offset || (/^next/i.test(day[0]) ? 7 : 0)), token: day[0] }
  }
  const month = text.match(monthDay)
  if (month) {
    const suffix = '-' + pad(months.indexOf(month[1].toLowerCase().slice(0, 3)) + 1) + '-' + pad(+month[2])
    const year = Number(month[3] || today.slice(0, 4))
    const date = !month[3] && year + suffix < today ? year + 1 + suffix : year + suffix
    return { date, token: month[0] }
  }
  return { date: '', token: '' }
}

export function parseLength(text: string, fallback: number) {
  const value = text.match(
    /\b(?:for\s+)?(an?(?=\s)|\d+(?:\.\d+)?)\s*[- ]?\s*(minutes?|mins?|m|hours?|hrs?|h)\b/i,
  )
  if (!value) return { duration: fallback, token: '' }
  const count = /^a/i.test(value[1]) ? 1 : Number(value[1])
  return { duration: count * (/^h/i.test(value[2]) ? 60 : 1), token: value[0] }
}

export function parseClock(text: string) {
  const tagged = text.match(/\b(?:(?:at|by|from|for)\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i)
  const matches = [
    tagged,
    text.match(/\b(?:(?:at|by|from|for)\s+)?(\d{1,2}):(\d{2})\b/i),
    text.match(/\b(?:at|by|from)\s+(\d{1,2})\b/i),
    text.match(/\b(noon|midnight)\b/i),
  ].filter((match): match is RegExpMatchArray => !!match)
  const earliest = matches.sort((a, b) => (a.index || 0) - (b.index || 0))[0]
  if (!earliest) return { time: '', token: '' }
  if (/^(?:noon|midnight)$/i.test(earliest[0])) {
    return { time: /^noon/i.test(earliest[0]) ? '12:00' : '00:00', token: earliest[0] }
  }
  const value = earliest
  let hour = +value[1]
  if (value[3]) {
    if (hour < 1 || hour > 12) return { time: 'invalid', token: value[0] }
    hour = (hour % 12) + (/^pm/i.test(value[3]) ? 12 : 0)
  }
  return { time: pad(hour) + ':' + (value[2] || '00'), token: value[0] }
}

const invalidDay = 'Please use a real date, such as tomorrow, Friday or a date in YYYY-MM-DD format.'
const invalidTime = 'Please include a clear time, such as 2 PM or 14:30.'
const replyRange = 'Please choose an end time later than the start time, or specify the duration in minutes.'
const emptyTitle = 'What should I call it? Include a title after “task”, “event” or “note”.'
const help = 'Try “Add a task to call Alex tomorrow” or “Schedule a meeting tomorrow at 2 PM for 30 minutes”.'

function parseCommand(input: string, now: Date): Action | string | null {
  const text = input.trim().replace(/^(?:(?:can|could|would) you\s+)?(?:please\s+)?/i, '')
  const note =
    text.match(
      /^(?:(?:add|create|save|take|make|write)\s+)?(?:a\s+|new\s+)?note(?:\s+that)?(?:\s*[:–-]\s*|\s+|$)([\s\S]*)/i,
    ) ?? text.match(/^(?:write down|remember that)\s+([\s\S]*)/i)
  if (note) {
    const body = note[1].trim()
    if (!body) return 'Include the text you want to save. For example, “Note: Team lunch: Bring the menus”.'
    const sections = body.match(/^([^\r\n:]{1,240})(?:\s*:\s+|\s+[-–—]\s+|\r?\n)([\s\S]+)$/)
    const title = sections ? sections[1] : textSlice(body.split(/\r?\n/)[0], 0, 80)
    return { type: 'note', title, text: sections ? sections[2] : body }
  }

  const explicitTask =
    text.match(
      /^(?:(?:add|create|make|schedule|set)\s+)?(?:a\s+|new\s+)?(?:(?:high priority|priority|important|urgent)\s+)?(?:task|to-?do|reminder)\b(?:\s+(?:to|for|called|named))?\s*[:–-]?\s*(.*)$/i,
    ) ?? text.match(/^remind me (?:to )?(.*)$/i)
  const explicitEvent = text.match(
    /^(?:(?:add|create|book|schedule|set(?: up)?)\s+)?(?:(?:an?|new|calendar)\s+)*event\b(?:\s+(?:for|called|named))?\s*[:–-]?\s*(.*)$/i,
  )
  const schedule = text.match(/^(?:schedule|book|block|set up)\s+(?:an?\s+)?(.*)$/i)
  const add = text.match(/^(?:add|create)\s+(.+)$/i)
  const matched = explicitTask || explicitEvent || schedule || add
  if (!matched) return null
  if (/\b(?:every|recurring|daily|weekly|monthly|annually)\b/i.test(matched[1]))
    return 'I can draft one occurrence at a time. Include a specific day and time.'
  let title = matched[1].replace(/\s+(?:to|on) (?:my |the )?(?:calendar|task list|to-?do list)\b/i, '').trim()
  const isEvent = !!(
    explicitEvent ||
    (schedule && !explicitTask) ||
    (add && !explicitTask && /\b(calendar|appointment|meeting|call with)\b/i.test(add[1]))
  )
  const priority = !isEvent && /\b(?:high priority|priority|important|urgent)\b/i.test(text)
  if (priority) title = title.replace(/\b(?:high priority|priority|important|urgent)\b/gi, '')
  const today = dateKey(now)
  const day = parseDay(title, today)
  if (day.token) title = title.replace(day.token, ' ')
  if (
    (day.date && !validDate(day.date)) ||
    /\b(?:next week|this week|next month|\d{1,2}\/\d{1,2})\b/i.test(title)
  )
    return invalidDay
  const length = isEvent ? parseLength(title, 30) : { duration: 0, token: '' }
  if (length.token) title = title.replace(length.token, ' ')
  const clock = parseClock(title)
  if (clock.token) {
    const after = title.slice(title.indexOf(clock.token) + clock.token.length)
    const range = after.match(
      /^\s*(?:to|until|[-–—])\s*((?:\d{1,2}(?::\d{2})?\s*(?:am|pm)?)|noon|midnight)\b/i,
    )
    if (range) {
      const end = parseClock('at ' + range[1])
      if (
        !isEvent ||
        length.token ||
        !end.time ||
        end.time === 'invalid' ||
        minutes(end.time) >= 1440 ||
        Number(end.time.slice(3)) >= 60
      )
        return invalidTime
      if (
        /^(?:at |from )\d{1,2}$/i.test(clock.token) &&
        /pm$/i.test(range[1]) &&
        minutes(clock.time) < 12 * 60
      ) {
        const shifted = minutes(clock.time) + 12 * 60
        if (shifted < minutes(end.time)) clock.time = pad(Math.floor(shifted / 60)) + ':00'
      }
      length.duration = minutes(end.time) - minutes(clock.time)
      if (length.duration <= 0) return replyRange
      title = title.replace(clock.token + range[0], ' ')
    } else title = title.replace(clock.token, ' ')
  }
  if (/\b(?:in \d+ (?:minutes?|hours?)|morning|afternoon|evening)\b/i.test(title) && !clock.time)
    return invalidTime
  if (/\b\d{1,2}:\d+\b/.test(title) || parseDay(title, today).date) return help
  if (isEvent && !clock.time) return 'When should it start? ' + help
  if (clock.time === 'invalid' || minutes(clock.time) >= 1440 || Number(clock.time.slice(3)) >= 60)
    return invalidTime
  const date = day.date || (clock.time ? today : '')
  if (isEvent && !day.date && minutes(clock.time) < now.getHours() * 60 + now.getMinutes()) {
    return displayTime(clock.time) + ' has already passed today. Add “tomorrow” or give me a specific date.'
  }
  // Remove the connectors left behind by a date, time or duration.
  title = title
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[,.!?]+$/, '')
    .trim()
    .replace(/^(?:(?:on|by|for|at|to|due|called|named)\s+)+/i, '')
    .replace(/(?:[,.!?]|\s+\b(?:due|on|by|at|for|from|before|until))+\s*$/i, '')
    .replace(/^["“]|["”]$/g, '')
    .trim()
  if (!title || /^(?:on|by|for|at|to|due)$/i.test(title)) return emptyTitle
  return isEvent
    ? { type: 'event', title, date, time: clock.time, duration: length.duration }
    : { type: 'task', title, date, time: clock.time, priority }
}

export function commandReply(input: string, now: Date): Reply | null {
  const lines = input.trim().split(/\r?\n/).filter(Boolean)
  const parts = lines.length > 1 && lines.every((line) => parseCommand(line, now) !== null) ? lines : [input]
  const actions: Action[] = []
  for (const line of parts) {
    const action = parseCommand(line, now)
    if (typeof action === 'string') return reply(action)
    if (!action) return null
    actions.push(action)
  }
  const checked = actionList.safeParse(actions)
  if (!checked.success)
    return reply(
      'I couldn’t verify the details. Use up to eight distinct items, titles under 241 characters and event durations of 1 to 1,440 whole minutes.',
    )
  return reply(
    actions.length > 1
      ? 'Review these changes before adding them.'
      : 'Review the new ' + actions[0].type + ' before adding it.',
    checked.data,
  )
}
