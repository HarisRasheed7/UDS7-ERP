'use strict';

function buildPaginationOffset(query = {}) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(query.pageSize, 10) || 25));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

async function findSupplierById(client, organizationId, supplierId) {
  const { rows } = await client.query(
    `SELECT s.*, pt.code AS payment_term_code, pt.name AS payment_term_name
     FROM suppliers s
     LEFT JOIN payment_terms pt ON pt.organization_id = s.organization_id AND pt.id = s.payment_term_id
     WHERE s.organization_id = $1 AND s.id = $2`,
    [organizationId, supplierId]
  );
  return rows[0] || null;
}

async function findGovernanceBySupplierId(
  client,
  organizationId,
  supplierId,
  { forUpdate = false } = {}
) {
  const { rows } = await client.query(
    `SELECT *
     FROM supplier_governance_profiles
     WHERE organization_id = $1 AND supplier_id = $2
     ${forUpdate ? 'FOR UPDATE' : ''}`,
    [organizationId, supplierId]
  );
  return rows[0] || null;
}

async function ensureGovernanceProfile(client, organizationId, supplierId, actorUserId = null) {
  const existing = await findGovernanceBySupplierId(client, organizationId, supplierId);
  if (existing) return existing;

  const { rows } = await client.query(
    `INSERT INTO supplier_governance_profiles (
       organization_id, supplier_id, onboarding_status, created_by, updated_by
     ) VALUES ($1, $2, 'DRAFT', $3, $3)
     ON CONFLICT (organization_id, supplier_id) DO NOTHING
     RETURNING *`,
    [organizationId, supplierId, actorUserId]
  );
  if (rows[0]) return rows[0];
  return findGovernanceBySupplierId(client, organizationId, supplierId);
}

async function updateGovernanceProfile(client, { organizationId, supplierId, fields = {} }) {
  const sets = ['version = version + 1'];
  const params = [organizationId, supplierId];
  let idx = 3;

  const map = {
    onboardingStatus: 'onboarding_status',
    riskTier: 'risk_tier',
    creditLimit: 'credit_limit',
    creditHold: 'credit_hold',
    holdReason: 'hold_reason',
    onHoldAt: 'on_hold_at',
    onHoldBy: 'on_hold_by',
    bankName: 'bank_name',
    bankAccountName: 'bank_account_name',
    bankAccountNumber: 'bank_account_number',
    bankRoutingCode: 'bank_routing_code',
    iban: 'iban',
    swiftCode: 'swift_code',
    withholdingTaxRatePct: 'withholding_tax_rate_pct',
    taxExempt: 'tax_exempt',
    submittedBy: 'submitted_by',
    submittedAt: 'submitted_at',
    approvedBy: 'approved_by',
    approvedAt: 'approved_at',
    decisionReason: 'decision_reason',
    updatedBy: 'updated_by'
  };

  for (const [k, v] of Object.entries(fields)) {
    if (map[k] && v !== undefined) {
      sets.push(`${map[k]} = $${idx++}`);
      params.push(v);
    }
  }

  const { rows } = await client.query(
    `UPDATE supplier_governance_profiles
     SET ${sets.join(', ')}
     WHERE organization_id = $1 AND supplier_id = $2
     RETURNING *`,
    params
  );
  return rows[0] || null;
}

