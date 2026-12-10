// Feature 2 - persistent human approval workflow. Instances, todos, history and
// business rows all live in tooljet_db so state transitions are transactional.
import { ident, transaction } from './db.mjs'

async function instanceViews(client, workspace, rows) {
  if (!rows.length) return []
  const result = await client.query(
    `SELECT instance_id, actor, action, reason, created_at FROM dopame_ent.approval_history
      WHERE organization_id=$1 AND instance_id=ANY($2::uuid[]) ORDER BY instance_id, created_at, id`,
    [workspace, rows.map(row => row.id)])
  const history = new Map(rows.map(row => [row.id, []]))
  for (const { instance_id, ...event } of result.rows) history.get(instance_id).push(event)
  return rows.map(row => ({
    id: row.id, requestNo: row.request_no, applicant: row.applicant,
    amount: Number(row.amount), currency: row.currency, status: row.status,
    note: row.note, createdAt: row.created_at, updatedAt: row.updated_at, history: history.get(row.id),
  }))
}

const instanceView = async (client, workspace, row) => (await instanceViews(client, workspace, [row]))[0]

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
      const { modelId, requestNo, amount, currency = 'CNY', note = '', approverId } = body || {}
      if (typeof requestNo !== 'string' || !requestNo.trim() || !approverId
          || !Number.isFinite(Number(amount)) || Number(amount) <= 0 || Number(amount) >= 1e12)
        throw Object.assign(new Error('A request number, positive amount and approver are required'), { status: 400 })
      const approver = await pools.meta.query(
        `SELECT u.id FROM users u
           JOIN organization_users ou ON ou.user_id=u.id AND ou.status='active'
           JOIN group_users gu ON gu.user_id=u.id
           JOIN permission_groups pg ON pg.id=gu.group_id AND pg.name='admin' AND pg.organization_id=$2
          WHERE u.id=$1 AND ou.organization_id=$2`, [approverId, workspace])
      if (!approver.rowCount) throw Object.assign(new Error('Approver is not a workspace admin'), { status: 400 })
      const { tableId, schema } = await ensurePurchaseTable(workspace)
      return transaction(pools.data, async client => {
        const instance = (await client.query(`
          INSERT INTO dopame_ent.workflow_instances
            (organization_id,model_id,request_no,applicant_id,applicant,amount,currency,approver_id,note,business_table_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
          ON CONFLICT (organization_id, request_no) DO NOTHING RETURNING *`,
          [workspace, modelId || null, requestNo, actor.userId, actor.name || actor.email,
            amount, currency, approverId, note, tableId])).rows[0]
        if (!instance) {
          const row = (await client.query(
            `SELECT * FROM dopame_ent.workflow_instances WHERE organization_id=$1 AND request_no=$2`, [workspace, requestNo])).rows[0]
          if (!row || row.applicant_id !== actor.userId || row.approver_id !== approverId ||
              Number(row.amount) !== Number(amount) || row.currency !== currency || row.note !== note ||
              row.model_id !== (modelId || null))
            throw Object.assign(new Error('Request number is already in use'), { status: 409 })
          return { instance: await instanceView(client, workspace, row), duplicate: true }
        }
        const line = (await client.query(
          `INSERT INTO ${ident(schema)}.${ident(tableId)} (request_no,applicant,amount,currency,status,approved_amount,note)
           VALUES ($1,$2,$3,$4,'submitted',0,$5) RETURNING id`,
          [requestNo, actor.name || actor.email, amount, currency, note])).rows[0]
        await client.query(`UPDATE dopame_ent.workflow_instances SET business_row_id=$1 WHERE id=$2`, [line.id, instance.id])
        await client.query(
          `INSERT INTO dopame_ent.approval_tasks (organization_id,instance_id,assignee_id) VALUES ($1,$2,$3)`,
          [workspace, instance.id, approverId])
        await client.query(
          `INSERT INTO dopame_ent.approval_history (organization_id,instance_id,actor_id,actor,action,reason)
           VALUES ($1,$2,$3,$4,'submitted',$5)`, [workspace, instance.id, actor.userId, actor.name || actor.email, note])
        return { instance: await instanceView(client, workspace, instance), duplicate: false }
      })
    }

    if (path === '/workflow/todos' && method === 'GET') {
      if (!actor.isAdmin) return { todos: [] }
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
        `SELECT * FROM dopame_ent.workflow_instances
          WHERE organization_id=$1 AND (applicant_id=$2 OR approver_id=$2) ORDER BY created_at DESC, id DESC LIMIT 100`,
        [workspace, actor.userId])
      return { requests: await instanceViews(pools.data, workspace, result.rows) }
    }

    const decide = /^\/workflow\/todos\/([^/]+)\/(approve|return)$/.exec(path)
    if (decide && method === 'POST') {
      if (!actor.isAdmin) throw Object.assign(new Error('Workspace admin required'), { status: 403 })
      const [, taskId, action] = decide
      const reason = body?.reason || ''
      const finalStatus = action === 'approve' ? 'approved' : 'returned'
      const currentTable = await pools.meta.query(
        `SELECT id FROM internal_tables WHERE organization_id=$1 AND table_name='purchase_requests' AND deleted_at IS NULL`, [workspace])
      return transaction(pools.data, async client => {
        const task = (await client.query(`
          SELECT t.*, i.request_no, i.amount, i.business_table_id, i.business_row_id
            FROM dopame_ent.approval_tasks t
            JOIN dopame_ent.workflow_instances i ON i.id=t.instance_id
           WHERE t.id=$1 AND t.organization_id=$2 FOR UPDATE OF t`, [taskId, workspace])).rows[0]
        if (!task) throw Object.assign(new Error('Todo not found'), { status: 404 })
        if (task.assignee_id !== actor.userId)
          throw Object.assign(new Error('This approval is assigned to another user'), { status: 403 })
        const readInstance = async duplicate => {
          const { rows } = await client.query(
            `SELECT * FROM dopame_ent.workflow_instances WHERE id=$1`, [task.instance_id])
          return { instance: await instanceView(client, workspace, rows[0]), duplicate }
        }
        if (task.status !== 'pending') {
          if (task.status !== finalStatus) throw Object.assign(new Error('This approval was already decided'), { status: 409 })
          return readInstance(true)
        }

        const tableId = currentTable.rows[0]?.id
        const missingRow = () => Object.assign(new Error('The original purchase row is unavailable or ambiguous'), { status: 409 })
        if (!tableId || (task.business_table_id && task.business_table_id !== tableId)) throw missingRow()
        const table = `${ident('workspace_' + workspace)}.${ident(tableId)}`
        let rowId = task.business_row_id
        if (!rowId) {
          const legacy = await client.query(`SELECT id FROM ${table} WHERE request_no=$1 FOR UPDATE`, [task.request_no])
          if (legacy.rowCount !== 1) throw missingRow()
          rowId = legacy.rows[0].id
        }
        const updated = await client.query(
          `UPDATE ${table} SET status=$1, approved_amount=$2, approver=$3, note=$4 WHERE id=$5 AND request_no=$6`,
          [finalStatus, finalStatus === 'approved' ? task.amount : 0, actor.name || actor.email, reason, rowId, task.request_no])
        if (updated.rowCount !== 1) throw missingRow()
        await client.query(
          `UPDATE dopame_ent.approval_tasks SET status=$1, reason=$2, decided_at=now() WHERE id=$3`, [finalStatus, reason, taskId])
        await client.query(
          `UPDATE dopame_ent.workflow_instances SET status=$1, updated_at=now(), business_table_id=$2, business_row_id=$3 WHERE id=$4`,
          [finalStatus, tableId, rowId, task.instance_id])
        await client.query(
          `INSERT INTO dopame_ent.approval_history (organization_id,instance_id,actor_id,actor,action,reason)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [workspace, task.instance_id, actor.userId, actor.name || actor.email, finalStatus, reason])
        return readInstance(false)
      })
    }
    return null
  }
}
