// The last published version of the app, with the libraries that it came with, for testing that it gets
// along with the code here. It is the newest version tag, because publishing a release makes the tag.
// DAWLEY_RELEASED=v0.3.0 takes another one.
const { execFileSync, execSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const VERSION = /^v(\d+)\.(\d+)\.(\d+)$/
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

let found

// Returns { version, dir }, or null without git or a network. On GitHub that is an error instead, so
// that the tests can't pass there without it.
module.exports = function released() {
  if (found !== undefined) return found
  try {
    found = get(process.env.DAWLEY_RELEASED || newest())
  } catch (err) {
    if (process.env.CI || process.env.DAWLEY_RELEASED) throw err
    console.log('# The last published version is not available, so nothing is compared with it: ' + err.message.split('\n')[0])
    found = null
  }
  return found
}

function newest() {
  const tags = git('ls-remote', '--tags', '--refs', 'origin').split('\n').map((line) => line.split('refs/tags/')[1])
  const order = (tag) => VERSION.exec(tag).slice(1).reduce((sum, n) => sum * 10000 + Number(n), 0)
  const [tag] = tags.filter((tag) => VERSION.test(tag)).sort((a, b) => order(b) - order(a))
  if (!tag) throw new Error('No published version found')
  return tag
}

function get(version) {
  if (!VERSION.test(version)) throw new Error('Not a version: ' + version)
  const dir = path.join(ROOT, 'node_modules', '.cache', 'dawley-' + version)
  if (fs.existsSync(dir)) return { version, dir }
  const temp = dir + '-' + process.pid
  fs.mkdirSync(temp, { recursive: true })
  try {
    git('fetch', '--quiet', '--depth=1', 'origin', `+refs/tags/${version}:refs/tags/${version}`)
    git('archive', '--format=tar', '--output=' + path.join(temp, 'app.tar'), version)
    execFileSync('tar', ['-xf', 'app.tar'], { cwd: temp })
    fs.rmSync(path.join(temp, 'app.tar'))
    execSync('npm ci --omit=dev --ignore-scripts --no-audit --no-fund', { cwd: temp, stdio: ['ignore', 'ignore', 'pipe'] })
    fs.renameSync(temp, dir)
  } catch (err) {
    fs.rmSync(temp, { recursive: true, force: true })
    if (!fs.existsSync(dir)) throw err // or another run was faster
  }
  return { version, dir }
}
