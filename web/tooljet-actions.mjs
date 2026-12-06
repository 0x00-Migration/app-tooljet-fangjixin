const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

class ToolJetActionError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

function id(value, label) {
  if (typeof value !== 'string' || !uuid.test(value)) {
    throw new ToolJetActionError('invalid_input', label + ' must be a ToolJet ID.')
  }
  return value
}

function value(text, label, length) {
  if (typeof text !== 'string' || !text.trim() || text.length > length) {
    throw new ToolJetActionError('invalid_input', label + ' is required and must be at most ' + length + ' characters.')
  }
  return text
}

function invalidResult(message) {
  return new ToolJetActionError('unexpected_result', message)
}

function newComponentId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

export function installToolJetActions(actions, open, request = globalThis.fetch.bind(globalThis)) {
  async function send(path, signal, workspaceId, method = 'GET', body) {
    const headers = {}
    if (workspaceId) headers['tj-workspace-id'] = workspaceId
    if (body) headers['Content-Type'] = 'application/json'
    const response = await request('/api' + path, {
      method, headers, credentials: 'same-origin', signal, body: body && JSON.stringify(body),
    })
    if (!response.ok) {
      if (response.status === 401 || path === '/session' && response.status === 403) {
        throw new ToolJetActionError('sign_in_required', 'Sign in to ToolJet before using this action.')
      }
      if (response.status === 403) throw new ToolJetActionError('forbidden', 'The signed-in account cannot perform this operation.')
      if (response.status === 404) throw new ToolJetActionError('not_found', 'The resource was not found in this workspace.')
      if (response.status === 409) throw new ToolJetActionError('conflict', 'ToolJet reported a conflict. Check the current state before retrying.')
      throw new ToolJetActionError('tooljet_error', 'ToolJet returned HTTP ' + response.status + '.')
    }
    const text = await response.text()
    return text ? JSON.parse(text) : null
  }

  async function run(call, execute) {
    try {
      const session = await send('/session', call.signal)
      const workspaceId = session?.current_organization_id
      if (!uuid.test(workspaceId || '')) {
        throw new ToolJetActionError('sign_in_required', 'Sign in and open a ToolJet workspace first.')
      }
      const api = (path, method, body) => send(path, call.signal, workspaceId, method, body)
      return { ok: true, output: await execute(api, workspaceId) }
    } catch (error) {
      if (error instanceof ToolJetActionError) return { error: { code: error.code, message: error.message } }
      if (call.signal.aborted) return { error: { code: 'cancelled', message: 'ToolJet action cancelled.' } }
      return { error: { code: 'tooljet_unavailable', message: 'ToolJet could not complete this operation. Check the app before retrying.' } }
    }
  }

  async function proxy(api, tableId) {
    const { environments } = await api('/app-environments')
    const development = environments.slice().sort((a, b) => a.priority - b.priority)[0]
    if (!development || !uuid.test(development.id)) throw invalidResult('No ToolJet Database development environment was found.')
    const query = new URLSearchParams({ environment_id: development.id, select: 'id,message' })
    return { path: '/tooljet-db/proxy/' + id(tableId, 'Table ID'), query }
  }

  function messageRow(rows) {
    const row = rows?.[0]
    if (!Number.isSafeInteger(row?.id) || typeof row.message !== 'string') {
      throw invalidResult('ToolJet Database did not return a message row.')
    }
    return { id: row.id, message: row.message }
  }

  async function released(api, appId) {
    const app = await api('/apps/' + appId)
    if (!app?.current_version_id) throw new ToolJetActionError('not_published', 'Release a version of the application first.')
    if (!/^[a-z0-9_-]+$/i.test(app.slug || '')) throw invalidResult('ToolJet did not provide a valid application link.')
    return { appId, versionId: app.current_version_id, path: '/applications/' + app.slug }
  }

  actions.handle('workspace-status', (_, call) => run(call, async (_api, workspaceId) => ({ workspaceId })))

  actions.handle('inspect-app-draft', ({ appId }, call) => run(call, async api => {
    const app = await api('/apps/' + id(appId, 'Application ID'))
    return {
      appId,
      versionId: app.editing_version?.id,
      releasedVersionId: app.current_version_id,
      pages: (app.pages ?? []).map(page => ({
        id: page.id, name: page.name,
        components: Object.values(page.components ?? {}).map(item => item.component?.name).filter(Boolean),
      })),
    }
  }))

  actions.handle('add-message-form', ({ appId, versionId, pageId, name }, call) => run(call, async api => {
    id(appId, 'Application ID')
    id(versionId, 'Version ID')
    id(pageId, 'Page ID')
    if (typeof name !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/i.test(name)) {
      throw new ToolJetActionError('invalid_input', 'Use a component name beginning with a letter, containing only letters, numbers and underscores.')
    }
    const app = await api('/apps/' + appId)
    if (app.editing_version?.id !== versionId || versionId === app.current_version_id) {
      throw new ToolJetActionError('not_editable', 'Select the editable draft of the ToolJet application.')
    }
    const page = (app.pages ?? []).find(item => item.id === pageId)
    if (!page) throw new ToolJetActionError('not_found', 'That page is not in the editable draft.')
    const components = Object.values(page.components ?? {})
    if (components.some(item => item.component?.name?.toLowerCase() === name.toLowerCase())) {
      throw new ToolJetActionError('conflict', 'The draft already has a component with that name on this page.')
    }

    const layouts = {}
    for (const layoutName of ['desktop', 'mobile']) {
      const bottom = components.filter(item => !item.component?.parent).reduce((max, item) => {
        const layout = item.layouts?.[layoutName]
        return Math.max(max, layout ? Number(layout.top) + Number(layout.height) || 0 : 0)
      }, 0)
      layouts[layoutName] = { top: bottom + 20, left: 1, width: 25, height: 240 }
    }
    const componentId = newComponentId()
    await api('/v2/apps/' + appId + '/versions/' + versionId + '/components', 'POST', {
      pageId, is_user_switched_version: false, diff: {
        [componentId]: {
          name, type: 'PackComponent', parent: null, layouts, styles: {}, validation: {},
          others: { showOnDesktop: { value: '{{true}}' }, showOnMobile: { value: '{{true}}' } },
          properties: {
            pack: { value: 'shadcn' }, componentName: { value: 'Form' }, title: { value: 'Feedback' },
            fields: { value: [{ name: 'message', label: 'Message', type: 'textarea', required: true }] },
          },
        },
      },
    })
    const saved = await api('/apps/' + appId)
    if (!saved.pages?.find(item => item.id === pageId)?.components?.[componentId]) {
      throw invalidResult('ToolJet did not return the saved component. Reload the editor and check before retrying.')
    }
    return { appId, versionId, pageId, componentId, name }
  }))

  actions.handle('create-message-table', ({ name }, call) => run(call, async (api, workspaceId) => {
    if (typeof name !== 'string' || !/^[a-z][a-z0-9_]{0,31}$/.test(name)) {
      throw new ToolJetActionError('invalid_input', 'Use a lowercase table name beginning with a letter and up to 32 characters.')
    }
    const { result } = await api('/tooljet-db/organizations/' + workspaceId + '/table', 'POST', {
      table_name: name,
      columns: [
        { column_name: 'id', data_type: 'serial', constraints_type: { is_primary_key: true, is_not_null: true, is_unique: true } },
        { column_name: 'message', data_type: 'character varying', constraints_type: { is_primary_key: false, is_not_null: true, is_unique: false } },
      ],
      foreign_keys: [],
    })
    if (!uuid.test(result?.id || '')) throw invalidResult('ToolJet created no table ID.')
    return { tableId: result.id, name, workspaceId }
  }))

  actions.handle('add-table-message', ({ tableId, message }, call) => run(call, async api => {
    value(message, 'Message', 2000)
    const { path, query } = await proxy(api, tableId)
    return messageRow(await api(path + '?' + query, 'POST', { message }))
  }))

  actions.handle('find-table-message', ({ tableId, rowId }, call) => run(call, async api => {
    if (!Number.isSafeInteger(rowId) || rowId < 1) throw new ToolJetActionError('invalid_input', 'Enter a positive row ID.')
    const { path, query } = await proxy(api, tableId)
    query.set('id', 'eq.' + rowId)
    query.set('limit', '1')
    const rows = await api(path + '?' + query)
    if (Array.isArray(rows) && !rows.length) throw new ToolJetActionError('not_found', 'No message has that row ID.')
    return messageRow(rows)
  }))

  actions.handle('release-app', ({ appId, versionId }, call) => run(call, async api => {
    id(appId, 'Application ID')
    id(versionId, 'Version ID')
    await api('/apps/' + appId + '/release', 'PUT', { versionToBeReleased: versionId })
    const result = await released(api, appId)
    if (result.versionId !== versionId) throw invalidResult('The requested version is not the current release.')
    return result
  }))

  actions.handle('open-published', ({ appId }, call) => run(call, async api => {
    const result = await released(api, id(appId, 'Application ID'))
    const opened = await open('tooljet', { kind: 'open-published', path: result.path }, { newWindow: true })
    if (opened?.window > 0) return { ...result, window: opened.window }
    if (opened?.instance > 0) return { ...result, instance: opened.instance, state: 'starting' }
    throw invalidResult('Dopame did not confirm a new ToolJet window.')
  }))
}
