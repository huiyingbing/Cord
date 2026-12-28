// Uses a project path with Chinese characters.

import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

function run(script: string, files: Record<string, string>) {
  const root = join(mkdtempSync(join(tmpdir(), 'cord-scripts-')), '我的 项目')
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true })
    writeFileSync(join(root, name), text)
  }
  cpSync(join(import.meta.dirname, script), join(root, 'scripts', script))
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(root, 'scripts', script)], { encoding: 'utf8' })
  return { status, output: stdout + stderr }
}

it('the language check and packaging find their files when the project path has spaces and Chinese characters', () => {
  const checked = run('check-i18n.mjs', { 'app/renderer/src/i18n/zh.json': '{"a":"好"}', 'app/renderer/src/i18n/en.json': '{"a":"ok"}' })
  expect(checked.output).toContain('Language files OK: 1 strings')
  const packaged = run('package.mjs', { 'package.json': '{"version":"9.9.9"}', 'release-notes.json': '{}' })
  expect(packaged).toMatchObject({ status: 1, output: expect.stringContaining('release-notes.json needs English and Chinese notes for 9.9.9') })
})