async function listSuppliersWithGovernance(client, organizationId, query = {}) {
  const { page, pageSize, offset } = buildPaginationOffset(query);
  const conditions = ['s.organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (query.status) {
    conditions.push(`s.status = $${idx++}`);
    params.push(query.status);
  }
  if (query.onboardingStatus) {
    conditions.push(`COALESCE(g.onboarding_status, 'DRAFT') = $${idx++}`);
    params.push(query.onboardingStatus);
  }
  if (typeof query.creditHold === 'boolean') {
    conditions.push(`COALESCE(g.credit_hold, FALSE) = $${idx++}`);
    params.push(query.creditHold);
  }
  if (query.q) {
    conditions.push(
      `(s.supplier_code ILIKE $${idx} OR s.name ILIKE $${idx} OR s.email ILIKE $${idx})`
    );
    params.push(`%${query.q.trim()}%`);
    idx++;
  }

  const whereSql = conditions.join(' AND ');
  const countRes = await client.query(
    `SELECT COUNT(*)::int AS total
     FROM suppliers s
     LEFT JOIN supplier_governance_profiles g
       ON g.organization_id = s.organization_id AND g.supplier_id = s.id
     WHERE ${whereSql}`,
    params
  );
  const totalItems = countRes.rows[0]?.total || 0;

  params.push(pageSize, offset);
  const { rows } = await client.query(
    `SELECT s.*,
            pt.code AS payment_term_code,
            pt.name AS payment_term_name,
            g.onboarding_status,
            g.risk_tier,
            g.credit_hold
     FROM suppliers s
     LEFT JOIN payment_terms pt
       ON pt.organization_id = s.organization_id AND pt.id = s.payment_term_id
     LEFT JOIN supplier_governance_profiles g
       ON g.organization_id = s.organization_id AND g.supplier_id = s.id
     WHERE ${whereSql}
     ORDER BY s.name ASC
     LIMIT $${idx++} OFFSET $${idx}`,
    params
  );

  return { rows, page, pageSize, totalItems };
}

async function findSupplierDuplicateCandidates(client, organizationId, criteria = {}) {
  const checks = [];
  const params = [organizationId];
  let idx = 2;

  if (criteria.supplierCode) {
    checks.push(`LOWER(TRIM(s.supplier_code)) = LOWER(TRIM($${idx++}))`);
    params.push(criteria.supplierCode);
  }
  if (criteria.name) {
    checks.push(`LOWER(TRIM(s.name)) = LOWER(TRIM($${idx++}))`);
    params.push(criteria.name);
  }
  if (criteria.taxNumber) {
    checks.push(
      `(s.tax_number IS NOT NULL AND LOWER(TRIM(s.tax_number)) = LOWER(TRIM($${idx++})))`
    );
    params.push(criteria.taxNumber);
  }
  if (criteria.email) {
    checks.push(`(s.email IS NOT NULL AND LOWER(TRIM(s.email)) = LOWER(TRIM($${idx++})))`);
    params.push(criteria.email);
  }
  if (criteria.iban) {
    checks.push(
      `(g.iban IS NOT NULL AND UPPER(REPLACE(TRIM(g.iban), ' ', '')) = UPPER(REPLACE(TRIM($${idx++}), ' ', '')))`
    );
    params.push(criteria.iban);
  }
  if (criteria.bankAccountNumber) {
    checks.push(
      `(g.bank_account_number IS NOT NULL AND LOWER(TRIM(g.bank_account_number)) = LOWER(TRIM($${idx++})))`
    );
    params.push(criteria.bankAccountNumber);
  }

  if (checks.length === 0) return [];

  let excludeClause = '';
  if (criteria.excludeSupplierId) {
    excludeClause = ` AND s.id <> $${idx++}`;
    params.push(criteria.excludeSupplierId);
  }

  const { rows } = await client.query(
    `SELECT s.id, s.supplier_code, s.name, s.tax_number, s.email, s.status,
            g.iban, g.bank_account_number
     FROM suppliers s
     LEFT JOIN supplier_governance_profiles g
       ON g.organization_id = s.organization_id AND g.supplier_id = s.id
     WHERE s.organization_id = $1
       AND s.status <> 'ARCHIVED'
       ${excludeClause}
       AND (${checks.join(' OR ')})
     LIMIT 20`,
    params
  );
  return rows;
}

async function listSupplierContacts(client, organizationId, supplierId) {
  const { rows } = await client.query(
    `SELECT mc.*, pc.role_label, pc.is_primary
     FROM party_contacts pc
     INNER JOIN master_contacts mc
       ON mc.organization_id = pc.organization_id AND mc.id = pc.contact_id
     WHERE pc.organization_id = $1 AND pc.party_type = 'SUPPLIER' AND pc.party_id = $2
     ORDER BY pc.is_primary DESC, mc.created_at ASC`,
    [organizationId, supplierId]
  );
  return rows;
}

