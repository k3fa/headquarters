/** An interval is half-open. Adjacent appointments can reuse the same space. */
export interface Interval {
  start: number
  end: number
}

export interface Positioned<T extends Interval> {
  item: T
  column: number
  columns: number
}

/**
 * Split a day's appointments into independent overlap groups, then assign the
 * lowest available column within each. For each group we need exactly as many
 * columns as its peak simultaneous attendance.
 */
export function partitionIntervals<T extends Interval>(input: readonly T[]): Positioned<T>[] {
  const sorted = input.slice().sort((a, b) => a.start - b.start || b.end - a.end)
  const result: Positioned<T>[] = []
  const ends: number[] = []
  let groupStart = 0
  let groupEnd = -Infinity

  function finishGroup() {
    for (let index = groupStart; index < result.length; index++) {
      result[index]!.columns = ends.length
    }
    groupStart = result.length
    ends.length = 0
  }

  for (const item of sorted) {
    if (!(item.end > item.start)) continue
    if (item.start >= groupEnd) finishGroup()
    const available = ends.findIndex((end) => end <= item.start)
    const column = available === -1 ? ends.length : available
    ends[column] = item.end
    result.push({ item, column, columns: 1 })
    groupEnd = Math.max(groupEnd, item.end)
  }
  finishGroup()
  return result
}

/** Navigate a month without carrying Jan 31 into March. */
export function shiftMonth(date: string, amount: number): string {
  const cursor = new Date(date + 'T00:00:00Z')
  const originalDay = cursor.getUTCDate()
  cursor.setUTCMonth(cursor.getUTCMonth() + amount + 1, 0)
  cursor.setUTCDate(Math.min(originalDay, cursor.getUTCDate()))
  return cursor.toISOString().slice(0, 10)
}

export function monday(date: string): string {
  const cursor = new Date(date + 'T00:00:00Z')
  cursor.setUTCDate(cursor.getUTCDate() - ((cursor.getUTCDay() + 6) % 7))
  return cursor.toISOString().slice(0, 10)
}

/** Each visible week runs from Monday through Sunday. */
export function monthGrid(date: string): string[] {
  const first = date.slice(0, 7) + '-01'
  const from = monday(first)
  const until = shiftMonth(first, 1)
  const cursor = new Date(from + 'T00:00:00Z')
  const dates: string[] = []
  let key = from
  while ((key < until || dates.length % 7) && dates.length < 42) {
    dates.push(key)
    cursor.setUTCDate(cursor.getUTCDate() + 1)
    key = cursor.toISOString().slice(0, 10)
  }
  return dates
}
