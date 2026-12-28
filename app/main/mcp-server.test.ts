import { afterEach, describe, expect, it } from 'vitest'
import { startMcpServer } from './mcp-server.js'

describe('the local MCP server', () => {
  let close = () => {}
  afterEach(() => close())

  it('listens on localhost only, passes POSTs with a token to core, and rejects the rest', async () => {
    const seen: { token: string; body: unknown }[] = []
    const server = await startMcpServer(async (token, body) => {
      seen.push({ token, body })
      return token === 'good' ? { status: 200, body: { jsonrpc: '2.0', id: 1, result: {} } } : { status: 401, body: null }
    })
    close = server.close
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
    const post = (token: string | null, body: string) =>
      fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body })

    const ok = await post('good', '{"jsonrpc":"2.0","id":1,"method":"ping"}')
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ jsonrpc: '2.0', id: 1, result: {} })
    expect((await post('bad', '{}')).status).toBe(401)
    expect((await post(null, '{}')).status).toBe(401)
    expect((await post('good', 'not json')).status).toBe(400)
    expect((await fetch(server.url)).status).toBe(405)
    expect((await fetch(server.url.replace('/mcp', '/other'), { method: 'POST' })).status).toBe(404)
    expect(seen).toEqual([
      { token: 'good', body: { jsonrpc: '2.0', id: 1, method: 'ping' } },
      { token: 'bad', body: {} }
    ])
  })

  it('sends no body in reply to a notification', async () => {
    const server = await startMcpServer(async () => ({ status: 202, body: null }))
    close = server.close
    const res = await fetch(server.url, { method: 'POST', headers: { authorization: 'Bearer t' }, body: '{"jsonrpc":"2.0","method":"notifications/initialized"}' })
    expect(res.status).toBe(202)
    expect(await res.text()).toBe('')
  })
})
