// Use UTC only for calendar arithmetic. These are date fields, so a 23- or
// 25-hour local day must still count as one full step.
export function milestoneDates(deadline: string, count: number, spacing: number): string[] {
  const end = Date.parse(deadline + 'T00:00:00Z')
  if (!Number.isFinite(end) || new Date(end).toISOString().slice(0, 10) !== deadline) {
    throw new RangeError('Choose a valid target date.')
  }
  if (!Number.isSafeInteger(count) || count < 1 || count > 100) {
    throw new RangeError('Use a whole number from 1 to 100 for the number of steps.')
  }
  if (!Number.isSafeInteger(spacing) || spacing < 1) {
    throw new RangeError('Use a whole number of days between milestones.')
  }
  const interval = spacing * 86_400_000
  if (end - (count - 1) * interval < Date.parse('0001-01-01T00:00:00Z')) {
    throw new RangeError('Choose a shorter time between milestones.')
  }
  return Array.from({ length: count }, (_, index) => {
    const remaining = count - index - 1
    return new Date(end - remaining * interval).toISOString().slice(0, 10)
  })
}
