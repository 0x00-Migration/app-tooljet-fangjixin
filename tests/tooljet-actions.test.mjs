import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installToolJetActions } from '../web/tooljet-actions.mjs'
import { readFileSync } from 'node:fs'

const workspaceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const environmentId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const tableId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const appId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const versionId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const pageId = 'ffffffff-ffff-4fff-8fff-ffffffffffff'

function runActions(fetch, open = async () => { throw new Error('Unexpected window open') }) {
  const handlers = new Map()
  installToolJetActions({ handle: (name, handler) => handlers.set(name, handler) }, open, fetch)
  return (name, args = {}) => handlers.get(name)(args, { signal: AbortSignal.timeout(3000) })
}

test('every declared action registers, and the agent can discover applications by name without knowing an ID', async () => {
  const registered = new Map()
  installToolJetActions({ handle: (name, fn) => registered.set(name, fn) }, null, async (url, req) => {
    if (url === '/api/session') return Response.json({ current_organization_id: workspaceId })
    const path = new URL(url, 'http://tooljet')
    assert.equal(path.pathname, '/api/apps')
    assert.equal(path.searchParams.get('searchKey'), 'Office & ops')
    assert.equal(path.searchParams.get('page'), '2')
    assert.equal(req.headers['tj-workspace-id'], workspaceId)
    return Response.json({ meta: { total_pages: 3 }, apps: [{ id: appId, name: 'Office & ops', private: 'internal' }] })
  })
  const manifest = JSON.parse(readFileSync(new URL('../acde.config.jsonc', import.meta.url)))
  assert.deepEqual([...registered.keys()].sort(), manifest.actions.map(action => action.name).sort())
  const result = await registered.get('list-workspace-apps')({ search: 'Office & ops', page: 2 }, { signal: new AbortController().signal })
  assert.deepEqual(result.output, { apps: [{ appId, name: 'Office & ops' }], page: 2, totalPages: 3 })
})

test('a signed-out action cannot query a database table', async () => {
  const action = runActions(async url => {
    assert.equal(url, '/api/session')
    return Response.json({}, { status: 403 })
  })
  const result = await action('find-table-message', { tableId, rowId: 2 })
  assert.equal(result.error.code, 'sign_in_required')
})

test('database actions write and read a row in the active workspace', async () => {
  const rows = []
  const action = runActions(async (url, request) => {
    if (url === '/api/session') return Response.json({ current_organization_id: workspaceId })
    assert.equal(request.headers['tj-workspace-id'], workspaceId)
    if (url === '/api/app-environments') return Response.json({ environments: [{ id: environmentId, priority: 1 }] })
    const proxy = new URL(url, 'http://acde.local')
    assert.equal(proxy.pathname, '/api/tooljet-db/proxy/' + tableId)
    assert.equal(proxy.searchParams.get('environment_id'), environmentId)
    if (request.method === 'POST') {
      const { message } = JSON.parse(request.body)
      rows.push({ id: 3, message, private_column: 'omit' })
      return Response.json(rows, { status: 201 })
    }
    assert.equal(proxy.searchParams.get('id'), 'eq.3')
    assert.equal(proxy.searchParams.get('select'), 'id,message')
    return Response.json(rows)
  })
  const added = await action('add-table-message', { tableId, message: 'action-sample-003' })
  assert.deepEqual(added, { ok: true, output: { id: 3, message: 'action-sample-003' } })
  assert.deepEqual(await action('find-table-message', { tableId, rowId: 3 }), added)
})

test('a database write refused by the startup handler resumes once after the service is ready', async () => {
  const writes = []
  let attempts = 0
  const action = runActions(async (url, request) => {
    if (url === '/api/session') return Response.json({ current_organization_id: workspaceId })
    if (url === '/api/app-environments') return Response.json({ environments: [{ id: environmentId, priority: 1 }] })
    assert.equal(request.method, 'POST')
    assert.equal(request.credentials, 'same-origin')
    assert.equal(request.headers['tj-workspace-id'], workspaceId)
    const { message } = JSON.parse(request.body)
    assert.equal(message, 'owner-transfer')
    if (++attempts === 1) {
      return Response.json({ state: 'starting' }, { status: 503, headers: { 'X-ToolJet-Readiness': 'starting', 'Retry-After': '0' } })
    }
    writes.push({ id: 1, message })
    return Response.json(writes, { status: 201 })
  })
  const result = await action('add-table-message', { tableId, message: 'owner-transfer' })
  assert.deepEqual(result, { ok: true, output: { id: 1, message: 'owner-transfer' } })
  assert.equal(attempts, 2)
  assert.equal(writes.length, 1)
})

