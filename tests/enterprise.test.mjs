import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canOpenRelease } from '../src/enterprise/service.mjs'
import test from 'node:test'
import { authorize, cookieValue, verifyToken } from '../src/enterprise/auth.mjs'
import { enterpriseScript, enterpriseStyle, enterprisePage } from '../src/enterprise/ui.mjs'
import { enterprisePools, ident } from '../src/enterprise/db.mjs'

const secret = 'a'.repeat(64)
const user = '11111111-1111-4111-8111-111111111111'
const session = '22222222-2222-4222-8222-222222222222'
const workspaceA = '33333333-3333-4333-8333-333333333333'
const workspaceB = '44444444-4444-4444-8444-444444444444'
function token(payload, key = secret) {
  const head = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const sig = createHmac('sha256', key).update(head + '.' + body).digest('base64url')
  return head + '.' + body + '.' + sig
}

test('ToolJet cookies are parsed and signed tokens are verified with SECRET_KEY_BASE', () => {
  assert.equal(cookieValue('tj_auth_token=abc; other=1', 'tj_auth_token'), 'abc')
  const payload = { username: 'u1', sessionId: 's1', organizationIds: ['o1'] }
  assert.deepEqual(verifyToken(token(payload), secret), payload)
  assert.throws(() => verifyToken(token(payload, 'b'.repeat(64)), secret), /Invalid signature/)
  assert.throws(() => verifyToken('not-a-token', secret), /Malformed token/)
})

test('authorize reuses ToolJet session, membership and role tables and scopes the workspace', async () => {
  const calls = []
  const pools = { meta: { query: async (sql, params) => {
    calls.push([sql, params])
    if (sql.includes('FROM user_sessions')) return { rowCount: 1, rows: [{ user_id: user, expiry: '2099-01-01' }] }
    if (sql.includes('FROM organization_users')) return { rowCount: 1, rows: [{ status: 'active' }] }
    if (sql.includes('permission_groups')) return { rows: [{ name: 'admin' }] }
    return { rows: [{ email: 'a@b.test', first_name: 'A', last_name: 'B' }] }
  } } }
  const req = { headers: { cookie: 'tj_auth_token=' + token({ username: user, sessionId: session, organizationIds: [workspaceA, workspaceB] }), 'tj-workspace-id': workspaceB } }
  const result = await authorize(req, secret, pools)
  assert.equal(result.userId, user)
  assert.equal(result.workspace, workspaceB)
  assert.equal(result.isAdmin, true)
  assert.equal(result.canPublish, true)
  assert.ok(calls.some(([sql, params]) => sql.includes('user_sessions') && params[0] === session))
  assert.ok(calls.some(([sql, params]) => sql.includes('organization_users') && params[0] === workspaceB))
})

test('authorize rejects a workspace the session is not a member of', async () => {
  const pools = { meta: { query: async sql => {
    if (sql.includes('FROM user_sessions')) return { rowCount: 1, rows: [{ user_id: user, expiry: '2099-01-01' }] }
    return { rowCount: 0, rows: [] }
  } } }
  const req = { headers: { cookie: 'tj_auth_token=' + token({ username: user, sessionId: session, organizationIds: [workspaceA] }), 'tj-workspace-id': workspaceB } }
  await assert.rejects(() => authorize(req, secret, pools), /Workspace not in session/)
})

test('authorize rejects malformed session IDs before touching PostgreSQL', async () => {
  let queried = false
  const pools = { meta: { query: async () => { queried = true; return { rowCount: 0, rows: [] } } } }
  const req = { headers: { cookie: 'tj_auth_token=' + token({ username: user, sessionId: 'not-a-uuid', organizationIds: [workspaceA] }), 'tj-workspace-id': workspaceA } }
  await assert.rejects(() => authorize(req, secret, pools), /Invalid session payload/)
  assert.equal(queried, false)
})

test('SQL identifiers are quoted so workspace ids and table ids cannot inject SQL', () => {
  assert.equal(ident('workspace_123'), '"workspace_123"')
  assert.equal(ident('a"b'), '"a""b"')
})

