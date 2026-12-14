// Keep this entry parseable even when an older Node is first on PATH.
// A release manifest detects missing and mixed files after extraction.
// The separate archive checksum is still needed to verify the download.
var fs = require('fs')
var path = require('path')
var crypto = require('crypto')
var root = path.resolve(__dirname, '..')
var version = process.versions.node
var parts = version.split('.')

function read(file) {
  return fs.readFileSync(path.join(root, file))
}

function checkInstall() {
  var files = [
    'companion/check-install.cjs',
    'companion/server.mjs',
    'companion/accounts.mjs',
    'companion/openai.mjs',
    'companion/ollama.mjs',
    'dist/index.html',
  ]
  var html = read('dist/index.html').toString()
  var references = /(?:src|href)="\/(assets\/[\w.-]+\.(?:js|css))"/g
  var match
  while ((match = references.exec(html))) files.push('dist/' + match[1])
  if (
    !files.some(function (file) {
      return /^dist\/assets\/.+\.js$/.test(file)
    })
  )
    return false

  if (!fs.existsSync(path.join(root, 'release.json'))) {
    // A locally built development checkout has no archive manifest.
    return files.every(function (file) {
      return fs.statSync(path.join(root, file)).isFile()
    })
  }

  var release = JSON.parse(read('release.json').toString())
  if (release.format !== 1 || release.version !== JSON.parse(read('package.json').toString()).version)
    return false
  var hashes = release.files
  if (
    !files.every(function (file) {
      return typeof hashes[file] === 'string'
    })
  )
    return false
  return Object.keys(hashes).every(function (file) {
    if (!/^dist\//.test(file) && !/^companion\/[\w.-]+\.[cm]js$/.test(file)) return true
    if (!/^[\w-]+(?:\/[\w-][\w.-]*)+$/.test(file)) return false
    return crypto.createHash('sha256').update(read(file)).digest('hex') === hashes[file]
  })
}

if (+parts[0] < 22 || (+parts[0] === 22 && +parts[1] < 18)) {
  var guidance =
    'Headquarters needs Node.js 22.18.0 or later. Found ' +
    version +
    '. Update Node.js at https://nodejs.org/ and run this launcher again.'
  console.error(guidance)
  process.exitCode = 1
} else {
  var ok = false
  var missing = false
  try {
    ok = checkInstall()
  } catch (error) {
    missing = error.code === 'ENOENT' || error.code === 'ENOTDIR'
  }
  if (!ok) {
    // The launchers avoid retrying with another runtime for an incomplete app.
    var message = missing
      ? 'Headquarters files are missing. Extract the entire archive, then run the launcher from the extracted folder.'
      : 'Some Headquarters files do not match this release. Download a fresh copy, extract the entire archive into a new folder, and run the launcher from there.'
    console.log(message)
    process.exitCode = 66
  }
}
