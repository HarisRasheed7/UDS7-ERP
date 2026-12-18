'use strict';

async function listBankTransactions(client, organizationId, query = {}) {
  const conditions = ['bt.organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (query.bankAccountId) {
    conditions.push(`bt.bank_account_id = $${idx++}`);
    params.push(query.bankAccountId);
  }
  if (query.txType) {
    conditions.push(`bt.tx_type = $${idx++}`);
    params.push(query.txType);
  }
  if (query.status) {
    conditions.push(`bt.status = $${idx++}`);
    params.push(query.status);
  }
  if (query.isReconciled !== undefined) {
    conditions.push(`bt.is_reconciled = $${idx++}`);
    params.push(query.isReconciled);
  }
  if (query.q) {
    conditions.push(
      `(bt.tx_number ILIKE $${idx} OR COALESCE(bt.reference_number, '') ILIKE $${idx} OR bt.description ILIKE $${idx})`
    );
    params.push(`%${query.q}%`);
    idx += 1;
  }

  const where = conditions.join(' AND ');
  const { rows: countRows } = await client.query(
    `SELECT COUNT(*)::int AS total FROM bank_transactions bt WHERE ${where}`,
    params
  );
  const total = countRows[0]?.total || 0;

  const limit = Number(query.limit || 50);
  const offset = Number(query.offset || 0);
  const { rows } = await client.query(
    `SELECT bt.*, ba.account_code AS bank_account_code, ba.account_name AS bank_account_name
     FROM bank_transactions bt
     LEFT JOIN bank_accounts ba ON ba.organization_id = bt.organization_id AND ba.id = bt.bank_account_id
     WHERE ${where}
     ORDER BY bt.tx_date DESC, bt.created_at DESC
     LIMIT $${idx++} OFFSET $${idx++}`,
    [...params, limit, offset]
  );

  return { items: rows, total, limit, offset };
}

async function findBankTransactionById(client, organizationId, txId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM bank_transactions WHERE organization_id = $1 AND id = $2${lock}`,
    [organizationId, txId]
  );
  return rows[0] || null;
}

async function findBankTransactionByIdempotencyKey(client, organizationId, idempotencyKey) {
  if (!idempotencyKey) return null;
  const { rows } = await client.query(
    `SELECT * FROM bank_transactions WHERE organization_id = $1 AND idempotency_key = $2`,
    [organizationId, idempotencyKey]
  );
  return rows[0] || null;
}

async function insertBankTransaction(client, data) {
  const { rows } = await client.query(
    `INSERT INTO bank_transactions (
       organization_id, company_id, branch_id, bank_account_id,
       tx_number, tx_type, direction, tx_date, value_date,
       currency_code, functional_currency, exchange_rate,
       amount, functional_amount, offset_gl_account_id,
       ar_receipt_id, ap_payment_id, payment_instrument_id, transfer_id, provider_event_id,
       reference_number, counterparty_name, description,
       status, idempotency_key, created_by, updated_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$26
     ) RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.bankAccountId,
      data.txNumber,
      data.txType,
      data.direction,
      data.txDate,
      data.valueDate || data.txDate,
      data.currencyCode || 'USD',
      data.functionalCurrency || 'USD',
      data.exchangeRate || '1.00000000',
      data.amount,
      data.functionalAmount,
      data.offsetGlAccountId || null,
      data.arReceiptId || null,
      data.apPaymentId || null,
      data.paymentInstrumentId || null,
      data.transferId || null,
      data.providerEventId || null,
      data.referenceNumber || null,
      data.counterpartyName || null,
      data.description,
      data.status || 'PENDING_APPROVAL',
      data.idempotencyKey || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function markBankTransactionPosted(
  client,
  organizationId,
  txId,
  { glJournalEntryId, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE bank_transactions
     SET status = 'POSTED',
         gl_journal_entry_id = $3::uuid,
         approved_by = COALESCE(approved_by, $4::uuid),
         approved_at = COALESCE(approved_at, NOW()),
         posted_by = $4::uuid,
         posted_at = NOW(),
         updated_by = $4::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, txId, glJournalEntryId || null, actorUserId || null]
  );
  return rows[0] || null;
}

async function markBankTransactionReversed(
  client,
  organizationId,
  txId,
  { reversalJournalEntryId, reversalReason, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE bank_transactions
     SET status = 'REVERSED',
         reversal_journal_entry_id = $3::uuid,
         reversal_reason = $4,
         reversed_by = $5::uuid,
         reversed_at = NOW(),
         updated_by = $5::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, txId, reversalJournalEntryId || null, reversalReason, actorUserId || null]
  );
  return rows[0] || null;
}

