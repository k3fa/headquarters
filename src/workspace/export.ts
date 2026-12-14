import type { Data, Task } from '../types'
import { getLinkedTask, milestoneDone, type TaskRef } from './logic'

// Treat notebook contents as text, even in a Markdown viewer that supports HTML.
function literal(value: string) {
  return value
    .trim()
    .replace(/[\\`*_{}[\]()#+.!<>|~&-]/g, '\\$&')
    .replace(/\r?\n/g, '  \n')
}

function taskLine(ref: TaskRef, tasks: Task[]) {
  const task = getLinkedTask(ref, tasks)
  if (!task) return ''
  return ['Work plan', literal(task.title), task.status, task.date].filter(Boolean).join(' · ')
}

export function leadershipMarkdown(data: Data) {
  const blocks = ['# Leadership notebook', '## Goals']
  for (const goal of data.goals) {
    blocks.push('### ' + literal(goal.title))
    if (goal.date) blocks.push('Target ' + goal.date)
    blocks.push(taskLine(goal, data.tasks))
    const steps = goal.milestones.slice().sort((a, b) => a.date.localeCompare(b.date))
    blocks.push(
      steps
        .map((step) => {
          const status = milestoneDone(step, data.tasks) ? '[x]' : '[ ]'
          const detail = [literal(step.title), step.date, taskLine(step, data.tasks)]
            .filter(Boolean)
            .join(' · ')
          return '- ' + status + ' ' + detail
        })
        .join('\n'),
    )
  }

  const sorted = data.entries.slice().sort((a, b) => b.date.localeCompare(a.date))
  for (const kind of ['Reflection', 'Note']) {
    blocks.push('## ' + kind + 's')
    for (const entry of sorted) {
      if ((entry.kind || 'Note') !== kind) continue
      const goal = data.goals.find((g) => g.id === entry.goalId)
      const parent = data.entries.find((e) => e.id === entry.parentId)
      blocks.push('### ' + literal(entry.title))
      blocks.push([entry.date, goal ? literal(goal.title) : ''].filter(Boolean).join(' · '))
      if (parent) blocks.push('Following up on “' + literal(parent.title) + '”')
      blocks.push(literal(entry.text))
      if (entry.nextAction) blocks.push('**Next action** ' + literal(entry.nextAction))
      blocks.push(taskLine(entry, data.tasks))
    }
  }
  return blocks.filter(Boolean).join('\n\n') + '\n'
}
