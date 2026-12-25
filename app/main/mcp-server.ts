// Local HTTP endpoint for the MCP tools. Listens on 127.0.0.1 only.

import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { McpReply } from '../../contracts/core.js'

const MAX_BODY = 4 * 1024 * 1024

export async function startMcpServer(handle: (token: string, body: unknown) => Promise<McpReply>): Promise<{ url: string; close(): void }> {
  const server: Server = createServer((req, res) => {
    const reply = (status: number, body: unknown = null) => {
      if (body === null) {
        res.writeHead(status).end()
        return
      }
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    }
    if (req.url?.split('?')[0] !== '/mcp') return reply(404)
    if (req.method !== 'POST') return reply(405)
    const auth = req.headers.authorization ?? ''
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : ''
    if (!token) return reply(401)
    void readBody(req).then(
      async (raw) => {
        let body: unknown
        try {
          body = JSON.parse(raw)
        } catch {
          return reply(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
        }
        try {
          const r = await handle(token, body)
          reply(r.status, r.body)
        } catch {
          reply(500, { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal error' } })
        }
      },
      () => reply(413)
    )
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    close() {
      server.close()
      server.closeAllConnections()
    }
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) {
        reject(new Error('too large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}
