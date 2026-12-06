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

  function mount() {
    const enterprise = document.createElement('button')
    enterprise.type = 'button'
    enterprise.textContent = 'Enterprise Console'
    enterprise.style.cssText = 'position:fixed;bottom:10px;right:150px;z-index:1100;border:1px solid #174ea6;border-radius:6px;background:#174ea6;color:#fff;padding:5px 10px;font:13px system-ui;cursor:pointer'
    enterprise.onclick = () => { location.href = '/dopame-ent/' }

    const trigger = document.createElement('button')
    trigger.type = 'button'
    trigger.textContent = '打开已发布应用'
    trigger.style.cssText = 'position:fixed;bottom:10px;right:16px;z-index:1100;border:1px solid #c3c9d4;border-radius:6px;background:white;color:#263247;padding:5px 10px;font:13px system-ui;cursor:pointer'
    const dialog = document.createElement('dialog')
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
    trigger.onclick = () => { message.textContent = ''; dialog.showModal(); form.elements.path.focus() }
    function refresh() {
      const path = location.pathname
      const workspace = /^\/[\w-]+(?:\/(?:home|apps))?\/?$/.test(path)
      const visible = path === '/' || workspace && !/^\/(setup|login|signup|onboarding)(?:\/|$)/.test(path)
      trigger.hidden = !visible
      enterprise.hidden = !visible
    }
    document.body.append(enterprise, trigger, dialog)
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