async function markBankTransactionsReconciledStatus(
  client,
  organizationId,
  txIds,
  { isReconciled, reconciliationId }
) {
  if (!txIds || txIds.length === 0) return [];
  const { rows } = await client.query(
    `UPDATE bank_transactions
     SET is_reconciled = $3::boolean,
         reconciliation_id = CASE WHEN $3::boolean THEN $4::uuid ELSE NULL END,
         reconciled_at = CASE WHEN $3::boolean THEN NOW() ELSE NULL END,
         version = version + 1
     WHERE organization_id = $1 AND id = ANY($2::uuid[])
     RETURNING *`,
    [organizationId, txIds, isReconciled, reconciliationId || null]
  );
  return rows;
}

async function listPostedTransactionsForAccount(
  client,
  organizationId,
  bankAccountId,
  { asOfDate = null, unreconciledOnly = false } = {}
) {
  const conditions = ['organization_id = $1', 'bank_account_id = $2', "status = 'POSTED'"];
  const params = [organizationId, bankAccountId];
  let idx = 3;

  if (asOfDate) {
    conditions.push(`tx_date <= $${idx++}`);
    params.push(asOfDate);
  }
  if (unreconciledOnly) {
    conditions.push('is_reconciled = FALSE');
  }

  const { rows } = await client.query(
    `SELECT * FROM bank_transactions
     WHERE ${conditions.join(' AND ')}
     ORDER BY tx_date ASC, created_at ASC`,
    params
  );
  return rows;
}

async function listBankTransfers(client, organizationId, query = {}) {
  const limit = Number(query.limit || 50);
  const offset = Number(query.offset || 0);
  const { rows: countRows } = await client.query(
    `SELECT COUNT(*)::int AS total FROM bank_transfers WHERE organization_id = $1`,
    [organizationId]
  );
  const { rows } = await client.query(
    `SELECT tr.*,
            fa.account_code AS from_account_code, fa.account_name AS from_account_name,
            ta.account_code AS to_account_code, ta.account_name AS to_account_name
     FROM bank_transfers tr
     LEFT JOIN bank_accounts fa ON fa.organization_id = tr.organization_id AND fa.id = tr.from_bank_account_id
     LEFT JOIN bank_accounts ta ON ta.organization_id = tr.organization_id AND ta.id = tr.to_bank_account_id
     WHERE tr.organization_id = $1
     ORDER BY tr.transfer_date DESC, tr.created_at DESC
     LIMIT $2 OFFSET $3`,
    [organizationId, limit, offset]
  );
  return { items: rows, total: countRows[0]?.total || 0, limit, offset };
}

async function findBankTransferById(client, organizationId, transferId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM bank_transfers WHERE organization_id = $1 AND id = $2${lock}`,
    [organizationId, transferId]
  );
  return rows[0] || null;
}

async function findBankTransferByIdempotencyKey(client, organizationId, idempotencyKey) {
  if (!idempotencyKey) return null;
  const { rows } = await client.query(
    `SELECT * FROM bank_transfers WHERE organization_id = $1 AND idempotency_key = $2`,
    [organizationId, idempotencyKey]
  );
  return rows[0] || null;
}

async function insertBankTransfer(client, data) {
  const { rows } = await client.query(
    `INSERT INTO bank_transfers (
       organization_id, company_id, branch_id, transfer_number,
       from_bank_account_id, to_bank_account_id, transfer_date,
       currency_code, amount, fee_amount, fee_gl_account_id,
       reference_number, memo, status, idempotency_key, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
     RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.transferNumber,
      data.fromBankAccountId,
      data.toBankAccountId,
      data.transferDate,
      data.currencyCode || 'USD',
      data.amount,
      data.feeAmount || '0.0000',
      data.feeGlAccountId || null,
      data.referenceNumber || null,
      data.memo || null,
      data.status || 'PENDING_APPROVAL',
      data.idempotencyKey || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function markBankTransferPosted(
  client,
  organizationId,
  transferId,
  { outflowTxId, inflowTxId, glJournalEntryId, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE bank_transfers
     SET status = 'POSTED',
         outflow_tx_id = $3::uuid,
         inflow_tx_id = $4::uuid,
         gl_journal_entry_id = $5::uuid,
         approved_by = $6::uuid,
         approved_at = NOW(),
         posted_by = $6::uuid,
         posted_at = NOW(),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      transferId,
      outflowTxId,
      inflowTxId,
      glJournalEntryId || null,
      actorUserId || null
    ]
  );
  return rows[0] || null;
}

async function markBankTransferReversed(
  client,
  organizationId,
  transferId,
  { reversalJournalEntryId, reversalReason, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE bank_transfers
     SET status = 'REVERSED',
         reversal_journal_entry_id = $3::uuid,
         reversal_reason = $4,
         reversed_by = $5::uuid,
         reversed_at = NOW(),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      transferId,
      reversalJournalEntryId || null,
      reversalReason,
      actorUserId || null
    ]
  );
  return rows[0] || null;
}

