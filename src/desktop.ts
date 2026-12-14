// Only controls presentation and the choice of sign-in flow. The companion
// independently verifies the single-use launch ticket and app session.
export function isMacApp() {
  return typeof navigator !== 'undefined' && /(?:^|\s)HeadquartersMac\/1(?:\s|$)/.test(navigator.userAgent)
}

type Request =
  | { action: 'calendars' }
  | { action: 'events'; calendarId: string }
  | { action: 'mail' }
  | { action: 'internetAccounts' | 'mailAccounts' | 'calendarAccounts' | 'driveFolder' }
  | { action: 'mailPage' | 'calendarPage' | 'drivePage'; accountId: string; cursor: string }
  | { action: 'forgetFolder'; accountId: string }
  | { action: 'updateInfo' | 'releases' | 'chooseUpdate' | 'downloadUpdate' | 'cancelUpdate' }
  | { action: 'installUpdate'; version: string }
type Bridge = { postMessage: (request: Request) => Promise<unknown> }

export function macBridge() {
  if (!isMacApp() || typeof window === 'undefined') return
  return (window as Window & { webkit?: { messageHandlers?: { hqImport?: Bridge } } }).webkit?.messageHandlers
    ?.hqImport
}

export async function nativeRequest(data: Request) {
  const bridge = macBridge()
  if (!bridge) throw new Error('unavailable')
  return bridge.postMessage(data)
}
