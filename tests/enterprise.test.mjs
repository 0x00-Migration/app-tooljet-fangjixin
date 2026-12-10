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
import { bootstrapControl, enterprisePools, ident } from '../src/enterprise/db.mjs'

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
    return { rowCount: 1, rows: [{
      user_id: user, expiry: '2099-01-01', member_status: 'active', roles: ['admin'], first_name: 'A', last_name: 'B',
    }] }
  } } }
  const req = { headers: { cookie: 'tj_auth_token=' + token({ username: user, sessionId: session, organizationIds: [workspaceA, workspaceB] }), 'tj-workspace-id': workspaceB } }
  const result = await authorize(req, secret, pools)
  assert.equal(result.userId, user)
  assert.equal(result.workspace, workspaceB)
  assert.equal(result.isAdmin, true)
  assert.equal(result.canPublish, true)
  assert.equal(calls.length, 1, 'one session lookup, including workspace membership and roles')
  assert.deepEqual(calls[0][1], [session, workspaceB])
  assert.equal(result.name, 'A B')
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

test('metadata indexes are built concurrently and an interrupted build recovers on the next launch', async () => {
  const calls = []
  const meta = { query: async sql => {
    calls.push(sql.trim().replace(/\s+/g, ' '))
    return { rows: [
      { name: 'dopame_idx_apps_org', table_name: 'apps', valid: true },
      { name: 'dopame_idx_sources_org_version', table_name: 'data_sources', valid: false },
    ] }
  } }
  await bootstrapControl({ data: { query: async () => ({ rows: [] }) }, meta })
  assert.match(calls[0], /pg_index/)
  assert.deepEqual(calls.slice(1), [
    'DROP INDEX CONCURRENTLY IF EXISTS public."dopame_idx_sources_org_version"',
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS "dopame_idx_sources_org_version" ON public."data_sources" (organization_id, app_version_id)',
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS "dopame_idx_queries_version" ON public."data_queries" (app_version_id)',
  ])
})

