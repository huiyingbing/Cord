import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = new URL('..', import.meta.url).pathname
const dir = join(root, 'app/renderer/src/i18n')
const zh = JSON.parse(readFileSync(join(dir, 'zh.json'), 'utf8'))
const en = JSON.parse(readFileSync(join(dir, 'en.json'), 'utf8'))
const problems = []

for (const key of Object.keys(zh)) if (!(key in en)) problems.push(`en.json is missing ${key}`)
for (const key of Object.keys(en)) if (!(key in zh)) problems.push(`zh.json is missing ${key}`)
for (const [name, table] of [['zh', zh], ['en', en]])
  for (const [key, value] of Object.entries(table)) if (typeof value !== 'string' || !value.trim()) problems.push(`${name}.json: ${key} is empty`)
for (const [key, value] of Object.entries(en)) if (key !== 'language.zh' && /[\u4e00-\u9fff]/.test(value)) problems.push(`en.json: ${key} contains Chinese`)

function walk(d) {
  for (const name of readdirSync(d)) {
    const p = join(d, name)
    if (statSync(p).isDirectory()) { if (p !== dir) walk(p); continue }
    if (!/\.(tsx?|jsx?)$/.test(name) || /\.test\.tsx?$/.test(name)) continue
    const source = readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    source.split('\n').forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, '')
      if (/[\u4e00-\u9fff]/.test(code)) problems.push(`${relative(root, p)}:${i + 1} has hard-coded Chinese; move it to a language file`)
    })
  }
}
walk(join(root, 'app/renderer/src'))

if (problems.length) {
  console.error(problems.join('\n'))
  process.exit(1)
}
console.log(`Language files OK: ${Object.keys(zh).length} strings`)