test('a bound application reads the published snapshot and rejects a missing snapshot', async () => {
  const { modelRoutes } = await import('../src/enterprise/models.mjs')
  const draft = { id: user, source_table_id: session, organization_id: workspaceA, version: 2, published_version: 2 }
  const published = { fields: [{ column: 'id' }], filters: [] }
  let hasPublishedSnapshot = true
  const data = { query: async (sql, params) => {
    if (sql.includes('FROM dopame_ent.models')) return { rowCount: 1, rows: [draft] }
    if (sql.includes('FROM dopame_ent.app_model_bindings')) return { rows: [{ bound_version: 1 }] }
    if (sql.includes('FROM dopame_ent.model_versions')) {
      assert.equal(params[1], 1)
      assert.match(sql, /status='published'/)
      return { rows: hasPublishedSnapshot ? [{ definition: published }] : [] }
    }
    if (sql.startsWith('SELECT "id" FROM')) return { rows: [{ id: 10 }] }
    throw new Error(sql)
  } }
  const run = modelRoutes({ data })
  const actor = { workspace: workspaceA, canPublish: true }
  const query = () => run({ workspace: workspaceA, actor }, '/models/' + user + '/query', 'POST', { appId: workspaceB })
  const result = await query()
  assert.equal(result.definitionVersion, 1)
  assert.deepEqual(result.rows, [{ id: 10 }])
  hasPublishedSnapshot = false
  await assert.rejects(query, { status: 409 })
})

test('the enterprise console is self contained and exposes all four feature tabs', () => {
  const page = enterprisePage()
  for (const name of ['数据模型', '审批与待办', '应用依赖', '离线录入']) assert.ok(page.includes(name), name)
  const script = enterpriseScript()
  for (const endpoint of ['/models', '/workflow/submit', '/deps/apps', '/offline/submit'])
    assert.ok(script.includes(endpoint), endpoint)
  assert.ok(script.includes('localStorage'), 'offline queue persists locally')
  assert.ok(!script.includes("/offline/unavailable"), "sync always uses the actual destination")
  assert.ok(script.includes('clientSubmissionId'), 'stable submission id reaches the server')
  assert.ok(enterpriseStyle().includes('.tag.待同步'))
})

test('dependency preview uses the actual published and draft versions', async () => {
  const { dependencyRoutes } = await import('../src/enterprise/deps.mjs')
  const base = { app_id: user, version_id: workspaceA, version_name: 'v1', status: 'DRAFT' }
  const draft = { app_id: user, version_id: workspaceB, version_name: 'v2', status: 'DRAFT' }
  const meta = { query: async (sql, params) => {
    if (sql.includes('a.current_version_id') && sql.includes('ORDER BY COALESCE')) {
      return { rows: sql.includes("v.status='PUBLISHED'") ? [] : [base] }
    }
    if (sql.includes('FROM app_versions v JOIN apps')) return { rows: [draft] }
    if (sql.includes('FROM data_sources')) return { rows: [{ id: user, kind: 'tooljetdb' }, { id: session, kind: 'restapi' }] }
    if (sql.includes('FROM internal_tables')) return { rows: [{ id: user, table_name: 'purchases' }] }
    if (sql.includes('FROM data_queries')) return { rows: [
      { name: 'primary', data_source_id: user, options: { table_id: user } },
      ...(params[0] === workspaceB ? [{ name: 'dynamic', data_source_id: user, options: { table_id: '{{variables.tableId}}' } }] : []),
    ] }
    throw new Error(sql)
  } }
  const data = { query: async () => ({ rows: [] }) }
  const handle = dependencyRoutes({ data, meta })
  const context = { workspace: session, actor: { userId: user, canPublish: true } }
  const { assets } = await handle(context, '/deps/assets', 'GET')
  assert.deepEqual(assets.map(item => item.id), [user, user])
  const result = await handle(context, '/deps/impact', 'POST', { appId: user, versionId: workspaceB })
  assert.equal(result.baseline.appVersionId, workspaceA)
  assert.equal(result.draft.appVersionId, workspaceB)
  assert.deepEqual(result.impact.added, [])
  assert.deepEqual(result.impact.invalid, [])
  assert.equal(result.impact.needsReview[0].query, 'dynamic')
})

