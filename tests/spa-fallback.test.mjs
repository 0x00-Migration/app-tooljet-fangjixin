import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const patch = execFileSync('python3', ['-c', `
from patches.ce_runtime import PATCHES
for old, new in PATCHES['server/dist/src/main.js']:
    if 'Starting server' in old:
        print(new[:new.index(old)])
`], { cwd: new URL('..', import.meta.url), encoding: 'utf8' })

let middleware
const require = createRequire(import.meta.url)
runInNewContext(patch, {
  app: { use: handler => { middleware = handler } },
  require,
  __dirname: '/home/tester/.local/tooljet/server/dist/src',
})

function responseFor(path, method = 'GET', accept = 'text/html', inspectFile = (file, { root }) => resolve(root ?? '/', file)) {
  let result
  middleware({ method, path, headers: { accept } }, {
    sendFile(file, options) { result = inspectFile(file, options) },
  }, error => { if (error) throw error; result = 'upstream' })
  return result
}

test('ToolJet document routes accept workspace slugs that start with an API or asset prefix', () => {
  assert.equal(responseFor('/api-team/database'), '/home/tester/.local/tooljet/frontend/build/index.html')
  assert.equal(responseFor('/assets-team/apps'), '/home/tester/.local/tooljet/frontend/build/index.html')
  assert.equal(responseFor('/applications/form', 'HEAD'), '/home/tester/.local/tooljet/frontend/build/index.html')
})

test('ToolJet serves the fixed editor document from a hidden installation directory', () => {
  const response = responseFor('/workspace/apps/draft-id', 'GET', 'text/html', (file, options) => ({
    file, root: options.root, dotfiles: options.dotfiles,
  }))
  assert.deepEqual(response, {
    file: 'index.html', root: '/home/tester/.local/tooljet/frontend/build', dotfiles: undefined,
  })
})

test('ToolJet leaves API, backend, and static file requests to their original handlers', () => {
  for (const path of ['/', '/api', '/API/health', '/api/missing', '/assets', '/assets/logo.svg', '/logo.svg', '/health', '/jobs', '/jobs/queue', '/.well-known/openid-configuration']) {
    assert.equal(responseFor(path), 'upstream', path)
  }
  assert.equal(responseFor('/workspace', 'POST'), 'upstream')
  assert.equal(responseFor('/workspace', 'GET', 'application/json'), 'upstream')
})

test('the upstream static module renders the app shell only at the root', () => {
  const options = execFileSync('python3', ['-c', `
from patches.ce_runtime import PATCHES
options = "rootPath: (0, path_1.join)(__dirname, '../../../../../', 'frontend/build'),"
for old, new in PATCHES['server/dist/src/modules/app/loader.js']:
    options = options.replace(old, new)
print(options)
`], { cwd: new URL('..', import.meta.url), encoding: 'utf8' })
  assert.match(options, /renderPath: '\/'/)
})
