// JSON.parse keeps only the final value of a repeated key. A backup with
// competing copies of e.g. "notes" should never reach the replacement screen.
// Let the native parser validate syntax first. Then scan only object keys,
// decoding escaped names the same way as JSON.parse and skipping string values.
export function parseBackupJson(raw: string): unknown {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Could not read the JSON file. Choose a Headquarters backup.')
  }
  const objects: Set<string>[] = []
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '{') objects.push(new Set())
    else if (raw[i] === '}') objects.pop()
    else if (raw[i] === '"') {
      const start = i
      let escaped = false
      while (raw[++i] !== '"') {
        if (raw[i] === '\\') {
          escaped = true
          i++
        }
      }
      let next = i + 1
      while (raw.charCodeAt(next) <= 32) next++
      if (raw[next] !== ':') continue
      const key: string = escaped ? JSON.parse(raw.slice(start, i + 1)) : raw.slice(start + 1, i)
      const keys = objects[objects.length - 1]
      if (keys.has(key)) throw new Error('This backup contains duplicate JSON keys. Choose another backup.')
      keys.add(key)
    }
  }
  return parsed
}
