'use strict';

const { NotFoundError, ConflictError } = require('../../../../utils/errors');

async function verifyOrgHierarchyTargets(
  client,
  organizationId,
  { companyId, branchId, departmentId }
) {
  if (companyId) {
    const res = await client.query(
      `SELECT id FROM companies WHERE organization_id = $1 AND id = $2`,
      [organizationId, companyId]
    );
    if (res.rowCount === 0) {
      throw new NotFoundError('Referenced company was not found in the active organization.');
    }
  }
  if (branchId) {
    const res = await client.query(
      `SELECT id FROM branches WHERE organization_id = $1 AND id = $2`,
      [organizationId, branchId]
    );
    if (res.rowCount === 0) {
      throw new NotFoundError('Referenced branch was not found in the active organization.');
    }
  }
  if (departmentId) {
    const res = await client.query(
      `SELECT id FROM departments WHERE organization_id = $1 AND id = $2`,
      [organizationId, departmentId]
    );
    if (res.rowCount === 0) {
      throw new NotFoundError('Referenced department was not found in the active organization.');
    }
  }
}

async function verifyActiveMemberInOrg(client, organizationId, userId, label = 'User') {
  const res = await client.query(
    `SELECT user_id FROM organization_memberships
     WHERE organization_id = $1 AND user_id = $2 AND status = 'ACTIVE'`,
    [organizationId, userId]
  );
  if (res.rowCount === 0) {
    throw new NotFoundError(`${label} is not an active member of this organization.`);
  }
}

async function getActorRoleCodesInOrg(client, organizationId, userId) {
  const res = await client.query(
    `SELECT DISTINCT r.code
     FROM user_role_assignments ura
     INNER JOIN roles r ON r.organization_id = ura.organization_id AND r.id = ura.role_id
     WHERE ura.organization_id = $1
       AND ura.user_id = $2
       AND ura.status = 'ACTIVE'
       AND r.status = 'ACTIVE'
       AND (ura.effective_from IS NULL OR ura.effective_from <= NOW())
       AND (ura.effective_until IS NULL OR ura.effective_until > NOW())`,
    [organizationId, userId]
  );
  return res.rows.map((r) => r.code);
}

async function findUsersWithRoleInOrg(client, organizationId, roleCode) {
  const res = await client.query(
    `SELECT DISTINCT ura.user_id
     FROM user_role_assignments ura
     INNER JOIN roles r ON r.organization_id = ura.organization_id AND r.id = ura.role_id
     WHERE ura.organization_id = $1
       AND r.code = $2
       AND ura.status = 'ACTIVE'
       AND r.status = 'ACTIVE'
       AND (ura.effective_from IS NULL OR ura.effective_from <= NOW())
       AND (ura.effective_until IS NULL OR ura.effective_until > NOW())`,
    [organizationId, roleCode]
  );
  return res.rows.map((r) => r.user_id);
}

// ---------------------------------------------------------------------------
// Definitions & Versions
// ---------------------------------------------------------------------------

