// Self contained enterprise console. No external assets: it is served from the
// application socket so it works offline and inside the Dopame desktop window.
export function enterprisePage() {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>企业中心 · ToolJet</title><link rel="stylesheet" href="/dopame-ent/app.css"><script defer src="/dopame-window.js"></script></head>
<body><div id="app"><header><div class="brand">企业中心 <small>ToolJet for Dopame</small></div>
<div class="meta"><span id="who">连接中…</span><a href="/">返回 ToolJet</a></div></header>
<nav id="tabs">
<button data-tab="models">数据模型</button>
<button data-tab="workflow">审批与待办</button>
<button data-tab="deps">应用依赖</button>
<button data-tab="offline">离线录入</button>
</nav>
<main>
<section id="tab-models" class="tab">
  <h1>企业统一数据模型与语义层</h1>
  <p class="hint">把 ToolJet Database 表发布为业务模型。模型版本可以与应用关联。</p>
  <div class="row">
    <label>模型名称 <input id="m-name" placeholder="采购申请"></label>
    <label>来源表 <select id="m-table"></select></label>
    <button id="m-create">创建草稿</button>
  </div>
  <div id="m-models"></div>
</section>
<section id="tab-workflow" class="tab" hidden>
  <h1>持久化审批与人机协同</h1>
  <p class="hint">提交采购申请后生成待办；审批人在“我的待办”处理；业务表状态与审批结果在同一事务更新。</p>
  <div class="row">
    <label>申请编号 <input id="w-no" placeholder="PO-2026-001"></label>
    <label>金额 <input id="w-amount" type="number" step="0.01" placeholder="12000"></label>
    <label>币种 <select id="w-currency"><option>CNY</option><option>USD</option></select></label>
    <label>审批人 <select id="w-approver"></select></label>
    <label>说明 <input id="w-note"></label>
    <button id="w-submit">提交申请</button>
  </div>
  <h2>我的待办</h2><div id="w-todos"></div>
  <h2>申请进度与历史</h2><div id="w-requests"></div>
</section>
<section id="tab-deps" class="tab" hidden>
  <h1>企业应用资产与依赖治理</h1>
  <p class="hint">读取真实应用版本元数据。动态表达式中无法静态确认的引用标记为“待核对”。</p>
  <div class="row"><label>对比应用 <select id="d-app"></select></label>
    <label>草稿版本 <select id="d-draft"></select></label>
    <button id="d-capture-published" class="secondary">保存已发布快照</button><button id="d-capture" class="secondary">保存草稿快照</button><button id="d-impact">发布前影响预览</button></div>
  <div id="d-impact-result"></div>
  <div id="d-apps"></div><h2>资产反查</h2><div id="d-assets"></div>
  <h2>失效引用 / 待核对</h2><div id="d-invalid"></div>
</section>
<section id="tab-offline" class="tab" hidden>
  <h1>采购记录离线录入与恢复同步</h1>
  <p class="hint">提交失败时记录保持“待同步”，关闭窗口后仍在。服务恢复后点“同步”补传，服务端按提交 ID 去重。</p>
  <div class="row">
    <label>申请编号 <input id="o-no"></label>
    <label>金额 <input id="o-amount" type="number" step="0.01"></label>
    <label>说明 <input id="o-note"></label>
    <button id="o-save" disabled>保存记录</button><button id="o-sync" disabled>同步全部</button>
  </div>
  <div id="o-queue"></div>
</section>
</main>
<div id="toast" role="status"></div></div>
<script src="/dopame-ent/app.js"></script></body></html>`
}

export function enterpriseStyle() {
  return `*{box-sizing:border-box}body{margin:0;font:14px/1.5 system-ui,-apple-system,sans-serif;color:#1f2937;background:#f5f7fa}
header{display:flex;justify-content:space-between;align-items:center;padding:12px 20px;background:#152a4a;color:#fff}
header a{color:#cfe0ff}.brand{font-size:17px;font-weight:600}.brand small{font-weight:400;opacity:.7;margin-left:8px}
.meta{display:flex;gap:16px;align-items:center;font-size:13px}
nav{display:flex;gap:4px;background:#fff;border-bottom:1px solid #d8dee8;padding:0 16px}
nav button{border:0;background:none;padding:12px 16px;cursor:pointer;color:#41506b;border-bottom:2px solid transparent}
nav button.active{color:#174ea6;border-bottom-color:#174ea6;font-weight:600}
main{padding:22px;max-width:1100px;margin:auto}h1{font-size:20px;margin:0 0 6px}h2{font-size:15px;margin:22px 0 8px}
.hint{color:#5b6879;margin:0 0 16px}.row{display:flex;flex-wrap:wrap;gap:10px;align-items:end;background:#fff;padding:14px;border:1px solid #dfe5ee;border-radius:8px}
label{display:flex;flex-direction:column;gap:4px;font-size:12px;color:#526078}input,select{padding:7px 9px;border:1px solid #cbd3de;border-radius:5px;min-width:150px;font:14px system-ui}
button{padding:8px 14px;border:1px solid #174ea6;background:#174ea6;color:#fff;border-radius:5px;cursor:pointer}
button.secondary{background:#fff;color:#174ea6}button:disabled{opacity:.5;cursor:not-allowed}
.card{background:#fff;border:1px solid #dfe5ee;border-radius:8px;padding:14px;margin:10px 0}
.card h3{margin:0 0 8px;font-size:15px}.tag{display:inline-block;padding:2px 8px;border-radius:10px;font-size:11px;margin-right:6px;background:#e8f0fe;color:#174ea6}
.tag.draft{background:#fff4e5;color:#a35b00}.tag.published{background:#e6f4ea;color:#137333}
.tag.pending,.tag.待同步{background:#fff4e5;color:#a35b00}.tag.approved,.tag.synced,.tag.已同步{background:#e6f4ea;color:#137333}
.tag.returned,.tag.需处理{background:#fce8e6;color:#c5221f}.tag.待核对{background:#fef7e0;color:#8a6d00}
table{width:100%;border-collapse:collapse;margin-top:6px}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #edf0f4;font-size:13px}
code{font-size:12px;color:#37474f;background:#f1f4f8;padding:2px 5px;border-radius:4px}
#toast{position:fixed;right:20px;bottom:20px;background:#263247;color:#fff;padding:10px 14px;border-radius:6px;display:none;max-width:420px}
.muted{color:#7a8699}.empty{color:#8592a5;padding:12px 0}
`
}

// The browser half of the offline queue. The queue is keyed by the current
// user + workspace + app and persists in localStorage across window restarts.
export function enterpriseScript() {
  return `(() => {
  const base = '/dopame-ent/api'
  const workspace = new URLSearchParams(location.search).get('workspace')
  const appId = 'enterprise-console'
  const state = { user: null, models: [], tables: [], apps: [], approvers: [] }
  const tabLoads = new Map()
  let activeTab = 'models'
  const $ = id => document.getElementById(id)
  const toast = message => { const t=$('toast'); t.textContent=message; t.style.display='block'; clearTimeout(toast.timer); toast.timer=setTimeout(()=>t.style.display='none',5000) }
  const api = async (path, body) => {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET', credentials: 'same-origin',
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...((state.user?.workspace || workspace) ? { 'tj-workspace-id': state.user?.workspace || workspace } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw Object.assign(new Error(data.error || ('HTTP ' + response.status)), { status: response.status })
    return data
  }
  const card = (title, inner) => '<div class="card"><h3>' + title + '</h3>' + inner + '</div>'
  const esc = value => String(value ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))
  const refRows = items => items.length ? '<table><tr><th>类型</th><th>应用 / 版本</th><th>查询</th><th>引用</th></tr>' +
    items.map(item => '<tr><td>' + esc(item.kind) + '</td><td>' + esc(item.appId) + ' / ' + esc(item.versionId) + '</td><td>' + esc(item.query) + '</td><td><code>' + esc(item.name || item.ref) + '</code>' + (item.note ? ' ' + esc(item.note) : '') + '</td></tr>').join('') + '</table>' : '<div class="empty">无</div>'

  function queueKey() { return 'dopame-offline:' + state.user.userId + ':' + state.user.workspace + ':' + appId }
  function parseQueueItem(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback } catch { return fallback }
  }
  function legacyQueue(raw) {
    try { return new Map((JSON.parse(raw) || []).map(item => [item.id, item])) }
    catch { return new Map() }
  }
  function loadQueue(legacy, attempted) {
    if (!state.user) return []
    const key = queueKey()
    const items = legacy ? new Map(legacy) : legacyQueue(localStorage.getItem(key))
    for (let index = 0; index < localStorage.length; index++) {
      const itemKey = localStorage.key(index)
      if (!itemKey?.startsWith(key + ':')) continue
      if (attempted?.size && attempted.has(itemKey.slice(key.length + 1))) continue
      const item = parseQueueItem(itemKey, null)
      if (item?.id) items.set(item.id, item)
    }
    return [...items.values()].reverse()
  }
  function saveItem(item) {
    const key = queueKey() + ':' + item.id
    const stored = parseQueueItem(key, null)
    if (stored?.status === '已同步') return stored
    localStorage.setItem(key, JSON.stringify(item))
    return item
  }
  function newId() { return (crypto.randomUUID ? crypto.randomUUID() : 'c-' + Date.now() + '-' + Math.random().toString(36).slice(2)) }

  async function refreshSession() {
    state.user = await api('/session')
    $('o-save').disabled = false
    $('o-sync').disabled = false
    $('who').textContent = state.user.name + ' · ' + state.user.email + ' · ' + state.user.roles.join(',')
    await loadTab(activeTab).catch(error => toast(error.message))
  }

  function loadTab(tab) {
    if (!state.user) return
    if (!tabLoads.has(tab)) {
      const load = { models: () => Promise.all([refreshTables(), refreshModels()]),
        workflow: () => Promise.all([refreshApprovers(), refreshWorkflow()]),
        deps: refreshApps, offline: renderOffline }[tab]
      const pending = Promise.resolve().then(load).catch(error => { tabLoads.delete(tab); throw error })
      tabLoads.set(tab, pending)
    }
    return tabLoads.get(tab)
  }

  async function refreshTables() {
    const data = await api('/models/tables'); state.tables = data.tables
    $('m-table').innerHTML = data.tables.map(t => '<option value="' + t.id + '">' + esc(t.table_name) + '</option>').join('')
  }
  let modelOptions, modelRefresh = 0, lastRenderedRefresh = 0
  async function refreshModels() {
    const refresh = ++modelRefresh
    const [data, releases] = await Promise.all([api('/models'), api('/deps/releases')])
    if (refresh < lastRenderedRefresh) return
    const models = data?.models, apps = releases?.apps
    if (!Array.isArray(models) || !Array.isArray(apps)) throw new Error('模型或已发布应用列表读取失败，请重试')
    const list = $('m-models')
    const options = models.length ? apps.map(a => '<option value="' + esc(a.app_id) + '">' + esc(a.app_name) + '</option>').join('') : undefined
    if (!models.length) {
      list.innerHTML = '<div class="empty">还没有发布任何模型。</div>'
    } else if (modelOptions === options && state.models.length === models.length && JSON.stringify(state.models) === JSON.stringify(models)) {
      // Reset editing controls as a full render would, keeping their native choices.
      for (const select of list.querySelectorAll('select')) if (select.options.length && select.selectedIndex !== 0) select.selectedIndex = 0
      for (const input of list.querySelectorAll('input')) if (input.value !== input.defaultValue) input.value = input.defaultValue
      if (list.contains(document.activeElement)) document.activeElement.blur()
    } else {
      renderModelCards(list, models, options)
    }
    state.models = models
    modelOptions = options
    lastRenderedRefresh = refresh
  }
  function renderModelCards(list, models, options) {
    list.innerHTML = models.map(m => {
      const fields = (m.fields || []).map(f => '<span class="tag">' + esc(f.name) + ' · ' + esc(f.type) + '</span>').join('')
      const filters = (m.filters || []).map(f => '<span class="tag">' + esc(f.label || f.column) + '</span>').join('')
      const metric = m.metric ? '<span class="tag published">指标 ' + esc(m.metric.name) + ' = ' + esc(m.metric.aggregate) + '(' + esc(m.metric.column) + ')' + (m.metric.unit ? ' ' + esc(m.metric.unit) : '') + '</span>' : ''
      return card(esc(m.name) + ' <span class="tag ' + m.status + '">' + m.status + ' v' + m.version + '</span>',
        '<p>来源表 <code>' + esc(m.sourceTableName) + '</code> · 模型 ID <code>' + esc(m.id) + '</code></p><div>' + fields + filters + metric + '</div>' +
        '<div class="row" style="margin-top:10px">' +
        '<label>指标名称 <input data-role="metric" value="' + esc(m.metric?.name || '') + '"></label>' +
        '<button data-act="draft" data-id="' + m.id + '">保存为新草稿</button>' +
        '<button data-act="publish" data-id="' + m.id + '">发布当前版本</button>' +
        '<select data-role="app" data-id="' + m.id + '">' + options + '</select>' +
        '<button data-act="bind" data-id="' + m.id + '">应用到绑定</button>' +
        '<button class="secondary" data-act="upgrade" data-id="' + m.id + '">升级绑定应用</button>' +
        '</div><div data-role="result" data-id="' + m.id + '"></div>')
    }).join('')
    list.querySelectorAll('button[data-act]').forEach(button => button.onclick = async () => {
      const id = button.dataset.id, act = button.dataset.act
      try {
        if (act === 'draft') {
          const model = state.models.find(item => item.id === id)
          const name = button.closest('.row').querySelector('[data-role=metric]').value.trim()
          await api('/models/' + id + '/draft', { metric: { ...model.metric, name } })
        }
        if (act === 'publish') await api('/models/' + id + '/publish', {})
        if (act === 'upgrade') await api('/models/' + id + '/upgrade', {})
        if (act === 'bind') {
          const select = list.querySelector('select[data-role="app"][data-id="' + id + '"]')
          if (!select || !select.value) { toast('先选择应用'); return }
          await api('/models/' + id + '/bind', { appId: select.value })
        }
        toast('已更新'); await refreshModels()
      } catch (e) { toast(e.message) }
    })
  }
  async function refreshApps() {
    const data = await api('/deps/overview'); state.apps = data.apps
    $('d-app').innerHTML = data.apps.map(a => '<option value="' + a.app_id + '">' + esc(a.app_name) + ' / ' + esc(a.version_name) + '</option>').join('')
    $('d-apps').innerHTML = data.apps.length ? data.apps.map(a => {
      const deps = a.dependencies
      const items = deps.dataSources.map(d => '<span class="tag">数据源 ' + esc(d.name) + '</span>').join('') +
        deps.internalTables.map(t => '<span class="tag">表 ' + esc(t.name) + '</span>').join('') +
        deps.structuredConfig.map(s => '<span class="tag">配置 ' + esc(s.query) + ' → ' + esc(s.name || s.ref) + '</span>').join('')
      return card(esc(a.app_name) + ' · ' + esc(a.version_name), '<div>' + (items || '<span class="muted">无依赖</span>') + '</div>')
    }).join('') : '<div class="empty">还没有已发布应用。</div>'
    $('d-assets').innerHTML = data.assets.length ? data.assets.map(a =>
      '<div class="card"><b>' + esc(a.name) + '</b> <span class="tag">' + esc(a.kind) + '</span><ul>' +
      a.usedBy.map(u => '<li>' + esc(u.appName) + ' · ' + esc(u.versionName) + '</li>').join('') + '</ul></div>').join('') : '<div class="empty">无资产反查结果。</div>'
    $('d-invalid').innerHTML = data.references.length ? data.references.map(r =>
      '<div class="card"><span class="tag ' + (r.kind === 'expression' ? '待核对' : 'returned') + '">' + (r.kind === 'expression' ? '待核对' : '失效引用') + '</span> ' +
      esc(r.appId) + ' / ' + esc(r.versionId) + ' / 查询 ' + esc(r.query) + ' → <code>' + esc(r.ref) + '</code> ' + esc(r.note || '') + '</div>').join('') : '<div class="empty">未发现失效引用。</div>'
    await refreshDrafts()
  }
  async function refreshApprovers() {
    const data = await api('/approvers'); state.approvers = data.approvers
    $('w-approver').innerHTML = data.approvers.map(a => '<option value="' + a.id + '">' + esc(a.email) + '</option>').join('')
  }
  async function refreshWorkflow() {
    const [todos, requests] = await Promise.all([api('/workflow/todos'), api('/workflow/requests')])
    $('w-todos').innerHTML = todos.todos.length ? todos.todos.map(t => card(esc(t.requestNo) + ' · ' + esc(t.amount) + ' ' + esc(t.currency),
      '<p>申请人 ' + esc(t.applicant) + '</p><input placeholder="审批理由/原因" data-reason="' + t.taskId + '">' +
      '<div class="row" style="margin-top:8px"><button data-decide="approve" data-id="' + t.taskId + '">批准</button>' +
      '<button class="secondary" data-decide="return" data-id="' + t.taskId + '">退回</button></div>')).join('') : '<div class="empty">没有待办。</div>'
    $('w-todos').querySelectorAll('button[data-decide]').forEach(b => b.onclick = async () => {
      const input = $('w-todos').querySelector('input[data-reason="' + b.dataset.id + '"]')
      try { await api('/workflow/todos/' + b.dataset.id + '/' + b.dataset.decide, { reason: input?.value || '' }); toast('审批已记录'); await refreshWorkflow() }
      catch (e) { toast(e.message) }
    })
    $('w-requests').innerHTML = requests.requests.length ? requests.requests.map(r => card(esc(r.requestNo) + ' <span class="tag ' + r.status + '">' + r.status + '</span>',
      '<p>' + esc(r.applicant) + ' · ' + esc(r.amount) + ' ' + esc(r.currency) + ' · ' + esc(r.createdAt) + '</p>' +
      '<table><tr><th>时间</th><th>处理人</th><th>动作</th><th>原因</th></tr>' +
      r.history.map(h => '<tr><td>' + esc(h.created_at) + '</td><td>' + esc(h.actor) + '</td><td>' + esc(h.action) + '</td><td>' + esc(h.reason) + '</td></tr>').join('') + '</table>')).join('') : '<div class="empty">没有申请。</div>'
  }
  function offlineDetails(item) {
    return '<span class="tag ' + esc(item.status) + '">' + esc(item.status) + '</span> ' + esc(item.requestNo) + ' · ' + esc(item.amount) +
      ' <code>' + esc(item.id) + '</code>' + (item.error ? '<p class="tag returned">' + esc(item.error) + '</p>' : '')
  }
  function renderOffline() {
    const items = loadQueue()
    $('o-queue').innerHTML = items.length ? items.map(item =>
      '<div class="card" id="o-row-' + esc(item.id) + '">' + offlineDetails(item) + '</div>').join('') : '<div class="empty">本地队列为空。</div>'
  }
  function updateOfflineRow(item, statusOnly = false) {
    const row = $('o-row-' + item.id)
    if (!row) return renderOffline()
    if (!statusOnly) { row.innerHTML = offlineDetails(item); return }
    const tag = row.firstElementChild
    tag.textContent = item.status
    tag.className = 'tag ' + item.status
    const reason = row.lastElementChild.tagName === 'P' ? row.lastElementChild : null
    if (!item.error) { reason?.remove(); return }
    const message = reason || document.createElement('p')
    message.className = 'tag returned'
    message.textContent = item.error
    if (!reason) row.append(message)
  }
  let isSyncing = false, queueRevision = 0
  async function syncQueue() {
    if (!state.user || isSyncing) return
    isSyncing = true
    $('o-sync').disabled = true
    try {
      const scope = queueKey(), attempted = new Set()
      let rescan
      do {
        rescan = false
        const revision = queueRevision
        const legacyRaw = localStorage.getItem(scope), legacy = legacyQueue(legacyRaw)
        for (const entry of loadQueue(legacy, attempted)) {
          if (entry.status === '已同步' || attempted.has(entry.id)) continue
          // A different window can remove or confirm this row while we await the previous one.
          const stored = parseQueueItem(scope + ':' + entry.id, null)
          if (!stored && legacy.has(entry.id) && localStorage.getItem(scope) !== legacyRaw) {
            // Old windows edit one array. Its new contents can precede the storage event.
            renderOffline()
            rescan = true
            break
          }
          const item = stored || legacy.get(entry.id)
          if (!item || item.status === '已同步') continue
          attempted.add(item.id)
          rescan = true
          try {
            await api('/offline/submit', {
              clientSubmissionId: item.id, appId, expectedUserId: state.user.userId,
              requestNo: item.requestNo, amount: item.amount, currency: item.currency || 'CNY', note: item.note || '',
            })
            item.status = '已同步'
            item.error = ''
          } catch (error) {
            const retryable = !error.status || error.status === 408 || error.status === 429 || error.status >= 500
            item.status = retryable ? '待同步' : '需处理'
            item.error = error.message
          }
          const saved = saveItem(item)
          updateOfflineRow(saved, saved === item)
          if (revision !== queueRevision) break
        }
        // Reconcile once more after a drain to include arrivals whose storage event is still queued.
      } while (rescan)
    } finally {
      isSyncing = false
      $('o-sync').disabled = false
    }
  }

  document.querySelectorAll('#tabs button').forEach(button => button.onclick = () => {
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b === button))
    activeTab = button.dataset.tab
    document.querySelectorAll('.tab').forEach(section => section.hidden = section.id !== 'tab-' + activeTab)
    if (state.user) loadTab(activeTab).catch(error => toast(error.message))
  })
  $('m-create').onclick = async () => {
    try { await api('/models', { name: $('m-name').value, tableId: $('m-table').value }); toast('草稿已创建'); await refreshModels() }
    catch (e) { toast(e.message) }
  }
  $('w-submit').onclick = async () => {
    try { await api('/workflow/submit', { requestNo: $('w-no').value, amount: $('w-amount').value, currency: $('w-currency').value, approverId: $('w-approver').value, note: $('w-note').value }); toast('申请已提交'); await refreshWorkflow() }
    catch (e) { toast(e.message) }
  }
  $('o-save').onclick = () => {
    if (!state.user) return
    const item = { id: newId(), requestNo: $('o-no').value || 'OFF-' + Date.now(), amount: $('o-amount').value, note: $('o-note').value, status: '待同步', error: '' }
    if (!item.amount) { toast('请输入金额'); return }
    try { saveItem(item); queueRevision++; renderOffline() } catch (error) { toast('无法保存本地记录：' + error.message); return }
    toast('已保存到本地队列：待同步'); syncQueue().catch(error => toast(error.message))
  }
  $('o-sync').onclick = () => syncQueue().catch(error => toast(error.message))
  async function captureSnapshot(kind) {
    const option = $('d-app').selectedOptions[0]
    if (!option) { toast('先选择应用'); return }
    try {
      const app = state.apps.find(a => a.app_id === option.value)
      const versionId = kind === 'draft' ? $('d-draft').value : app.version_id
      if (!versionId) { toast('请选择已保存的草稿版本'); return }
      await api('/deps/snapshots', { appId: option.value, versionId, kind })
      toast((kind === 'published' ? '已发布' : '草稿') + '快照已保存')
    } catch (e) { toast(e.message) }
  }
  $('d-capture-published').onclick = () => captureSnapshot('published')
  $('d-capture').onclick = () => captureSnapshot('draft')
  async function refreshDrafts() {
    const appId = $('d-app').value
    const select = $('d-draft')
    select.replaceChildren()
    if (!appId || !state.user?.canPublish) return
    const { drafts } = await api('/deps/drafts', { appId })
    if ($('d-app').value !== appId) return
    select.replaceChildren(...drafts.map(draft => new Option(draft.version_name, draft.version_id)))
  }
  $('d-app').onchange = () => refreshDrafts().catch(error => toast(error.message))
  $('d-impact').onclick = async () => {
    try {
      const result = await api('/deps/impact', { appId: $('d-app').value, versionId: $('d-draft').value })
      const impact = result.impact
      $('d-impact-result').innerHTML = card('发布前影响预览',
        '<p class="hint">基线：' + esc(result.baselineSource) + ' → 对比：' + esc(result.targetSource) +
        (result.current ? ' · 当前已发布版本 ' + esc(result.current.versionName) : '') + '</p>' +
        '<h2>新增依赖（' + impact.added.length + '）</h2>' + refRows(impact.added) +
        '<h2>移除依赖（' + impact.removed.length + '）</h2>' + refRows(impact.removed) +
        '<h2>失效引用（' + impact.invalid.length + '）</h2>' + refRows(impact.invalid) +
        '<h2>待核对（' + impact.needsReview.length + '）</h2>' + refRows(impact.needsReview))
      toast('影响预览已生成')
    } catch (e) { toast(e.message) }
  }
  window.addEventListener('online', () => syncQueue().catch(error => toast(error.message)))
  window.addEventListener('storage', event => {
    if (!state.user || (event.storageArea && event.storageArea !== localStorage)) return
    const scope = queueKey()
    if (event.key !== null && event.key !== scope && !event.key.startsWith(scope + ':')) return
    const item = event.key?.startsWith(scope + ':') && parseQueueItem(event.key, null)
    if (item?.id && $('o-row-' + item.id)) updateOfflineRow(item)
    else { queueRevision++; renderOffline() }
  })
  refreshSession().catch(e => { $('who').textContent = '连接失败：' + e.message; toast(e.message) })
})()`
}
