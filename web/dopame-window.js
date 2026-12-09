// Keep shared/published ToolJet links inside another window of the same application.
(() => {
  const browserOpen = window.open.bind(window)
  const published = value => {
    if (typeof value !== 'string' || !value.trim()) return null
    try {
      const url = new URL(value, location.origin)
      if (url.origin !== location.origin || !/^\/(applications|app(?:lication)?s\/view|preview|releases)\//.test(url.pathname)) return null
      return url.pathname + url.search + url.hash
    } catch { return null }
  }
  let nativeOpen
  const native = Promise.all([import('acde:open'), import('acde:window')])
    .then(([apps, frame]) => {
      nativeOpen = apps.open
      frame.window.on('request', request => {
        const path = request.kind === 'open-published' && published(request.path)
        if (path && path !== location.pathname + location.search + location.hash) {
          history.replaceState(null, '', path)
          window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
        }
      })
    }).catch(() => {})
  native.then(async () => {
    if (!nativeOpen) return
    const [{ actions }, { installToolJetActions }] = await Promise.all([
      import('acde:actions'), import('/tooljet-actions.mjs'),
    ])
    installToolJetActions(actions, nativeOpen)
  }).catch(error => console.warn('ToolJet could not register Dopame actions', error.message))
  function openPath(path) {
    if (nativeOpen) return nativeOpen('tooljet', { kind: 'open-published', path }, { newWindow: true })
    return browserOpen(path, '_blank', 'noopener')
  }
  window.open = (url, target, features) => {
    const path = published(typeof url === 'string' ? url : url?.href)
    if (path && nativeOpen) { void openPath(path); return null }
    return browserOpen(url, target, features)
  }
  document.addEventListener('click', event => {
    const link = event.target?.closest?.('a[target="_blank"]')
    const path = link && published(link.href)
    if (path && nativeOpen) { event.preventDefault(); void openPath(path) }
  }, true)

  function publishedApp() {
    const match = /^\/applications\/([a-z0-9_-]+)(?:\/|$)/i.exec(location.pathname)
    if (!match) throw new Error('Open the published ToolJet application first')
    return match[1]
  }

  async function enterpriseRequest(path, workspace, body) {
    const response = await fetch('/dopame-ent/api' + path, {
      method: body ? 'POST' : 'GET',
      credentials: 'same-origin',
      headers: { 'tj-workspace-id': workspace, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify({ ...body, appSlug: publishedApp() }) : undefined,
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw Object.assign(new Error(data.error || 'HTTP ' + response.status), { status: response.status })
    return data
  }

  let purchaseScope
  async function preparePurchases() {
    const appSlug = publishedApp()
    if (!purchaseScope || purchaseScope.appSlug !== appSlug) {
      const result = await fetch('/api/session?appId=' + encodeURIComponent(appSlug))
      const current = await result.json()
      if (!result.ok || !current.current_organization_id) throw new Error('Sign in and open the application while connected')
      const actor = await enterpriseRequest('/session', current.current_organization_id)
      purchaseScope = { appSlug, workspace: actor.workspace, userId: actor.userId }
    }
    return purchaseScope
  }

  const offlineKey = scope => 'tooljet-purchase:' + scope.workspace + ':' + scope.userId + ':' + scope.appSlug + ':'
  function pendingPurchases(scope) {
    const prefix = offlineKey(scope)
    return Object.keys(localStorage).filter(key => key.startsWith(prefix))
      .flatMap(key => {
        try { return [JSON.parse(localStorage.getItem(key))] } catch { return [] }
      })
      .filter(Boolean)
  }

  async function uploadPurchase(scope, item) {
    const key = offlineKey(scope) + item.clientSubmissionId
    try {
      await enterpriseRequest('/offline/submit', scope.workspace, { ...item, expectedUserId: scope.userId })
      localStorage.removeItem(key)
      return { clientSubmissionId: item.clientSubmissionId, status: 'synced' }
    } catch (error) {
      const transient = !error.status || error.status === 408 || error.status === 429 || error.status >= 500
      return { clientSubmissionId: item.clientSubmissionId, status: transient ? 'pending' : 'needs_attention', error: error.message }
    }
  }

  window.DopameToolJet = Object.freeze({
    async readModel(modelId, filters = []) {
      const scope = await preparePurchases()
      return enterpriseRequest('/models/' + encodeURIComponent(modelId) + '/query', scope.workspace, { filters })
    },
    async submitForApproval({ requestNo, amount, approverId, note = '', currency = 'CNY' }) {
      const scope = await preparePurchases()
      return enterpriseRequest('/workflow/submit', scope.workspace, { requestNo, amount, approverId, note, currency, expectedUserId: scope.userId })
    },
    async pendingPurchases() {
      const scope = await preparePurchases()
      return pendingPurchases(scope)
    },
    async saveOffline({ requestNo, amount, note = '', currency = 'CNY' }) {
      const scope = await preparePurchases()
      if (!requestNo || !Number.isFinite(Number(amount)) || Number(amount) <= 0) throw new Error('Enter a request number and a positive amount')
      const clientSubmissionId = Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('')
      const item = { clientSubmissionId, requestNo, amount, note, currency }
      localStorage.setItem(offlineKey(scope) + clientSubmissionId, JSON.stringify(item))
      return uploadPurchase(scope, item)
    },
    async syncOffline() {
      const scope = await preparePurchases()
      return Promise.all(pendingPurchases(scope).map(item => uploadPurchase(scope, item)))
    },
  })

  function mount() {
    // The enterprise console also registers actions, and has its own navigation.
    if (location.pathname.startsWith('/dopame-ent/')) return
    const editorId = () => location.pathname.match(/^\/[^/]+\/apps\/([0-9a-f-]{36})(?:\/|$)/i)?.[1]
    const binding = document.createElement('button')
    binding.type = 'button'
    binding.textContent = '连接表单与数据表'
    binding.style.cssText = 'position:fixed;bottom:10px;right:150px;z-index:1100;border:1px solid #c3c9d4;border-radius:6px;background:white;color:#263247;padding:5px 10px;font:13px system-ui;cursor:pointer'
    binding.hidden = true
    let closeBinding
    import('/editor-bindings.mjs').then(({ mountEditorBindings }) => {
      closeBinding = mountEditorBindings(binding, (...args) => nativeOpen?.(...args))
      refresh()
    }).catch(error => console.warn('ToolJet could not load the form connection dialog', error.message))
    const enterprise = document.createElement('button')
    enterprise.type = 'button'
    enterprise.textContent = 'Enterprise Console'
    enterprise.style.cssText = 'position:fixed;bottom:10px;right:150px;z-index:1100;border:1px solid #174ea6;border-radius:6px;background:#174ea6;color:#fff;padding:5px 10px;font:13px system-ui;cursor:pointer'
    enterprise.onclick = async () => {
      try {
        const slug = location.pathname.split('/')[1]
        const query = slug ? '?workspaceSlug=' + encodeURIComponent(slug) : ''
        const response = await fetch('/api/session' + query)
        const session = await response.json()
        if (!response.ok || !session.current_organization_id) throw new Error('Missing workspace')
        location.href = '/dopame-ent/?workspace=' + encodeURIComponent(session.current_organization_id)
      } catch {
        enterprise.textContent = 'Enterprise Console · sign in first'
      }
    }

    const trigger = document.createElement('button')
    trigger.type = 'button'
    trigger.textContent = '打开已发布应用'
    trigger.style.cssText = 'position:fixed;bottom:10px;right:16px;z-index:1100;border:1px solid #c3c9d4;border-radius:6px;background:white;color:#263247;padding:5px 10px;font:13px system-ui;cursor:pointer'
    const dialog = document.createElement('dialog')
    dialog.setAttribute('aria-label', '打开已发布应用')
    dialog.style.cssText = 'max-width:390px;border:1px solid #ccd1db;border-radius:8px;padding:20px;font:14px system-ui;color:#253047'
    dialog.innerHTML = '<form method="dialog"><label>ToolJet 已发布应用链接<input name="path" required placeholder="/applications/…" style="display:block;width:100%;margin:10px 0;padding:6px"></label><p role="status"></p><button type="button">取消</button> <button type="submit">在新窗口打开</button></form>'
    const form = dialog.querySelector('form')
    const message = form.querySelector('[role=status]')
    form.querySelector('[type=button]').onclick = () => dialog.close()
    form.onsubmit = async event => {
      event.preventDefault()
      const path = published(form.elements.path.value.trim())
      if (!path) { message.textContent = '请输入本机 ToolJet 的已发布应用链接。'; return }
      try { await native; await openPath(path); dialog.close() }
      catch { message.textContent = '打开失败，请检查链接并重试。' }
    }
    trigger.onclick = async () => {
      message.textContent = ''
      form.elements.path.value = ''
      dialog.showModal()
      form.elements.path.focus()
      const appId = editorId()
      if (!appId) return
      try {
        const { createToolJetOperations } = await import('/tooljet-actions.mjs')
        const result = await createToolJetOperations(nativeOpen).get('inspect-app-draft')({ appId }, { signal: new AbortController().signal })
        if (dialog.open && !form.elements.path.value && result.ok && result.output.releasedPath) {
          form.elements.path.value = result.output.releasedPath
        }
      } catch { /* A link can still be entered manually. */ }
    }
    function refresh() {
      const path = location.pathname
      const workspace = /^\/[\w-]+(?:\/(?:home|apps))?\/?$/.test(path)
      const visible = path === '/' || workspace && !/^\/(setup|login|signup|onboarding)(?:\/|$)/.test(path)
      const inEditor = !!editorId()
      trigger.hidden = !visible && !inEditor
      enterprise.hidden = !visible
      binding.hidden = !inEditor || !closeBinding
      if (!inEditor) closeBinding?.()
    }
    document.body.append(enterprise, trigger, binding, dialog)
    refresh()
    window.addEventListener('popstate', refresh)
    for (const name of ['pushState', 'replaceState']) {
      const previous = history[name].bind(history)
      history[name] = (...args) => { const result = previous(...args); refresh(); return result }
    }
  }
  if (document.body) mount()
  else document.addEventListener('DOMContentLoaded', mount, { once: true })
})()
