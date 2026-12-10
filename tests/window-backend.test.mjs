import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { Agent, request, createServer } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { routeRequests } from '../src/http-routing.mjs'
import { listen, relay, tryServiceLease } from '../src/window-backend.mjs'

test('routing reuses a healthy upstream socket and reconnects after it closes without replaying writes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tj-keep-'))
  const backendPath = join(dir, 'backend.sock'), routerPath = join(dir, 'router.sock')
  let connections = 0, writes = 0
  const backend = createServer((req, res) => {
    if (req.method === 'POST') { writes++; return req.socket.destroy() }
    res.end('ready')
  })
  backend.on('connection', () => { connections++ })
  const router = routeRequests(() => backendPath)
  await listen(backend, backendPath)
  await listen(router, routerPath)
  t.after(async () => {
    for (const server of [router, backend]) { server.close(); server.closeAllConnections() }
    await rm(dir, { recursive: true, force: true })
  })
  const call = method => new Promise((resolve, reject) => {
    request({ socketPath: routerPath, path: '/dopame-ent/api/session', method, agent: false }, res => {
      res.resume(); res.on('end', () => resolve(res.statusCode))
    }).on('error', reject).end()
  })
  assert.equal(await call('GET'), 200)
  assert.equal(await call('GET'), 200)
  assert.equal(connections, 1)
  assert.equal(await call('POST'), 503)
  assert.equal(await call('GET'), 200)
  assert.equal(connections, 2)
  assert.equal(writes, 1)
})

test('a read racing with upstream idle close reaches the still-running service', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tj-idle-'))
  const backendPath = join(dir, 'b'), routerPath = join(dir, 'r')
  let idleSocket
  const backend = createServer((req, res) => res.end(req.url))
  backend.on('connection', socket => { idleSocket = socket })
  const router = routeRequests(path => {
    if (path.endsWith('?idle-close')) idleSocket.end()
    return backendPath
  })
  await listen(backend, backendPath)
  await listen(router, routerPath)
  t.after(async () => {
    for (const server of [router, backend]) { server.close(); server.closeAllConnections() }
    await rm(dir, { recursive: true, force: true })
  })
  for (const path of ['/dopame-ent/api/session', '/dopame-ent/api/session?idle-close', '/dopame-ent/api/session?after']) {
    const reply = await new Promise((resolve, reject) => {
      request({ socketPath: routerPath, path, agent: false }, response => {
        let body = ''
        response.on('data', chunk => { body += chunk })
        response.on('end', () => resolve([response.statusCode, body]))
      }).on('error', reject).end()
    })
    assert.deepEqual(reply, [200, path])
  }
})

test('ToolJet session changes made with GET are sent once on a fresh connection', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tj-session-'))
  const backendPath = join(dir, 'b'), routerPath = join(dir, 'r')
  const attempts = new Map(), readSockets = new Set(), sessionSockets = new Set()
  const backend = createServer((req, res) => {
    if (req.url === '/dopame-ent/api/session') { readSockets.add(req.socket); return res.end('ready') }
    attempts.set(req.url, (attempts.get(req.url) || 0) + 1)
    sessionSockets.add(req.socket)
    req.socket.destroy()
  })
  const router = routeRequests(() => backendPath)
  await listen(backend, backendPath)
  await listen(router, routerPath)
  t.after(async () => {
    for (const server of [router, backend]) { server.close(); server.closeAllConnections() }
    await rm(dir, { recursive: true, force: true })
  })
  const get = path => new Promise((resolve, reject) => {
    request({ socketPath: routerPath, path, agent: false }, res => {
      res.resume(); res.on('end', () => resolve(res.statusCode))
    }).on('error', reject).end()
  })
  for (const path of ['/api/session/logout', '/api/switch/workspace']) {
    assert.equal(await get('/dopame-ent/api/session'), 200)
    assert.equal(await get(path), 503)
    assert.equal(attempts.get(path), 1)
  }
  for (const socket of sessionSockets) assert.equal(readSockets.has(socket), false)
})

