'use strict';

const { ERROR_CODES, MASTER_DATA_STATUSES } = require('@platform/shared');
const { BusinessRuleError, NotFoundError } = require('../../../../utils/errors');

function buildOrderBy(sortItems = [], defaultOrderSql = 'created_at DESC') {
  if (!Array.isArray(sortItems) || sortItems.length === 0) {
    return defaultOrderSql;
  }
  return sortItems.map((s) => `${s.column} ${s.direction}`).join(', ');
}

function buildUpdateSet(
  allowedColumnMap,
  input,
  { updatedBy = null, versionIncrement = true } = {}
) {
  const assignments = [];
  const params = [];

  for (const [inputKey, columnSpec] of Object.entries(allowedColumnMap)) {
    if (!Object.prototype.hasOwnProperty.call(input, inputKey)) continue;
    const spec = typeof columnSpec === 'string' ? { col: columnSpec } : columnSpec;
    let val = input[inputKey];
    if (spec.transform) val = spec.transform(val);
    params.push(val);
    assignments.push(`${spec.col} = $${params.length}${spec.cast || ''}`);
  }

  if (updatedBy !== undefined && allowedColumnMap._hasUpdatedBy !== false) {
    params.push(updatedBy);
    assignments.push(`updated_by = $${params.length}`);
  }

  if (versionIncrement) {
    assignments.push('version = version + 1');
  }

  return { assignments, params };
}

