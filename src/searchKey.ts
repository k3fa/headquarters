// Only compare these keys. Keep the original record text for display and export.
export function searchKey(value: string) {
  // Lowercasing a Greek sigma depends on its position in a word, so a
  // substring typed in isolation may end with a different lowercase form.
  return value.normalize('NFC').toLowerCase().replace(/ς/g, 'σ')
}
