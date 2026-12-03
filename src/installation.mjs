import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createReadStream, existsSync } from 'node:fs'
import { link, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { x as untar } from 'tar'

const execute = promisify(execFile)
const keys = ['SECRET_KEY_BASE', 'LOCKBOX_MASTER_KEY', 'PGRST_JWT_SECRET', 'PG_PASS', 'REDIS_PASSWORD', 'TJ_METADATA_PASSWORD', 'TJ_DATA_PASSWORD']
export async function installationSecrets(data) {
  const path = join(data, 'secrets.json')
  if (!existsSync(path)) {
    const temp = join(data, '.secrets-' + randomUUID())
    try {
      const values = Object.fromEntries(keys.map(key => [key, randomBytes(32).toString('hex')]))
      await writeFile(temp, JSON.stringify(values), { mode: 0o600, flag: 'wx' })
      try { await link(temp, path) } catch (error) { if (error.code !== 'EEXIST') throw error }
    } finally { await rm(temp, { force: true }) }
  }
  const secrets = JSON.parse(await readFile(path, 'utf8'))
  if (keys.some(key => !/^[0-9a-f]{64}$/.test(secrets[key]))) throw new Error('Invalid ToolJet installation keys')
  return secrets
}

export async function unpack(runtime, data, name = 'tooljet') {
  const digest = (await readFile(join(runtime, name + '.sha256'), 'utf8')).trim()
  if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error('Invalid ToolJet package digest')
  const cache = join(data, 'releases')
  const target = join(cache, digest)
  if (existsSync(join(target, '.installed'))) return target
  await mkdir(cache, { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(join(cache, '.install-'))
  try {
    const archive = join(runtime, name + '.tar.gz')
    const hash = createHash('sha256')
    for await (const part of createReadStream(archive)) hash.update(part)
    if (hash.digest('hex') !== digest) throw new Error('ToolJet archive checksum mismatch')
    try { await execute('tar', ['-xzf', archive, '--no-same-owner', '-C', stage]) }
    catch (error) {
      if (error.code !== 'ENOENT') throw error
      await untar({ file: archive, cwd: stage, preserveOwner: false, strict: true })
    }
    await writeFile(join(stage, '.installed'), digest)
    try { await rename(stage, target) }
    catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code) || !existsSync(join(target, '.installed'))) throw error
    }
    return target
  } finally { await rm(stage, { recursive: true, force: true }) }
}
