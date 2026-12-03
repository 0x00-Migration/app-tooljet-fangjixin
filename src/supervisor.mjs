import { createServer as httpServer } from 'node:http'
import { connect, createServer } from 'node:net'
import { mkdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { databases, processes } from './services.mjs'
import { installationSecrets, unpack } from './installation.mjs'
import { startupPage } from './startup-page.mjs'

function probe(path) {
  return new Promise((resolve, reject) => {
    const socket = connect(path)
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', e => ['ENOENT', 'ECONNREFUSED'].includes(e.code) ? resolve(false) : reject(e))
  })
}
async function listen(server, path) {
  if (await probe(path)) throw new Error('Socket already in use: ' + path)
  await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(path, resolve) })
}
async function waitFor(path, stopped) {
  const deadline = Date.now() + 180000
  while (!stopped() && Date.now() < deadline) {
    if (await probe(path)) return
    await delay(150)
  }
  throw new Error('Service did not become ready: ' + path)
}
export async function supervise({ runtime, entry, data, sockets, port }) {
  await mkdir(data, { mode: 0o700, recursive: true })
  await mkdir(sockets, { mode: 0o700, recursive: true })
  const bootSocket = join(sockets, 'start.sock')
  const service = join(sockets, 'tooljet.sock')
  let state = '正在准备 ToolJet 社区版文件'
  let ready = false
  let failed = false
  let stopping = false
  const group = processes(fail)
  const startup = httpServer((req, res) => {
    const page = (req.headers.accept || '').includes('text/html')
    res.setHeader('Cache-Control', 'no-store')
    if (!page) {
      res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '2', Connection: 'close' })
      return res.end(JSON.stringify({ state, failed }))
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' })
    res.end(startupPage(state))
  })
  // The compositor may half-close its request before the upstream response arrives.
  const gateway = createServer({ allowHalfOpen: true }, client => {
    const next = connect(ready ? service : bootSocket)
    client.pipe(next, { end: false })
    next.pipe(client, { end: false })
    next.on('end', () => client.end())
    next.on('error', () => client.destroy())
    client.on('error', () => next.destroy())
    client.on('close', () => next.destroy())
  })
  function fail(error) {
    if (stopping || failed) return
    failed = true; ready = false
    console.error('[tooljet]', error)
    state = 'ToolJet 启动失败，请重新打开应用并查看后端日志。'
    void group.stop()
  }
  async function close() {
    if (stopping) return
    stopping = true
    gateway.close(); startup.close(); startup.closeAllConnections?.()
    await group.stop()
  }
  process.once('SIGTERM', close)
  process.once('SIGINT', close)
  await listen(gateway, join(sockets, port + '.sock'))
  await listen(startup, bootSocket)
  try {
    const [base, native] = await Promise.all([unpack(runtime, data), unpack(runtime, data, 'native')])
    if (stopping) return
    const secrets = await installationSecrets(data)
    state = '正在启动 PostgreSQL 和 Redis'
    const { appEnv, startPostgrest } = await databases({ native, data, sockets, secrets, group })
    const options = { env: { ...process.env, ...appEnv }, cwd: join(base, 'server') }
    state = '正在应用 ToolJet 的数据库迁移'
    await group.run(process.execPath, ['--no-install', entry, 'migrate'], options)
    if (stopping || failed) return
    state = '正在启动应用构建器'
    group.run(process.execPath, ['--no-install', entry, 'serve'], options, true)
    await waitFor(service, () => failed || stopping)
    startPostgrest()
    await waitFor(appEnv.TOOLJET_POSTGREST_SOCKET, () => failed || stopping)
    ready = true
    console.info('[tooljet] ToolJet CE, PostgreSQL, Redis and PostgREST ready')
  } catch (error) { fail(error) }
}