async function listDefinitions(client, organizationId, filters = {}) {
  const params = [organizationId];
  const conditions = ['d.organization_id = $1'];
  if (filters.entityType) {
    params.push(filters.entityType);
    conditions.push(`d.entity_type = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    conditions.push(`d.status = $${params.length}`);
  }

  const res = await client.query(
    `SELECT d.*,
            v.version_number AS published_version_number,
            v.initial_state,
            v.states,
            v.transitions,
            v.approval_rules,
            v.enforce_maker_checker,
            v.allow_duplicate_approver
     FROM workflow_definitions d
     LEFT JOIN workflow_versions v
       ON v.organization_id = d.organization_id AND v.id = d.active_version_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY d.entity_type ASC, d.workflow_key ASC`,
    params
  );
  return res.rows;
}

async function findDefinitionById(client, organizationId, definitionId) {
  const res = await client.query(
    `SELECT * FROM workflow_definitions WHERE organization_id = $1 AND id = $2`,
    [organizationId, definitionId]
  );
  return res.rows[0] || null;
}

async function findDefinitionByKeyOrEntity(client, organizationId, { workflowKey, entityType }) {
  if (workflowKey) {
    const res = await client.query(
      `SELECT * FROM workflow_definitions
       WHERE organization_id = $1 AND workflow_key = $2 AND status = 'ACTIVE'`,
      [organizationId, workflowKey]
    );
    return res.rows[0] || null;
  }

  const res = await client.query(
    `SELECT * FROM workflow_definitions
     WHERE organization_id = $1
       AND entity_type = $2
       AND status = 'ACTIVE'
       AND active_version_id IS NOT NULL
     ORDER BY created_at DESC
     LIMIT 1`,
    [organizationId, entityType]
  );
  return res.rows[0] || null;
}

async function listVersionsForDefinition(client, organizationId, definitionId) {
  const res = await client.query(
    `SELECT * FROM workflow_versions
     WHERE organization_id = $1 AND workflow_definition_id = $2
     ORDER BY version_number DESC`,
    [organizationId, definitionId]
  );
  return res.rows;
}

async function findVersionById(client, organizationId, versionId) {
  const res = await client.query(
    `SELECT * FROM workflow_versions WHERE organization_id = $1 AND id = $2`,
    [organizationId, versionId]
  );
  return res.rows[0] || null;
}

async function insertDefinition(client, data) {
  try {
    const res = await client.query(
      `INSERT INTO workflow_definitions (
         organization_id, workflow_key, name, description, entity_type, status, created_by, updated_by
       )
       VALUES ($1, $2, $3, $4, $5, 'ACTIVE', $6, $7)
       RETURNING *`,
      [
        data.organizationId,
        data.workflowKey,
        data.name,
        data.description || null,
        data.entityType,
        data.createdBy || null,
        data.updatedBy || null
      ]
    );
    return res.rows[0];
  } catch (err) {
    if (err && err.code === '23505') {
      throw new ConflictError(
        `Workflow key "${data.workflowKey}" already exists in this organization.`
      );
    }
    throw err;
  }
}

async function insertVersion(client, data) {
  const res = await client.query(
    `INSERT INTO workflow_versions (
       organization_id, workflow_definition_id, version_number, lifecycle_status,
       initial_state, states, transitions, approval_rules, trigger_config, sla_policy,
       enforce_maker_checker, allow_duplicate_approver, change_note,
       published_at, published_by, created_by
     )
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, $11, $12, $13, $14, $15, $16)
     RETURNING *`,
    [
      data.organizationId,
      data.workflowDefinitionId,
      data.versionNumber,
      data.lifecycleStatus || 'DRAFT',
      data.initialState,
      JSON.stringify(data.states || []),
      JSON.stringify(data.transitions || []),
      JSON.stringify(data.approvalRules || []),
      JSON.stringify(data.triggerConfig || {}),
      JSON.stringify(data.slaPolicy || {}),
      data.enforceMakerChecker !== false,
      Boolean(data.allowDuplicateApprover),
      data.changeNote || null,
      data.publishedAt || null,
      data.publishedBy || null,
      data.createdBy || null
    ]
  );
  return res.rows[0];
}

async function activatePublishedVersion(
  client,
  organizationId,
  { definitionId, versionId, versionNumber, actorUserId }
) {
  await client.query(
    `UPDATE workflow_versions
     SET lifecycle_status = 'RETIRED'
     WHERE organization_id = $1
       AND workflow_definition_id = $2
       AND lifecycle_status = 'PUBLISHED'
       AND id <> $3`,
    [organizationId, definitionId, versionId]
  );

  const verRes = await client.query(
    `UPDATE workflow_versions
     SET lifecycle_status = 'PUBLISHED',
         published_at = COALESCE(published_at, NOW()),
         published_by = COALESCE(published_by, $4)
     WHERE organization_id = $1 AND id = $2 AND workflow_definition_id = $3
     RETURNING *`,
    [organizationId, versionId, definitionId, actorUserId || null]
  );

  const defRes = await client.query(
    `UPDATE workflow_definitions
     SET active_version_id = $3,
         active_version_number = $4,
         updated_by = $5,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, definitionId, versionId, versionNumber, actorUserId || null]
  );

  return { definition: defRes.rows[0], version: verRes.rows[0] };
}

// ---------------------------------------------------------------------------
// Limits & Delegations
// ---------------------------------------------------------------------------

