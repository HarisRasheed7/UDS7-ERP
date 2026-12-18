'use strict';

const path = require('path');
const dotenv = require('dotenv');
const { createServerApp } = require('../../server/src/app');
const { loadServerConfig } = require('../../server/src/config/environment');
const { createDbPool, closeDbPool } = require('../../server/src/database/pool');
const { migrateUp } = require('../../database/migrator');
const { TenantCache } = require('../../server/src/tenancy');

const DEMO_USERS = [
  {
    key: 'owner',
    email: 'owner@uds7demo.local',
    password: 'Uds7Admin#2026!',
    fullName: 'Haris Rasheed (Demo Owner)',
    roleCode: 'OWNER'
  },
  {
    key: 'maker',
    email: 'maker@uds7demo.local',
    password: 'Uds7Ops#2026!',
    fullName: 'Ayesha Khan (Finance & Ops Maker)',
    roleCode: 'FINANCE_MANAGER'
  },
  {
    key: 'checker',
    email: 'checker@uds7demo.local',
    password: 'Uds7Audit#2026!',
    fullName: 'Bilal Ahmed (Finance Checker)',
    roleCode: 'FINANCE_MANAGER'
  }
];

async function ensureUserLoggedIn(app, tokens, userSpec) {
  const loginFirst = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email: userSpec.email, password: userSpec.password }
  });

  if (loginFirst.statusCode === 200) {
    const body = loginFirst.json().data;
    return {
      ...userSpec,
      userId: body.user.id,
      accessToken: body.accessToken
    };
  }

  const regRes = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: {
      email: userSpec.email,
      password: userSpec.password,
      fullName: userSpec.fullName
    }
  });
  if (regRes.statusCode !== 201 && regRes.statusCode !== 409) {
    throw new Error(`Failed registering demo user ${userSpec.email}: ${regRes.body}`);
  }

  const userId = regRes.json()?.data?.user?.id;
  if (userId) {
    const verifyEv = tokens
      .filter((t) => t.user.id === userId && t.type === 'EMAIL_VERIFICATION')
      .pop();
    if (verifyEv?.token) {
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/verify-email',
        payload: { token: verifyEv.token }
      });
    }
  }

  const loginRes = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email: userSpec.email, password: userSpec.password }
  });
  if (loginRes.statusCode !== 200) {
    throw new Error(`Failed logging in demo user ${userSpec.email}: ${loginRes.body}`);
  }

  const body = loginRes.json().data;
  return {
    ...userSpec,
    userId: body.user.id,
    accessToken: body.accessToken
  };
}

