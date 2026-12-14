// The same vector source as the installed web app, at each Finder scale.
import { readFile, writeFile } from 'node:fs/promises'
import sharp from 'sharp'
function block(id, data) {
  const header = Buffer.alloc(8)
  header.write(id)
  header.writeUInt32BE(data.length + 8, 4)
  return Buffer.concat([header, data])
}
const source = (await readFile('public/hq-icon.svg', 'utf8'))
  .replace('viewBox="0 0 40 40"', 'viewBox="-4.85 -4.85 49.7 49.7"')
  .replace('<rect ', '<rect rx="9" ')
const icons = []
for (const [label, size] of Object.entries({
  icp4: 16,
  icp5: 32,
  icp6: 64,
  ic07: 128,
  ic08: 256,
  ic09: 512,
  ic10: 1024,
  ic11: 32,
  ic12: 64,
  ic13: 256,
  ic14: 512,
})) {
  const png = await sharp(Buffer.from(source), { density: 144 }).resize(size, size).png().toBuffer()
  icons.push(block(label, png))
}
await writeFile(process.argv[2], block('icns', Buffer.concat(icons)))