test('a 503 after a database write reached ToolJet never replays the mutation', async () => {
  let writes = 0
  const action = runActions(async (url, request) => {
    if (url === '/api/session') return Response.json({ current_organization_id: workspaceId })
    if (url === '/api/app-environments') return Response.json({ environments: [{ id: environmentId, priority: 1 }] })
    assert.equal(request.method, 'POST')
    writes++
    return new Response('upstream unavailable', { status: 503, headers: { 'Retry-After': '0' } })
  })
  const result = await action('add-table-message', { tableId, message: 'already-dispatched' })
  assert.equal(result.error.code, 'tooljet_error')
  assert.equal(writes, 1)
})

test('an action waiting for startup honours cancellation before retrying its session read', async () => {
  const handlers = new Map()
  const controller = new AbortController()
  let attempts = 0
  installToolJetActions({ handle: (name, handler) => handlers.set(name, handler) }, null, async () => {
    attempts++
    setTimeout(() => controller.abort(), 15)
    return new Response(null, { status: 503, headers: { 'X-ToolJet-Readiness': 'starting', 'Retry-After': '2' } })
  })
  const result = await handlers.get('workspace-status')({}, { signal: controller.signal })
  assert.equal(result.error.code, 'cancelled')
  assert.equal(attempts, 1)
})

test('a failed startup is reported immediately with instructions for recovery', async () => {
  let attempts = 0
  const action = runActions(async () => {
    attempts++
    return Response.json({ failed: true }, { status: 503, headers: { 'X-ToolJet-Readiness': 'failed' } })
  })
  const result = await action('workspace-status')
  assert.equal(result.error.code, 'tooljet_unavailable')
  assert.match(result.error.message, /reopen/i)
  assert.equal(attempts, 1)
})

test('publishing confirms the actual released version before a native window can open', async () => {
  let published = false
  let opened = { window: 42 }
  const action = runActions(async (url, request) => {
    if (url === '/api/session') return Response.json({ current_organization_id: workspaceId })
    assert.equal(request.headers['tj-workspace-id'], workspaceId)
    if (url === '/api/apps/' + appId + '/release') {
      assert.equal(request.method, 'PUT')
      assert.deepEqual(JSON.parse(request.body), { versionToBeReleased: versionId })
      published = true
      return new Response(null, { status: 204 })
    }
    assert.equal(url, '/api/apps/' + appId)
    return Response.json({ slug: 'office-form', current_version_id: published ? versionId : null })
  }, async (id, request, options) => {
    assert.equal(id, 'tooljet')
    assert.deepEqual(request, { kind: 'open-published', path: '/applications/office-form' })
    assert.deepEqual(options, { newWindow: true })
    return opened
  })
  assert.equal((await action('open-published', { appId })).error.code, 'not_published')
  const release = await action('release-app', { appId, versionId })
  assert.deepEqual(release.output, { appId, versionId, path: '/applications/office-form' })
  assert.deepEqual((await action('open-published', { appId })).output, { ...release.output, window: 42 })
  // The restricted runtime assigns an instance before the compositor maps it.
  opened = { window: 0, instance: 2 }
  assert.deepEqual((await action('open-published', { appId })).output, { ...release.output, instance: 2, state: 'starting' })
  opened = { window: 0 }
  assert.equal((await action('open-published', { appId })).error.code, 'unexpected_result')
})

