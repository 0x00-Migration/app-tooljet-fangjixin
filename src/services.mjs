import { spawn, execFile } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'

const exec = promisify(execFile)

export function processes(onFailure) {
  const children = new Map()
  let stopping = false
  let stoppingPromise
  function run(bin, args, options, persistent = false) {
    if (stopping) throw new Error('ToolJet is stopping')
    const child = spawn(bin, args, { stdio: ['ignore', 'inherit', 'inherit'], ...options })
    const done = new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (code, signal) => {
        if (stopping || (!persistent && code === 0)) resolve()
        else reject(new Error(bin.split('/').pop() + ' stopped (' + (signal || code) + ')'))
      })
    }).finally(() => children.delete(child))
    children.set(child, done)
    if (persistent) done.catch(onFailure)
    return done
  }
  function stop() {
    if (stoppingPromise) return stoppingPromise
    stopping = true
    const waits = [...children.values()]
    for (const child of children.keys()) child.kill('SIGINT')
    stoppingPromise = Promise.allSettled(waits)
    return stoppingPromise
  }
  return { run, stop }
}

async function initdb(bin, dir, env, password) {
  const target = join(dir, 'postgres')
  if (existsSync(join(target, 'PG_VERSION'))) return target
  const stage = await mkdtemp(join(dir, '.initdb-'))
  try {
    const key = join(stage, 'key')
    const cluster = join(stage, 'cluster')
    await writeFile(key, password + '\n', { mode: 0o600 })
    await exec(bin, ['-D', cluster, '--username=tooljet_install', '--auth-local=scram-sha-256',
      '--auth-host=reject', '--pwfile=' + key, '--encoding=UTF8', '--locale=C'], { env })
    await rename(cluster, target)
  } finally { await rm(stage, { recursive: true, force: true }) }
  return target
}

async function withDatabase(config, work) {
  const client = new pg.Client(config)
  try { await client.connect(); return await work(client) }
  finally { await client.end().catch(() => {}) }
}

async function provision(config, secrets, samplePassword) {
  const accounts = [
    { name: 'tj_metadata', database: 'tooljet_ce', password: secrets.TJ_METADATA_PASSWORD, options: '' },
    { name: 'tj_data', database: 'tooljet_db', password: secrets.TJ_DATA_PASSWORD, options: 'CREATEROLE' },
    { name: 'tj_sample', database: 'sample_db', password: samplePassword, options: 'CREATEROLE' },
  ]
  await withDatabase(config, async db => {
    for (const account of accounts) {
      const role = await db.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [account.name])
      if (!role.rowCount) {
        // Names and role options are constants; quote the persisted password as a SQL literal.
        await db.query('CREATE ROLE ' + account.name + ' LOGIN ' + account.options + ' PASSWORD ' + pg.escapeLiteral(account.password))
      }
      const database = await db.query('SELECT 1 FROM pg_database WHERE datname=$1', [account.database])
      if (!database.rowCount) await db.query('CREATE DATABASE ' + account.database + ' OWNER ' + account.name)
    }
  })
  for (const { database } of accounts) {
    await withDatabase({ ...config, database }, async db => {
      await db.query('CREATE EXTENSION IF NOT EXISTS pgcrypto')
      await db.query('CREATE EXTENSION IF NOT EXISTS citext')
      await db.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"')
    })
  }
}

