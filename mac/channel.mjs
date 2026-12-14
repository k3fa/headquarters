// Generate the GitHub downloads/latest.json channel only from a matching pair
// of signed, versioned app archives. No signing credentials are needed here.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { verifyArchive } from './update.mjs'

const dir = process.argv[2]
if (!dir || process.argv.length !== 3) throw Error('Specify the directory containing the signed Mac ZIPs')
const key = readFileSync(new URL('public.pem', import.meta.url))
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const manifest = { version }
for (const [arch, name] of [
  ['arm64', 'Apple-Silicon'],
  ['x86_64', 'Intel'],
]) {
  const bytes = readFileSync(join(dir, 'Headquarters-Mac-' + name + '.zip'))
  const signed = verifyArchive(bytes, key, '0.0.0', arch)
  if (signed.version !== version) throw Error('Release version mismatch')
  manifest[arch] = createHash('sha256').update(bytes).digest('hex')
}
console.log(JSON.stringify(manifest, null, 2))
