'use strict';

function buildLimitOffset(query = {}) {
  const limit = Math.min(200, Math.max(1, Number.parseInt(query.limit, 10) || 50));
  const offset = Math.max(0, Number.parseInt(query.offset, 10) || 0);
  return { limit, offset };
}

async function runPagedSelect(client, { fromClause, whereSql, params, orderBy, query }) {
  const { limit, offset } = buildLimitOffset(query);
  const countRes = await client.query(
    `SELECT COUNT(*)::int AS total FROM ${fromClause} WHERE ${whereSql}`,
    params
  );
  const { rows } = await client.query(
    `SELECT * FROM ${fromClause} WHERE ${whereSql} ORDER BY ${orderBy} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );
  return { items: rows, total: countRes.rows[0].total, limit, offset };
}

async function listHardwareProfiles(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['organization_id = $1'];
  if (query.status) {
    params.push(query.status);
    where.push(`status = $${params.length}`);
  }
  if (query.warehouseId) {
    params.push(query.warehouseId);
    where.push(`warehouse_id = $${params.length}`);
  }
  return runPagedSelect(client, {
    fromClause: 'pos_hardware_profiles',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'created_at DESC',
    query
  });
}

async function findHardwareProfileById(client, organizationId, profileId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM pos_hardware_profiles WHERE organization_id = $1 AND id = $2${lock}`,
    [organizationId, profileId]
  );
  return rows[0] || null;
}

async function insertHardwareProfile(client, data) {
  const { rows } = await client.query(
    `INSERT INTO pos_hardware_profiles (
       organization_id, company_id, branch_id, warehouse_id, profile_code, name,
       receipt_paper_width, printer_fallback_mode, auto_cut_receipt, open_drawer_on_cash,
       drawer_kick_pulse_ms, barcode_prefix_strip, barcode_suffix_strip,
       enable_variable_weight_barcode, weight_unit_default, terminal_timeout_ms,
       max_print_retries, created_by, updated_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$18
     ) RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.warehouseId || null,
      data.profileCode,
      data.name,
      data.receiptPaperWidth,
      data.printerFallbackMode,
      data.autoCutReceipt,
      data.openDrawerOnCash,
      data.drawerKickPulseMs,
      data.barcodePrefixStrip || null,
      data.barcodeSuffixStrip || null,
      data.enableVariableWeightBarcode,
      data.weightUnitDefault,
      data.terminalTimeoutMs,
      data.maxPrintRetries,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function updateHardwareProfile(client, organizationId, profileId, data) {
  const { rows } = await client.query(
    `UPDATE pos_hardware_profiles
     SET name = COALESCE($3, name),
         receipt_paper_width = COALESCE($4, receipt_paper_width),
         printer_fallback_mode = COALESCE($5, printer_fallback_mode),
         auto_cut_receipt = COALESCE($6, auto_cut_receipt),
         open_drawer_on_cash = COALESCE($7, open_drawer_on_cash),
         drawer_kick_pulse_ms = COALESCE($8, drawer_kick_pulse_ms),
         barcode_prefix_strip = COALESCE($9, barcode_prefix_strip),
         barcode_suffix_strip = COALESCE($10, barcode_suffix_strip),
         enable_variable_weight_barcode = COALESCE($11, enable_variable_weight_barcode),
         weight_unit_default = COALESCE($12, weight_unit_default),
         terminal_timeout_ms = COALESCE($13, terminal_timeout_ms),
         max_print_retries = COALESCE($14, max_print_retries),
         status = COALESCE($15, status),
         updated_by = $16,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      profileId,
      data.name ?? null,
      data.receiptPaperWidth ?? null,
      data.printerFallbackMode ?? null,
      data.autoCutReceipt ?? null,
      data.openDrawerOnCash ?? null,
      data.drawerKickPulseMs ?? null,
      data.barcodePrefixStrip === undefined ? null : data.barcodePrefixStrip,
      data.barcodeSuffixStrip === undefined ? null : data.barcodeSuffixStrip,
      data.enableVariableWeightBarcode ?? null,
      data.weightUnitDefault ?? null,
      data.terminalTimeoutMs ?? null,
      data.maxPrintRetries ?? null,
      data.status ?? null,
      data.actorUserId || null
    ]
  );
  return rows[0] || null;
}