test('an existing provisioned purchase table is opened without running DDL or taking its provisioning lock', async () => {
  const { ensurePurchaseTable } = await import('../src/enterprise/db.mjs')
  const columns = { request_no: user }
  const meta = { query: async () => ({ rows: [{ id: session, configurations: { columns: { column_names: columns } }, linked: true }] }) }
  const data = {
    query: async () => ({ rows: [{ ready: true }] }),
    connect: async () => assert.fail('an existing table should not enter a DDL transaction'),
  }
  const table = await ensurePurchaseTable({ meta, data }, workspaceA)
  assert.deepEqual(table, { schema: 'workspace_' + workspaceA, tableId: session, tableName: 'purchase_requests', columns })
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
  for (const endpoint of ['/models', '/workflow/submit', '/deps/overview', '/offline/submit'])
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
    if (sql.includes('FROM data_sources')) return { rows: [{ id: user, kind: 'tooljetdb', app_version_id: null }, { id: session, kind: 'restapi', app_version_id: null }] }
    if (sql.includes('FROM internal_tables')) return { rows: [{ id: user, table_name: 'purchases' }] }
    if (sql.includes('FROM data_queries')) return { rows: [params[0]].flat().flatMap(id => [
      { app_version_id: id, name: 'primary', data_source_id: user, options: { table_id: user } },
      ...(id === workspaceB ? [{ app_version_id: id, name: 'dynamic', data_source_id: user, options: { table_id: '{{variables.tableId}}' } }] : []),
    ]) }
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

test('published dependency lists batch metadata and isolate version-local sources', async () => {
  const { dependencyRoutes } = await import('../src/enterprise/deps.mjs')
  const apps = [{ app_id: user, version_id: workspaceA }, { app_id: session, version_id: workspaceB }]
  const calls = []
  const pools = { meta: { query: async (sql, args) => {
    calls.push(sql)
    if (sql.includes('FROM apps')) return { rows: apps }
    if (sql.includes('FROM internal_tables')) return { rows: [] }
    if (sql.includes('FROM data_sources')) {
      assert.equal(args[0], workspaceA)
      return { rows: [
        { id: 'shared', name: 'Common', type: 'default', kind: 'restapi', app_version_id: null },
        { id: 'private', name: 'Local', type: 'default', kind: 'restapi', app_version_id: workspaceA },
      ] }
    }
    assert.match(sql, /FROM data_queries/)
    return { rows: [args[0]].flat().flatMap(id => ['shared', 'private'].map(source => ({
      name: source, app_version_id: id, data_source_id: source, options: {},
    }))) }
  } } }
  const handle = dependencyRoutes(pools)
  for (const path of ['/deps/apps', '/deps/assets', '/deps/invalid', '/deps/overview']) {
    calls.length = 0
    const result = await handle({ workspace: workspaceA }, path, 'GET')
    assert.ok(calls.length <= 4, path + ' executed ' + calls.length + ' metadata queries')
    assert.ok(result, path + ' must return its dependency view')
    if (result.apps) {
      assert.deepEqual(result.apps[1].dependencies.dataSources, [{ id: 'shared', name: 'Common', type: 'default', kind: 'restapi' }])
      assert.equal(result.apps[1].dependencies.invalidReferences[0].ref, 'private')
    }
    if (result.assets) assert.deepEqual(result.assets.map(asset => asset.usedBy.length), [2, 1])
    if (result.references) assert.deepEqual(result.references.map(item => item.versionId), [workspaceB])
  }
  calls.length = 0
  assert.deepEqual(await handle({ workspace: workspaceA }, '/deps/releases', 'GET'), { apps })
  assert.equal(calls.length, 1, 'binding choices only need the released version list')
})

test('the models tab becomes usable without fetching hidden tabs', async () => {
  const { runInNewContext } = await import('node:vm')
  const nodes = new Map(), requests = []
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, { innerHTML: '', querySelectorAll: () => [] })
    return nodes.get(id)
  }
  const replies = {
    '/session': { workspace: workspaceA, roles: ['admin'] },
    '/models/tables': { tables: [] }, '/models': { models: [] }, '/deps/releases': { apps: [] },
  }
  runInNewContext(enterpriseScript(), {
    URLSearchParams, location: { search: '' }, window: { addEventListener() {} },
    document: { getElementById: get, querySelectorAll: () => [] },
    localStorage: { length: 0, getItem: () => null },
    fetch: async url => {
      const name = url.replace('/dopame-ent/api', '')
      requests.push(name)
      if (!(name in replies)) return new Promise(() => {})
      return { ok: true, json: async () => replies[name] }
    },
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.match(get('m-models').innerHTML, /还没有发布任何模型/)
  assert.deepEqual(requests.sort(), Object.keys(replies).sort())
})

test('a tab load can fail and retry without losing the authenticated identity', async () => {
  const { runInNewContext } = await import('node:vm')
  const nodes = new Map(), button = { dataset: { tab: 'models' }, classList: { toggle() {} } }
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, { innerHTML: '', style: {}, querySelectorAll: () => [] })
    return nodes.get(id)
  }
  let tables = 0
  runInNewContext(enterpriseScript(), {
    URLSearchParams, location: { search: '' }, window: { addEventListener() {} },
    document: { getElementById: get, querySelectorAll: selector => selector === '#tabs button' ? [button] : [] },
    localStorage: { length: 0, getItem: () => null }, setTimeout: () => 1, clearTimeout() {},
    fetch: async url => {
      if (url.endsWith('/tables') && ++tables === 1) return { ok: false, json: async () => ({ error: 'source unavailable' }) }
      const data = url.endsWith('/session') ? { name: 'Ada', email: 'ada@example.test', roles: ['admin'], workspace: workspaceA }
        : { tables: [{ id: user, table_name: 'orders' }], models: [], apps: [] }
      return { ok: true, json: async () => data }
    },
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(get('toast').textContent, 'source unavailable')
  button.onclick()
  await new Promise(resolve => setImmediate(resolve))
  assert.match(get('m-table').innerHTML, /orders/)
  assert.equal(get('who').textContent, 'Ada · ada@example.test · admin')
})

test('workflow lists fetch ordered histories for all visible requests in one batch', async () => {
  const { workflowRoutes } = await import('../src/enterprise/workflow.mjs')
  let calls = 0
  const data = { query: async (sql, params) => {
    calls++
    assert.equal(params[0], workspaceA)
    if (sql.includes('FROM dopame_ent.workflow_instances')) {
      assert.match(sql, /ORDER BY created_at DESC, id DESC LIMIT 100/i, 'a timestamp tie at the list boundary has a stable winner')
      return { rows: [{ id: session }, { id: user }] }
    }
    const all = [
      { instance_id: session, action: 'submitted' },
      { instance_id: session, action: 'approved' },
    ]
    return { rows: all.filter(row => [params[1]].flat().includes(row.instance_id)) }
  } }
  const { requests } = await workflowRoutes({ data })({ workspace: workspaceA, actor: { userId: user } }, '/workflow/requests', 'GET')
  assert.equal(calls, 2)
  assert.deepEqual(requests.map(row => row.history), [[{ action: 'submitted' }, { action: 'approved' }], []])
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

test('impact preview requests only the selected release and saved draft', async () => {
  const { dependencyRoutes } = await import('../src/enterprise/deps.mjs')
  const meta = { query: async (sql, params) => {
    if (sql.includes('FROM apps a JOIN app_versions v')) {
      assert.deepEqual(params, [session, user])
      return { rows: [{ app_id: user, version_id: workspaceA }] }
    }
    if (sql.includes('FROM app_versions v JOIN apps a')) {
      assert.deepEqual(params, [session, user, workspaceB])
      return { rows: [{ app_id: user, version_id: workspaceB }] }
    }
    return { rows: [] }
  } }
  const result = await dependencyRoutes({ meta })({ workspace: session, actor: { canPublish: true } },
    '/deps/impact', 'POST', { appId: user, versionId: workspaceB })
  assert.equal(result.baseline.appVersionId, workspaceA)
  assert.equal(result.draft.appVersionId, workspaceB)
})

test('a fresh offline receipt and purchase use one atomic write statement', async () => {
  const { offlineRoutes } = await import('../src/enterprise/offline.mjs')
  const statements = []
  const query = async sql => {
    if (/SELECT id FROM dopame_ent\.offline_submissions/.test(sql)) return { rows: [], rowCount: 0 }
    statements.push(sql)
    return { rowCount: 1, rows: [{ accepted: true }] }
  }
  const data = { query, connect: async () => ({ query, release() {} }) }
  const route = offlineRoutes({ data }, async () => ({ schema: 'workspace_' + workspaceA, tableId: workspaceB }))
  const result = await route({ workspace: workspaceA, actor: { userId: user, name: 'Reviewer' } },
    '/offline/submit', 'POST', { appId: 'enterprise-console', expectedUserId: user,
      clientSubmissionId: 'receipt-0001', requestNo: 'PO-1', amount: 12 })
  assert.deepEqual(result, { clientSubmissionId: 'receipt-0001', duplicate: false, status: 'synced' })
  assert.equal(statements.length, 1, 'durable commit round trips')
  assert.match(statements[0], /INSERT INTO dopame_ent\.offline_submissions/)
  assert.ok(statements[0].includes('INSERT INTO "workspace_' + workspaceA + '"."' + workspaceB + '"'))
})

test('impact preview preserves the draft-not-found response for noncanonical version IDs', async () => {
  const { dependencyRoutes } = await import('../src/enterprise/deps.mjs')
  const meta = { query: async (sql, params) => {
    if (sql.includes('FROM apps a JOIN app_versions v')) return { rows: [{ app_id: user, version_id: workspaceA }] }
    assert.deepEqual(params, [session, user, null])
    return { rows: [{ app_id: user, version_id: workspaceB }] }
  } }
  const preview = dependencyRoutes({ meta })
  for (const versionId of ['not-a-uuid', 17]) {
    await assert.rejects(preview({ workspace: session, actor: { canPublish: true } }, '/deps/impact', 'POST', { appId: user, versionId }),
      { status: 404, message: 'Published app or draft not found' })
  }
  await assert.rejects(preview({ workspace: session, actor: { canPublish: false } }, '/deps/impact', 'POST', {}),
    { status: 403, message: 'Workspace admin or builder required' })
})
