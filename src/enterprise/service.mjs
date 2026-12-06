// Enterprise HTTP service. It listens on its own unix socket and is routed by
// the app gateway under /dopame-ent, so every feature is reached from the same
// Dopame application window with the ToolJet session cookie attached.
import { createServer } from 'node:http'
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

export async function enterpriseService({ socket, env, secret, log = () => {} }) {
  const pools = enterprisePools(env)
  await bootstrapControl(pools)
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
      if (path === '' || path === '/') { send(res, 200, enterprisePage(), 'text/html'); return }
      if (path === '/app.js') { send(res, 200, enterpriseScript(), 'text/javascript'); return }
      if (path === '/app.css') { send(res, 200, enterpriseStyle(), 'text/css'); return }
      if (!path.startsWith('/api/')) { send(res, 404, { error: 'Not found' }); return }
      const actor = await authorize(req, secret, pools)
      const ctx = { actor, workspace: actor.workspace }
      const api = path.slice(4)
      if (api === '/session' && req.method === 'GET') { send(res, 200, actor); return }
      const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : {}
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
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(socket, resolve)
  })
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
