// Feature 2 - persistent human approval workflow. Instances, todos, history and
// business rows all live in tooljet_db so state transitions are transactional.
import { ident } from './db.mjs'

const history = async (pools, workspace, instanceId) => {
  const result = await pools.data.query(
    `SELECT actor, action, reason, created_at FROM dopame_ent.approval_history
      WHERE organization_id=$1 AND instance_id=$2 ORDER BY created_at, id`, [workspace, instanceId])
  return result.rows
}

const instanceView = async (pools, workspace, row) => ({
  id: row.id, requestNo: row.request_no, applicant: row.applicant,
  amount: Number(row.amount), currency: row.currency, status: row.status,
  note: row.note, createdAt: row.created_at, updatedAt: row.updated_at,
  history: await history(pools, workspace, row.id),
})

export function workflowRoutes(pools, ensurePurchaseTable) {
  return async (ctx, path, method, body) => {
    const { actor, workspace } = ctx

    if (path === '/approvers' && method === 'GET') {
      const result = await pools.meta.query(`
        SELECT u.id, u.email, u.first_name, u.last_name FROM users u
          JOIN organization_users ou ON ou.user_id=u.id
          JOIN group_users gu ON gu.user_id=u.id
          JOIN permission_groups pg ON pg.id=gu.group_id
         WHERE ou.organization_id=$1 AND ou.status='active' AND pg.organization_id=$1 AND pg.name='admin'
         ORDER BY u.email`, [workspace])
      return { approvers: result.rows.map(row => ({
        id: row.id, email: row.email,
        name: [row.first_name, row.last_name].filter(Boolean).join(' ') || row.email,
      })) }
    }

    if (path === '/workflow/submit' && method === 'POST') {
      const { modelId, requestNo, amount, currency, note, approverId } = body || {}
      if (!requestNo || !amount || !approverId)
        throw Object.assign(new Error('requestNo, amount and approverId are required'), { status: 400 })
      const { tableId, schema } = await ensurePurchaseTable(workspace)
      const client = await pools.data.connect()
      try {
        await client.query('BEGIN')
        const approver = await pools.meta.query(
          `SELECT u.id, u.email, first_name, last_name FROM users u
             JOIN organization_users ou ON ou.user_id=u.id AND ou.status='active'
             JOIN group_users gu ON gu.user_id=u.id
             JOIN permission_groups pg ON pg.id=gu.group_id AND pg.name='admin'
            WHERE u.id=$1 AND ou.organization_id=$2`, [approverId, workspace])
        if (!approver.rowCount) throw Object.assign(new Error('Approver is not a workspace admin'), { status: 400 })
        const existed = await client.query(
          `SELECT id FROM dopame_ent.workflow_instances WHERE organization_id=$1 AND request_no=$2`, [workspace, requestNo])
        if (existed.rowCount) {
          await client.query('ROLLBACK')
          const row = (await pools.data.query(
            `SELECT * FROM dopame_ent.workflow_instances WHERE id=$1`, [existed.rows[0].id])).rows[0]
          return { instance: await instanceView(pools, workspace, row), duplicate: true }
        }
        const unit = currency || 'CNY'
        await client.query(
          `INSERT INTO ${ident(schema)}.${ident(tableId)} (request_no,applicant,amount,currency,status,approved_amount,note)
           VALUES ($1,$2,$3,$4,'submitted',0,$5)`, [requestNo, actor.name || actor.email, amount, unit, note || ''])
        const instance = (await client.query(`
          INSERT INTO dopame_ent.workflow_instances
            (organization_id,model_id,request_no,applicant_id,applicant,amount,currency,approver_id,note)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
          [workspace, modelId || null, requestNo, actor.userId, actor.name || actor.email,
            amount, unit, approverId, note || ''])).rows[0]
        await client.query(
          `INSERT INTO dopame_ent.approval_tasks (organization_id,instance_id,assignee_id) VALUES ($1,$2,$3)`,
          [workspace, instance.id, approverId])
        await client.query(
          `INSERT INTO dopame_ent.approval_history (organization_id,instance_id,actor_id,actor,action,reason)
           VALUES ($1,$2,$3,$4,'submitted',$5)`, [workspace, instance.id, actor.userId, actor.name || actor.email, note || ''])
        await client.query('COMMIT')
        return { instance: await instanceView(pools, workspace, instance), duplicate: false }
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      } finally { client.release() }
    }

    if (path === '/workflow/todos' && method === 'GET') {
      const result = await pools.data.query(`
        SELECT i.*, t.id AS task_id, t.status AS task_status, t.reason, t.decided_at
          FROM dopame_ent.approval_tasks t
          JOIN dopame_ent.workflow_instances i ON i.id=t.instance_id
         WHERE t.organization_id=$1 AND t.assignee_id=$2 AND t.status='pending'
         ORDER BY i.created_at`, [workspace, actor.userId])
      return { todos: result.rows.map(row => ({
        taskId: row.task_id, requestNo: row.request_no, applicant: row.applicant,
        amount: Number(row.amount), currency: row.currency, status: row.task_status,
        createdAt: row.created_at,
      })) }
    }

    if (path === '/workflow/requests' && method === 'GET') {
      const result = await pools.data.query(
        `SELECT * FROM dopame_ent.workflow_instances WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 100`, [workspace])
      return { requests: await Promise.all(result.rows.map(row => instanceView(pools, workspace, row))) }
    }

    const decide = /^\/workflow\/todos\/([^/]+)\/(approve|return)$/.exec(path)
    if (decide && method === 'POST') {
      const [, taskId, action] = decide
      const reason = body?.reason || ''
      const client = await pools.data.connect()
      try {
        await client.query('BEGIN')
        const task = (await client.query(`
          SELECT t.*, i.request_no, i.amount, i.currency, i.applicant, i.applicant_id
            FROM dopame_ent.approval_tasks t
            JOIN dopame_ent.workflow_instances i ON i.id=t.instance_id
           WHERE t.id=$1 AND t.organization_id=$2`, [taskId, workspace])).rows[0]
        if (!task) throw Object.assign(new Error('Todo not found'), { status: 404 })
        if (task.assignee_id !== actor.userId)
          throw Object.assign(new Error('This approval is assigned to another user'), { status: 403 })
        if (task.status !== 'pending') {
          await client.query('ROLLBACK')
          const current = (await pools.data.query(
            `SELECT * FROM dopame_ent.workflow_instances WHERE id=$1`, [task.instance_id])).rows[0]
          return { instance: await instanceView(pools, workspace, current), duplicate: true }
        }
        const finalStatus = action === 'approve' ? 'approved' : 'returned'
        const updated = (await client.query(
          `UPDATE dopame_ent.approval_tasks SET status=$1, reason=$2, decided_at=now()
            WHERE id=$3 AND status='pending' RETURNING *`, [finalStatus, reason, taskId])).rows[0]
        if (!updated) {
          await client.query('ROLLBACK')
          const current = (await pools.data.query(
            `SELECT * FROM dopame_ent.workflow_instances WHERE id=$1`, [task.instance_id])).rows[0]
          return { instance: await instanceView(pools, workspace, current), duplicate: true }
        }
        await client.query(
          `UPDATE dopame_ent.workflow_instances SET status=$1, updated_at=now() WHERE id=$2`, [finalStatus, task.instance_id])
        const { tableId, schema } = await ensurePurchaseTable(workspace)
        await client.query(
          `UPDATE ${ident(schema)}.${ident(tableId)}
              SET status=$1, approved_amount=$2, approver=$3, note=$4
            WHERE request_no=$5`,
          [finalStatus, finalStatus === 'approved' ? task.amount : 0,
            actor.name || actor.email, reason, task.request_no])
        await client.query(
          `INSERT INTO dopame_ent.approval_history (organization_id,instance_id,actor_id,actor,action,reason)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [workspace, task.instance_id, actor.userId, actor.name || actor.email, finalStatus, reason])
        await client.query('COMMIT')
        const current = (await pools.data.query(
          `SELECT * FROM dopame_ent.workflow_instances WHERE id=$1`, [task.instance_id])).rows[0]
        return { instance: await instanceView(pools, workspace, current), duplicate: false }
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      } finally { client.release() }
    }
    return null
  }
}
