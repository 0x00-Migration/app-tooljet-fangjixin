import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { after, before, test } from 'node:test'
import { chromium } from 'playwright-core'
import { enterprisePage, enterpriseScript, enterpriseStyle } from '../src/enterprise/ui.mjs'

const executablePath = [process.env.CHROME_BIN, '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', chromium.executablePath()].find(p => p && existsSync(p))
const options = { skip: executablePath ? false : 'Chromium is unavailable' }
let browser, server, origin
before(async () => {
  if (!executablePath) return
  browser = await chromium.launch({ executablePath })
  const assets = {
    '/dopame-ent/': ['text/html', enterprisePage()], '/dopame-ent/app.js': ['text/javascript', enterpriseScript()],
    '/dopame-ent/app.css': ['text/css', enterpriseStyle()],
  }
  server = createServer((req, res) => {
    const [type, body] = assets[req.url] || ['text/javascript', '']
    res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' }).end(body)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  origin = 'http://127.0.0.1:' + server.address().port
})
after(async () => {
  await browser?.close()
  if (server) await new Promise(resolve => server.close(resolve))
})

async function consolePage(t, reply) {
  const context = await browser.newContext()
  t.after(() => context.close())
  await context.route('**/dopame-ent/api/**', async route => {
    const path = new URL(route.request().url()).pathname.slice('/dopame-ent/api'.length)
    const result = path === '/session' ? { json: { userId: 'user', workspace: 'work', roles: ['admin'] } }
      : await reply(path, route.request()) ?? { json: { tables: [], models: [], apps: [] } }
    await route.fulfill(result)
  })
  const page = await context.newPage()
  await page.goto(origin + '/dopame-ent/')
  await page.waitForFunction(() => document.getElementById('m-models').children.length > 0)
  return page
}

test('syncing a mixed-format queue updates rows without rescanning the origin per receipt', options, async t => {
  const sent = []
  const page = await consolePage(t, (path, req) => {
    if (path !== '/offline/submit') return
    const item = req.postDataJSON()
    sent.push(item.requestNo)
    return item.requestNo === 'PO-4' ? { status: 429, json: { error: 'Retry later' } } : { json: { status: 'synced' } }
  })
  await page.evaluate(() => {
    const key = 'dopame-offline:user:work:enterprise-console'
    const items = Array.from({ length: 24 }, (_, i) => ({ id: 'local-id-' + i, requestNo: 'PO-' + i, amount: i + 1, status: '待同步' }))
    localStorage.setItem(key, JSON.stringify(items.slice(0, 3)))
    for (const item of items.slice(3)) localStorage.setItem(key + ':' + item.id, JSON.stringify(item))
    localStorage.setItem('another:user', '{}')
  })
  await page.locator('[data-tab=offline]').click()
  const result = await page.evaluate(async () => {
    const queue = document.querySelector('#o-queue'), row = queue.firstElementChild
    const number = row.querySelector('code')
    const nativeKey = Storage.prototype.key
    const nativeRead = Storage.prototype.getItem
    let scans = 0, reads = 0
    Storage.prototype.getItem = function (key) { if (key.endsWith(':local-id-12')) reads++; return nativeRead.call(this, key) }
    Storage.prototype.key = function (i) { scans++; return nativeKey.call(this, i) }
    await document.querySelector('#o-sync').onclick()
    return { scans, reads, retained: row.isConnected && number.isConnected, count: queue.children.length,
      synced: queue.querySelectorAll('span.已同步').length, pending: queue.querySelectorAll('span.待同步').length,
      reason: queue.querySelector('p')?.textContent, legacy: JSON.parse(localStorage.getItem('dopame-offline:user:work:enterprise-console:local-id-0')).status }
  })
  assert.equal(new Set(sent).size, 24)
  assert.equal(sent.length, 24)
  assert.equal(result.synced, 23)
  assert.equal(result.pending, 1)
  assert.equal(result.reason, 'Retry later')
  assert.equal(result.legacy, '已同步')
  assert.equal(result.count, 24)
  assert.ok(result.scans <= 3 * 26, 'storage keys visited: ' + result.scans)
  assert.ok(result.reads <= 3, 'already attempted payload was loaded again: ' + result.reads)
  assert.ok(result.retained, 'existing card was replaced')
})

test('binding reuses unchanged native choices and reloads changed server data', options, async t => {
  let name = 'Procurement'
  const choices = [{ app_id: 'app-1', app_name: 'One' }, { app_id: 'app-2', app_name: 'Two' }]
  const selected = [], reads = []
  const page = await consolePage(t, (path, req) => {
    if (path === '/models' || path === '/deps/releases') reads.push(path)
    if (path === '/models') return { json: { models: [{ id: 'model', name, status: 'published', version: 1, fields: [],
      metric: { name: 'Cost', aggregate: 'sum', column: 'amount' } }] } }
    if (path === '/deps/releases') return { json: { apps: choices } }
    if (path.endsWith('/bind')) { selected.push(req.postDataJSON().appId); return { json: { boundVersion: 1 } } }
  })
  const observed = await page.evaluate(async () => {
    const select = document.querySelector('[data-role=app]'), metric = document.querySelector('[data-role=metric]')
    select.selectedIndex = 1; metric.value = 'unsaved'
    await document.querySelector('[data-act=bind]').onclick()
    return { retained: select === document.querySelector('[data-role=app]'), chosen: document.querySelector('[data-role=app]').selectedIndex,
      metric: document.querySelector('[data-role=metric]').value }
  })
  assert.deepEqual(observed, { retained: true, chosen: 0, metric: 'Cost' })
  name = 'Updated by another window'
  choices.push({ app_id: 'app-3', app_name: 'Three' })
  await page.evaluate(() => document.querySelector('[data-act=bind]').onclick())
  assert.match(await page.locator('#m-models h3').textContent(), /Updated by another window/)
  assert.equal(await page.locator('[data-role=app] option').count(), 3)
  assert.deepEqual(selected, ['app-2', 'app-1'])
  assert.equal(reads.filter(x => x === '/models').length, 3)
  assert.equal(reads.filter(x => x === '/deps/releases').length, 3)
})

test('a running sync picks up arrivals and keeps another window’s durable confirmation', options, async t => {
  let release, started
  const waiting = new Promise(resolve => { started = resolve })
  const hold = new Promise(resolve => { release = resolve })
  t.after(() => release())
  const sent = []
  const key = 'dopame-offline:user:work:enterprise-console'
  const page = await consolePage(t, async (path, req) => {
    if (path !== '/offline/submit') return
    const item = req.postDataJSON()
    sent.push(item)
    if (item.requestNo === 'FIRST') {
      started(); await hold
      return { status: 503, json: { error: 'Reply lost' } }
    }
    return { json: { status: 'synced' } }
  })
  const other = await page.context().newPage()
  await other.goto(origin + '/dopame-ent/')
  await page.evaluate(key => {
    localStorage.setItem(key + ':first-id', JSON.stringify({ id: 'first-id', requestNo: 'FIRST', amount: 1, status: '待同步' }))
  }, key)
  await page.locator('[data-tab=offline]').click()
  const draining = page.evaluate(() => document.getElementById('o-sync').onclick())
  await waiting
  try {
    await other.evaluate(key => {
      const first = JSON.parse(localStorage.getItem(key + ':first-id'))
      localStorage.setItem(key + ':first-id', JSON.stringify({ ...first, status: '已同步' }))
      localStorage.setItem(key + ':second-id', JSON.stringify({ id: 'second-id', requestNo: 'SECOND', amount: 2, status: '待同步' }))
    }, key)
    await page.locator('#o-no').fill('THIRD')
    await page.locator('#o-amount').fill('3')
    await page.locator('#o-save').click()
  } finally { release() }
  await draining
  assert.deepEqual(sent.map(r => r.requestNo).sort(), ['FIRST', 'SECOND', 'THIRD'])
  assert.ok(sent.every(r => r.expectedUserId === 'user' && r.appId === 'enterprise-console'))
  assert.equal(await page.locator('#o-queue span.已同步').count(), 3)
  assert.equal(await page.locator('#o-queue p').count(), 0)
  await page.reload()
  await page.locator('[data-tab=offline]').click()
  await page.waitForFunction(() => document.querySelectorAll('#o-queue span.已同步').length === 3)
})

for (const failure of ['unavailable', 'truncated JSON']) test('an overlapping ' + failure + ' response preserves a successful model update', options, async t => {
  let modelReads = 0, waitForOlder, finishOlder
  const olderRead = new Promise(resolve => { waitForOlder = resolve })
  const gate = new Promise(resolve => { finishOlder = resolve })
  t.after(() => finishOlder())
  const page = await consolePage(t, async path => {
    if (path === '/models') {
      modelReads++
      if (modelReads === 2) { waitForOlder(); await gate }
      else if (modelReads === 3) return failure === 'unavailable' ? { status: 503, json: { error: 'Try again' } }
        : { status: 200, contentType: 'application/json', body: '{' }
      return { json: { models: [{ id: 'model', name: modelReads === 1 ? 'Initial' : modelReads >= 4 ? 'Next update' : 'Published update', version: 1 }] } }
    }
    if (path === '/deps/releases') return { json: { apps: [] } }
  })
  const older = page.evaluate(() => document.querySelector('[data-act=publish]').onclick())
  await olderRead
  try { await page.evaluate(() => document.querySelector('[data-act=publish]').onclick()) }
  finally { finishOlder() }
  await older
  assert.match(await page.locator('#m-models h3').textContent(), /Published update/)
  await page.evaluate(() => document.querySelector('[data-act=publish]').onclick())
  assert.match(await page.locator('#m-models h3').textContent(), /Next update/)
})

test('legacy edits visible before their storage event determine the next purchase', options, async t => {
  const sent = []
  const page = await consolePage(t, (path, req) => {
    if (path !== '/offline/submit') return
    const { requestNo, amount } = req.postDataJSON()
    sent.push([requestNo, amount])
    return { json: { status: 'synced' } }
  })
  const key = 'dopame-offline:user:work:enterprise-console'
  await page.evaluate(key => {
    const row = (id, amount) => ({ id, requestNo: id, amount, status: '待同步' })
    const rows = [row('removed-id', 1), row('edited-id', 2), row('first-id', 3)]
    localStorage.setItem(key, JSON.stringify(rows))
    const frame = document.createElement('iframe')
    document.body.append(frame)
    const send = window.fetch.bind(window)
    window.fetch = async (url, options) => {
      const res = await send(url, options)
      if (String(url).endsWith('/offline/submit') && JSON.parse(options.body).requestNo === 'first-id') {
        frame.contentWindow.localStorage.setItem(key, JSON.stringify([row('edited-id', 20), rows[2]]))
      }
      return res
    }
  }, key)
  await page.locator('[data-tab=offline]').click()
  await page.evaluate(() => document.getElementById('o-sync').onclick())
  assert.deepEqual(sent, [['first-id', 3], ['edited-id', 20]])
})