async function listAuthorityLimits(client, organizationId, filters = {}) {
  const params = [organizationId];
  const conditions = ['organization_id = $1'];
  if (filters.status) {
    params.push(filters.status);
    conditions.push(`status = $${params.length}`);
  }
  const res = await client.query(
    `SELECT * FROM approval_authority_limits
     WHERE ${conditions.join(' AND ')}
     ORDER BY subject_type ASC, entity_type ASC, max_amount DESC`,
    params
  );
  return res.rows;
}

async function insertAuthorityLimit(client, data) {
  const res = await client.query(
    `INSERT INTO approval_authority_limits (
       organization_id, subject_type, user_id, role_code, entity_type,
       company_id, branch_id, department_id, currency, max_amount, status, created_by, updated_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING *`,
    [
      data.organizationId,
      data.subjectType,
      data.userId || null,
      data.roleCode || null,
      data.entityType || 'ALL',
      data.companyId || null,
      data.branchId || null,
      data.departmentId || null,
      data.currency || 'USD',
      data.maxAmount,
      data.status || 'ACTIVE',
      data.createdBy || null,
      data.updatedBy || null
    ]
  );
  return res.rows[0];
}

async function listDelegations(client, organizationId, filters = {}) {
  const params = [organizationId];
  const conditions = ['organization_id = $1'];
  if (filters.status) {
    params.push(filters.status);
    conditions.push(`status = $${params.length}`);
  }
  if (filters.userId) {
    params.push(filters.userId);
    conditions.push(
      `(delegator_user_id = $${params.length} OR delegate_user_id = $${params.length})`
    );
  }

  const res = await client.query(
    `SELECT * FROM approval_delegations
     WHERE ${conditions.join(' AND ')}
     ORDER BY starts_at DESC`,
    params
  );
  return res.rows;
}

async function insertDelegation(client, data) {
  const res = await client.query(
    `INSERT INTO approval_delegations (
       organization_id, delegator_user_id, delegate_user_id, scope_type, scope_id,
       entity_types, max_amount, currency, starts_at, ends_at, reason, status, created_by
     )
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, 'ACTIVE', $12)
     RETURNING *`,
    [
      data.organizationId,
      data.delegatorUserId,
      data.delegateUserId,
      data.scopeType || 'ORGANIZATION',
      data.scopeId || null,
      JSON.stringify(data.entityTypes || []),
      data.maxAmount ?? null,
      data.currency || 'USD',
      data.startsAt,
      data.endsAt,
      data.reason,
      data.createdBy || null
    ]
  );
  return res.rows[0];
}

async function revokeDelegation(client, organizationId, delegationId, actorUserId) {
  const res = await client.query(
    `UPDATE approval_delegations
     SET status = 'REVOKED',
         revoked_by = $3,
         revoked_at = NOW()
     WHERE organization_id = $1 AND id = $2 AND status = 'ACTIVE'
     RETURNING *`,
    [organizationId, delegationId, actorUserId || null]
  );
  return res.rows[0] || null;
}

async function listActiveDelegationsForDelegate(client, organizationId, delegateUserId) {
  const res = await client.query(
    `SELECT * FROM approval_delegations
     WHERE organization_id = $1
       AND delegate_user_id = $2
       AND status = 'ACTIVE'
       AND starts_at <= NOW()
       AND ends_at > NOW()`,
    [organizationId, delegateUserId]
  );
  return res.rows;
}

// ---------------------------------------------------------------------------
// Instances, Approval Requests, Immutable History & Action Executions
// ---------------------------------------------------------------------------

async function listInstances(client, organizationId, filters = {}) {
  const params = [organizationId];
  const conditions = ['organization_id = $1'];
  if (filters.status) {
    params.push(filters.status);
    conditions.push(`status = $${params.length}`);
  }
  if (filters.entityType) {
    params.push(filters.entityType);
    conditions.push(`entity_type = $${params.length}`);
  }
  if (filters.entityId) {
    params.push(filters.entityId);
    conditions.push(`entity_id = $${params.length}`);
  }

  const res = await client.query(
    `SELECT * FROM workflow_instances
     WHERE ${conditions.join(' AND ')}
     ORDER BY created_at DESC
     LIMIT 100`,
    params
  );
  return res.rows;
}

async function findInstanceById(client, organizationId, instanceId, { forUpdate = false } = {}) {
  const lockSql = forUpdate ? 'FOR UPDATE' : '';
  const res = await client.query(
    `SELECT * FROM workflow_instances
     WHERE organization_id = $1 AND id = $2 ${lockSql}`,
    [organizationId, instanceId]
  );
  return res.rows[0] || null;
}