async function listHardwareDevices(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['organization_id = $1'];
  if (query.registerId) {
    params.push(query.registerId);
    where.push(`register_id = $${params.length}`);
  }
  if (query.deviceType) {
    params.push(query.deviceType);
    where.push(`device_type = $${params.length}`);
  }
  if (query.status) {
    params.push(query.status);
    where.push(`status = $${params.length}`);
  }
  return runPagedSelect(client, {
    fromClause: 'pos_hardware_devices',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'is_primary DESC, device_type ASC, created_at DESC',
    query
  });
}

async function findHardwareDeviceById(client, organizationId, deviceId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM pos_hardware_devices WHERE organization_id = $1 AND id = $2${lock}`,
    [organizationId, deviceId]
  );
  return rows[0] || null;
}

async function findPrimaryDeviceForRegister(client, organizationId, registerId, deviceType) {
  const { rows } = await client.query(
    `SELECT *
     FROM pos_hardware_devices
     WHERE organization_id = $1 AND register_id = $2 AND device_type = $3
     ORDER BY is_primary DESC, updated_at DESC
     LIMIT 1`,
    [organizationId, registerId, deviceType]
  );
  return rows[0] || null;
}

async function insertHardwareDevice(client, data) {
  const { rows } = await client.query(
    `INSERT INTO pos_hardware_devices (
       organization_id, register_id, profile_id, device_code, name,
       device_type, driver_protocol, endpoint_uri, simulator_mode, status,
       is_primary, capabilities, created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$13)
     RETURNING *`,
    [
      data.organizationId,
      data.registerId,
      data.profileId || null,
      data.deviceCode,
      data.name,
      data.deviceType,
      data.driverProtocol,
      data.endpointUri || null,
      data.simulatorMode || 'HEALTHY',
      data.status || 'ONLINE',
      data.isPrimary !== undefined ? data.isPrimary : true,
      JSON.stringify(data.capabilities || {}),
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function updateHardwareDevice(client, organizationId, deviceId, data) {
  const { rows } = await client.query(
    `UPDATE pos_hardware_devices
     SET profile_id = COALESCE($3, profile_id),
         name = COALESCE($4, name),
         driver_protocol = COALESCE($5, driver_protocol),
         endpoint_uri = COALESCE($6, endpoint_uri),
         simulator_mode = COALESCE($7, simulator_mode),
         status = COALESCE($8, status),
         is_primary = COALESCE($9, is_primary),
         capabilities = COALESCE($10::jsonb, capabilities),
         last_diagnostic_json = COALESCE($11::jsonb, last_diagnostic_json),
         last_heartbeat_at = COALESCE($12, last_heartbeat_at),
         updated_by = $13,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      deviceId,
      data.profileId === undefined ? null : data.profileId,
      data.name ?? null,
      data.driverProtocol ?? null,
      data.endpointUri === undefined ? null : data.endpointUri,
      data.simulatorMode ?? null,
      data.status ?? null,
      data.isPrimary ?? null,
      data.capabilities ? JSON.stringify(data.capabilities) : null,
      data.lastDiagnosticJson ? JSON.stringify(data.lastDiagnosticJson) : null,
      data.lastHeartbeatAt ?? null,
      data.actorUserId || null
    ]
  );
  return rows[0] || null;
}

