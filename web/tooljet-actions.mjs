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

function waitForStartup(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, milliseconds)
    function cancel() {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', cancel, { once: true })
  })
}

function newComponentId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

export function createToolJetOperations(open, request = globalThis.fetch.bind(globalThis)) {
  const handlers = new Map()
  async function send(path, signal, workspaceId, method = 'GET', body) {
    const headers = {}
    if (workspaceId) headers['tj-workspace-id'] = workspaceId
    if (body) headers['Content-Type'] = 'application/json'
    const options = {
      method, headers, credentials: 'same-origin', signal, body: body && JSON.stringify(body),
    }
    const deadline = Date.now() + 15 * 60_000
    let response = await request('/api' + path, options)
    while (response.status === 503) {
      const readiness = response.headers.get('X-ToolJet-Readiness')
      if (readiness === 'failed') {
        await response.body?.cancel()
        throw new ToolJetActionError('tooljet_unavailable', 'ToolJet failed to start. Reopen the application and check its backend log.')
      }
      // A proxy or upstream error can arrive after a write has committed.
      if (readiness !== 'starting') break
      const seconds = Number.parseInt(response.headers.get('Retry-After'), 10)
      const delay = Number.isFinite(seconds) ? Math.max(250, Math.min(seconds * 1000, 10_000)) : 2000
      await response.body?.cancel()
      if (Date.now() + delay > deadline) {
        throw new ToolJetActionError('tooljet_unavailable', 'ToolJet is still starting. Check the application state before continuing.')
      }
      await waitForStartup(delay, signal)
      response = await request('/api' + path, options)
    }
    if (!response.ok) {
      if (response.status === 401 || path.split('?')[0] === '/session' && response.status === 403) {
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
      const route = globalThis.location?.pathname.split('/').filter(Boolean) || []
      const scope = new URLSearchParams()
      if (route[0] === 'applications' && route[1]) scope.set('appId', route[1])
      else if (route[1] === 'apps' || route[1] === 'database') scope.set('workspaceSlug', route[0])
      const session = await send('/session' + (scope.size ? '?' + scope : ''), call.signal)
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

  const tables = async (api, workspaceId) => {
    const { result } = await api('/tooljet-db/organizations/' + workspaceId + '/tables')
    return result.map(row => ({ tableId: row.id, name: row.table_name }))
  }

  handlers.set('workspace-status', (_, call) => run(call, async (_api, workspaceId) => ({ workspaceId })))

  handlers.set('list-workspace-apps', ({ search = '', page = 1 }, call) => run(call, async api => {
    if (typeof search !== 'string' || search.length > 160 || !Number.isSafeInteger(page) || page < 1) {
      throw new ToolJetActionError('invalid_input', 'Use a short application name and a positive page number.')
    }
    const result = await api('/apps?' + new URLSearchParams({ page: String(page), searchKey: search }))
    return { apps: result.apps.map(app => ({ appId: app.id, name: app.name })), page, totalPages: result.meta.total_pages }
  }))

  handlers.set('list-database-tables', (_, call) => run(call, async (api, workspaceId) => ({ tables: await tables(api, workspaceId) })))

  handlers.set('inspect-app-draft', ({ appId }, call) => run(call, async api => {
    const app = await api('/apps/' + id(appId, 'Application ID'))
    return {
      appId,
      versionId: app.editing_version?.id,
      releasedVersionId: app.current_version_id,
      releasedPath: app.current_version_id && /^[a-z0-9_-]+$/i.test(app.slug || '') ? '/applications/' + app.slug : null,
      pages: (app.pages ?? []).map(page => ({
        id: page.id, name: page.name,
        components: Object.values(page.components ?? {}).map(item => item.component?.name).filter(Boolean),
        widgets: Object.values(page.components ?? {}).map(({ component }) => ({
          name: component.name, type: component.definition?.properties?.componentName?.value ?? component.component,
        })),
      })),
    }
  }))

  const addWidget = (kind, { appId, versionId, pageId, name }, call) => run(call, async api => {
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
            pack: { value: 'shadcn' }, componentName: { value: kind },
            ...(kind === 'Form' ? {
              title: { value: 'Feedback' },
              fields: { value: [{ name: 'message', label: 'Message', type: 'textarea', required: true }] },
            } : { data: { value: '{{[]}}' }, columns: { value: '{{[]}}' } }),
          },
        },
      },
    })
    const saved = await api('/apps/' + appId)
    if (!saved.pages?.find(item => item.id === pageId)?.components?.[componentId]) {
      throw invalidResult('ToolJet did not return the saved component. Reload the editor and check before retrying.')
    }
    return { appId, versionId, pageId, componentId, name }
  })
  handlers.set('add-message-form', (args, call) => addWidget('Form', args, call))
  handlers.set('add-data-table', (args, call) => addWidget('DataTable', args, call))

  async function connectForm(api, workspaceId, { appId, versionId, pageId, formName, gridName, tableId }) {
    for (const [label, resource] of Object.entries({ appId, versionId, pageId, tableId })) id(resource, label)
    const appPath = '/apps/' + appId
    const app = await api(appPath)
    if (app.editing_version?.id !== versionId || app.current_version_id === versionId) {
      throw new ToolJetActionError('not_editable', 'Select the currently editable, unpublished draft.')
    }
    const page = app.pages?.find(item => item.id === pageId)
    const widgets = Object.entries(page?.components || {})
    function widget(name, kind) {
      if (typeof name !== 'string' || !/^[a-z][a-z0-9_]*$/i.test(name)) throw new ToolJetActionError('invalid_input', 'Select a component by its identifier.')
      const found = widgets.find(([, { component }]) => component.name === name &&
        component.definition?.properties?.componentName?.value === kind &&
        component.definition.properties.pack?.value === 'shadcn')
      if (!found) throw new ToolJetActionError('not_found', 'The draft page does not contain that Rocket ' + kind + '.')
      return found[0]
    }
    const form = widget(formName, 'Form')
    const grid = widget(gridName, 'DataTable')
    const table = (await tables(api, workspaceId)).find(item => item.tableId === tableId)
    if (!table) throw new ToolJetActionError('not_found', 'Select a database table in this workspace.')
    const environment = id(app.editorEnvironment?.id, 'Editor environment')
    const { result } = await api('/tooljet-db/organizations/' + workspaceId + '/table/' + encodeURIComponent(table.name) + '?environment_id=' + environment)
    const column = result.columns.find(c => c.column_name === 'message')
    const columnId = column?.column_id || column?.id
    if (!uuid.test(columnId || '') || !result.columns.some(c => c.column_name === 'id') ||
        !['character varying', 'varchar', 'text'].includes(column.data_type)) {
      throw new ToolJetActionError('incompatible_table', 'Choose a table with id and a text message column.')
    }
    const source = (await api('/data-sources/' + workspaceId + '/environments/' + environment + '/versions/' + versionId)).data_sources.find(s => s.kind === 'tooljetdb')
    if (!source) throw invalidResult('The draft has no ToolJet Database data source.')
    const saveName = 'save_' + formName
    const listName = 'list_' + gridName
    const messageExpression = '{{components.' + formName + '.data.message}}'
    const queries = app.data_queries
    const eventSource = event => event.source_id ?? event.sourceId
    const submitHandlers = app.events.filter(e => eventSource(e) === form && e.event?.eventId === 'onSubmit')
    const saveId = queries.find(q => q.name === saveName)?.id
    if (submitHandlers.some(e => !saveId || e.event.queryId !== saveId || e.event.actionId !== 'run-query')) {
      throw new ToolJetActionError('conflict', 'This form already has a submit handler. Review its Events in the editor.')
    }
    const saveOptions = { operation: 'create_row', table_id: tableId, create_row: {
      0: { column: 'message', columnId, value: messageExpression },
    } }
    const listOptions = { operation: 'list_rows', table_id: tableId, list_rows: {} }
    const expected = [[saveName, saveOptions], [listName, listOptions]]
    for (const [name, options] of expected) {
      const existing = queries.find(q => q.name === name)
      if (!existing) continue
      const config = existing.options
      const matches = config?.table_id === tableId && config.operation === options.operation &&
        existing.data_source_id === source.id &&
        (name === saveName
          ? Object.keys(config.create_row || {}).length === 1 && config.create_row[0]?.columnId === columnId && config.create_row[0]?.value === messageExpression
          : Object.keys(config.list_rows || {}).length === 0)
      if (!matches) throw new ToolJetActionError('conflict', 'A differently configured query already uses the name ' + name + '.')
    }
    async function ensureQuery(name, options) {
      return queries.find(q => q.name === name) || await api('/data-queries/data-sources/' + source.id + '/versions/' + versionId, 'POST', {
        app_id: appId, app_version_id: versionId, name, kind: 'tooljetdb', data_source_id: source.id, plugin_id: null, options,
      })
    }
    const save = await ensureQuery(saveName, saveOptions)
    const list = await ensureQuery(listName, listOptions)
    const version = '/v2' + appPath + '/versions/' + versionId
    const data = '{{queries.' + listName + '.data || []}}'
    const columns = '{{[{key:"id",name:"ID",columnType:"number"},{key:"message",name:"Message",columnType:"string"}]}}'
    await api(version + '/components', 'PUT', { pageId, is_user_switched_version: false, diff: {
      [grid]: { component: { definition: { properties: { data: { value: data }, columns: { value: columns } } } } },
    } })
    const links = [['data_query', save.id, 'onDataQuerySuccess', list], ['page', pageId, 'onPageLoad', list], ['component', form, 'onSubmit', save]]
    function linked(events, source, eventId, queryId) {
      return events.some(e => eventSource(e) === source && e.event?.eventId === eventId && e.event.actionId === 'run-query' && e.event.queryId === queryId)
    }
    for (const [eventType, attachedTo, name, query] of links) {
      if (linked(app.events, attachedTo, name, query.id)) continue
      const siblings = app.events.filter(e => eventSource(e) === attachedTo)
      const index = siblings.reduce((next, e) => Math.max(next, (Number(e.index) || 0) + 1), 0)
      await api(version + '/events', 'POST', { eventType, attachedTo, index, name, event: { eventId: name, actionId: 'run-query', queryId: query.id, queryName: query.name } })
    }
    const saved = await api(appPath)
    const savedGrid = saved.pages.find(p => p.id === pageId)?.components?.[grid]
    if (saved.editing_version?.id !== versionId || savedGrid?.component.definition.properties.data?.value !== data ||
        !links.every(([, owner, name, query]) => linked(saved.events, owner, name, query.id))) {
      throw invalidResult('The saved draft did not return all three event bindings. Check the editor before publishing.')
    }
    return { appId, versionId, pageId, tableId, formName, gridName, saveQuery: saveName, listQuery: listName }
  }

  handlers.set('connect-form-table', (args, call) => run(call, (api, workspaceId) => {
    const connect = () => connectForm(api, workspaceId, args)
    return globalThis.navigator?.locks
      ? navigator.locks.request('tooljet-form-binding:' + id(args.versionId, 'Version ID'), { signal: call.signal }, connect)
      : connect()
  }))

  handlers.set('create-message-table', ({ name }, call) => run(call, async (api, workspaceId) => {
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

  handlers.set('add-table-message', ({ tableId, message }, call) => run(call, async api => {
    value(message, 'Message', 2000)
    const { path, query } = await proxy(api, tableId)
    return messageRow(await api(path + '?' + query, 'POST', { message }))
  }))

  handlers.set('find-table-message', ({ tableId, rowId }, call) => run(call, async api => {
    if (!Number.isSafeInteger(rowId) || rowId < 1) throw new ToolJetActionError('invalid_input', 'Enter a positive row ID.')
    const { path, query } = await proxy(api, tableId)
    query.set('id', 'eq.' + rowId)
    query.set('limit', '1')
    const rows = await api(path + '?' + query)
    if (Array.isArray(rows) && !rows.length) throw new ToolJetActionError('not_found', 'No message has that row ID.')
    return messageRow(rows)
  }))

  handlers.set('release-app', ({ appId, versionId }, call) => run(call, async api => {
    id(appId, 'Application ID')
    id(versionId, 'Version ID')
    await api('/apps/' + appId + '/release', 'PUT', { versionToBeReleased: versionId })
    const result = await released(api, appId)
    if (result.versionId !== versionId) throw invalidResult('The requested version is not the current release.')
    return result
  }))

  handlers.set('open-published', ({ appId }, call) => run(call, async api => {
    const result = await released(api, id(appId, 'Application ID'))
    const opened = await open('tooljet', { kind: 'open-published', path: result.path }, { newWindow: true })
    if (opened?.window > 0) return { ...result, window: opened.window }
    if (opened?.instance > 0) return { ...result, instance: opened.instance, state: 'starting' }
    throw invalidResult('Dopame did not confirm a new ToolJet window.')
  }))
  return handlers
}

export function installToolJetActions(actions, open, request) {
  for (const [name, handler] of createToolJetOperations(open, request)) actions.handle(name, handler)
}
