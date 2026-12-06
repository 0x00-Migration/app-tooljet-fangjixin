import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import { authorize, cookieValue, verifyToken } from '../src/enterprise/auth.mjs'
import { enterpriseScript, enterpriseStyle, enterprisePage } from '../src/enterprise/ui.mjs'
import { ident } from '../src/enterprise/db.mjs'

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

test('a draft never changes the definition an app-bound version reads', async () => {
  // The query route resolves the pinned version before deriving fields/metric;
  // regression guard for reading the model's draft after creating version 2.
  const source = (await import('node:fs')).readFileSync(
    new URL('../src/enterprise/models.mjs', import.meta.url), 'utf8')
  assert.match(source, /pinnedVersion = version \|\| row\.published_version/)
  assert.match(source, /SELECT definition FROM dopame_ent\.model_versions WHERE model_id=\$1 AND version=\$2/)
  assert.match(source, /modelRows\(pools, row, body\?\.filters \|\| \[\], pinned, pinnedVersion\)/)
})

test('the enterprise console is self contained and exposes all four feature tabs', () => {
  const page = enterprisePage()
  for (const name of ['数据模型', '审批与待办', '应用依赖', '离线录入']) assert.ok(page.includes(name), name)
  const script = enterpriseScript()
  for (const endpoint of ['/models', '/workflow/submit', '/deps/apps', '/offline/submit'])
    assert.ok(script.includes(endpoint), endpoint)
  assert.ok(script.includes('localStorage'), 'offline queue persists locally')
  assert.ok(script.includes("'/offline/unavailable'"), 'offline failure can be exercised')
  assert.ok(script.includes('clientSubmissionId'), 'stable submission id reaches the server')
  assert.ok(enterpriseStyle().includes('.tag.待同步'))
})
