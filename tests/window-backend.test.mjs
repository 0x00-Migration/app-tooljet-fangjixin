import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { request, createServer } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { listen, relay, tryServiceLease } from '../src/window-backend.mjs'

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