export async function databases({ native, data, sockets, secrets, group }) {
  const pgDir = join(native, 'postgres')
  const env = { ...process.env, LD_LIBRARY_PATH: join(pgDir, 'lib'), TZ: 'UTC', LC_ALL: 'C' }
  const cluster = await initdb(join(pgDir, 'bin/initdb'), data, env, secrets.PG_PASS)
  const redis = join(data, 'redis')
  await mkdir(redis, { recursive: true, mode: 0o700 })
  const redisSocket = join(sockets, 'redis.sock')
  // Keep the Redis password out of the process command line.
  const redisConf = join(data, 'redis-auth.conf')
  await writeFile(redisConf, 'requirepass ' + secrets.REDIS_PASSWORD + '\n', { mode: 0o600 })
  group.run(join(pgDir, 'bin/postgres'), ['-D', cluster, '-c', 'listen_addresses=', '-c',
    'unix_socket_directories=' + sockets, '-c', 'unix_socket_permissions=0700', '-p', '5432'], { env }, true)
  group.run(join(native, 'redis/redis-server'), [redisConf, '--port', '0', '--unixsocket', redisSocket,
    '--unixsocketperm', '700', '--dir', redis, '--appendonly', 'yes', '--save', '', '--maxmemory-policy', 'noeviction'], {}, true)
  const config = { host: sockets, port: 5432, user: 'tooljet_install', database: 'postgres', password: secrets.PG_PASS, connectionTimeoutMillis: 45_000 }
  const deadline = Date.now() + 60000
  for (;;) {
    try {
      await withDatabase(config, db => db.query('SELECT 1'))
      const ping = await exec(join(native, 'redis/redis-cli'), ['-s', redisSocket, 'PING'],
        { env: { ...process.env, REDISCLI_AUTH: secrets.REDIS_PASSWORD }, timeout: 1500 })
      if (ping.stdout.trim() !== 'PONG') throw new Error('Redis is starting')
      break
    } catch (error) {
      if (Date.now() >= deadline) throw error
      await delay(150)
    }
  }
  const samplePassword = createHmac('sha256', secrets.LOCKBOX_MASTER_KEY).update('dopame:sample-admin').digest('hex')
  await provision(config, secrets, samplePassword)
  const restSocket = join(sockets, 'postgrest.sock')
  const restUri = new URL('postgresql://tj_data@localhost/tooljet_db')
  restUri.password = secrets.TJ_DATA_PASSWORD
  restUri.searchParams.set('host', sockets)
  const appEnv = {
    NODE_ENV: 'production', TOOLJET_EDITION: 'ce', SERVE_CLIENT: 'true',
    TOOLJET_HOST: process.env.TOOLJET_PUBLIC_ORIGIN || 'http://acde.local',
    SECRET_KEY_BASE: secrets.SECRET_KEY_BASE, LOCKBOX_MASTER_KEY: secrets.LOCKBOX_MASTER_KEY,
    PGRST_JWT_SECRET: secrets.PGRST_JWT_SECRET, REDIS_PASSWORD: secrets.REDIS_PASSWORD,
    PG_HOST: sockets, PG_PORT: '5432', PG_USER: 'tj_metadata', PG_PASS: secrets.TJ_METADATA_PASSWORD, PG_DB: 'tooljet_ce',
    TOOLJET_DB_HOST: sockets, TOOLJET_DB_PORT: '5432', TOOLJET_DB_USER: 'tj_data',
    TOOLJET_DB_PASS: secrets.TJ_DATA_PASSWORD, TOOLJET_DB: 'tooljet_db', TOOLJET_DB_RECONFIG: 'true',
    TOOLJET_REDIS_SOCKET: redisSocket, TOOLJET_POSTGREST_SOCKET: restSocket, PGRST_HOST: 'http://localhost',
    TOOLJET_HTTP_SOCKET: join(sockets, 'tooljet.sock'), CHECK_FOR_UPDATES: 'false',
    DISABLE_TOOLJET_TELEMETRY: 'true', ENABLE_SAMPLE_PG_DB: 'true', SMTP_DISABLED: 'true',
    SAMPLE_DB: 'sample_db', SAMPLE_PG_DB_HOST: sockets, SAMPLE_PG_DB_PORT: '5432',
    SAMPLE_PG_DB_USER: 'tj_sample', SAMPLE_PG_DB_PASS: samplePassword,
    MIGRATION_MODE: 'blocking', LOG_LEVEL: 'warn', SLOW_QUERY_LOGGING_THRESHOLD: '3000',
  }
  function startPostgrest() {
    group.run(join(native, 'postgrest'), [], { env: {
      ...process.env, PGRST_DB_URI: restUri.href, PGRST_JWT_SECRET: secrets.PGRST_JWT_SECRET,
      PGRST_SERVER_UNIX_SOCKET: restSocket, PGRST_SERVER_UNIX_SOCKET_MODE: '600',
      PGRST_DB_PRE_CONFIG: 'postgrest.pre_config', PGRST_DB_POOL: '8',
    } }, true)
  }
  return { appEnv, startPostgrest }
}