async function findLatestInstanceForEntity(client, organizationId, entityType, entityId) {
  const res = await client.query(
    `SELECT * FROM workflow_instances
     WHERE organization_id = $1 AND entity_type = $2 AND entity_id = $3
     ORDER BY created_at DESC
     LIMIT 1`,
    [organizationId, entityType, entityId]
  );
  return res.rows[0] || null;
}

async function insertInstance(client, data) {
  try {
    const res = await client.query(
      `INSERT INTO workflow_instances (
         organization_id, workflow_definition_id, workflow_version_id, workflow_key, version_number,
         entity_type, entity_id, reference_code, title, company_id, branch_id, department_id,
         initiator_user_id, amount, currency, normalized_amount, base_currency, exchange_rate_used,
         current_state, status, context_data, cycle_number, created_by, updated_by
       )
       VALUES (
         $1, $2, $3, $4, $5,
         $6, $7, $8, $9, $10, $11, $12,
         $13, $14, $15, $16, $17, $18,
         $19, $20, $21::jsonb, 1, $22, $23
       )
       RETURNING *`,
      [
        data.organizationId,
        data.workflowDefinitionId,
        data.workflowVersionId,
        data.workflowKey,
        data.versionNumber,
        data.entityType,
        data.entityId,
        data.referenceCode || null,
        data.title || null,
        data.companyId || null,
        data.branchId || null,
        data.departmentId || null,
        data.initiatorUserId,
        data.amount ?? null,
        data.currency || 'USD',
        data.normalizedAmount ?? null,
        data.baseCurrency || 'USD',
        data.exchangeRateUsed || 1,
        data.currentState,
        data.status || 'ACTIVE',
        JSON.stringify(data.contextData || {}),
        data.createdBy || data.initiatorUserId,
        data.updatedBy || data.initiatorUserId
      ]
    );
    return res.rows[0];
  } catch (err) {
    if (err && err.code === '23505') {
      throw new ConflictError(
        `An active workflow instance already exists for ${data.entityType} (${data.entityId}).`
      );
    }
    throw err;
  }
}

