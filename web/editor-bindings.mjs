import { createToolJetOperations } from './tooljet-actions.mjs'

// The dialog edits the current ToolJet draft through the same authenticated
// operations as the public actions. The published app runs its own queries.
export function mountEditorBindings(button, open) {
  const operations = createToolJetOperations(open)
  const dialog = document.createElement('dialog')
  dialog.setAttribute('aria-labelledby', 'tooljet-binding-title')
  dialog.style.cssText = 'width:min(27rem,90vw);border:1px solid #bac4d0;border-radius:8px;padding:20px;color:#263247;font:14px system-ui'
  dialog.innerHTML = '<h2 id="tooljet-binding-title">连接表单与数据表</h2>' +
    '<fieldset style="display:grid;gap:.7em;border:none;padding:0"><div><label for="tj-binding-page">页面</label> <select id="tj-binding-page" name="page"></select></div>' +
    '<div><label for="tj-binding-form">表单组件</label> <select id="tj-binding-form" name="form"></select></div>' +
    '<div><label for="tj-binding-grid">表格组件</label> <select id="tj-binding-grid" name="grid"></select></div>' +
    '<div><label for="tj-binding-table">内置数据表</label> <select id="tj-binding-table" name="table"></select></div>' +
    '<details><summary>新建内置数据表</summary><label>新表名称 <input name="newTable" maxlength="32"></label> <button type="button" data-create>创建数据表</button></details>' +
    '<p>表单需含 message 字段。连接会将所选表格的数据源和列设为这张表的 ID、Message，并在提交后刷新。</p>' +
    '<button type="button" data-save>保存表单绑定</button></fieldset>' +
    '<p role="status" aria-live="polite"></p><button type="button" data-close>关闭</button>'
  document.body.append(dialog)
  const field = name => dialog.querySelector('[name="' + name + '"]')
  const controls = dialog.querySelector('fieldset')
  const status = dialog.querySelector('[role=status]')
  const save = dialog.querySelector('[data-save]')
  let draft, controller
  function choice(label, value) {
    const option = document.createElement('option')
    option.textContent = label
    option.value = value
    return option
  }
  function options(name, items, key) {
    const select = field(name)
    select.replaceChildren(...items.map(item => choice(item.name, item[key])))
  }
  function updateSaveButton() {
    save.disabled = !field('form').value || !field('grid').value || !field('table').value || draft?.versionId === draft?.releasedVersionId
  }
  function updateWidgets() {
    const page = draft?.pages.find(p => p.id === field('page').value)
    for (const [name, type] of [['form', 'Form'], ['grid', 'DataTable']]) {
      options(name, (page?.widgets || []).filter(widget => widget.type === type), 'name')
    }
    updateSaveButton()
  }
  field('page').onchange = updateWidgets
  field('table').onchange = updateSaveButton
  const invoke = async (name, args, signal) => {
    const result = await operations.get(name)(args, { signal })
    if (result.error) throw new Error(result.error.message)
    return result.output
  }
  async function task(fn) {
    const signal = controller.signal
    controls.disabled = true
    try {
      const message = await fn(signal)
      if (!signal.aborted) status.textContent = message
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message
    } finally {
      if (!signal.aborted) controls.disabled = false
    }
  }
  button.onclick = () => {
    const appId = location.pathname.match(/\/apps\/([0-9a-f-]{36})(?:\/|$)/i)?.[1]
    if (!appId) return
    controller = new AbortController()
    draft = null
    for (const name of ['page', 'form', 'grid', 'table']) options(name, [], 'name')
    field('newTable').value = ''
    save.disabled = true
    dialog.querySelector('details').open = false
    dialog.showModal()
    status.textContent = '正在读取草稿和数据库…'
    void task(async signal => {
      const [current, catalog] = await Promise.all([
        invoke('inspect-app-draft', { appId }, signal), invoke('list-database-tables', {}, signal),
      ])
      if (signal.aborted) return ''
      draft = current
      options('page', draft.pages, 'id')
      options('table', catalog.tables, 'tableId')
      updateWidgets()
      if (draft.versionId === draft.releasedVersionId) return '当前版本已发布，请先在编辑器创建可编辑的版本。'
      if (!field('form').value || !field('grid').value) return '请先在同一页画布放置 Rocket Form 和 Data Table。'
      return ''
    })
  }
  dialog.querySelector('[data-create]').onclick = () => task(async signal => {
    const table = await invoke('create-message-table', { name: field('newTable').value.trim() }, signal)
    if (signal.aborted) return ''
    field('table').append(choice(table.name, table.tableId))
    field('table').value = table.tableId
    field('newTable').value = ''
    updateSaveButton()
    return '已创建 ' + table.name + '，包含自增 ID 和必填的 message 列。'
  })
  save.onclick = () => task(async signal => {
    const result = await invoke('connect-form-table', {
      appId: draft.appId, versionId: draft.versionId, pageId: field('page').value,
      formName: field('form').value, gridName: field('grid').value, tableId: field('table').value,
    }, signal)
    return '已保存并核对查询 ' + result.saveQuery + '、' + result.listQuery + ' 和三个事件。重新打开编辑器可查看绑定。'
  })
  dialog.querySelector('[data-close]').onclick = () => dialog.close()
  dialog.addEventListener('close', () => controller?.abort())
  return () => { if (dialog.open) dialog.close() }
}
