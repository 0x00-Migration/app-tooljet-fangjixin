import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { startupPage } from '../src/startup-page.mjs'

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