async function updateInstanceState(client, organizationId, instanceId, patch) {
  const res = await client.query(
    `UPDATE workflow_instances
     SET current_state = COALESCE($3, current_state),
         status = COALESCE($4, status),
         workflow_version_id = COALESCE($5, workflow_version_id),
         version_number = COALESCE($6, version_number),
         context_data = COALESCE($7::jsonb, context_data),
         cycle_number = COALESCE($8, cycle_number),
         amount = COALESCE($9, amount),
         normalized_amount = COALESCE($10, normalized_amount),
         currency = COALESCE($11, currency),
         exchange_rate_used = COALESCE($12, exchange_rate_used),
         completed_at = COALESCE($13, completed_at),
         cancelled_at = COALESCE($14, cancelled_at),
         cancel_reason = COALESCE($15, cancel_reason),
         updated_by = $16,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      instanceId,
      patch.currentState ?? null,
      patch.status ?? null,
      patch.workflowVersionId ?? null,
      patch.versionNumber ?? null,
      patch.contextData ? JSON.stringify(patch.contextData) : null,
      patch.cycleNumber ?? null,
      patch.amount ?? null,
      patch.normalizedAmount ?? null,
      patch.currency ?? null,
      patch.exchangeRateUsed ?? null,
      patch.completedAt ?? null,
      patch.cancelledAt ?? null,
      patch.cancelReason ?? null,
      patch.updatedBy ?? null
    ]
  );
  return res.rows[0] || null;
}

async function insertApprovalRequests(
  client,
  organizationId,
  { instanceId, versionId, cycleNumber, blueprints }
) {
  const inserted = [];
  for (const bp of blueprints || []) {
    const res = await client.query(
      `INSERT INTO workflow_approval_requests (
         organization_id, workflow_instance_id, workflow_version_id, cycle_number,
         rule_key, step_key, step_order, level_number, approval_mode, quorum_required,
         assigned_type, assigned_user_id, assigned_role_code,
         required_permission, threshold_amount, threshold_currency,
         escalate_to_role_code, escalate_to_user_id, timeout_action, status, due_at
       )
       VALUES (
         $1, $2, $3, $4,
         $5, $6, $7, $8, $9, $10,
         $11, $12, $13,
         $14, $15, $16,
         $17, $18, $19, $20, $21
       )
       RETURNING *`,
      [
        organizationId,
        instanceId,
        versionId,
        cycleNumber,
        bp.ruleKey,
        bp.stepKey,
        bp.stepOrder,
        bp.levelNumber,
        bp.approvalMode,
        bp.quorumRequired,
        bp.assignedType,
        bp.assignedUserId || null,
        bp.assignedRoleCode || null,
        bp.requiredPermission || null,
        bp.thresholdAmount ?? null,
        bp.thresholdCurrency || 'USD',
        bp.escalateToRoleCode || null,
        bp.escalateToUserId || null,
        bp.timeoutAction || 'ESCALATE',
        bp.status || 'PENDING',
        bp.dueAt || null
      ]
    );
    inserted.push(res.rows[0]);
  }
  return inserted;
}

async function listApprovalRequestsForInstance(
  client,
  organizationId,
  instanceId,
  { cycleNumber = null, forUpdate = false } = {}
) {
  const lockSql = forUpdate ? 'FOR UPDATE' : '';
  const params = [organizationId, instanceId];
  let cycleSql = '';
  if (cycleNumber !== null && cycleNumber !== undefined) {
    params.push(cycleNumber);
    cycleSql = `AND cycle_number = $${params.length}`;
  }
  const res = await client.query(
    `SELECT * FROM workflow_approval_requests
     WHERE organization_id = $1 AND workflow_instance_id = $2 ${cycleSql}
     ORDER BY cycle_number DESC, level_number ASC, step_order ASC ${lockSql}`,
    params
  );
  return res.rows;
}

async function findApprovalRequestById(
  client,
  organizationId,
  requestId,
  { forUpdate = false } = {}
) {
  const lockSql = forUpdate ? 'FOR UPDATE' : '';
  const res = await client.query(
    `SELECT * FROM workflow_approval_requests
     WHERE organization_id = $1 AND id = $2 ${lockSql}`,
    [organizationId, requestId]
  );
  return res.rows[0] || null;
}

async function listApprovalInbox(client, organizationId, { status = null } = {}) {
  const params = [organizationId];
  let statusSql = '';
  if (status) {
    params.push(status);
    statusSql = `AND r.status = $${params.length}`;
  }
  const res = await client.query(
    `SELECT r.*,
            i.workflow_key,
            i.version_number,
            i.entity_type,
            i.entity_id,
            i.reference_code,
            i.title,
            i.company_id,
            i.branch_id,
            i.department_id,
            i.initiator_user_id,
            i.amount,
            i.currency,
            i.normalized_amount,
            i.current_state,
            i.status AS instance_status
     FROM workflow_approval_requests r
     INNER JOIN workflow_instances i
       ON i.organization_id = r.organization_id AND i.id = r.workflow_instance_id
     WHERE r.organization_id = $1 ${statusSql}
     ORDER BY r.due_at ASC NULLS LAST, r.created_at DESC
     LIMIT 150`,
    params
  );
  return res.rows;
}

async function updateApprovalRequest(client, organizationId, requestId, patch) {
  const res = await client.query(
    `UPDATE workflow_approval_requests
     SET status = COALESCE($3, status),
         decision = COALESCE($4, decision),
         decision_by_user_id = COALESCE($5, decision_by_user_id),
         decision_reason = COALESCE($6, decision_reason),
         decision_comment = COALESCE($7, decision_comment),
         evidence_document_ids = COALESCE($8::jsonb, evidence_document_ids),
         assigned_type = COALESCE($9, assigned_type),
         assigned_user_id = COALESCE($10, assigned_user_id),
         assigned_role_code = COALESCE($11, assigned_role_code),
         delegated_from_user_id = COALESCE($12, delegated_from_user_id),
         delegation_id = COALESCE($13, delegation_id),
         due_at = COALESCE($14, due_at),
         escalated_at = COALESCE($15, escalated_at),
         escalation_level = COALESCE($16, escalation_level),
         decided_at = COALESCE($17, decided_at),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      requestId,
      patch.status ?? null,
      patch.decision ?? null,
      patch.decisionByUserId ?? null,
      patch.decisionReason ?? null,
      patch.decisionComment ?? null,
      patch.evidenceDocumentIds ? JSON.stringify(patch.evidenceDocumentIds) : null,
      patch.assignedType ?? null,
      patch.assignedUserId !== undefined ? patch.assignedUserId : null,
      patch.assignedRoleCode !== undefined ? patch.assignedRoleCode : null,
      patch.delegatedFromUserId ?? null,
      patch.delegationId ?? null,
      patch.dueAt ?? null,
      patch.escalatedAt ?? null,
      patch.escalationLevel ?? null,
      patch.decidedAt ?? null
    ]
  );
  return res.rows[0] || null;
}

