// Only controls presentation and the choice of sign-in flow. The companion
// independently verifies the single-use launch ticket and app session.
export function isMacApp() {
  return typeof navigator !== 'undefined' && /(?:^|\s)HeadquartersMac\/1(?:\s|$)/.test(navigator.userAgent)
}