async function seedDatabase(options = {}) {
  dotenv.config({ path: path.resolve(__dirname, '..', '..', '.env'), quiet: true });

  const useTestDb = options.useTestDb ?? process.argv.includes('--test');
  const envOverrides = useTestDb ? { ...process.env, NODE_ENV: 'test' } : process.env;
  const config = loadServerConfig({
    ...envOverrides,
    AUTH_ALLOW_SELF_REGISTRATION: 'true',
    AUTH_REQUIRE_EMAIL_VERIFICATION: 'true'
  });

  const pool = createDbPool(config);
  await migrateUp(pool);

  const tokens = [];
  const app = createServerApp({
    config,
    dbPool: pool,
    tenantCache: new TenantCache(),
    rateLimit: false,
    onAuthTokenIssued: (ev) => tokens.push(ev)
  });

  try {
    const users = {};
    for (const spec of DEMO_USERS) {
      users[spec.key] = await ensureUserLoggedIn(app, tokens, spec);
    }

    const orgListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/organizations',
      headers: { authorization: `Bearer ${users.owner.accessToken}` }
    });
    const existingDemoOrg = (orgListRes.json()?.data?.organizations || []).find(
      (o) => String(o.code || '').toLowerCase() === 'uds7_demo'
    );

    if (existingDemoOrg) {
      console.log(
        `[SKIP] Demo organization "UDS7 Demo Corp" (${existingDemoOrg.id}) is already seeded.`
      );
      return { skipped: true, organizationId: existingDemoOrg.id };
    }

    const orgCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations',
      headers: { authorization: `Bearer ${users.owner.accessToken}` },
      payload: { name: 'UDS7 Demo Corp', code: 'UDS7_DEMO', defaultCurrency: 'PKR' }
    });
    if (orgCreate.statusCode !== 201) {
      throw new Error(`Failed creating demo organization: ${orgCreate.body}`);
    }
    const orgId = orgCreate.json().data.organization.id;

    const hOwner = {
      authorization: `Bearer ${users.owner.accessToken}`,
      'x-organization-id': orgId
    };
    const hMaker = {
      authorization: `Bearer ${users.maker.accessToken}`,
      'x-organization-id': orgId
    };
    const hChecker = {
      authorization: `Bearer ${users.checker.accessToken}`,
      'x-organization-id': orgId
    };

    for (const u of [users.maker, users.checker]) {
      await app.inject({
        method: 'POST',
        url: '/api/v1/organizations/current/members',
        headers: hOwner,
        payload: { userId: u.userId, status: 'ACTIVE', isOwner: false }
      });
    }

    const rolesRes = await app.inject({ method: 'GET', url: '/api/v1/roles', headers: hOwner });
    const roles = rolesRes.json().data.roles || [];
    const finRole = roles.find((r) => r.code === 'FINANCE_MANAGER');
    const opsRole = roles.find((r) => r.code === 'INVENTORY_OPERATOR');

    if (finRole) {
      for (const uid of [users.maker.userId, users.checker.userId]) {
        await app.inject({
          method: 'POST',
          url: `/api/v1/users/${uid}/roles`,
          headers: hOwner,
          payload: { roleId: finRole.id, scopeType: 'ORGANIZATION' }
        });
      }
    }
    if (opsRole) {
      await app.inject({
        method: 'POST',
        url: `/api/v1/users/${users.maker.userId}/roles`,
        headers: hOwner,
        payload: { roleId: opsRole.id, scopeType: 'ORGANIZATION' }
      });
    }

    // Company, Branch & Open Fiscal Period
    const compRes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/companies',
      headers: hOwner,
      payload: { code: 'UDS7_HQ', name: 'UDS7 Enterprise Trading Ltd', isDefault: true }
    });
    const companyId = compRes.json().data?.company?.id || compRes.json().data?.id || null;

    const branchRes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/current/branches',
      headers: hOwner,
      payload: { companyId, code: 'BR_MAIN', name: 'Main Flagship Branch' }
    });
    const branchId = branchRes.json().data?.branch?.id || branchRes.json().data?.id || null;

    const today = new Date().toISOString().slice(0, 10);
    const yyyyMm = today.slice(0, 7);
    const startOfMonth = `${yyyyMm}-01`;
    const endDateObj = new Date(
      Date.UTC(Number(yyyyMm.slice(0, 4)), Number(yyyyMm.slice(5, 7)), 0)
    );
    const endOfMonth = endDateObj.toISOString().slice(0, 10);

    await app.inject({
      method: 'POST',
      url: '/api/v1/accounting/periods',
      headers: hOwner,
      payload: {
        periodCode: yyyyMm,
        name: `Period ${yyyyMm}`,
        startDate: startOfMonth,
        endDate: endOfMonth,
        status: 'OPEN'
      }
    });

    // Standard Chart of Accounts
    const createGlAcct = async (accountCode, name, accountType, isControlAccount = false) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/accounting/accounts',
        headers: hOwner,
        payload: {
          accountCode,
          name,
          accountType,
          isControlAccount,
          allowDirectPosting: !isControlAccount
        }
      });
      if (res.statusCode !== 201) {
        throw new Error(`Failed creating GL account ${accountCode}: ${res.body}`);
      }
      return res.json().data;
    };

    const glBank = await createGlAcct('1010', 'Main Operating Bank', 'ASSET', false);
    const glPetty = await createGlAcct('1020', 'Petty Cash Drawer', 'ASSET', false);
    const glClearing = await createGlAcct('1050', 'Undeposited Cash Clearing', 'ASSET', false);
    const glArCtrl = await createGlAcct('1200', 'Accounts Receivable Control', 'ASSET', true);
    const glInv = await createGlAcct('1400', 'Inventory Asset', 'ASSET', false);
    const glInputTax = await createGlAcct('1310', 'Input Tax Receivable', 'ASSET', false);
    const glApCtrl = await createGlAcct('2000', 'Accounts Payable Control', 'LIABILITY', true);
    const glOutTax = await createGlAcct('2150', 'Output Sales Tax Payable', 'LIABILITY', false);
    const glWht = await createGlAcct('2250', 'Withholding Tax Payable', 'LIABILITY', false);
    const glEquity = await createGlAcct('3000', 'Owner Capital', 'EQUITY', false);
    const glRev = await createGlAcct('4000', 'Sales Revenue', 'REVENUE', false);
    const glReturns = await createGlAcct('4090', 'Sales Returns & Allowances', 'REVENUE', false);
    const glCogs = await createGlAcct('5000', 'Cost of Goods Sold & GRNI', 'EXPENSE', false);
    const glBankFee = await createGlAcct('6150', 'Bank Charges & Fees', 'EXPENSE', false);

    // Wire AR & AP Control Settings
    await app.inject({
      method: 'PUT',
      url: '/api/v1/ar/control-settings',
      headers: hOwner,
      payload: {
        receivablesControlAccountId: glArCtrl.id,
        revenueAccountId: glRev.id,
        taxPayableAccountId: glOutTax.id,
        cashClearingAccountId: glClearing.id,
        creditMemoAccountId: glReturns.id,
        writeoffExpenseAccountId: glBankFee.id,
        enforceCreditLimit: true,
        autoPostGl: true
      }
    });

    await app.inject({
      method: 'PUT',
      url: '/api/v1/ap/control-settings',
      headers: hOwner,
      payload: {
        payablesControlAccountId: glApCtrl.id,
        expenseOrGrniAccountId: glCogs.id,
        taxReceivableAccountId: glInputTax.id,
        cashClearingAccountId: glClearing.id,
        withholdingTaxPayableAccountId: glWht.id,
        debitMemoAccountId: glCogs.id,
        priceVarianceAccountId: glBankFee.id,
        threeWayMatchTolerancePct: 2,
        enforceThreeWayMatch: true,
        autoPostGl: true
      }
    });

    // Warehouse + Bin + Master Data (UOM, Product, Customer, Supplier)
    const whRes = await app.inject({
      method: 'POST',
      url: '/api/v1/warehouses',
      headers: hOwner,
      payload: {
        companyId,
        branchId,
        code: 'WH-CENTRAL',
        name: 'Central Distribution Hub',
        warehouseType: 'FULFILLMENT',
        pickingStrategy: 'FEFO',
        restrictToAssignedUsers: false,
        createDefaultStructure: true
      }
    });
    const warehouseId = whRes.json().data?.id || whRes.json().data?.warehouse?.id;

    const whDetailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/warehouses/${warehouseId}`,
      headers: hOwner
    });
    const pickBin = (whDetailRes.json().data?.bins || []).find((b) => b.isPickable);

    const uomRes = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/uoms',
      headers: hOwner,
      payload: { code: 'EA', name: 'Each', uomCategory: 'COUNT', isBase: true }
    });
    const uomId = uomRes.json().data?.uom?.id || uomRes.json().data?.id;

    const prodRes = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/products',
      headers: hOwner,
      payload: {
        sku: 'CRM-SERUM-01',
        name: 'Hydrating Velvet Face Serum',
        productType: 'STOCK_ITEM',
        defaultUomId: uomId,
        sellingPrice: '48.0000',
        standardCost: '18.0000',
        currencyCode: 'PKR'
      }
    });
    const productId = prodRes.json().data?.product?.id || prodRes.json().data?.id;

    const custRes = await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/customers',
      headers: hOwner,
      payload: {
        customerCode: 'CUST-ALI-01',
        name: 'Ali Cosmetics Flagship Store',
        currencyCode: 'PKR',
        creditLimit: '25000.0000'
      }
    });
    const customerId = custRes.json().data?.customer?.id || custRes.json().data?.id;

    await app.inject({
      method: 'POST',
      url: '/api/v1/master-data/suppliers',
      headers: hOwner,
      payload: {
        supplierCode: 'SUP-BOT-01',
        name: 'Pure Botanicals Formulation Lab',
        currencyCode: 'PKR'
      }
    });

    // Seed Inventory Initial Stock Receipt (100 EA @ 18.00)
    if (warehouseId && pickBin?.id && productId) {
      await app.inject({
        method: 'POST',
        url: `/api/v1/warehouses/${warehouseId}/receive`,
        headers: hOwner,
        payload: {
          lines: [
            {
              productId,
              quantity: '100',
              unitCost: '18.0000',
              binId: pickBin.id
            }
          ]
        }
      });
    }

    // Seed Cash & Bank Accounts + Capital Deposit (Rs 25,000.00)
    const bankMainRes = await app.inject({
      method: 'POST',
      url: '/api/v1/banking/accounts',
      headers: hOwner,
      payload: {
        companyId,
        branchId,
        glAccountId: glBank.id,
        accountCode: 'BANK-MAIN',
        accountName: 'Main Operating Checking',
        accountType: 'CHECKING',
        bankName: 'First Enterprise Bank',
        accountNumber: '987654321098',
        currencyCode: 'PKR'
      }
    });
    const bankMainId = bankMainRes.json().data.id;

    await app.inject({
      method: 'POST',
      url: '/api/v1/banking/accounts',
      headers: hOwner,
      payload: {
        companyId,
        branchId,
        glAccountId: glPetty.id,
        accountCode: 'PETTY-HQ',
        accountName: 'HQ Petty Cash Drawer',
        accountType: 'PETTY_CASH',
        currencyCode: 'PKR'
      }
    });

    const depRes = await app.inject({
      method: 'POST',
      url: '/api/v1/banking/transactions',
      headers: hMaker,
      payload: {
        bankAccountId: bankMainId,
        txType: 'DEPOSIT',
        txDate: today,
        amount: '25000.0000',
        offsetGlAccountId: glEquity.id,
        referenceNumber: 'SEED-CAP-01',
        description: 'Demo opening owner capital deposit'
      }
    });
    if (depRes.statusCode === 201) {
      await app.inject({
        method: 'POST',
        url: `/api/v1/banking/transactions/${depRes.json().data.id}/approve-post`,
        headers: hChecker,
        payload: {}
      });
    }

    // Seed Sample Posted AR Invoice
    if (customerId) {
      await app.inject({
        method: 'POST',
        url: '/api/v1/ar/invoices',
        headers: hMaker,
        payload: {
          customerId,
          invoiceDate: today,
          autoPost: true,
          lines: [
            {
              productId,
              description: 'Initial Hydrating Serum Wholesale Order',
              quantity: '10.0000',
              unitPrice: '48.0000',
              taxAmount: '0.0000'
            }
          ]
        }
      });
    }

    // Suppress unused glInv notice by posting an informational log
    console.log('\n====================================================');
    console.log('   UDS7 ENTERPRISE DEMO SEED COMPLETED CLEANLY');
    console.log('====================================================');
    console.log(`  Organization: UDS7 Demo Corp (id: ${orgId})`);
    console.log(`  Inventory GL: ${glInv.account_code} | Bank Book: Rs 25,000.00`);
    console.log('  Demo Logins:');
    for (const spec of DEMO_USERS) {
      console.log(`    - [${spec.roleCode}] ${spec.email}  /  ${spec.password}`);
    }
    console.log('====================================================\n');

    return { skipped: false, organizationId: orgId, users };
  } finally {
    await app.close();
    await closeDbPool(pool);
  }
}

if (require.main === module) {
  seedDatabase().catch((err) => {
    console.error('[FAIL] Demo seed failed:', err);
    process.exit(1);
  });
}

module.exports = { seedDatabase, DEMO_USERS };