async function listOverduePendingApprovals(client, organizationId, nowIso) {
  const res = await client.query(
    `SELECT * FROM workflow_approval_requests
     WHERE organization_id = $1
       AND status = 'PENDING'
       AND due_at IS NOT NULL
       AND due_at <= $2::timestamptz
     ORDER BY due_at ASC
     FOR UPDATE`,
    [organizationId, nowIso]
  );
  return res.rows;
}

async function insertHistoryEvent(client, organizationId, data) {
  const res = await client.query(
    `INSERT INTO workflow_history_events (
       organization_id, workflow_instance_id, workflow_version_id, approval_request_id,
       event_type, actor_user_id, from_state, to_state, decision, reason, comment, metadata, correlation_id
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13)
     RETURNING *`,
    [
      organizationId,
      data.workflowInstanceId,
      data.workflowVersionId || null,
      data.approvalRequestId || null,
      data.eventType,
      data.actorUserId || null,
      data.fromState || null,
      data.toState || null,
      data.decision || null,
      data.reason || null,
      data.comment || null,
      JSON.stringify(data.metadata || {}),
      data.correlationId || null
    ]
  );
  return res.rows[0];
}

async function listHistoryEvents(client, organizationId, instanceId) {
  const res = await client.query(
    `SELECT * FROM workflow_history_events
     WHERE organization_id = $1 AND workflow_instance_id = $2
     ORDER BY created_at ASC`,
    [organizationId, instanceId]
  );
  return res.rows;
}

async function recordActionExecution(client, organizationId, data) {
  const res = await client.query(
    `INSERT INTO workflow_action_executions (
       organization_id, workflow_instance_id, event_key, action_type, target_module,
       idempotency_key, status, payload, result_payload, error_message, attempts, executed_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11, $12)
     ON CONFLICT (organization_id, idempotency_key) WHERE idempotency_key IS NOT NULL
     DO NOTHING
     RETURNING *`,
    [
      organizationId,
      data.workflowInstanceId,
      data.eventKey,
      data.actionType,
      data.targetModule || 'workflow',
      data.idempotencyKey || null,
      data.status || 'COMPLETED',
      JSON.stringify(data.payload || {}),
      JSON.stringify(data.resultPayload || {}),
      data.errorMessage || null,
      data.attempts || 1,
      data.executedAt || new Date().toISOString()
    ]
  );
  return res.rows[0] || null;
}

async function listActionExecutions(client, organizationId, instanceId) {
  const res = await client.query(
    `SELECT * FROM workflow_action_executions
     WHERE organization_id = $1 AND workflow_instance_id = $2
     ORDER BY created_at ASC`,
    [organizationId, instanceId]
  );
  return res.rows;
}

module.exports = {
  verifyOrgHierarchyTargets,
  verifyActiveMemberInOrg,
  getActorRoleCodesInOrg,
  findUsersWithRoleInOrg,
  listDefinitions,
  findDefinitionById,
  findDefinitionByKeyOrEntity,
  listVersionsForDefinition,
  findVersionById,
  insertDefinition,
  insertVersion,
  activatePublishedVersion,
  listAuthorityLimits,
  insertAuthorityLimit,
  listDelegations,
  insertDelegation,
  revokeDelegation,
  listActiveDelegationsForDelegate,
  listInstances,
  findInstanceById,
  findLatestInstanceForEntity,
  insertInstance,
  updateInstanceState,
  insertApprovalRequests,
  listApprovalRequestsForInstance,
  findApprovalRequestById,
  listApprovalInbox,
  updateApprovalRequest,
  listOverduePendingApprovals,
  insertHistoryEvent,
  listHistoryEvents,
  recordActionExecution,
  listActionExecutions
};
