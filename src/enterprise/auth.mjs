// Reuse ToolJet's own identity, session and workspace authorization. There is
// no parallel user store: the enterprise layer validates the same signed
// `tj_auth_token` cookie ToolJet issues and checks the same membership tables.
import { createHmac, timingSafeEqual } from 'node:crypto'

function decodePart(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
}

export function verifyToken(token, secret) {
  if (typeof token !== 'string') throw new Error('Missing token')
  const parts = token.split('.')
  if (parts.length !== 3) throw new Error('Malformed token')
  const expected = createHmac('sha256', secret).update(parts[0] + '.' + parts[1]).digest()
  const signature = Buffer.from(parts[2], 'base64url')
  if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) throw new Error('Invalid signature')
  const header = decodePart(parts[0])
  const payload = decodePart(parts[1])
  if (header.alg !== 'HS256') throw new Error('Unsupported algorithm')
  if (payload.exp && payload.exp * 1000 < Date.now()) throw new Error('Token expired')
  return payload
}

export function cookieValue(header, name) {
  for (const part of (header || '').split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    if (part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim())
  }
  return null
}

export async function authorize(req, secret, pools) {
  let payload
  try {
    payload = verifyToken(cookieValue(req.headers.cookie, 'tj_auth_token'), secret)
  } catch {
    throw Object.assign(new Error('ToolJet session is missing or invalid'), { status: 401 })
  }
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (!payload.username || !payload.sessionId || !uuid.test(payload.username) || !uuid.test(payload.sessionId))
    throw Object.assign(new Error('Invalid session payload'), { status: 401 })

  const session = await pools.meta.query(
    `SELECT user_id, expiry FROM user_sessions WHERE id=$1`, [payload.sessionId])
  if (!session.rowCount) throw Object.assign(new Error('Session not found'), { status: 401 })
  if (new Date(session.rows[0].expiry).getTime() < Date.now())
    throw Object.assign(new Error('Session expired'), { status: 401 })
  if (session.rows[0].user_id !== payload.username)
    throw Object.assign(new Error('Session mismatch'), { status: 401 })

  const organizations = Array.isArray(payload.organizationIds) ? payload.organizationIds : []
  const workspace = req.headers['tj-workspace-id'] || req.headers['x-dopame-workspace'] ||
    (organizations.length === 1 ? organizations[0] : null)
  if (typeof workspace !== 'string' || !uuid.test(workspace) || !organizations.includes(workspace))
    throw Object.assign(new Error('Workspace not in session'), { status: 403 })

  const member = await pools.meta.query(
    `SELECT status FROM organization_users WHERE organization_id=$1 AND user_id=$2`,
    [workspace, payload.username])
  if (!member.rowCount || member.rows[0].status !== 'active')
    throw Object.assign(new Error('Not a workspace member'), { status: 403 })

  const roles = await pools.meta.query(
    `SELECT pg.name FROM permission_groups pg
       JOIN group_users gu ON gu.group_id=pg.id
      WHERE gu.user_id=$1 AND pg.organization_id=$2`,
    [payload.username, workspace])
  const names = roles.rows.map(row => row.name)
  const user = await pools.meta.query(
    `SELECT email, first_name, last_name FROM users WHERE id=$1`, [payload.username])

  return {
    userId: payload.username,
    email: user.rows[0]?.email || payload.sub,
    name: [user.rows[0]?.first_name, user.rows[0]?.last_name].filter(Boolean).join(' ') || payload.sub,
    workspace,
    roles: names,
    isAdmin: names.includes('admin'),
    canPublish: names.includes('admin') || names.includes('builder'),
  }
}