test('a CE release can be bound to a model while its version status is DRAFT', async () => {
  const { modelRoutes } = await import('../src/enterprise/models.mjs')
  const meta = { query: async (sql, params) => {
    assert.match(sql, /v\.id=a\.current_version_id/)
    assert.deepEqual(params, [user, workspaceA])
    return sql.includes("v.status='PUBLISHED'")
      ? { rowCount: 0, rows: [] }
      : { rowCount: 1, rows: [{ id: workspaceB, status: 'DRAFT' }] }
  } }
  const data = { query: async (sql, params) => {
    if (sql.includes('SELECT * FROM dopame_ent.models')) return { rowCount: 1, rows: [{ published_version: 1 }] }
    assert.match(sql, /INSERT INTO dopame_ent\.app_model_bindings/)
    assert.deepEqual(params.slice(2, 5), [user, workspaceB, 1])
  } }
  const result = await modelRoutes({ data, meta })(
    { workspace: workspaceA, actor: { userId: user, canPublish: true } },
    '/models/' + session + '/bind', 'POST', { appId: user },
  )
  assert.deepEqual(result, { boundVersion: 1 })
})

test('missing or malformed ToolJet authentication is reported as 401', async () => {
  for (const cookie of ['', 'tj_auth_token=bad', 'tj_auth_token=%']) {
    await assert.rejects(() => authorize({ headers: { cookie } }, secret, {}), { status: 401 })
  }
})

test('approving a deleted purchase row rolls back without deciding the task', async () => {
  const { workflowRoutes } = await import('../src/enterprise/workflow.mjs')
  const queries = []
  const client = { query: async (sql, params) => {
    queries.push(sql)
    if (sql.includes('FROM dopame_ent.approval_tasks')) return {
      rows: [{ instance_id: session, assignee_id: user, status: 'pending', request_no: 'PO-A1',
        amount: 10, business_table_id: workspaceB, business_row_id: 10 }],
    }
    if (sql.startsWith('UPDATE "workspace_')) {
      assert.deepEqual(params.slice(-2), [10, 'PO-A1'])
      return { rowCount: 0 }
    }
    return { rows: [] }
  }, release: () => {} }
  const meta = { query: async () => ({ rows: [{ id: workspaceB }] }) }
  const routes = workflowRoutes({ data: { connect: async () => client }, meta })
  const actor = { userId: user, isAdmin: true, name: 'Reviewer' }
  await assert.rejects(() => routes({ workspace: workspaceA, actor }, '/workflow/todos/' + session + '/approve', 'POST', {}),
    { status: 409 })
  assert.equal(queries.at(-1), 'ROLLBACK')
  assert.ok(!queries.some(sql => sql.includes('UPDATE dopame_ent.approval_tasks')))
})

test('offline sync requires the account that created the pending submission', async () => {
  const { offlineRoutes } = await import('../src/enterprise/offline.mjs')
  const routes = offlineRoutes({})
  const actor = { userId: user }
  const body = { appId: 'enterprise-console', clientSubmissionId: 'local-001', requestNo: 'TEST-001', amount: 9 }
  await assert.rejects(() => routes({ workspace: workspaceA, actor }, '/offline/submit', 'POST',
    { ...body, expectedUserId: workspaceB }), { status: 403 })
  await assert.rejects(() => routes({ workspace: workspaceA, actor }, '/offline/submit', 'POST',
    { ...body, expectedUserId: user, appId: workspaceB }), { status: 404 })
})

