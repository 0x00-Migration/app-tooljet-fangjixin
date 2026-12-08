import { createServer as httpServer } from 'node:http'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { databases, processes } from './services.mjs'
import { installationSecrets, unpack } from './installation.mjs'
import { routeRequests } from './http-routing.mjs'
import { startupPage } from './startup-page.mjs'
import { enterpriseService } from './enterprise/service.mjs'
import { listen, probe, relay, tryServiceLease } from './window-backend.mjs'

async function waitFor(path, stopped, timeout) {
  const deadline = Date.now() + timeout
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
  const enterpriseSocket = join(sockets, 'enterprise.sock')
  const sharedDir = join(data, '.service')
  await mkdir(sharedDir, { mode: 0o700, recursive: true })
  const sharedSocket = join(sharedDir, 's.sock')
  const leasePath = join(sharedDir, 'lock')
  let state = '正在准备 ToolJet 社区版文件'
  let ready = false
  let enterpriseReady = false
  let enterpriseFailed = false
  let failed = false
  let stopping = false
  let enterprise
  let lease
  let shared
  const group = processes(fail)
  const startup = httpServer((req, res) => {
    const enterpriseRoute = /^\/dopame-ent(?:[/?]|$)/.test(req.url)
    const status = enterpriseRoute && ready
      ? { state: enterpriseFailed ? '企业中心无法启动，请关闭并重新打开 ToolJet。' : '正在启动企业中心', failed: enterpriseFailed }
      : { state, failed }
    const page = (req.headers.accept || '').includes('text/html')
    res.setHeader('Cache-Control', 'no-store')
    if (!page) {
      // Only this handler can confirm that the request never reached ToolJet.
      res.writeHead(503, {
        'Content-Type': 'application/json', 'Retry-After': '2', Connection: 'close',
        'X-ToolJet-Readiness': status.failed ? 'failed' : 'starting',
      })
      return res.end(JSON.stringify(status))
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' })
    res.end(startupPage(status.state))
  })
  function route(path) {
    if (/^\/dopame-ent(?:[/?]|$)/.test(path)) return enterpriseReady ? enterpriseSocket : bootSocket
    return ready ? service : bootSocket
  }
  const gateway = relay(() => sharedSocket, bootSocket)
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
    gateway.close()
    gateway.closeAllConnections()
    startup.close()
    startup.closeAllConnections?.()
    shared?.close()
    shared?.closeAllConnections()
    await Promise.allSettled([group.stop(), enterprise?.close()])
    await lease?.close()
  }
  process.once('SIGTERM', close)
  process.once('SIGINT', close)
  await listen(startup, bootSocket)
  await listen(gateway, join(sockets, port + '.sock'))
  try {
    // acdes gives each window a private backend and socket namespace. Only the
    // window holding the installation lease may start services against its data.
    while (!stopping) {
      const acquired = await probe(sharedSocket) ? null : await tryServiceLease(leasePath)
      if (stopping) { await acquired?.close(); return }
      if (acquired) { lease = acquired; break }
      state = '正在连接已开启的 ToolJet 工作区'
      await delay(1200)
    }
    if (stopping) return
    state = '正在准备 ToolJet 社区版文件'
    shared = routeRequests(route)
    await listen(shared, sharedSocket)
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
    // Nest loads the entire editor after migrations. A cold VM can still be
    // making progress several minutes before it opens the HTTP socket.
    await waitFor(service, () => failed || stopping, 15 * 60_000)
    startPostgrest()
    await waitFor(appEnv.TOOLJET_POSTGREST_SOCKET, () => failed || stopping, 3 * 60_000)
    ready = true
    console.info('[tooljet] ToolJet CE, PostgreSQL, Redis and PostgREST are ready')
    try {
      enterprise = await enterpriseService({ socket: enterpriseSocket, tooljetSocket: service, env: appEnv,
        secret: secrets.SECRET_KEY_BASE, listen, log: console.info })
      if (stopping || failed) await enterprise.close()
      else enterpriseReady = true
    } catch (error) {
      enterpriseFailed = true
      console.error('[enterprise] startup failed', error)
    }
  } catch (error) { fail(error) }
}
