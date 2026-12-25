import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = new URL('..', import.meta.url).pathname
const read = (name) => JSON.parse(readFileSync(join(root, name), 'utf8'))
const { version } = read('package.json')
const notes = read('release-notes.json')[version]
if (!notes?.zh?.trim() || !notes?.en?.trim()) {
  console.error(`release-notes.json needs English and Chinese notes for ${version}.`)
  process.exit(1)
}

const run = (file, args) => execFileSync(file, args, { cwd: root, stdio: 'inherit' })
run('npm', ['run', 'build'])
run(join(root, 'node_modules/.bin/electron-builder'), ['--mac', '--arm64', '--publish', 'never'])

const file = `Cord-${version}.dmg`
const out = join(root, 'release')
if (!existsSync(join(out, file))) {
  console.error(`Packaging failed: release/${file} was not created.`)
  process.exit(1)
}
const latest = join(out, 'latest.json')
writeFileSync(latest + '.tmp', JSON.stringify({ version, file, notes: { zh: notes.zh, en: notes.en } }, null, 2) + '\n')
renameSync(latest + '.tmp', latest)
console.log(`Created release/${file}`)