async function listSupplierAddresses(client, organizationId, supplierId) {
  const { rows } = await client.query(
    `SELECT ma.*, pa.is_default_billing, pa.is_default_shipping
     FROM party_addresses pa
     INNER JOIN master_addresses ma
       ON ma.organization_id = pa.organization_id AND ma.id = pa.address_id
     WHERE pa.organization_id = $1 AND pa.party_type = 'SUPPLIER' AND pa.party_id = $2
     ORDER BY pa.is_default_billing DESC, pa.is_default_shipping DESC, ma.created_at ASC`,
    [organizationId, supplierId]
  );
  return rows;
}

async function insertAndAttachContact(client, organizationId, supplierId, actorUserId, input) {
  const nameParts = String(input.fullName || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const firstName = nameParts[0] || 'Contact';
  const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : null;

  const { rows: contactRows } = await client.query(
    `INSERT INTO master_contacts (
       organization_id, first_name, last_name, full_name, email, phone, job_title, created_by, updated_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
     RETURNING *`,
    [
      organizationId,
      firstName,
      lastName,
      input.fullName,
      input.email || null,
      input.phone || null,
      input.jobTitle || null,
      actorUserId || null
    ]
  );
  const contact = contactRows[0];

  await client.query(
    `INSERT INTO party_contacts (
       organization_id, party_type, party_id, contact_id, role_label, is_primary
     ) VALUES ($1, 'SUPPLIER', $2, $3, $4, $5)`,
    [
      organizationId,
      supplierId,
      contact.id,
      input.roleLabel || 'COMMERCIAL',
      Boolean(input.isPrimary)
    ]
  );

  if (input.isPrimary) {
    await client.query(
      `UPDATE suppliers SET primary_contact_id = $3 WHERE organization_id = $1 AND id = $2`,
      [organizationId, supplierId, contact.id]
    );
  }

  return contact;
}

async function insertAndAttachAddress(client, organizationId, supplierId, actorUserId, input) {
  const { rows: addrRows } = await client.query(
    `INSERT INTO master_addresses (
       organization_id, label, address_type, line1, line2, city, state_province,
       postal_code, country_code, created_by, updated_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
     RETURNING *`,
    [
      organizationId,
      input.label,
      input.addressType || 'OFFICE',
      input.line1,
      input.line2 || null,
      input.city,
      input.stateProvince || null,
      input.postalCode || null,
      input.countryCode || 'US',
      actorUserId || null
    ]
  );
  const addr = addrRows[0];

  await client.query(
    `INSERT INTO party_addresses (
       organization_id, party_type, party_id, address_id, is_default_billing, is_default_shipping
     ) VALUES ($1, 'SUPPLIER', $2, $3, $4, $5)`,
    [
      organizationId,
      supplierId,
      addr.id,
      Boolean(input.isDefaultBilling),
      Boolean(input.isDefaultShipping)
    ]
  );

  return addr;
}

async function findProductAndUom(client, organizationId, productId, uomId = null) {
  const { rows: prodRows } = await client.query(
    `SELECT * FROM products WHERE organization_id = $1 AND id = $2`,
    [organizationId, productId]
  );
  const product = prodRows[0] || null;
  if (!product) return { product: null, uom: null };

  const targetUomId = uomId || product.default_uom_id;
  const { rows: uomRows } = await client.query(
    `SELECT * FROM units_of_measure WHERE organization_id = $1 AND id = $2`,
    [organizationId, targetUomId]
  );
  return { product, uom: uomRows[0] || null };
}

async function upsertSupplierCatalogItem(client, data) {
  const { rows } = await client.query(
    `INSERT INTO supplier_catalog_items (
       organization_id, supplier_id, product_id, variant_id, uom_id,
       supplier_sku, agreed_unit_price, currency_code, min_order_qty,
       contract_lead_time_days, is_preferred, effective_from, effective_to,
       status, notes, created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16)
     ON CONFLICT (
       organization_id,
       supplier_id,
       product_id,
       COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid),
       uom_id
     )
     WHERE status <> 'ARCHIVED'
     DO UPDATE SET
       supplier_sku = EXCLUDED.supplier_sku,
       agreed_unit_price = EXCLUDED.agreed_unit_price,
       currency_code = EXCLUDED.currency_code,
       min_order_qty = EXCLUDED.min_order_qty,
       contract_lead_time_days = EXCLUDED.contract_lead_time_days,
       is_preferred = EXCLUDED.is_preferred,
       effective_from = EXCLUDED.effective_from,
       effective_to = EXCLUDED.effective_to,
       status = EXCLUDED.status,
       notes = EXCLUDED.notes,
       version = supplier_catalog_items.version + 1,
       updated_by = EXCLUDED.updated_by
     RETURNING *`,
    [
      data.organizationId,
      data.supplierId,
      data.productId,
      data.variantId || null,
      data.uomId,
      data.supplierSku || null,
      data.agreedUnitPrice,
      data.currencyCode || 'USD',
      data.minOrderQty || '1.0000',
      data.contractLeadTimeDays || 0,
      Boolean(data.isPreferred),
      data.effectiveFrom || null,
      data.effectiveTo || null,
      data.status || 'ACTIVE',
      data.notes || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function listSupplierCatalogItems(client, organizationId, supplierId) {
  const { rows } = await client.query(
    `SELECT c.*, p.sku AS product_sku, p.name AS product_name, u.code AS uom_code
     FROM supplier_catalog_items c
     INNER JOIN products p ON p.organization_id = c.organization_id AND p.id = c.product_id
     INNER JOIN units_of_measure u ON u.organization_id = c.organization_id AND u.id = c.uom_id
     WHERE c.organization_id = $1 AND c.supplier_id = $2 AND c.status <> 'ARCHIVED'
     ORDER BY c.is_preferred DESC, p.sku ASC`,
    [organizationId, supplierId]
  );
  return rows;
}

async function insertComplianceDoc(client, data) {
  const { rows } = await client.query(
    `INSERT INTO supplier_compliance_documents (
       organization_id, supplier_id, document_id, doc_type, title,
       reference_number, issue_date, expiry_date, verification_status,
       notes, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     RETURNING *`,
    [
      data.organizationId,
      data.supplierId,
      data.documentId || null,
      data.docType,
      data.title,
      data.referenceNumber || null,
      data.issueDate || null,
      data.expiryDate || null,
      data.verificationStatus || 'PENDING',
      data.notes || null,
      data.createdBy || null
    ]
  );
  return rows[0];
}

async function findComplianceDocById(client, organizationId, docId) {
  const { rows } = await client.query(
    `SELECT * FROM supplier_compliance_documents WHERE organization_id = $1 AND id = $2`,
    [organizationId, docId]
  );
  return rows[0] || null;
}

async function verifyComplianceDoc(
  client,
  { organizationId, docId, verificationStatus, verifiedBy, notes = null }
) {
  const { rows } = await client.query(
    `UPDATE supplier_compliance_documents
     SET verification_status = $3,
         verified_by = $4,
         verified_at = NOW(),
         notes = COALESCE($5, notes)
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, docId, verificationStatus, verifiedBy || null, notes]
  );
  return rows[0] || null;
}

async function listComplianceDocs(client, organizationId, supplierId) {
  const { rows } = await client.query(
    `SELECT *
     FROM supplier_compliance_documents
     WHERE organization_id = $1 AND supplier_id = $2
     ORDER BY created_at DESC`,
    [organizationId, supplierId]
  );
  return rows;
}

async function insertPerformanceReview(client, data) {
  const { rows } = await client.query(
    `INSERT INTO supplier_performance_reviews (
       organization_id, supplier_id, review_period, on_time_score,
       quality_score, cost_score, responsiveness_score, overall_score,
       review_notes, reviewed_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     RETURNING *`,
    [
      data.organizationId,
      data.supplierId,
      data.reviewPeriod,
      data.onTimeScore,
      data.qualityScore,
      data.costScore,
      data.responsivenessScore,
      data.overallScore,
      data.reviewNotes || null,
      data.reviewedBy || null
    ]
  );
  return rows[0];
}

async function listPerformanceReviews(client, organizationId, supplierId) {
  const { rows } = await client.query(
    `SELECT *
     FROM supplier_performance_reviews
     WHERE organization_id = $1 AND supplier_id = $2
     ORDER BY reviewed_at DESC`,
    [organizationId, supplierId]
  );
  return rows;
}

async function getSupplierLiveProcurementAggregate(client, organizationId, supplierId) {
  const { rows: poAgg } = await client.query(
    `SELECT
       COUNT(*)::int AS total_orders,
       COALESCE(SUM(CASE WHEN status NOT IN ('REJECTED', 'CANCELLED') THEN total_amount ELSE 0 END), 0) AS total_spend
     FROM purchase_orders
     WHERE organization_id = $1 AND supplier_id = $2`,
    [organizationId, supplierId]
  );

  const { rows: commAgg } = await client.query(
    `SELECT COALESCE(SUM(remaining_amount), 0) AS open_commitment_amount
     FROM purchase_commitments
     WHERE organization_id = $1 AND supplier_id = $2`,
    [organizationId, supplierId]
  );

  const { rows: apAgg } = await client.query(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'PENDING_AP_MATCH')::int AS pending_ap_count,
       COALESCE(SUM(CASE WHEN status = 'PENDING_AP_MATCH' THEN gross_amount ELSE 0 END), 0) AS pending_ap_amount
     FROM purchase_ap_handoffs
     WHERE organization_id = $1 AND supplier_id = $2`,
    [organizationId, supplierId]
  );

  const { rows: grnAgg } = await client.query(
    `SELECT
       COUNT(gr.id)::int AS total_receipts,
       COUNT(gr.id) FILTER (
         WHERE po.expected_delivery_date IS NULL OR gr.receipt_date <= po.expected_delivery_date
       )::int AS on_time_receipts
     FROM goods_receipts gr
     INNER JOIN purchase_orders po
       ON po.organization_id = gr.organization_id AND po.id = gr.purchase_order_id
     WHERE gr.organization_id = $1 AND gr.supplier_id = $2 AND gr.status <> 'CANCELLED'`,
    [organizationId, supplierId]
  );

  const { rows: lineAgg } = await client.query(
    `SELECT
       COALESCE(SUM(grl.received_qty), 0) AS total_received_qty,
       COALESCE(SUM(grl.accepted_qty), 0) AS total_accepted_qty,
       COALESCE(SUM(grl.rejected_qty), 0) AS total_rejected_qty,
       COALESCE(SUM(grl.returned_qty), 0) AS total_returned_qty
     FROM goods_receipt_lines grl
     INNER JOIN goods_receipts gr
       ON gr.organization_id = grl.organization_id AND gr.id = grl.goods_receipt_id
     WHERE gr.organization_id = $1 AND gr.supplier_id = $2 AND gr.status <> 'CANCELLED'`,
    [organizationId, supplierId]
  );

  return {
    ...poAgg[0],
    ...commAgg[0],
    ...apAgg[0],
    ...grnAgg[0],
    ...lineAgg[0]
  };
}

async function insertChangeEvent(
  client,
  {
    organizationId,
    supplierId,
    eventType,
    actorUserId = null,
    summary,
    changedFields = [],
    metadata = {}
  }
) {
  const { rows } = await client.query(
    `INSERT INTO supplier_change_events (
       organization_id, supplier_id, event_type, actor_user_id, summary, changed_fields, metadata
     ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)
     RETURNING *`,
    [
      organizationId,
      supplierId,
      eventType,
      actorUserId,
      summary,
      JSON.stringify(changedFields || []),
      JSON.stringify(metadata || {})
    ]
  );
  return rows[0];
}

async function listChangeEvents(client, organizationId, supplierId, limit = 100) {
  const { rows } = await client.query(
    `SELECT *
     FROM supplier_change_events
     WHERE organization_id = $1 AND supplier_id = $2
     ORDER BY sequence_no DESC
     LIMIT $3`,
    [organizationId, supplierId, Math.min(200, Math.max(1, limit))]
  );
  return rows;
}

module.exports = {
  findSupplierById,
  findGovernanceBySupplierId,
  ensureGovernanceProfile,
  updateGovernanceProfile,
  listSuppliersWithGovernance,
  findSupplierDuplicateCandidates,
  listSupplierContacts,
  listSupplierAddresses,
  insertAndAttachContact,
  insertAndAttachAddress,
  findProductAndUom,
  upsertSupplierCatalogItem,
  listSupplierCatalogItems,
  insertComplianceDoc,
  findComplianceDocById,
  verifyComplianceDoc,
  listComplianceDocs,
  insertPerformanceReview,
  listPerformanceReviews,
  getSupplierLiveProcurementAggregate,
  insertChangeEvent,
  listChangeEvents
};
