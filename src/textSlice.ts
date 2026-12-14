// Limits and offsets here are UTF-16 code units, just like the field validators.
// Move each boundary inward if it falls between the halves of a code point.
export function textSlice(value: string, start: number, end: number) {
  if ((value.codePointAt(start - 1) ?? 0) > 0xffff) start++
  if ((value.codePointAt(end - 1) ?? 0) > 0xffff) end--
  return value.slice(start, end)
}
