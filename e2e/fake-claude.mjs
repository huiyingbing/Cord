import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
const say = (o) => process.stdout.write(JSON.stringify(o) + '\n')

if (args[0] === '--version') {
  console.log('2.1.347 (Claude Code)')
  process.exit(0)
}
if (args[0] === 'auth') {
  console.log(JSON.stringify({ loggedIn: true, subscriptionType: 'max' }))
  process.exit(0)
}

const dir = process.env.FAKE_DIR
const resume = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null
if (dir && resume && existsSync(`${dir}/gone`)) {
  const error = `No conversation found with session ID: ${resume}`
  console.error(error)
  say({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [error] })
  process.exit(1)
}

let mode = args[args.indexOf('--permission-mode') + 1]
let left = 0
function edit() {
  if (left === 0) return reply('All three are done.')
  left--
  if (mode !== 'manual') return setTimeout(edit, 100)
  say({ type: 'control_request', request_id: `edit-${left}`, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: `edit ${3 - left} of 3` }, tool_use_id: 't' } })
}

function reply(text, origin) {
  say({ type: 'system', subtype: 'init' })
  say({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'text' } } })
  say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } })
  say({ type: 'result', subtype: 'success', is_error: false, result: text, origin, usage: { input_tokens: 1, output_tokens: 1 } })
  say({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
}

const state = (state) => say({ type: 'system', subtype: 'session_state_changed', state })
const task = { task_id: 'task1', task_type: 'local_bash', description: 'Preview the page', start_time: 0 }
let serving = null
const tell = () => say({ type: 'system', subtype: 'background_tasks_changed', tasks: serving ? [task] : [] })
function end(status) {
  clearInterval(serving)
  serving = null
  say({ type: 'system', subtype: 'task_notification', task_id: task.task_id, status })
  tell()
}
function serve() {
  const output = `${dir}/task1.output`
  let n = 0
  writeFileSync(output, '')
  task.start_time = Date.now()
  say({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'serve', name: 'Bash', input: { command: 'npm run dev', run_in_background: true } }] } })
  serving = setInterval(() => {
    appendFileSync(output, `request ${++n}\n`)
    if (!existsSync(`${dir}/done`)) return
    end('completed')
    state('running')
    reply('The preview has finished.', { kind: 'task-notification' })
  }, 50)
  tell()
  say({ type: 'system', subtype: 'task_started', task_id: task.task_id, tool_use_id: 'serve' })
  say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'serve', content: `Command running in background with ID: task1. Output is being written to: ${output}. You will be notified` }] } })
  reply('The preview is open.')
}

const part = (name) => Array.from({ length: 25 }, (_, i) => `- ${name} note ${i + 1}: parking, catering and equipment are fine`).join('\n')
const report = `## Riverside\n\n${part('Riverside')}\n\n## Terms\n\nThe **refund** is paid within 30 days.\n\n## Hilltop\n\n${part('Hilltop')}`

createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.type === 'control_request') {
    const ok = (response) => say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response } })
    if (m.request.subtype === 'initialize') return ok({ models: [{ value: 'opus', resolvedModel: 'opus-x', displayName: 'Opus', supportedEffortLevels: ['high'] }] })
    if (m.request.subtype === 'get_settings') return ok({ applied: { model: 'opus-x', effort: 'high' } })
    if (m.request.subtype === 'set_permission_mode') {
      mode = m.request.mode
      return ok({ mode })
    }
    if (m.request.subtype === 'stop_task') end('stopped')
    if (m.request.subtype === 'interrupt' && serving) {
      say({ type: 'result', subtype: 'error_during_execution', is_error: true })
      state('idle')
    }
    return ok({})
  }
  if (m.type === 'control_response') return m.response.request_id === 'ask' ? reply('Done.') : edit()
  if (m.type !== 'user') return
  const said = args.includes('user,project,local') ? JSON.stringify(m.message.content) : ''
  if (dir && said) appendFileSync(`${dir}/turns.jsonl`, JSON.stringify({ pid: process.pid, resume, content: m.message.content }) + '\n')
  if (said.includes('[edit three]')) {
    left = 3
    return edit()
  }
  state('running')
  if (said.includes('[serve]')) return serve()
  if (said.includes('[hang]')) return
  if (said.includes('[report]')) return reply(report)
  if (!said.includes('[ask]')) return reply('OK')
  say({ type: 'control_request', request_id: 'ask', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'echo 1' }, tool_use_id: 't' } })
})
