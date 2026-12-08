// Enterprise HTTP service. It listens on its own unix socket and is routed by
// the app gateway under /dopame-ent, so every feature is reached from the same
// Dopame application window with the ToolJet session cookie attached.
import { createServer, request } from 'node:http'
import { connect } from 'node:net'
import { authorize } from './auth.mjs'
import { bootstrapControl, enterprisePools, ensurePurchaseTable } from './db.mjs'
import { modelRoutes } from './models.mjs'
import { workflowRoutes } from './workflow.mjs'
import { dependencyRoutes } from './deps.mjs'
import { offlineRoutes } from './offline.mjs'
import { enterprisePage, enterpriseScript, enterpriseStyle } from './ui.mjs'

const BASE = '/dopame-ent'

function send(res, status, body, type = 'application/json') {
  const data = type.startsWith('text/') || type.includes('javascript') ? body : JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close' })
  res.end(data)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let text = ''
    req.on('data', chunk => {
      text += chunk
      if (text.length > 512000) reject(Object.assign(new Error('Body too large'), { status: 413 }))
    })
    req.on('end', () => {
      try { resolve(text ? JSON.parse(text) : {}) }
      catch { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })) }
    })
    req.on('error', reject)
  })
}

export function canOpenRelease(socketPath, slug, cookie, workspace) {
  return new Promise((resolve, reject) => {
    const call = request({
      socketPath, path: '/api/apps/slugs/' + encodeURIComponent(slug),
      headers: { cookie, 'tj-workspace-id': workspace, connection: 'close' },
    }, response => {
      response.resume()
      if (response.statusCode >= 500 || response.statusCode === 408 || response.statusCode === 429) {
        reject(Object.assign(new Error('ToolJet is temporarily unable to check this published application'), { status: 503, expose: true }))
        return
      }
      resolve(response.statusCode >= 200 && response.statusCode < 300)
    })
    call.once('error', reject)
    call.setTimeout(45000, () => call.destroy(Object.assign(new Error('ToolJet permission check timed out'), { status: 503, expose: true })))
    call.end()
  })
}

export async function enterpriseService({ socket, tooljetSocket, env, secret, listen, log = () => {} }) {
  const pools = enterprisePools(env)
  try { await bootstrapControl(pools) } catch (error) { await pools.close(); throw error }
  const ensure = workspace => ensurePurchaseTable(pools, workspace)
  const handlers = [
    modelRoutes(pools, ensure), workflowRoutes(pools, ensure),
    dependencyRoutes(pools), offlineRoutes(pools, ensure),
  ]

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost')
      let path = url.pathname
      if (!path.startsWith(BASE)) { send(res, 404, { error: 'Not found' }); return }
      path = path.slice(BASE.length)
      if (path === '/health' && req.method === 'GET') { send(res, 200, { ready: true }); return }
      if (path === '' || path === '/') { send(res, 200, enterprisePage(), 'text/html'); return }
      if (path === '/app.js') { send(res, 200, enterpriseScript(), 'text/javascript'); return }
      if (path === '/app.css') { send(res, 200, enterpriseStyle(), 'text/css'); return }
      if (!path.startsWith('/api/')) { send(res, 404, { error: 'Not found' }); return }
      const actor = await authorize(req, secret, pools)
      const ctx = { actor, workspace: actor.workspace }
      const api = path.slice(4)
      if (api === '/session' && req.method === 'GET') { send(res, 200, actor); return }
      const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : {}
      if (body?.expectedUserId !== undefined && body.expectedUserId !== actor.userId)
        throw Object.assign(new Error('Sign in as the account that started this operation'), { status: 403 })
      if (body?.appSlug !== undefined) {
        const slug = body.appSlug
        if (typeof slug !== 'string' || !/^[a-z0-9_-]{1,128}$/i.test(slug))
          throw Object.assign(new Error('Invalid published application link'), { status: 400 })
        const result = await pools.meta.query(`
          SELECT a.id, v.id AS version_id
            FROM apps a JOIN app_versions v ON v.id=a.current_version_id AND v.app_id=a.id
           WHERE a.organization_id=$1 AND (a.slug=$2 OR v.slug=$2 OR a.id::text=$2)`,
          [actor.workspace, slug])
        if (!result.rowCount || !(await canOpenRelease(tooljetSocket, slug, req.headers.cookie, actor.workspace)))
          throw Object.assign(new Error('This published application is unavailable'), { status: 403 })
        ctx.release = result.rows[0]
      }
      for (const handler of handlers) {
        const result = await handler(ctx, api, req.method, body)
        if (result !== null) { send(res, 200, result); return }
      }
      send(res, 404, { error: 'Unknown endpoint' })
    } catch (error) {
      const status = error.status || 500
      if (status >= 500) log('[enterprise]', error)
      const message = error.expose || status < 500 ? error.message : 'Enterprise service error'
      send(res, status, { error: message })
    }
  })
  server.on('error', error => log('[enterprise] server error', error))
  try { await listen(server, socket) } catch (error) { await pools.close(); throw error }
  log('[tooljet] enterprise console ready')
  return {
    close: async () => { server.close(); await pools.close() },
    probe: () => new Promise((resolve, reject) => {
      const client = connect(socket)
      client.once('connect', () => { client.destroy(); resolve(true) })
      client.once('error', error => error.code === 'ENOENT' ? resolve(false) : reject(error))
    }),
  }
}
