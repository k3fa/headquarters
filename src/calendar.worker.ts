import { calendarImport } from './calendarImport'
self.onmessage = (event) => {
  try {
    self.postMessage(calendarImport(event.data))
  } catch {
    self.postMessage(null)
  }
}
