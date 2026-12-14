import type { BrowserContextOptions } from '@playwright/test'
import { sample } from '../src/sample'

// Existing-workspace scenarios opt in. Loading storage once at context creation
// keeps reloads, storage clearing and subsequent tabs true to the saved state.
export function sampleState(baseURL: string | undefined, now?: Date) {
  if (!baseURL) throw new Error('A test origin is required for the sample workspace')
  const origin = new URL(baseURL).origin
  const localStorage = [{ name: 'headquarters.workspace.v1', value: JSON.stringify(sample(now)) }]
  return { cookies: [], origins: [{ origin, localStorage }] }
}

export function sampleWorkspace(now?: Date) {
  return async (
    { baseURL }: Pick<BrowserContextOptions, 'baseURL'>,
    use: (state: BrowserContextOptions['storageState']) => Promise<void>,
  ) => use(sampleState(baseURL, now))
}
