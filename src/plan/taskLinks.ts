import type { Data } from '../types'
import { taskRefs, unlinkTask } from '../workspace/logic'

/** Preserve linked milestone progress when a task is removed. Undo only restores
 * references that still exist and have not since been linked to another task. */
export function removeTask(data: Data, id: string) {
  const index = data.tasks.findIndex((task) => task.id === id)
  if (index < 0) return
  const task = data.tasks[index]
  const removed = taskRefs(data).flatMap((ref, position) => {
    if (ref.taskId !== id) return []
    const previous = { id: ref.id, position, done: ref.done }
    unlinkTask(ref, data.tasks)
    return [previous]
  })
  data.tasks.splice(index, 1)
  return (draft: Data) => {
    if (draft.tasks.some((current) => current.id === id)) return
    draft.tasks.splice(index, 0, task)
    const refs = taskRefs(draft)
    for (const previous of removed) {
      const atPosition = refs[previous.position]
      const ref = atPosition?.id === previous.id ? atPosition : refs.find((item) => item.id === previous.id)
      if (ref && !ref.taskId) {
        ref.taskId = id
        if (previous.done !== undefined) ref.done = previous.done
      }
    }
  }
}
