import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installToolJetActions } from '../web/tooljet-actions.mjs'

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
