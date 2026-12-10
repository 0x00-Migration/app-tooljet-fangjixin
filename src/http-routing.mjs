import { Agent, createServer, request } from 'node:http'
import { connect } from 'node:net'

function endToEndHeaders(headers) {
  const result = { ...headers }
  const named = String(headers.connection || '').toLowerCase().split(',')
  for (const key of ['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', ...named]) {
    delete result[key.trim()]
  }
  return result
}

// The outer socket relay handles Dopame's half-close. Here HTTP framing lets
// each request on a browser connection select its own application service.
export function routeRequests(route) {
  const agents = new Map()
  const server = createServer((req, res) => {
    const socketPath = route(req.url)
    if (!agents.has(socketPath)) agents.set(socketPath, new Agent({ keepAlive: true, maxFreeSockets: 8 }))
    const upstream = request({
      socketPath, path: req.url, method: req.method,
      headers: endToEndHeaders(req.headers), agent: agents.get(socketPath),
    }, response => {
      res.writeHead(response.statusCode, endToEndHeaders(response.headers))
      response.on('error', () => res.destroy())
      response.pipe(res)
    })
    upstream.on('error', () => {
      if (res.destroyed) return
      if (res.headersSent) return res.destroy()
      res.writeHead(503, { 'Retry-After': '2', 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('ToolJet 服务正在重新连接。')
    })
    req.on('error', () => upstream.destroy())
    res.on('close', () => { if (!res.writableFinished) upstream.destroy() })
    req.pipe(upstream)
  })

  // Upgraded connections carry the editor's live protocol after the handshake.
  const upgrades = new Set()
  server.on('upgrade', (req, client, head) => {
    const upstream = connect(route(req.url))
    upgrades.add(client)
    client.on('close', () => { upgrades.delete(client); upstream.destroy() })
    client.on('error', () => upstream.destroy())
    upstream.on('error', () => client.destroy())
    upstream.on('close', () => client.destroy())
    upstream.once('connect', () => {
      const header = [req.method + ' ' + req.url + ' HTTP/' + req.httpVersion]
      for (let i = 0; i < req.rawHeaders.length; i += 2) header.push(req.rawHeaders[i] + ': ' + req.rawHeaders[i + 1])
      upstream.write(header.join('\r\n') + '\r\n\r\n')
      if (head.length) upstream.write(head)
      client.pipe(upstream).pipe(client)
    })
  })
  const closeHttp = server.closeAllConnections.bind(server)
  server.closeAllConnections = () => {
    closeHttp()
    for (const client of upgrades) client.destroy()
    for (const agent of agents.values()) agent.destroy()
    agents.clear()
  }
  return server
}
