import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installationSecrets } from '../src/installation.mjs'

test('concurrent windows share private, per-installation keys across restarts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tooljet-install-'))
  try {
    const keys = await Promise.all(Array.from({ length: 8 }, () => installationSecrets(dir)))
    for (const candidate of keys) assert.deepEqual(candidate, keys[0])
    assert.deepEqual(keys[0], await installationSecrets(dir))
    assert.equal((await stat(join(dir, 'secrets.json'))).mode & 0o777, 0o600)
    assert.match(keys[0].LOCKBOX_MASTER_KEY, /^[a-f0-9]{64}$/)
    assert.equal(new Set(Object.values(keys[0])).size, Object.keys(keys[0]).length)
    await writeFile(join(dir, 'secrets.json'), '{}')
    await assert.rejects(installationSecrets(dir))
    assert.equal(await readFile(join(dir, 'secrets.json'), 'utf8'), '{}')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