async function runPaginatedQuery(
  client,
  { selectSql, fromSql, whereSql, params, orderBySql, limit, offset }
) {
  const countRes = await client.query(
    `SELECT COUNT(*)::int AS total ${fromSql} ${whereSql}`,
    params
  );
  const total = countRes.rows[0]?.total || 0;

  const listParams = [...params, limit, offset];
  const rowsRes = await client.query(
    `${selectSql} ${fromSql} ${whereSql} ORDER BY ${orderBySql} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    listParams
  );

  return { rows: rowsRes.rows, total };
}

function buildCommonWhere({
  organizationId,
  query = {},
  alias = '',
  searchColumns = [],
  includeHierarchyFilters = false
}) {
  const prefix = alias ? `${alias}.` : '';
  const conditions = [`${prefix}organization_id = $1`];
  const params = [organizationId];

  if (query.status) {
    params.push(query.status);
    conditions.push(`${prefix}status = $${params.length}`);
  } else if (query.includeArchived !== 'true') {
    conditions.push(`${prefix}status <> '${MASTER_DATA_STATUSES.ARCHIVED}'`);
  }

  if (includeHierarchyFilters) {
    if (query.companyId) {
      params.push(query.companyId);
      conditions.push(`(${prefix}company_id = $${params.length} OR ${prefix}company_id IS NULL)`);
    }
    if (query.branchId) {
      params.push(query.branchId);
      conditions.push(`(${prefix}branch_id = $${params.length} OR ${prefix}branch_id IS NULL)`);
    }
  }

  if (query.q && searchColumns.length > 0) {
    params.push(`%${query.q.trim()}%`);
    const pIdx = params.length;
    conditions.push(`(${searchColumns.map((col) => `${col} ILIKE $${pIdx}`).join(' OR ')})`);
  }

  return { conditions, params };
}

async function verifyHierarchyScopeExists(client, organizationId, companyId, branchId) {
  if (companyId) {
    const compRes = await client.query(
      'SELECT id FROM companies WHERE organization_id = $1 AND id = $2 LIMIT 1',
      [organizationId, companyId]
    );
    if (compRes.rowCount === 0) {
      throw new NotFoundError('Referenced company not found in organization.');
    }
  }

  if (branchId) {
    const branchRes = await client.query(
      'SELECT id, company_id FROM branches WHERE organization_id = $1 AND id = $2 LIMIT 1',
      [organizationId, branchId]
    );
    if (branchRes.rowCount === 0) {
      throw new NotFoundError('Referenced branch not found in organization.');
    }
    if (companyId && branchRes.rows[0].company_id !== companyId) {
      throw new BusinessRuleError(
        'Specified branch does not belong to the specified company.',
        ERROR_CODES.INVALID_HIERARCHY_SCOPE
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Reference Data Operations
// ---------------------------------------------------------------------------

async function listCurrencies(
  client,
  organizationId,
  { query = {}, limit = 25, offset = 0, sort }
) {
  const { conditions, params } = buildCommonWhere({
    organizationId,
    query,
    searchColumns: ['code', 'name']
  });
  return runPaginatedQuery(client, {
    selectSql: 'SELECT *',
    fromSql: 'FROM currencies',
    whereSql: `WHERE ${conditions.join(' AND ')}`,
    params,
    orderBySql: buildOrderBy(sort, 'is_base DESC, code ASC'),
    limit,
    offset
  });
}

async function findCurrencyById(client, organizationId, id) {
  const res = await client.query(
    'SELECT * FROM currencies WHERE organization_id = $1 AND id = $2 LIMIT 1',
    [organizationId, id]
  );
  return res.rows[0] || null;
}

async function findCurrencyByCode(client, organizationId, code) {
  const res = await client.query(
    'SELECT * FROM currencies WHERE organization_id = $1 AND code = $2 LIMIT 1',
    [organizationId, code]
  );
  return res.rows[0] || null;
}

async function clearBaseCurrencyFlag(client, organizationId) {
  await client.query(
    'UPDATE currencies SET is_base = FALSE WHERE organization_id = $1 AND is_base = TRUE',
    [organizationId]
  );
}

async function insertCurrency(client, organizationId, userId, input) {
  const res = await client.query(
    `INSERT INTO currencies
       (organization_id, code, name, symbol, decimal_places, exchange_rate, is_base, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
     RETURNING *`,
    [
      organizationId,
      input.code,
      input.name,
      input.symbol,
      input.decimalPlaces,
      input.exchangeRate,
      Boolean(input.isBase),
      userId
    ]
  );
  return res.rows[0];
}

async function updateCurrency(client, organizationId, id, userId, input) {
  const { assignments, params } = buildUpdateSet(
    {
      name: 'name',
      symbol: 'symbol',
      decimalPlaces: 'decimal_places',
      exchangeRate: 'exchange_rate',
      isBase: 'is_base',
      status: 'status'
    },
    input,
    { updatedBy: userId }
  );
  const res = await client.query(
    `UPDATE currencies SET ${assignments.join(', ')}
     WHERE organization_id = $${params.length + 1} AND id = $${params.length + 2}
     RETURNING *`,
    [...params, organizationId, id]
  );
  return res.rows[0] || null;
}

async function listTaxProfiles(
  client,
  organizationId,
  { query = {}, limit = 25, offset = 0, sort }
) {
  const { conditions, params } = buildCommonWhere({
    organizationId,
    query,
    searchColumns: ['code', 'name']
  });
  return runPaginatedQuery(client, {
    selectSql: 'SELECT *',
    fromSql: 'FROM tax_profiles',
    whereSql: `WHERE ${conditions.join(' AND ')}`,
    params,
    orderBySql: buildOrderBy(sort, 'is_default DESC, code ASC'),
    limit,
    offset
  });
}

async function findTaxProfileById(client, organizationId, id) {
  const res = await client.query(
    'SELECT * FROM tax_profiles WHERE organization_id = $1 AND id = $2 LIMIT 1',
    [organizationId, id]
  );
  return res.rows[0] || null;
}

async function insertTaxProfile(client, organizationId, userId, input) {
  const res = await client.query(
    `INSERT INTO tax_profiles
       (organization_id, code, name, tax_type, rate_percent, is_inclusive, is_default, description, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)
     RETURNING *`,
    [
      organizationId,
      input.code,
      input.name,
      input.taxType,
      input.ratePercent,
      Boolean(input.isInclusive),
      Boolean(input.isDefault),
      input.description || null,
      userId
    ]
  );
  return res.rows[0];
}

async function updateTaxProfile(client, organizationId, id, userId, input) {
  const { assignments, params } = buildUpdateSet(
    {
      name: 'name',
      taxType: 'tax_type',
      ratePercent: 'rate_percent',
      isInclusive: 'is_inclusive',
      isDefault: 'is_default',
      description: 'description',
      status: 'status'
    },
    input,
    { updatedBy: userId }
  );
  const res = await client.query(
    `UPDATE tax_profiles SET ${assignments.join(', ')}
     WHERE organization_id = $${params.length + 1} AND id = $${params.length + 2}
     RETURNING *`,
    [...params, organizationId, id]
  );
  return res.rows[0] || null;
}

async function listPaymentTerms(
  client,
  organizationId,
  { query = {}, limit = 25, offset = 0, sort }
) {
  const { conditions, params } = buildCommonWhere({
    organizationId,
    query,
    searchColumns: ['code', 'name']
  });
  return runPaginatedQuery(client, {
    selectSql: 'SELECT *',
    fromSql: 'FROM payment_terms',
    whereSql: `WHERE ${conditions.join(' AND ')}`,
    params,
    orderBySql: buildOrderBy(sort, 'is_default DESC, due_days ASC, code ASC'),
    limit,
    offset
  });
}

async function findPaymentTermById(client, organizationId, id) {
  const res = await client.query(
    'SELECT * FROM payment_terms WHERE organization_id = $1 AND id = $2 LIMIT 1',
    [organizationId, id]
  );
  return res.rows[0] || null;
}

async function insertPaymentTerm(client, organizationId, userId, input) {
  const res = await client.query(
    `INSERT INTO payment_terms
       (organization_id, code, name, due_days, discount_days, discount_percent, is_default, description, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)
     RETURNING *`,
    [
      organizationId,
      input.code,
      input.name,
      input.dueDays,
      input.discountDays ?? null,
      input.discountPercent ?? null,
      Boolean(input.isDefault),
      input.description || null,
      userId
    ]
  );
  return res.rows[0];
}

async function updatePaymentTerm(client, organizationId, id, userId, input) {
  const { assignments, params } = buildUpdateSet(
    {
      name: 'name',
      dueDays: 'due_days',
      discountDays: 'discount_days',
      discountPercent: 'discount_percent',
      isDefault: 'is_default',
      description: 'description',
      status: 'status'
    },
    input,
    { updatedBy: userId }
  );
  const res = await client.query(
    `UPDATE payment_terms SET ${assignments.join(', ')}
     WHERE organization_id = $${params.length + 1} AND id = $${params.length + 2}
     RETURNING *`,
    [...params, organizationId, id]
  );
  return res.rows[0] || null;
}

async function listUoms(client, organizationId, { query = {}, limit = 25, offset = 0, sort }) {
  const { conditions, params } = buildCommonWhere({
    organizationId,
    query,
    searchColumns: ['code', 'name']
  });
  return runPaginatedQuery(client, {
    selectSql: 'SELECT *',
    fromSql: 'FROM units_of_measure',
    whereSql: `WHERE ${conditions.join(' AND ')}`,
    params,
    orderBySql: buildOrderBy(sort, 'uom_category ASC, code ASC'),
    limit,
    offset
  });
}

async function findUomById(client, organizationId, id) {
  const res = await client.query(
    'SELECT * FROM units_of_measure WHERE organization_id = $1 AND id = $2 LIMIT 1',
    [organizationId, id]
  );
  return res.rows[0] || null;
}

async function insertUom(client, organizationId, userId, input) {
  const res = await client.query(
    `INSERT INTO units_of_measure
       (organization_id, code, name, uom_category, is_base, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $6)
     RETURNING *`,
    [organizationId, input.code, input.name, input.uomCategory, Boolean(input.isBase), userId]
  );
  return res.rows[0];
}

async function updateUom(client, organizationId, id, userId, input) {
  const { assignments, params } = buildUpdateSet(
    {
      name: 'name',
      uomCategory: 'uom_category',
      isBase: 'is_base',
      status: 'status'
    },
    input,
    { updatedBy: userId }
  );
  const res = await client.query(
    `UPDATE units_of_measure SET ${assignments.join(', ')}
     WHERE organization_id = $${params.length + 1} AND id = $${params.length + 2}
     RETURNING *`,
    [...params, organizationId, id]
  );
  return res.rows[0] || null;
}

async function listUomConversions(client, organizationId) {
  const res = await client.query(
    `SELECT c.*, fu.code AS from_uom_code, tu.code AS to_uom_code
     FROM uom_conversions c
     INNER JOIN units_of_measure fu ON fu.organization_id = c.organization_id AND fu.id = c.from_uom_id
     INNER JOIN units_of_measure tu ON tu.organization_id = c.organization_id AND tu.id = c.to_uom_id
     WHERE c.organization_id = $1 AND c.status <> 'ARCHIVED'
     ORDER BY fu.code ASC, tu.code ASC`,
    [organizationId]
  );
  return res.rows;
}

async function upsertUomConversion(client, organizationId, userId, input) {
  const res = await client.query(
    `INSERT INTO uom_conversions
       (organization_id, from_uom_id, to_uom_id, conversion_factor, created_by)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (organization_id, from_uom_id, to_uom_id)
     DO UPDATE SET conversion_factor = EXCLUDED.conversion_factor, status = 'ACTIVE'
     RETURNING *`,
    [organizationId, input.fromUomId, input.toUomId, input.conversionFactor, userId]
  );
  return res.rows[0];
}

async function findUomConversion(client, organizationId, fromUomId, toUomId) {
  const res = await client.query(
    `SELECT c.*, fu.code AS from_uom_code, tu.code AS to_uom_code
     FROM uom_conversions c
     INNER JOIN units_of_measure fu ON fu.organization_id = c.organization_id AND fu.id = c.from_uom_id
     INNER JOIN units_of_measure tu ON tu.organization_id = c.organization_id AND tu.id = c.to_uom_id
     WHERE c.organization_id = $1 AND c.from_uom_id = $2 AND c.to_uom_id = $3 AND c.status = 'ACTIVE'
     LIMIT 1`,
    [organizationId, fromUomId, toUomId]
  );
  return res.rows[0] || null;
}

async function listBrands(client, organizationId, { query = {}, limit = 25, offset = 0, sort }) {
  const { conditions, params } = buildCommonWhere({
    organizationId,
    query,
    searchColumns: ['code', 'name']
  });
  return runPaginatedQuery(client, {
    selectSql: 'SELECT *',
    fromSql: 'FROM brands',
    whereSql: `WHERE ${conditions.join(' AND ')}`,
    params,
    orderBySql: buildOrderBy(sort, 'name ASC'),
    limit,
    offset
  });
}

async function findBrandById(client, organizationId, id) {
  const res = await client.query(
    'SELECT * FROM brands WHERE organization_id = $1 AND id = $2 LIMIT 1',
    [organizationId, id]
  );
  return res.rows[0] || null;
}

async function insertBrand(client, organizationId, userId, input) {
  const res = await client.query(
    `INSERT INTO brands (organization_id, code, name, description, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $5)
     RETURNING *`,
    [organizationId, input.code, input.name, input.description || null, userId]
  );
  return res.rows[0];
}

async function listCategories(
  client,
  organizationId,
  { query = {}, limit = 50, offset = 0, sort }
) {
  const { conditions, params } = buildCommonWhere({
    organizationId,
    query,
    searchColumns: ['code', 'name']
  });
  return runPaginatedQuery(client, {
    selectSql: 'SELECT *',
    fromSql: 'FROM product_categories',
    whereSql: `WHERE ${conditions.join(' AND ')}`,
    params,
    orderBySql: buildOrderBy(sort, 'name ASC'),
    limit,
    offset
  });
}

async function listAllCategoriesMinimal(client, organizationId) {
  const res = await client.query(
    'SELECT id, parent_id FROM product_categories WHERE organization_id = $1',
    [organizationId]
  );
  return res.rows;
}

async function findCategoryById(client, organizationId, id) {
  const res = await client.query(
    'SELECT * FROM product_categories WHERE organization_id = $1 AND id = $2 LIMIT 1',
    [organizationId, id]
  );
  return res.rows[0] || null;
}

async function insertCategory(client, organizationId, userId, input) {
  const res = await client.query(
    `INSERT INTO product_categories
       (organization_id, parent_id, code, name, description, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $6)
     RETURNING *`,
    [
      organizationId,
      input.parentId || null,
      input.code,
      input.name,
      input.description || null,
      userId
    ]
  );
  return res.rows[0];
}

async function updateCategory(client, organizationId, id, userId, input) {
  const { assignments, params } = buildUpdateSet(
    {
      parentId: 'parent_id',
      name: 'name',
      description: 'description',
      status: 'status'
    },
    input,
    { updatedBy: userId }
  );
  const res = await client.query(
    `UPDATE product_categories SET ${assignments.join(', ')}
     WHERE organization_id = $${params.length + 1} AND id = $${params.length + 2}
     RETURNING *`,
    [...params, organizationId, id]
  );
  return res.rows[0] || null;
}

// ---------------------------------------------------------------------------
// Contacts & Addresses Operations
// ---------------------------------------------------------------------------

async function listContacts(client, organizationId, { query = {}, limit = 25, offset = 0, sort }) {
  const { conditions, params } = buildCommonWhere({
    organizationId,
    query,
    searchColumns: ['full_name', 'email', 'phone', 'mobile']
  });
  return runPaginatedQuery(client, {
    selectSql: 'SELECT *',
    fromSql: 'FROM master_contacts',
    whereSql: `WHERE ${conditions.join(' AND ')}`,
    params,
    orderBySql: buildOrderBy(sort, 'full_name ASC'),
    limit,
    offset
  });
}

async function findContactById(client, organizationId, id) {
  const res = await client.query(
    'SELECT * FROM master_contacts WHERE organization_id = $1 AND id = $2 LIMIT 1',
    [organizationId, id]
  );
  return res.rows[0] || null;
}

async function insertContact(client, organizationId, userId, input) {
  const fullName = [input.firstName, input.lastName].filter(Boolean).join(' ').trim();
  const res = await client.query(
    `INSERT INTO master_contacts
       (organization_id, first_name, last_name, full_name, job_title, email, phone, mobile, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)
     RETURNING *`,
    [
      organizationId,
      input.firstName,
      input.lastName || null,
      fullName,
      input.jobTitle || null,
      input.email || null,
      input.phone || null,
      input.mobile || null,
      userId
    ]
  );
  return res.rows[0];
}

async function listAddresses(client, organizationId, { query = {}, limit = 25, offset = 0, sort }) {
  const { conditions, params } = buildCommonWhere({
    organizationId,
    query,
    searchColumns: ['label', 'line1', 'city', 'postal_code']
  });
  return runPaginatedQuery(client, {
    selectSql: 'SELECT *',
    fromSql: 'FROM master_addresses',
    whereSql: `WHERE ${conditions.join(' AND ')}`,
    params,
    orderBySql: buildOrderBy(sort, 'created_at DESC'),
    limit,
    offset
  });
}

async function findAddressById(client, organizationId, id) {
  const res = await client.query(
    'SELECT * FROM master_addresses WHERE organization_id = $1 AND id = $2 LIMIT 1',
    [organizationId, id]
  );
  return res.rows[0] || null;
}

async function insertAddress(client, organizationId, userId, input) {
  const res = await client.query(
    `INSERT INTO master_addresses
       (organization_id, address_type, label, line1, line2, city, state_province, postal_code, country_code, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
     RETURNING *`,
    [
      organizationId,
      input.addressType,
      input.label || null,
      input.line1,
      input.line2 || null,
      input.city,
      input.stateProvince || null,
      input.postalCode || null,
      input.countryCode,
      userId
    ]
  );
  return res.rows[0];
}

async function linkPartyContact(
  client,
  organizationId,
  partyType,
  partyId,
  contactId,
  { roleLabel = null, isPrimary = false } = {}
) {
  await client.query(
    `INSERT INTO party_contacts (organization_id, party_type, party_id, contact_id, role_label, is_primary)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (organization_id, party_type, party_id, contact_id)
     DO UPDATE SET role_label = COALESCE(EXCLUDED.role_label, party_contacts.role_label),
                   is_primary = EXCLUDED.is_primary`,
    [organizationId, partyType, partyId, contactId, roleLabel, isPrimary]
  );
}

async function linkPartyAddress(
  client,
  organizationId,
  partyType,
  partyId,
  addressId,
  { isDefaultBilling = false, isDefaultShipping = false } = {}
) {
  await client.query(
    `INSERT INTO party_addresses
       (organization_id, party_type, party_id, address_id, is_default_billing, is_default_shipping)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (organization_id, party_type, party_id, address_id)
     DO UPDATE SET is_default_billing = EXCLUDED.is_default_billing,
                   is_default_shipping = EXCLUDED.is_default_shipping`,
    [organizationId, partyType, partyId, addressId, isDefaultBilling, isDefaultShipping]
  );
}

async function listPartyDetails(client, organizationId, partyType, partyId) {
  const [contactsRes, addressesRes] = await Promise.all([
    client.query(
      `SELECT c.*, pc.is_primary AS link_is_primary, pc.role_label
       FROM party_contacts pc
       INNER JOIN master_contacts c ON c.organization_id = pc.organization_id AND c.id = pc.contact_id
       WHERE pc.organization_id = $1 AND pc.party_type = $2 AND pc.party_id = $3
       ORDER BY pc.is_primary DESC, c.full_name ASC`,
      [organizationId, partyType, partyId]
    ),
    client.query(
      `SELECT a.*, pa.is_default_billing, pa.is_default_shipping
       FROM party_addresses pa
       INNER JOIN master_addresses a ON a.organization_id = pa.organization_id AND a.id = pa.address_id
       WHERE pa.organization_id = $1 AND pa.party_type = $2 AND pa.party_id = $3
       ORDER BY pa.is_default_billing DESC, pa.is_default_shipping DESC, a.created_at ASC`,
      [organizationId, partyType, partyId]
    )
  ]);
  return { contacts: contactsRes.rows, addresses: addressesRes.rows };
}

// ---------------------------------------------------------------------------
// Products, Variants & Barcodes Operations
// ---------------------------------------------------------------------------

async function listProducts(client, organizationId, { query = {}, limit = 25, offset = 0, sort }) {
  const { conditions, params } = buildCommonWhere({
    organizationId,
    query,
    alias: 'p',
    searchColumns: ['p.sku', 'p.name', 'p.description'],
    includeHierarchyFilters: true
  });

  if (query.categoryId) {
    params.push(query.categoryId);
    conditions.push(`p.category_id = $${params.length}`);
  }
  if (query.brandId) {
    params.push(query.brandId);
    conditions.push(`p.brand_id = $${params.length}`);
  }
  if (query.productType) {
    params.push(query.productType);
    conditions.push(`p.product_type = $${params.length}`);
  }

  return runPaginatedQuery(client, {
    selectSql: `SELECT p.*, c.name AS category_name, b.name AS brand_name, u.code AS default_uom_code, tp.code AS tax_profile_code`,
    fromSql: `FROM products p
              LEFT JOIN product_categories c ON c.organization_id = p.organization_id AND c.id = p.category_id
              LEFT JOIN brands b ON b.organization_id = p.organization_id AND b.id = p.brand_id
              LEFT JOIN units_of_measure u ON u.organization_id = p.organization_id AND u.id = p.default_uom_id
              LEFT JOIN tax_profiles tp ON tp.organization_id = p.organization_id AND tp.id = p.tax_profile_id`,
    whereSql: `WHERE ${conditions.join(' AND ')}`,
    params,
    orderBySql: buildOrderBy(sort, 'p.created_at DESC'),
    limit,
    offset
  });
}

async function findProductById(client, organizationId, id) {
  const res = await client.query(
    `SELECT p.*, c.name AS category_name, b.name AS brand_name, u.code AS default_uom_code, tp.code AS tax_profile_code
     FROM products p
     LEFT JOIN product_categories c ON c.organization_id = p.organization_id AND c.id = p.category_id
     LEFT JOIN brands b ON b.organization_id = p.organization_id AND b.id = p.brand_id
     LEFT JOIN units_of_measure u ON u.organization_id = p.organization_id AND u.id = p.default_uom_id
     LEFT JOIN tax_profiles tp ON tp.organization_id = p.organization_id AND tp.id = p.tax_profile_id
     WHERE p.organization_id = $1 AND p.id = $2
     LIMIT 1`,
    [organizationId, id]
  );
  return res.rows[0] || null;
}

async function insertProduct(client, organizationId, userId, input) {
  const res = await client.query(
    `INSERT INTO products
       (organization_id, company_id, branch_id, sku, name, description, product_type, tracking_type,
        category_id, brand_id, default_uom_id, tax_profile_id, currency_code, selling_price, standard_cost,
        attributes, pricing_config, inventory_config, attachment_refs, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17::jsonb, $18::jsonb, $19::jsonb, $20, $20)
     RETURNING *`,
    [
      organizationId,
      input.companyId || null,
      input.branchId || null,
      input.sku,
      input.name,
      input.description || null,
      input.productType,
      input.trackingType,
      input.categoryId || null,
      input.brandId || null,
      input.defaultUomId,
      input.taxProfileId || null,
      input.currencyCode,
      input.sellingPrice,
      input.standardCost ?? '0.0000',
      JSON.stringify(input.attributes || {}),
      JSON.stringify(input.pricingConfig || {}),
      JSON.stringify(input.inventoryConfig || {}),
      JSON.stringify(input.attachmentRefs || []),
      userId
    ]
  );
  return res.rows[0];
}

async function updateProduct(client, organizationId, id, userId, input) {
  const { assignments, params } = buildUpdateSet(
    {
      companyId: 'company_id',
      branchId: 'branch_id',
      name: 'name',
      description: 'description',
      productType: 'product_type',
      trackingType: 'tracking_type',
      categoryId: 'category_id',
      brandId: 'brand_id',
      defaultUomId: 'default_uom_id',
      taxProfileId: 'tax_profile_id',
      currencyCode: 'currency_code',
      sellingPrice: 'selling_price',
      standardCost: 'standard_cost',
      attributes: { col: 'attributes', cast: '::jsonb', transform: (v) => JSON.stringify(v || {}) },
      pricingConfig: {
        col: 'pricing_config',
        cast: '::jsonb',
        transform: (v) => JSON.stringify(v || {})
      },
      inventoryConfig: {
        col: 'inventory_config',
        cast: '::jsonb',
        transform: (v) => JSON.stringify(v || {})
      },
      attachmentRefs: {
        col: 'attachment_refs',
        cast: '::jsonb',
        transform: (v) => JSON.stringify(v || [])
      },
      status: 'status'
    },
    input,
    { updatedBy: userId }
  );

  if (input.status === MASTER_DATA_STATUSES.ARCHIVED) {
    assignments.push('archived_at = NOW()');
  } else if (input.status === MASTER_DATA_STATUSES.ACTIVE) {
    assignments.push('archived_at = NULL');
  }

  const res = await client.query(
    `UPDATE products SET ${assignments.join(', ')}
     WHERE organization_id = $${params.length + 1} AND id = $${params.length + 2}
     RETURNING *`,
    [...params, organizationId, id]
  );
  return res.rows[0] || null;
}

async function listProductVariants(client, organizationId, productId) {
  const res = await client.query(
    `SELECT * FROM product_variants
     WHERE organization_id = $1 AND product_id = $2
     ORDER BY variant_sku ASC`,
    [organizationId, productId]
  );
  return res.rows;
}

async function insertProductVariant(client, organizationId, productId, userId, input) {
  const res = await client.query(
    `INSERT INTO product_variants
       (organization_id, product_id, variant_sku, name, attribute_values, selling_price_override, cost_override, created_by)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
     RETURNING *`,
    [
      organizationId,
      productId,
      input.variantSku,
      input.name,
      JSON.stringify(input.attributeValues || {}),
      input.sellingPriceOverride ?? null,
      input.costOverride ?? null,
      userId
    ]
  );
  return res.rows[0];
}

async function listProductBarcodes(client, organizationId, productId) {
  const res = await client.query(
    `SELECT * FROM product_barcodes
     WHERE organization_id = $1 AND product_id = $2
     ORDER BY is_primary DESC, created_at ASC`,
    [organizationId, productId]
  );
  return res.rows;
}

async function insertProductBarcode(client, organizationId, productId, userId, input) {
  const res = await client.query(
    `INSERT INTO product_barcodes
       (organization_id, product_id, variant_id, barcode_type, barcode_value, is_primary, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      organizationId,
      productId,
      input.variantId || null,
      input.barcodeType,
      input.barcodeValue,
      Boolean(input.isPrimary),
      userId
    ]
  );
  return res.rows[0];
}

// ---------------------------------------------------------------------------
// Customers & Suppliers Operations
// ---------------------------------------------------------------------------

async function listCustomers(client, organizationId, { query = {}, limit = 25, offset = 0, sort }) {
  const { conditions, params } = buildCommonWhere({
    organizationId,
    query,
    alias: 'c',
    searchColumns: ['c.customer_code', 'c.name', 'c.email', 'c.tax_number'],
    includeHierarchyFilters: true
  });

  if (query.partyType) {
    params.push(query.partyType);
    conditions.push(`c.customer_type = $${params.length}`);
  }

  return runPaginatedQuery(client, {
    selectSql: 'SELECT c.*, pt.code AS payment_term_code',
    fromSql: `FROM customers c
              LEFT JOIN payment_terms pt ON pt.organization_id = c.organization_id AND pt.id = c.payment_term_id`,
    whereSql: `WHERE ${conditions.join(' AND ')}`,
    params,
    orderBySql: buildOrderBy(sort, 'c.created_at DESC'),
    limit,
    offset
  });
}

async function findCustomerById(client, organizationId, id) {
  const res = await client.query(
    `SELECT c.*, pt.code AS payment_term_code
     FROM customers c
     LEFT JOIN payment_terms pt ON pt.organization_id = c.organization_id AND pt.id = c.payment_term_id
     WHERE c.organization_id = $1 AND c.id = $2
     LIMIT 1`,
    [organizationId, id]
  );
  return res.rows[0] || null;
}

async function insertCustomer(client, organizationId, userId, input) {
  const res = await client.query(
    `INSERT INTO customers
       (organization_id, company_id, branch_id, customer_code, name, customer_type, customer_group,
        email, phone, tax_number, currency_code, payment_term_id, credit_limit,
        primary_contact_id, billing_address_id, shipping_address_id, attachment_refs, metadata, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::jsonb, $18::jsonb, $19, $19)
     RETURNING *`,
    [
      organizationId,
      input.companyId || null,
      input.branchId || null,
      input.customerCode,
      input.name,
      input.customerType,
      input.customerGroup || null,
      input.email || null,
      input.phone || null,
      input.taxNumber || null,
      input.currencyCode,
      input.paymentTermId || null,
      input.creditLimit,
      input.primaryContactId || null,
      input.billingAddressId || null,
      input.shippingAddressId || null,
      JSON.stringify(input.attachmentRefs || []),
      JSON.stringify(input.metadata || {}),
      userId
    ]
  );
  return res.rows[0];
}

async function updateCustomer(client, organizationId, id, userId, input) {
  const { assignments, params } = buildUpdateSet(
    {
      companyId: 'company_id',
      branchId: 'branch_id',
      name: 'name',
      customerType: 'customer_type',
      customerGroup: 'customer_group',
      email: 'email',
      phone: 'phone',
      taxNumber: 'tax_number',
      currencyCode: 'currency_code',
      paymentTermId: 'payment_term_id',
      creditLimit: 'credit_limit',
      primaryContactId: 'primary_contact_id',
      billingAddressId: 'billing_address_id',
      shippingAddressId: 'shipping_address_id',
      attachmentRefs: {
        col: 'attachment_refs',
        cast: '::jsonb',
        transform: (v) => JSON.stringify(v || [])
      },
      metadata: { col: 'metadata', cast: '::jsonb', transform: (v) => JSON.stringify(v || {}) },
      status: 'status'
    },
    input,
    { updatedBy: userId }
  );

  if (input.status === MASTER_DATA_STATUSES.ARCHIVED) {
    assignments.push('archived_at = NOW()');
  } else if (input.status === MASTER_DATA_STATUSES.ACTIVE) {
    assignments.push('archived_at = NULL');
  }

  const res = await client.query(
    `UPDATE customers SET ${assignments.join(', ')}
     WHERE organization_id = $${params.length + 1} AND id = $${params.length + 2}
     RETURNING *`,
    [...params, organizationId, id]
  );
  return res.rows[0] || null;
}

async function listSuppliers(client, organizationId, { query = {}, limit = 25, offset = 0, sort }) {
  const { conditions, params } = buildCommonWhere({
    organizationId,
    query,
    alias: 's',
    searchColumns: ['s.supplier_code', 's.name', 's.email', 's.tax_number'],
    includeHierarchyFilters: true
  });

  if (query.partyType) {
    params.push(query.partyType);
    conditions.push(`s.supplier_type = $${params.length}`);
  }

  return runPaginatedQuery(client, {
    selectSql: 'SELECT s.*, pt.code AS payment_term_code',
    fromSql: `FROM suppliers s
              LEFT JOIN payment_terms pt ON pt.organization_id = s.organization_id AND pt.id = s.payment_term_id`,
    whereSql: `WHERE ${conditions.join(' AND ')}`,
    params,
    orderBySql: buildOrderBy(sort, 's.created_at DESC'),
    limit,
    offset
  });
}

async function findSupplierById(client, organizationId, id) {
  const res = await client.query(
    `SELECT s.*, pt.code AS payment_term_code
     FROM suppliers s
     LEFT JOIN payment_terms pt ON pt.organization_id = s.organization_id AND pt.id = s.payment_term_id
     WHERE s.organization_id = $1 AND s.id = $2
     LIMIT 1`,
    [organizationId, id]
  );
  return res.rows[0] || null;
}

async function insertSupplier(client, organizationId, userId, input) {
  const res = await client.query(
    `INSERT INTO suppliers
       (organization_id, company_id, branch_id, supplier_code, name, supplier_type, supplier_category,
        email, phone, tax_number, currency_code, payment_term_id, lead_time_days, rating,
        primary_contact_id, billing_address_id, shipping_address_id, attachment_refs, metadata, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18::jsonb, $19::jsonb, $20, $20)
     RETURNING *`,
    [
      organizationId,
      input.companyId || null,
      input.branchId || null,
      input.supplierCode,
      input.name,
      input.supplierType,
      input.supplierCategory || null,
      input.email || null,
      input.phone || null,
      input.taxNumber || null,
      input.currencyCode,
      input.paymentTermId || null,
      input.leadTimeDays,
      input.rating ?? null,
      input.primaryContactId || null,
      input.billingAddressId || null,
      input.shippingAddressId || null,
      JSON.stringify(input.attachmentRefs || []),
      JSON.stringify(input.metadata || {}),
      userId
    ]
  );
  return res.rows[0];
}

async function updateSupplier(client, organizationId, id, userId, input) {
  const { assignments, params } = buildUpdateSet(
    {
      companyId: 'company_id',
      branchId: 'branch_id',
      name: 'name',
      supplierType: 'supplier_type',
      supplierCategory: 'supplier_category',
      email: 'email',
      phone: 'phone',
      taxNumber: 'tax_number',
      currencyCode: 'currency_code',
      paymentTermId: 'payment_term_id',
      leadTimeDays: 'lead_time_days',
      rating: 'rating',
      primaryContactId: 'primary_contact_id',
      billingAddressId: 'billing_address_id',
      shippingAddressId: 'shipping_address_id',
      attachmentRefs: {
        col: 'attachment_refs',
        cast: '::jsonb',
        transform: (v) => JSON.stringify(v || [])
      },
      metadata: { col: 'metadata', cast: '::jsonb', transform: (v) => JSON.stringify(v || {}) },
      status: 'status'
    },
    input,
    { updatedBy: userId }
  );

  if (input.status === MASTER_DATA_STATUSES.ARCHIVED) {
    assignments.push('archived_at = NOW()');
  } else if (input.status === MASTER_DATA_STATUSES.ACTIVE) {
    assignments.push('archived_at = NULL');
  }

  const res = await client.query(
    `UPDATE suppliers SET ${assignments.join(', ')}
     WHERE organization_id = $${params.length + 1} AND id = $${params.length + 2}
     RETURNING *`,
    [...params, organizationId, id]
  );
  return res.rows[0] || null;
}

// ---------------------------------------------------------------------------
// Duplicate Detection Queries
// ---------------------------------------------------------------------------

async function findDuplicateCandidates(client, organizationId, input) {
  const matches = [];
  const { entityType, excludeId = null, code, sku, barcodeValue, name, taxNumber, email } = input;

  if (entityType === 'PRODUCT') {
    const skuKey = sku || code;
    if (skuKey) {
      const res = await client.query(
        `SELECT id, sku, name, status FROM products
         WHERE organization_id = $1 AND LOWER(TRIM(sku)) = LOWER(TRIM($2))
           AND ($3::uuid IS NULL OR id <> $3::uuid)`,
        [organizationId, skuKey, excludeId]
      );
      for (const r of res.rows) {
        matches.push({ field: 'sku', id: r.id, identifier: r.sku, name: r.name, status: r.status });
      }
    }
    if (barcodeValue) {
      const res = await client.query(
        `SELECT b.product_id AS id, p.sku, p.name, b.barcode_value
         FROM product_barcodes b
         INNER JOIN products p ON p.organization_id = b.organization_id AND p.id = b.product_id
         WHERE b.organization_id = $1 AND LOWER(TRIM(b.barcode_value)) = LOWER(TRIM($2))
           AND ($3::uuid IS NULL OR b.product_id <> $3::uuid)`,
        [organizationId, barcodeValue, excludeId]
      );
      for (const r of res.rows) {
        matches.push({
          field: 'barcodeValue',
          id: r.id,
          identifier: r.barcode_value,
          name: r.name,
          status: 'ACTIVE'
        });
      }
    }
    if (name) {
      const res = await client.query(
        `SELECT id, sku, name, status FROM products
         WHERE organization_id = $1 AND LOWER(TRIM(regexp_replace(name, '\\s+', ' ', 'g'))) = LOWER(TRIM(regexp_replace($2, '\\s+', ' ', 'g')))
           AND ($3::uuid IS NULL OR id <> $3::uuid)`,
        [organizationId, name, excludeId]
      );
      for (const r of res.rows) {
        matches.push({
          field: 'name',
          id: r.id,
          identifier: r.sku,
          name: r.name,
          status: r.status
        });
      }
    }
  } else if (entityType === 'CUSTOMER' || entityType === 'SUPPLIER') {
    const table = entityType === 'CUSTOMER' ? 'customers' : 'suppliers';
    const codeCol = entityType === 'CUSTOMER' ? 'customer_code' : 'supplier_code';

    if (code) {
      const res = await client.query(
        `SELECT id, ${codeCol} AS code, name, status FROM ${table}
         WHERE organization_id = $1 AND LOWER(TRIM(${codeCol})) = LOWER(TRIM($2))
           AND ($3::uuid IS NULL OR id <> $3::uuid)`,
        [organizationId, code, excludeId]
      );
      for (const r of res.rows) {
        matches.push({
          field: 'code',
          id: r.id,
          identifier: r.code,
          name: r.name,
          status: r.status
        });
      }
    }
    if (taxNumber) {
      const res = await client.query(
        `SELECT id, ${codeCol} AS code, name, tax_number, status FROM ${table}
         WHERE organization_id = $1 AND tax_number IS NOT NULL
           AND LOWER(TRIM(tax_number)) = LOWER(TRIM($2))
           AND status <> 'ARCHIVED'
           AND ($3::uuid IS NULL OR id <> $3::uuid)`,
        [organizationId, taxNumber, excludeId]
      );
      for (const r of res.rows) {
        matches.push({
          field: 'taxNumber',
          id: r.id,
          identifier: r.tax_number,
          name: r.name,
          status: r.status
        });
      }
    }
    if (email) {
      const res = await client.query(
        `SELECT id, ${codeCol} AS code, name, email, status FROM ${table}
         WHERE organization_id = $1 AND email IS NOT NULL
           AND LOWER(TRIM(email)) = LOWER(TRIM($2))
           AND status <> 'ARCHIVED'
           AND ($3::uuid IS NULL OR id <> $3::uuid)`,
        [organizationId, email, excludeId]
      );
      for (const r of res.rows) {
        matches.push({
          field: 'email',
          id: r.id,
          identifier: r.email,
          name: r.name,
          status: r.status
        });
      }
    }
  } else if (entityType === 'TAX_PROFILE' && code) {
    const res = await client.query(
      `SELECT id, code, name, status FROM tax_profiles
       WHERE organization_id = $1 AND LOWER(TRIM(code)) = LOWER(TRIM($2))
         AND ($3::uuid IS NULL OR id <> $3::uuid)`,
      [organizationId, code, excludeId]
    );
    for (const r of res.rows) {
      matches.push({ field: 'code', id: r.id, identifier: r.code, name: r.name, status: r.status });
    }
  } else if (entityType === 'UOM' && code) {
    const res = await client.query(
      `SELECT id, code, name, status FROM units_of_measure
       WHERE organization_id = $1 AND LOWER(TRIM(code)) = LOWER(TRIM($2))
         AND ($3::uuid IS NULL OR id <> $3::uuid)`,
      [organizationId, code, excludeId]
    );
    for (const r of res.rows) {
      matches.push({ field: 'code', id: r.id, identifier: r.code, name: r.name, status: r.status });
    }
  }

  return matches;
}

module.exports = {
  verifyHierarchyScopeExists,
  listCurrencies,
  findCurrencyById,
  findCurrencyByCode,
  clearBaseCurrencyFlag,
  insertCurrency,
  updateCurrency,
  listTaxProfiles,
  findTaxProfileById,
  insertTaxProfile,
  updateTaxProfile,
  listPaymentTerms,
  findPaymentTermById,
  insertPaymentTerm,
  updatePaymentTerm,
  listUoms,
  findUomById,
  insertUom,
  updateUom,
  listUomConversions,
  upsertUomConversion,
  findUomConversion,
  listBrands,
  findBrandById,
  insertBrand,
  listCategories,
  listAllCategoriesMinimal,
  findCategoryById,
  insertCategory,
  updateCategory,
  listContacts,
  findContactById,
  insertContact,
  listAddresses,
  findAddressById,
  insertAddress,
  linkPartyContact,
  linkPartyAddress,
  listPartyDetails,
  listProducts,
  findProductById,
  insertProduct,
  updateProduct,
  listProductVariants,
  insertProductVariant,
  listProductBarcodes,
  insertProductBarcode,
  listCustomers,
  findCustomerById,
  insertCustomer,
  updateCustomer,
  listSuppliers,
  findSupplierById,
  insertSupplier,
  updateSupplier,
  findDuplicateCandidates
};