async function listProviderEvents(client, organizationId, query = {}) {
  const conditions = ['organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (query.providerCode) {
    conditions.push(`provider_code = $${idx++}`);
    params.push(query.providerCode);
  }
  if (query.processingStatus) {
    conditions.push(`processing_status = $${idx++}`);
    params.push(query.processingStatus);
  }

  const where = conditions.join(' AND ');
  const { rows: countRows } = await client.query(
    `SELECT COUNT(*)::int AS total FROM payment_provider_events WHERE ${where}`,
    params
  );
  const limit = Number(query.limit || 50);
  const offset = Number(query.offset || 0);
  const { rows } = await client.query(
    `SELECT * FROM payment_provider_events
     WHERE ${where}
     ORDER BY created_at DESC
     LIMIT $${idx++} OFFSET $${idx++}`,
    [...params, limit, offset]
  );
  return { items: rows, total: countRows[0]?.total || 0, limit, offset };
}

async function findProviderEventById(client, organizationId, eventId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM payment_provider_events WHERE organization_id = $1 AND id = $2${lock}`,
    [organizationId, eventId]
  );
  return rows[0] || null;
}

async function findProviderEventByExternalId(
  client,
  organizationId,
  providerCode,
  externalEventId
) {
  const { rows } = await client.query(
    `SELECT * FROM payment_provider_events
     WHERE organization_id = $1 AND provider_code = $2 AND external_event_id = $3`,
    [organizationId, providerCode, externalEventId]
  );
  return rows[0] || null;
}

async function insertProviderEvent(client, data) {
  const { rows } = await client.query(
    `INSERT INTO payment_provider_events (
       organization_id, provider_code, external_event_id, event_type,
       bank_account_id, settlement_direction, target_subledger,
       target_customer_id, target_supplier_id, target_ar_receipt_id, target_ap_payment_id,
       currency_code, amount, event_date, signature_verified,
       raw_payload_hash, processing_status, idempotency_key, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
     RETURNING *`,
    [
      data.organizationId,
      data.providerCode,
      data.externalEventId,
      data.eventType,
      data.bankAccountId || null,
      data.settlementDirection || 'INFLOW',
      data.targetSubledger || 'NONE',
      data.targetCustomerId || null,
      data.targetSupplierId || null,
      data.targetArReceiptId || null,
      data.targetApPaymentId || null,
      data.currencyCode || 'USD',
      data.amount,
      data.eventDate,
      data.signatureVerified !== false,
      data.rawPayloadHash,
      data.processingStatus || 'RECEIVED',
      data.idempotencyKey || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function updateProviderEventStatus(
  client,
  organizationId,
  eventId,
  {
    processingStatus,
    bankTxId = undefined,
    targetArReceiptId = undefined,
    targetApPaymentId = undefined,
    errorMessage = null,
    incrementRetry = false
  }
) {
  const { rows } = await client.query(
    `UPDATE payment_provider_events
     SET processing_status = $3::varchar,
         bank_tx_id = COALESCE($4::uuid, bank_tx_id),
         target_ar_receipt_id = COALESCE($5::uuid, target_ar_receipt_id),
         target_ap_payment_id = COALESCE($6::uuid, target_ap_payment_id),
         error_message = $7::text,
         retry_count = retry_count + CASE WHEN $8::boolean THEN 1 ELSE 0 END,
         processed_at = CASE WHEN $3::varchar = 'PROCESSED' THEN NOW() ELSE processed_at END,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      eventId,
      processingStatus,
      bankTxId ?? null,
      targetArReceiptId ?? null,
      targetApPaymentId ?? null,
      errorMessage,
      incrementRetry
    ]
  );
  return rows[0] || null;
}

module.exports = {
  listBankTransactions,
  findBankTransactionById,
  findBankTransactionByIdempotencyKey,
  insertBankTransaction,
  markBankTransactionPosted,
  markBankTransactionReversed,
  markBankTransactionsReconciledStatus,
  listPostedTransactionsForAccount,
  listBankTransfers,
  findBankTransferById,
  findBankTransferByIdempotencyKey,
  insertBankTransfer,
  markBankTransferPosted,
  markBankTransferReversed,
  listProviderEvents,
  findProviderEventById,
  findProviderEventByExternalId,
  insertProviderEvent,
  updateProviderEventStatus
};