test('a released form keeps overlapping offline saves across a window reload', async () => {
  const { readFile } = await import('node:fs/promises')
  const { runInNewContext } = await import('node:vm')
  const { webcrypto } = await import('node:crypto')
  const script = await readFile(new URL('../web/dopame-window.js', import.meta.url), 'utf8')
  const storage = Object.create(null)
  const localStorage = new Proxy(storage, {
    get: (target, key) => ({
      setItem: (name, value) => { target[name] = value },
      getItem: name => target[name] ?? null,
      removeItem: name => { delete target[name] },
    })[key] ?? target[key],
  })
  const sent = []
  const stored = new Map()
  let online = false
  let started
  let releaseFirst
  const startedFirst = new Promise(resolve => { started = resolve })
  const firstRequest = new Promise(resolve => { releaseFirst = resolve })
  const response = (data, status = 200) => ({ ok: status < 400, status, json: async () => data })
  const fetch = async (url, options) => {
    if (url.startsWith('/api/session?')) return response({ current_organization_id: workspaceA })
    if (url.endsWith('/session')) return response({ workspace: workspaceA, userId: user })
    const body = JSON.parse(options.body)
    assert.equal(body.appSlug, 'purchases')
    assert.equal(body.expectedUserId, user)
    sent.push(body)
    if (!online) {
      if (body.requestNo === 'OFF-A') { started(); await firstRequest }
      throw new TypeError('Network unavailable')
    }
    if (!stored.has(body.clientSubmissionId)) stored.set(body.clientSubmissionId, body.requestNo)
    return response({ ok: true })
  }
  function instance() {
    const window = { open() {} }
    runInNewContext(script, {
      window, document: { addEventListener() {} }, location: { pathname: '/applications/purchases' },
      fetch, crypto: webcrypto, localStorage,
    }, { importModuleDynamically: () => Promise.reject(new Error('Browser fixture has no ACDE modules')) })
    return window.DopameToolJet
  }
  const before = instance()
  await before.pendingPurchases()
  const slow = before.saveOffline({ requestNo: 'OFF-A', amount: 10 })
  await startedFirst
  assert.equal((await before.saveOffline({ requestNo: 'OFF-B', amount: 20 })).status, 'pending')
  releaseFirst()
  assert.equal((await slow).status, 'pending')

  const reopened = instance()
  assert.deepEqual(Array.from(await reopened.pendingPurchases(), item => item.requestNo).sort(), ['OFF-A', 'OFF-B'])
  online = true
  assert.deepEqual(Array.from(await reopened.syncOffline(), item => item.status), ['synced', 'synced'])
  assert.equal((await reopened.pendingPurchases()).length, 0)
  assert.deepEqual([...stored.values()].sort(), ['OFF-A', 'OFF-B'])
  for (const number of ['OFF-A', 'OFF-B']) {
    assert.equal(new Set(sent.filter(item => item.requestNo === number).map(item => item.clientSubmissionId)).size, 1)
  }
})

test('a slow published app still checks membership and keeps temporary failures retryable', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tj-allow-'))
  const socket = join(dir, 'app.sock')
  const server = createServer((req, res) => {
    assert.equal(req.headers.cookie, 'session=fixture')
    assert.equal(req.headers['tj-workspace-id'], workspaceA)
    if (req.url === '/api/apps/slugs/slow') {
      setTimeout(() => { res.writeHead(200); res.end() }, 5600)
    } else {
      res.writeHead(req.url === '/api/apps/slugs/denied' ? 403 : 503)
      res.end()
    }
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(socket, resolve))
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  })
  const check = slug => canOpenRelease(socket, slug, 'session=fixture', workspaceA)
  assert.equal(await check('slow'), true)
  assert.equal(await check('denied'), false)
  await assert.rejects(check('unavailable'), { status: 503 })
})

test('the enterprise metadata and business pools allow slow local connections', async () => {
  const pools = enterprisePools({ PG_HOST: '/tmp/tooljet-test' })
  try {
    for (const [name, pool] of [['metadata', pools.meta], ['business', pools.data]]) {
      assert.ok(pool.options.connectionTimeoutMillis >= 30000, name + ' pool expires after ' + pool.options.connectionTimeoutMillis + ' ms')
    }
  } finally {
    await pools.close()
  }
})