test('adding a Rocket 2.0 form persists it beneath an existing component in the selected draft', async () => {
  const components = { existing: { component: { name: 'notes' }, layouts: { desktop: { top: 20, height: 60 } } } }
  const action = runActions(async (url, request) => {
    if (url === '/api/session') return Response.json({ current_organization_id: workspaceId })
    assert.equal(request.headers['tj-workspace-id'], workspaceId)
    if (url === '/api/apps/' + appId) {
      return Response.json({ editing_version: { id: versionId }, pages: [{ id: pageId, components }] })
    }
    assert.equal(url, '/api/v2/apps/' + appId + '/versions/' + versionId + '/components')
    assert.equal(request.method, 'POST')
    const body = JSON.parse(request.body)
    assert.equal(body.pageId, pageId)
    const [[componentId, form]] = Object.entries(body.diff)
    assert.match(componentId, /^[a-f0-9-]{36}$/)
    assert.equal(form.type, 'PackComponent')
    assert.equal(form.properties.pack.value, 'shadcn')
    assert.equal(form.properties.componentName.value, 'Form')
    assert.equal(form.properties.fields.value[0].name, 'message')
    assert.ok(form.layouts.desktop.top > 80)
    components[componentId] = { component: { name: form.name } }
    return new Response(null, { status: 201 })
  })
  const args = { appId, versionId, pageId, name: 'feedbackForm' }
  const result = await action('add-message-form', args)
  assert.equal(result.output.name, 'feedbackForm')
  assert.equal(components[result.output.componentId].component.name, 'feedbackForm')
  assert.equal((await action('add-message-form', args)).error.code, 'conflict')
})

test('binding an actual Form and Data Table resumes failed saves without a second submit handler', async () => {
  const form = '11111111-1111-4111-8111-111111111111'
  const grid = '22222222-2222-4222-8222-222222222222'
  const sourceId = '33333333-3333-4333-8333-333333333333'
  const messageColumn = '44444444-4444-4444-8444-444444444444'
  const widget = (name, kind) => ({ component: { name, component: 'PackComponent', definition: { properties: {
    pack: { value: 'shadcn' }, componentName: { value: kind },
  } } } })
  const components = { [form]: widget('feedback', 'Form'), [grid]: widget('messages', 'DataTable') }
  const queries = [], events = []
  let fail = true
  const app = { editing_version: { id: versionId }, editorEnvironment: { id: environmentId },
    pages: [{ id: pageId, components }], data_queries: queries, events }
  const args = { appId, versionId, pageId, formName: 'feedback', gridName: 'messages', tableId }
  const action = runActions(async (url, req) => {
    if (url === '/api/session') return Response.json({ current_organization_id: workspaceId })
    assert.equal(req.headers['tj-workspace-id'], workspaceId)
    if (url === '/api/apps/' + appId) return Response.json(app)
    if (url.endsWith('/tables')) return Response.json({ result: [{ id: tableId, table_name: 'feedback' }] })
    if (url.includes('/table/feedback?')) return Response.json({ result: { columns: [
      { column_name: 'id', data_type: 'integer' }, { column_name: 'message', column_id: messageColumn, data_type: 'character varying' },
    ] } })
    if (url.includes('/environments/') && url.includes('/data-sources/')) return Response.json({ data_sources: [{ id: sourceId, kind: 'tooljetdb' }] })
    const body = JSON.parse(req.body)
    if (url.includes('/data-queries/')) {
      const query = { ...body, id: crypto.randomUUID() }
      queries.push(query)
      return Response.json(query)
    }
    if (url.endsWith('/components')) {
      Object.assign(components[grid].component.definition.properties, body.diff[grid].component.definition.properties)
      return new Response(null, { status: 204 })
    }
    assert.ok(url.endsWith('/events'))
    if (fail && events.length === 1) { fail = false; return new Response(null, { status: 503 }) }
    events.push({ target: body.eventType, source_id: body.attachedTo, event: body.event })
    return new Response(null, { status: 201 })
  })
  assert.ok((await action('connect-form-table', args)).error)
  assert.equal((await action('connect-form-table', args)).ok, true)
  assert.equal((await action('connect-form-table', args)).ok, true)
  assert.equal(queries.length, 2)
  assert.equal(events.length, 3)
  assert.equal(events.filter(x => x.event.eventId === 'onSubmit').length, 1)
  assert.equal(queries.find(q => q.options.operation === 'create_row').options.create_row[0].value, '{{components.feedback.data.message}}')
  assert.match(components[grid].component.definition.properties.data.value, /queries\./)
  app.current_version_id = versionId
  assert.equal((await action('connect-form-table', args)).error.code, 'not_editable')
})
