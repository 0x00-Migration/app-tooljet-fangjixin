import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { startupPage } from '../src/startup-page.mjs'
import { enterprisePage } from '../src/enterprise/ui.mjs'

test('a failed ToolJet script leaves a visible startup error without remounting the page', async () => {
  const status = { textContent: 'Starting' }
  const startup = { querySelector: () => status }
  const app = { id: 'app' }
  let body = [startup]
  let pageLoads = 0
  let startupVisibleWhileLoading = false
  const scripts = []
  const pending = []
  const document = {
    documentElement: {},
    head: {
      appendChild(script) {
        startupVisibleWhileLoading = body.includes(startup)
        scripts.push(script.src)
        queueMicrotask(() => script.onerror())
      },
    },
    body: {
      replaceChildren: (...elements) => { body = elements },
    },
    querySelector(selector) {
      if (selector === '[role=status]' && body.includes(startup)) return status
      if (selector === 'main' && body.includes(startup)) return startup
      return null
    },
    importNode: element => element,
    createElement: () => ({}),
  }
  const script = startupPage('Starting').match(/<script>([\s\S]+)<\/script>/)[1]
  await runInNewContext(script, {
    document,
    location: { pathname: '/', search: '', hash: '', origin: 'https://tooljet.test' },
    URL,
    setTimeout: callback => pending.push(callback),
    fetch: async path => {
      if (path === '/api/health') return { ok: true }
      pageLoads++
      return { ok: true, text: async () => '<html></html>' }
    },
    DOMParser: class {
      parseFromString() {
        return {
          getElementById: () => app,
          head: { querySelectorAll: () => [] },
          documentElement: { lang: 'en' },
          querySelectorAll: () => [{ getAttribute: () => '/main.js' }],
        }
      }
    },
  })

  assert.equal(startupVisibleWhileLoading, true)
  assert.deepEqual(body, [startup])
  assert.match(status.textContent, /ToolJet could not load.*main\.js/)
  assert.equal(pageLoads, 1)
  assert.equal(scripts.length, 1)
  assert.equal(pending.length, 0)
})

test('reopening a deep enterprise link waits for its service and mounts the real enterprise document', async () => {
  const status = { textContent: 'Starting' }
  const startup = { querySelector: () => status, remove: () => { body = body.filter(node => node !== startup) } }
  let body = [startup]
  const routes = []
  const scripts = []
  const pending = []
  const script = startupPage('Starting').match(/<script>([\s\S]+)<\/script>/)[1]
  await runInNewContext(script, {
    document: {
      querySelector: () => startup,
      documentElement: {},
      head: { appendChild: script => { scripts.push(script.src); queueMicrotask(script.onload) } },
      body: { replaceChildren: (...nodes) => { body = nodes } },
      importNode: node => node,
      createElement: () => ({}),
    },
    location: { pathname: '/dopame-ent/', search: '?workspace=sample', hash: '', origin: 'http://acde.local' },
    URL,
    setTimeout: callback => pending.push(callback),
    fetch: async path => {
      routes.push(path)
      if (path === '/dopame-ent/health') {
        return routes.length === 1 ? { ok: false, json: async () => ({ state: 'Starting enterprise' }) } : { ok: true }
      }
      assert.equal(path, '/dopame-ent/?workspace=sample')
      return { ok: true, text: async () => enterprisePage() }
    },
    DOMParser: class {
      parseFromString(html) {
        return {
          getElementById: id => html.includes('id="' + id + '"') ? { id } : null,
          head: { querySelectorAll: () => [] },
          documentElement: { lang: 'zh-CN' },
          querySelectorAll: () => [{ getAttribute: () => '/dopame-ent/app.js' }],
        }
      }
    },
  })
  assert.deepEqual(routes, ['/dopame-ent/health'])
  assert.equal(status.textContent, 'Starting enterprise')
  await pending.shift()()
  assert.deepEqual(body, [{ id: 'app' }])
  assert.deepEqual(scripts, ['http://acde.local/dopame-ent/app.js'])
})
