import { Agent, createServer, request } from 'node:http'
import { connect } from 'node:net'

// Some upstream ToolJet GETs change sessions. Only these enterprise reads can
// safely be repeated if their pooled connection closes before a response.
const pooledReads = new Set([
  '', '/', '/app.js', '/app.css', '/health', '/api/session', '/api/models', '/api/models/tables',
  '/api/approvers', '/api/workflow/todos', '/api/workflow/requests', '/api/offline/queue',
  '/api/deps/apps', '/api/deps/assets', '/api/deps/invalid', '/api/deps/overview', '/api/deps/releases', '/api/deps/snapshots',
].map(path => '/dopame-ent' + path))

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
    const pooled = (req.method === 'GET' || req.method === 'HEAD') &&
      !req.headers['transfer-encoding'] && Number(req.headers['content-length'] || 0) === 0 &&
      pooledReads.has(req.url.split('?', 1)[0])
    if (pooled && !agents.has(socketPath)) agents.set(socketPath, new Agent({ keepAlive: true, maxFreeSockets: 8 }))
    const options = { socketPath, path: req.url, method: req.method, headers: endToEndHeaders(req.headers) }
    const open = agent => request({ ...options, agent }, response => {
      res.writeHead(response.statusCode, endToEndHeaders(response.headers))
      response.on('error', () => res.destroy())
      response.pipe(res)
    })
    function unavailable() {
      if (res.destroyed) return
      if (res.headersSent) return res.destroy()
      res.writeHead(503, { 'Retry-After': '2', 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('ToolJet 服务正在重新连接。')
    }
    let upstream = open(pooled ? agents.get(socketPath) : false)
    upstream.once('error', error => {
      if (!pooled || !upstream.reusedSocket || error.code !== 'ECONNRESET' || res.destroyed || res.headersSent) return unavailable()
      // The peer can retire an idle connection just as the agent assigns it.
      upstream = open(false)
      upstream.once('error', unavailable)
      upstream.end()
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
