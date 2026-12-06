// Feature 4 - server side of the offline queue. The browser owns the pending
// queue (localStorage) and a stable client submission id; this endpoint accepts
// retries of that id and deduplicates inside tooljet_db.
import { ident } from './db.mjs'

export function offlineRoutes(pools, ensurePurchaseTable) {
  return async (ctx, path, method, body) => {
    const { actor, workspace } = ctx

    // A real failing endpoint used by the UI to exercise offline capture: the
    // request reaches the server and returns 503 without writing anything.
    if (path === '/offline/unavailable' && method === 'POST')
      throw Object.assign(new Error('Submit service temporarily unavailable'), { status: 503, expose: true })

    if (path === '/offline/submit' && method === 'POST') {
      const { clientSubmissionId, appId, requestNo, amount, currency, note, applicant } = body || {}
      if (!clientSubmissionId || !appId || !requestNo || !amount)
        throw Object.assign(new Error('clientSubmissionId, appId, requestNo and amount are required'), { status: 400 })
      if (!/^[A-Za-z0-9._:-]{8,120}$/.test(clientSubmissionId))
        throw Object.assign(new Error('Invalid clientSubmissionId'), { status: 400 })
      const existing = await pools.data.query(`
        SELECT id FROM dopame_ent.offline_submissions
         WHERE organization_id=$1 AND user_id=$2 AND app_id=$3 AND client_submission_id=$4`,
        [workspace, actor.userId, appId, clientSubmissionId])
      if (existing.rowCount) {
        return { clientSubmissionId, duplicate: true, status: 'synced' }
      }
      const { tableId, schema } = await ensurePurchaseTable(workspace)
      const client = await pools.data.connect()
      try {
        await client.query('BEGIN')
        const inserted = await client.query(`
          INSERT INTO dopame_ent.offline_submissions
            (client_submission_id,organization_id,user_id,app_id,payload,status,synced_at)
          VALUES ($1,$2,$3,$4,$5,'synced',now()) ON CONFLICT DO NOTHING RETURNING id`,
          [clientSubmissionId, workspace, actor.userId, appId,
            JSON.stringify({ requestNo, amount, currency, note, applicant })])
        if (inserted.rowCount) {
          await client.query(`
            INSERT INTO ${ident(schema)}.${ident(tableId)}
              (request_no,applicant,amount,currency,status,approved_amount,note)
            VALUES ($1,$2,$3,$4,'submitted',0,$5)`,
            [requestNo, applicant || actor.name || actor.email, amount, currency || 'CNY', note || ''])
        }
        await client.query('COMMIT')
        return { clientSubmissionId, duplicate: !inserted.rowCount, status: 'synced' }
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      } finally { client.release() }
    }

    if (path === '/offline/queue' && method === 'GET') {
      const result = await pools.data.query(`
        SELECT client_submission_id, app_id, payload, status, created_at, synced_at
          FROM dopame_ent.offline_submissions
         WHERE organization_id=$1 AND user_id=$2 ORDER BY created_at DESC LIMIT 100`,
        [workspace, actor.userId])
      return { entries: result.rows.map(row => ({
        clientSubmissionId: row.client_submission_id, appId: row.app_id,
        payload: row.payload, status: row.status,
        createdAt: row.created_at, syncedAt: row.synced_at,
      })) }
    }
    return null
  }
}