test('window shutdown closes an unused preconnection and a connected upstream request', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tj-shutdown-'))
  const upstreamPath = join(dir, 'upstream.sock')
  const gatewayPath = join(dir, 'gateway.sock')
  const upstream = createServer()
  const gateway = relay(() => upstreamPath)
  let idle, active, upstreamSocket, timer
  try {
    await listen(upstream, upstreamPath)
    await listen(gateway, gatewayPath)
    idle = connect(gatewayPath)
    active = connect(gatewayPath)
    await Promise.all([once(idle, 'connect'), once(active, 'connect')])
    const received = once(upstream, 'request')
    active.write('GET /api/session HTTP/1.1\r\nHost: local\r\n\r\n')
    const [request] = await received
    upstreamSocket = request.socket
    const closed = Promise.all([gateway, idle, active, upstreamSocket].map(socket => once(socket, 'close')))
    gateway.close()
    gateway.closeAllConnections?.()
    await Promise.race([closed, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Window connections remained open after shutdown')), 1500)
    })])
  } finally {
    clearTimeout(timer)
    idle?.destroy()
    active?.destroy()
    upstreamSocket?.destroy()
    upstream.close()
    gateway.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('only one restricted window owns the PostgreSQL data, and another can take over', { skip: process.platform !== 'linux' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tj-lock-'))
  const path = join(dir, 'service.lock')
  let owner
  let follower
  try {
    const leases = await Promise.all([tryServiceLease(path), tryServiceLease(path)])
    assert.equal(leases.filter(Boolean).length, 1)
    owner = leases.find(Boolean)
    assert.equal(await tryServiceLease(path), null)
    await owner.close()
    follower = await tryServiceLease(path)
    assert.ok(follower)
  } finally {
    await owner?.close().catch(() => {})
    await follower?.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('a second window routes to the owner, and uses its own startup page during takeover', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tj-relay-'))
  const bootPath = join(dir, 'boot.sock')
  const sharedPath = join(dir, 'service.sock')
  const secondaryPath = join(dir, 'second.sock')
  const startup = createServer((_, res) => { res.writeHead(503, { Connection: 'close' }); res.end('starting') })
  const service = createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    res.end(req.url + ' ' + body)
  })
  const secondary = relay(() => sharedPath, bootPath)
  const send = () => new Promise((resolve, reject) => {
    const req = request({ agent: false, socketPath: secondaryPath, path: '/dopame-ent/api/form', method: 'POST', headers: { 'Content-Length': 5 } }, res => {
      let body = ''
      res.on('data', part => { body += part })
      res.on('end', () => resolve([res.statusCode, body]))
    })
    req.on('error', reject)
    req.end('hello')
  })
  try {
    await listen(startup, bootPath)
    await listen(secondary, secondaryPath)
    assert.deepEqual(await send(), [503, 'starting'])
    await listen(service, sharedPath)
    assert.deepEqual(await send(), [200, '/dopame-ent/api/form hello'])
    await new Promise(resolve => service.close(resolve))
    assert.deepEqual(await send(), [503, 'starting'])
  } finally {
    for (const server of [startup, service, secondary]) server.close()
    await rm(dir, { recursive: true, force: true })
  }
})


test('a browser connection reaches the editor and enterprise service on successive requests', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tj-routes-'))
  const editorPath = join(dir, 'editor.sock'), enterprisePath = join(dir, 'enterprise.sock')
  const sharedPath = join(dir, 'shared.sock'), windowPath = join(dir, 'window.sock')
  const editor = createServer((_, res) => res.end('editor'))
  const enterprise = createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    res.setHeader('Set-Cookie', ['one=1; Path=/', 'two=2; Path=/'])
    res.end([req.method, req.url, req.headers.cookie, body].join(' '))
  })
  const shared = routeRequests(path => path.startsWith('/dopame-ent/') ? enterprisePath : editorPath)
  const gateway = relay(() => sharedPath)
  const agent = new Agent({ keepAlive: true, maxSockets: 1 })
  function send(path, body) {
    return new Promise((resolve, reject) => {
      const req = request({ socketPath: windowPath, agent, path, method: body ? 'POST' : 'GET', headers: { cookie: 'session=review' } }, res => {
        let text = ''
        res.on('data', part => { text += part })
        res.on('end', () => resolve({ text, cookies: res.headers['set-cookie'], socket: req.socket }))
      })
      req.on('error', reject)
      req.end(body)
    })
  }
  try {
    await listen(editor, editorPath)
    await listen(enterprise, enterprisePath)
    await listen(shared, sharedPath)
    await listen(gateway, windowPath)
    const first = await send('/')
    const second = await send('/dopame-ent/api/workflow/submit', 'purchase')
    const third = await send('/api/session')
    assert.equal(first.text, 'editor')
    assert.equal(second.text, 'POST /dopame-ent/api/workflow/submit session=review purchase')
    assert.deepEqual(second.cookies, ['one=1; Path=/', 'two=2; Path=/'])
    assert.equal(third.text, 'editor')
    assert.equal(first.socket, second.socket)
    assert.equal(second.socket, third.socket)
  } finally {
    agent.destroy()
    for (const server of [gateway, shared, enterprise, editor]) {
      server.close()
      server.closeAllConnections?.()
    }
    await rm(dir, { recursive: true, force: true })
  }
})

test('the shared HTTP router preserves a half-closed desktop request and an upgraded editor connection', { timeout: 10000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tj-protocol-'))
  const servicePath = join(dir, 'service.sock'), sharedPath = join(dir, 'shared.sock'), windowPath = join(dir, 'window.sock')
  const service = createServer((_, res) => setTimeout(() => res.end('desktop response'), 20))
  service.on('upgrade', (req, socket, head) => {
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: echo\r\n\r\n')
    if (head.length) socket.write(head)
    socket.pipe(socket)
  })
  const shared = routeRequests(() => servicePath)
  const gateway = relay(() => sharedPath)
  let desktop, editor
  try {
    await listen(service, servicePath)
    await listen(shared, sharedPath)
    await listen(gateway, windowPath)
    desktop = connect(windowPath)
    desktop.setEncoding('utf8')
    let received = ''
    desktop.on('data', chunk => { received += chunk })
    const done = once(desktop, 'end')
    desktop.end('GET /api/session HTTP/1.1\r\nHost: local\r\nConnection: close\r\n\r\n')
    await done
    assert.match(received, /desktop response/)

    editor = connect(windowPath)
    editor.setEncoding('utf8')
    editor.write('GET /socket.io/ HTTP/1.1\r\nHost: local\r\nConnection: Upgrade\r\nUpgrade: echo\r\n\r\nearly')
    let reply = ''
    for await (const part of editor) {
      reply += part
      if (reply.endsWith('early')) editor.write('late')
      if (reply.endsWith('earlylate')) break
    }
    assert.match(reply, /^HTTP\/1\.1 101/)
    assert.match(reply, /\r\n\r\nearlylate$/)
  } finally {
    desktop?.destroy()
    editor?.destroy()
    for (const server of [gateway, shared, service]) {
      server.close()
      server.closeAllConnections?.()
    }
    await rm(dir, { recursive: true, force: true })
  }
})