async function insertDiagnosticLog(client, data) {
  const { rows } = await client.query(
    `INSERT INTO pos_hardware_diagnostic_logs (
       organization_id, device_id, register_id, device_type, test_type,
       outcome, latency_ms, simulator_mode, summary, details, executed_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)
     RETURNING *`,
    [
      data.organizationId,
      data.deviceId || null,
      data.registerId,
      data.deviceType,
      data.testType,
      data.outcome,
      data.latencyMs,
      data.simulatorMode || null,
      data.summary,
      JSON.stringify(data.details || {}),
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function listDiagnosticLogs(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['organization_id = $1'];
  if (query.registerId) {
    params.push(query.registerId);
    where.push(`register_id = $${params.length}`);
  }
  if (query.deviceType) {
    params.push(query.deviceType);
    where.push(`device_type = $${params.length}`);
  }
  return runPagedSelect(client, {
    fromClause: 'pos_hardware_diagnostic_logs',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'sequence_no DESC',
    query
  });
}

async function insertPrintJob(client, data) {
  const { rows } = await client.query(
    `INSERT INTO pos_print_jobs (
       organization_id, register_id, session_id, transaction_id, device_id,
       job_number, document_type, payload_format, rendered_payload, fallback_html,
       status, retry_count, max_retries, fallback_channel, last_error,
       idempotency_key, requested_by, printed_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
     RETURNING *`,
    [
      data.organizationId,
      data.registerId,
      data.sessionId || null,
      data.transactionId || null,
      data.deviceId || null,
      data.jobNumber,
      data.documentType,
      data.payloadFormat,
      data.renderedPayload,
      data.fallbackHtml || null,
      data.status,
      data.retryCount || 0,
      data.maxRetries ?? 3,
      data.fallbackChannel || null,
      data.lastError || null,
      data.idempotencyKey || null,
      data.actorUserId || null,
      data.printedAt || null
    ]
  );
  return rows[0];
}

async function findPrintJobById(client, organizationId, jobId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM pos_print_jobs WHERE organization_id = $1 AND id = $2${lock}`,
    [organizationId, jobId]
  );
  return rows[0] || null;
}

async function updatePrintJob(client, organizationId, jobId, data) {
  const { rows } = await client.query(
    `UPDATE pos_print_jobs
     SET status = COALESCE($3, status),
         retry_count = COALESCE($4, retry_count),
         fallback_channel = COALESCE($5, fallback_channel),
         last_error = $6,
         printed_at = COALESCE($7, printed_at),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      jobId,
      data.status ?? null,
      data.retryCount ?? null,
      data.fallbackChannel ?? null,
      data.lastError ?? null,
      data.printedAt ?? null
    ]
  );
  return rows[0] || null;
}

async function listPrintJobs(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['organization_id = $1'];
  if (query.registerId) {
    params.push(query.registerId);
    where.push(`register_id = $${params.length}`);
  }
  if (query.status) {
    params.push(query.status);
    where.push(`status = $${params.length}`);
  }
  return runPagedSelect(client, {
    fromClause: 'pos_print_jobs',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'created_at DESC',
    query
  });
}

async function insertDrawerKick(client, data) {
  const { rows } = await client.query(
    `INSERT INTO pos_drawer_kicks (
       organization_id, register_id, session_id, device_id, transaction_id,
       trigger_reason, kick_status, audit_note, failure_reason, authorized_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     RETURNING *`,
    [
      data.organizationId,
      data.registerId,
      data.sessionId || null,
      data.deviceId || null,
      data.transactionId || null,
      data.triggerReason,
      data.kickStatus,
      data.auditNote || null,
      data.failureReason || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function listDrawerKicks(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['organization_id = $1'];
  if (query.registerId) {
    params.push(query.registerId);
    where.push(`register_id = $${params.length}`);
  }
  return runPagedSelect(client, {
    fromClause: 'pos_drawer_kicks',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'occurred_at DESC',
    query
  });
}

async function insertPaymentTerminalIntent(client, data) {
  const { rows } = await client.query(
    `INSERT INTO pos_payment_terminal_intents (
       organization_id, register_id, session_id, device_id, transaction_id,
       intent_number, intent_type, requested_amount, approved_amount, currency_code,
       status, auth_code, card_brand, card_last4, failure_reason,
       idempotency_key, initiated_by, processed_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
     RETURNING *`,
    [
      data.organizationId,
      data.registerId,
      data.sessionId || null,
      data.deviceId || null,
      data.transactionId || null,
      data.intentNumber,
      data.intentType,
      data.requestedAmount,
      data.approvedAmount || '0.0000',
      data.currencyCode || 'USD',
      data.status,
      data.authCode || null,
      data.cardBrand || null,
      data.cardLast4 || null,
      data.failureReason || null,
      data.idempotencyKey || null,
      data.actorUserId || null,
      data.processedAt || null
    ]
  );
  return rows[0];
}

async function findPaymentTerminalIntentById(client, organizationId, intentId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM pos_payment_terminal_intents WHERE organization_id = $1 AND id = $2${lock}`,
    [organizationId, intentId]
  );
  return rows[0] || null;
}

async function updatePaymentTerminalIntentStatus(client, organizationId, intentId, data) {
  const { rows } = await client.query(
    `UPDATE pos_payment_terminal_intents
     SET status = $3,
         failure_reason = COALESCE($4, failure_reason),
         processed_at = COALESCE($5, processed_at),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, intentId, data.status, data.failureReason ?? null, data.processedAt ?? null]
  );
  return rows[0] || null;
}

async function listPaymentTerminalIntents(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['organization_id = $1'];
  if (query.registerId) {
    params.push(query.registerId);
    where.push(`register_id = $${params.length}`);
  }
  if (query.status) {
    params.push(query.status);
    where.push(`status = $${params.length}`);
  }
  return runPagedSelect(client, {
    fromClause: 'pos_payment_terminal_intents',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'created_at DESC',
    query
  });
}

async function findSessionsForStoreDay(client, organizationId, filters = {}) {
  const params = [organizationId, filters.businessDate];
  const where = ['s.organization_id = $1', `DATE(s.opened_at AT TIME ZONE 'UTC') = $2::date`];
  if (filters.warehouseId) {
    params.push(filters.warehouseId);
    where.push(`r.warehouse_id = $${params.length}`);
  }
  if (filters.branchId) {
    params.push(filters.branchId);
    where.push(`s.branch_id = $${params.length}`);
  }
  if (filters.companyId) {
    params.push(filters.companyId);
    where.push(`s.company_id = $${params.length}`);
  }

  const { rows } = await client.query(
    `SELECT s.*, r.register_code, r.warehouse_id
     FROM pos_sessions s
     INNER JOIN pos_registers r ON r.organization_id = s.organization_id AND r.id = s.register_id
     WHERE ${where.join(' AND ')}
     ORDER BY s.opened_at ASC`,
    params
  );
  return rows;
}

async function listPaymentsForSessions(client, organizationId, sessionIds) {
  if (!sessionIds || sessionIds.length === 0) return [];
  const { rows } = await client.query(
    `SELECT p.payment_method, p.amount AS net_settled_amount
     FROM pos_payments p
     INNER JOIN pos_transactions t
       ON t.organization_id = p.organization_id AND t.id = p.transaction_id
     WHERE p.organization_id = $1
       AND t.session_id = ANY($2::uuid[])
       AND t.status != 'VOIDED'
       AND p.status = 'CAPTURED'`,
    [organizationId, sessionIds]
  );
  return rows;
}

async function insertStoreDayClose(client, data) {
  const { rows } = await client.query(
    `INSERT INTO pos_store_day_closes (
       organization_id, company_id, branch_id, warehouse_id, store_close_number,
       business_date, register_count, session_count, open_session_count,
       total_sales_gross, total_refunds_gross, expected_cash_total,
       counted_cash_total, variance_total, tender_breakdown_json, session_ids_json,
       status, notes, submitted_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16::jsonb,$17,$18,$19)
     RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.warehouseId || null,
      data.storeCloseNumber,
      data.businessDate,
      data.registerCount,
      data.sessionCount,
      data.openSessionCount,
      data.totalSalesGross,
      data.totalRefundsGross,
      data.expectedCashTotal,
      data.countedCashTotal,
      data.varianceTotal,
      JSON.stringify(data.tenderBreakdown || {}),
      JSON.stringify(data.sessionIds || []),
      data.status || 'SUBMITTED',
      data.notes || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function findStoreDayCloseById(client, organizationId, closeId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM pos_store_day_closes WHERE organization_id = $1 AND id = $2${lock}`,
    [organizationId, closeId]
  );
  return rows[0] || null;
}

async function reconcileStoreDayCloseRow(client, organizationId, closeId, data) {
  const { rows } = await client.query(
    `UPDATE pos_store_day_closes
     SET status = 'RECONCILED',
         reconciliation_notes = COALESCE($3, reconciliation_notes),
         reconciled_by = $4,
         reconciled_at = NOW(),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, closeId, data.reconciliationNotes || null, data.actorUserId || null]
  );
  return rows[0] || null;
}

async function listStoreDayCloses(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['organization_id = $1'];
  if (query.warehouseId) {
    params.push(query.warehouseId);
    where.push(`warehouse_id = $${params.length}`);
  }
  if (query.businessDate) {
    params.push(query.businessDate);
    where.push(`business_date = $${params.length}::date`);
  }
  if (query.status) {
    params.push(query.status);
    where.push(`status = $${params.length}`);
  }
  return runPagedSelect(client, {
    fromClause: 'pos_store_day_closes',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'business_date DESC, created_at DESC',
    query
  });
}

module.exports = {
  listHardwareProfiles,
  findHardwareProfileById,
  insertHardwareProfile,
  updateHardwareProfile,
  listHardwareDevices,
  findHardwareDeviceById,
  findPrimaryDeviceForRegister,
  insertHardwareDevice,
  updateHardwareDevice,
  insertDiagnosticLog,
  listDiagnosticLogs,
  insertPrintJob,
  findPrintJobById,
  updatePrintJob,
  listPrintJobs,
  insertDrawerKick,
  listDrawerKicks,
  insertPaymentTerminalIntent,
  findPaymentTerminalIntentById,
  updatePaymentTerminalIntentStatus,
  listPaymentTerminalIntents,
  findSessionsForStoreDay,
  listPaymentsForSessions,
  insertStoreDayClose,
  findStoreDayCloseById,
  reconcileStoreDayCloseRow,
  listStoreDayCloses
};
