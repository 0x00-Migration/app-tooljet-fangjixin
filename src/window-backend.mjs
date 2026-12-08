import { spawn } from 'node:child_process'
import { open, unlink } from 'node:fs/promises'
import { connect, createServer } from 'node:net'

export async function tryServiceLease(path) {
  const handle = await open(path, 'a', 0o600)
  try {
    // flock locks the inherited open file description. The supervisor keeps it
    // open until its database children stop, and the kernel releases it on exit.
    const code = await new Promise((resolve, reject) => {
      const child = spawn('/usr/bin/flock', ['-n', '-E', '75', '3'], { stdio: ['ignore', 'ignore', 'inherit', handle.fd] })
      child.once('error', reject)
      child.once('exit', resolve)
    })
    if (code === 0) return handle
    if (code !== 75) throw new Error('Could not lock the ToolJet service (flock exit ' + code + ')')
  } catch (error) {
    await handle.close()
    throw error
  }
  await handle.close()
  return null
}

const unavailable = error => ['ENOENT', 'ECONNREFUSED'].includes(error.code)

export function probe(path) {
  return new Promise((resolve, reject) => {
    const socket = connect(path)
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', error => unavailable(error) ? resolve(false) : reject(error))
  })
}

export async function listen(server, path) {
  if (await probe(path)) throw new Error('Socket already in use: ' + path)
  await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, () => { server.removeListener('error', reject); resolve() })
  })
}

// Dopame may half-close its connection before the HTTP response arrives.
export function relay(route, fallback) {
  const clients = new Set()
  const server = createServer({ allowHalfOpen: true }, client => {
    clients.add(client)
    let buffered = []
    let bytes = 0
    let upstream
    client.on('end', () => { if (!upstream) client.end() })
    client.on('error', () => upstream?.destroy())
    client.on('close', () => {
      clients.delete(client)
      upstream?.destroy()
    })
    client.on('data', function firstLine(chunk) {
      buffered.push(chunk)
      bytes += chunk.length
      const head = Buffer.concat(buffered, Math.min(bytes, 16384)).toString('latin1')
      const end = head.indexOf('\r\n')
      if (end < 0) {
        if (bytes >= 16384) client.destroy()
        return
      }
      client.removeListener('data', firstLine)
      client.pause()
      forward(route(head.slice(0, end).split(' ')[1] || '/'))
    })

    function forward(path) {
      if (client.destroyed) return
      let connected = false
      upstream = connect(path)
      upstream.once('connect', () => {
        connected = true
        for (const part of buffered) upstream.write(part)
        buffered = []
        client.pipe(upstream, { end: false })
        upstream.pipe(client, { end: false })
        client.resume()
      })
      upstream.once('end', () => client.end())
      upstream.once('error', error => {
        if (!connected && fallback && path !== fallback && unavailable(error)) forward(fallback)
        else client.destroy()
      })
    }
  })
  server.closeAllConnections = () => {
    for (const client of clients) client.destroy()
  }
  return server
}
