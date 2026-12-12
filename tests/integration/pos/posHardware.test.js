'use strict';

const crypto = require('crypto');
const { createServerApp } = require('../../../server/src/app');
const { loadServerConfig } = require('../../../server/src/config/environment');
const {
  createDbPool,
  closeDbPool,
  withTenantTransaction,
  withTransaction
} = require('../../../server/src/database');
const { migrateUp } = require('../../../database/migrator');
const { TenantCache } = require('../../../server/src/tenancy');

describe('Phase 27 Live PostgreSQL POS Hardware & Operational Extensions', () => {
  let pool;
  let testConfig;
  const createdUserIds = [];

  beforeAll(async () => {
    const envConfig = loadServerConfig();
    testConfig = loadServerConfig({
      ...process.env,
      NODE_ENV: 'test',
      DB_POOL_MAX: '12',
      TEST_DATABASE_URL: envConfig.TEST_DATABASE_URL || process.env.TEST_DATABASE_URL
    });
    pool = createDbPool(testConfig);
    await migrateUp(pool);
  });

  afterAll(async () => {
    if (pool && createdUserIds.length > 0) {
      await withTransaction(pool, async (client) => {
        await client.query('DELETE FROM user_sessions WHERE user_id = ANY($1::uuid[])', [
          createdUserIds
        ]);
        await client.query('DELETE FROM auth_tokens WHERE user_id = ANY($1::uuid[])', [
          createdUserIds
        ]);
      }).catch(() => {});
    }
    await closeDbPool(pool);
  });

  async function registerVerifyLogin(app, tokens, prefix) {
    const email = `${prefix}_${crypto.randomUUID().slice(0, 8)}@poshw.test`;
    const password = 'PosHwSecure#2026!';
    const regRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email, password, fullName: `${prefix} User` }
    });
    const userId = regRes.json().data.user.id;
    createdUserIds.push(userId);

    const verifyEv = tokens
      .filter((t) => t.user.id === userId && t.type === 'EMAIL_VERIFICATION')
      .pop();
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify-email',
      payload: { token: verifyEv.token }
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password }
    });
    return { userId, email, accessToken: loginRes.json().data.accessToken };
  }

  test('verifies peripheral diagnostics, printer fallback, drawer kick audit, terminal simulator, multi-register EOD SoD & RLS', async () => {
    const tokens = [];
    const app = createServerApp({
      config: testConfig,
      dbPool: pool,
      tenantCache: new TenantCache(),
      onAuthTokenIssued: (ev) => tokens.push(ev)
    });

    try {
      const owner = await registerVerifyLogin(app, tokens, 'hw_owner');
      const cashier = await registerVerifyLogin(app, tokens, 'hw_cashier');
      const manager = await registerVerifyLogin(app, tokens, 'hw_manager');
      const tenantB = await registerVerifyLogin(app, tokens, 'hw_tenant_b');

      const orgRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${owner.accessToken}` },
        payload: { name: 'UDS7 Flagship Retail', code: `U7R_${crypto.randomUUID().slice(0, 6)}` }
      });
      expect(orgRes.statusCode).toBe(201);
      const orgId = orgRes.json().data.organization.id;

      const orgBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/organizations',
        headers: { authorization: `Bearer ${tenantB.accessToken}` },
        payload: { name: 'Tenant B Store', code: `TNB_${crypto.randomUUID().slice(0, 6)}` }
      });
      const orgBId = orgBRes.json().data.organization.id;

      const hOwner = { authorization: `Bearer ${owner.accessToken}`, 'x-organization-id': orgId };
      const hCashier = {
        authorization: `Bearer ${cashier.accessToken}`,
        'x-organization-id': orgId
      };
      const hManager = {
        authorization: `Bearer ${manager.accessToken}`,
        'x-organization-id': orgId
      };
      const hTenantB = {
        authorization: `Bearer ${tenantB.accessToken}`,
        'x-organization-id': orgBId
      };

      for (const uid of [cashier.userId, manager.userId]) {
        await app.inject({
          method: 'POST',
          url: '/api/v1/organizations/current/members',
          headers: hOwner,
          payload: { userId: uid, status: 'ACTIVE', isOwner: false }
        });
      }
      const rolesRes = await app.inject({ method: 'GET', url: '/api/v1/roles', headers: hOwner });
      const orgAdminRole = (rolesRes.json().data.roles || []).find((r) => r.code === 'ORG_ADMIN');
      for (const uid of [cashier.userId, manager.userId]) {
        await app.inject({
          method: 'POST',
          url: `/api/v1/users/${uid}/roles`,
          headers: hOwner,
          payload: { roleId: orgAdminRole.id, scopeType: 'ORGANIZATION' }
        });
      }

      const whRes = await app.inject({
        method: 'POST',
        url: '/api/v1/warehouses',
        headers: hOwner,
        payload: {
          code: 'WH-HW-1',
          name: 'Retail Flagship',
          warehouseType: 'RETAIL_BACKROOM',
          pickingStrategy: 'FEFO',
          restrictToAssignedUsers: false,
          createDefaultStructure: true
        }
      });
      const warehouseId = whRes.json().data.id;
      const locationId = whRes.json().data.locationId;

      const regARes = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/registers',
        headers: hOwner,
        payload: { locationId, warehouseId, registerCode: 'LANE-1', name: 'Counter Lane 1' }
      });
      const regBRes = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/registers',
        headers: hOwner,
        payload: { locationId, warehouseId, registerCode: 'LANE-2', name: 'Counter Lane 2' }
      });
      const regAId = regARes.json().data.id;
      const regBId = regBRes.json().data.id;

      // 1. Hardware Profile & Peripheral Devices
      const profRes = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/hardware/profiles',
        headers: hOwner,
        payload: {
          warehouseId,
          profileCode: 'RETAIL-80MM',
          name: 'Main Store Hardware Profile',
          receiptPaperWidth: '80MM',
          printerFallbackMode: 'BROWSER_PRINT',
          barcodePrefixStrip: '#',
          maxPrintRetries: 2
        }
      });
      expect(profRes.statusCode).toBe(201);
      const profileId = profRes.json().data.id;

      const printerRes = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/hardware/devices',
        headers: hOwner,
        payload: {
          registerId: regAId,
          profileId,
          deviceCode: 'PRT-LANE1',
          name: 'Thermal Printer 80mm',
          deviceType: 'RECEIPT_PRINTER',
          driverProtocol: 'ESC_POS_NETWORK',
          simulatorMode: 'HEALTHY'
        }
      });
      expect(printerRes.statusCode).toBe(201);
      const printerId = printerRes.json().data.id;

      const scannerRes = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/hardware/devices',
        headers: hOwner,
        payload: {
          registerId: regAId,
          profileId,
          deviceCode: 'SCN-LANE1',
          name: 'USB Barcode Scanner',
          deviceType: 'BARCODE_SCANNER',
          driverProtocol: 'HID_WEDGE',
          simulatorMode: 'HEALTHY'
        }
      });
      expect(scannerRes.statusCode).toBe(201);

      const drawerRes = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/hardware/devices',
        headers: hOwner,
        payload: {
          registerId: regAId,
          profileId,
          deviceCode: 'DRW-LANE1',
          name: 'Cash Drawer 1',
          deviceType: 'CASH_DRAWER',
          driverProtocol: 'ESC_POS_NETWORK',
          simulatorMode: 'HEALTHY'
        }
      });
      expect(drawerRes.statusCode).toBe(201);

      const termRes = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/hardware/devices',
        headers: hOwner,
        payload: {
          registerId: regAId,
          profileId,
          deviceCode: 'TRM-LANE1',
          name: 'Counter Card Terminal',
          deviceType: 'PAYMENT_TERMINAL',
          driverProtocol: 'SIMULATED_TERMINAL',
          simulatorMode: 'HEALTHY'
        }
      });
      expect(termRes.statusCode).toBe(201);
      const terminalId = termRes.json().data.id;

      // 2. Scanner parse test with profile prefix strip + variable-weight
      const scanRes = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/hardware/barcode/parse',
        headers: hCashier,
        payload: { registerId: regAId, rawScan: '#2200456025007' }
      });
      expect(scanRes.statusCode).toBe(200);
      expect(scanRes.json().data.symbology).toBe('EAN13_VARIABLE_WEIGHT');
      expect(scanRes.json().data.embeddedWeight).toBe('2.5000');

      // 3. Diagnostic PASS -> Switch Printer to PAPER_OUT -> Diagnostic DEGRADED + Print Fallback
      const diagPass = await app.inject({
        method: 'POST',
        url: `/api/v1/pos/hardware/devices/${printerId}/diagnostics`,
        headers: hCashier,
        payload: { testType: 'HEARTBEAT' }
      });
      expect(diagPass.statusCode).toBe(201);
      expect(diagPass.json().data.diagnostic.outcome).toBe('PASS');

      const patchPaperOut = await app.inject({
        method: 'PATCH',
        url: `/api/v1/pos/hardware/devices/${printerId}`,
        headers: hOwner,
        payload: { simulatorMode: 'PAPER_OUT', expectedVersion: 2 }
      });
      expect(patchPaperOut.statusCode).toBe(200);

      const printFailFallback = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/hardware/print-jobs',
        headers: hCashier,
        payload: {
          registerId: regAId,
          documentType: 'DRAWER_AUDIT',
          customTitle: 'Test Receipt Fallback',
          customBody: 'Sample line',
          fallbackOnFailure: true,
          idempotencyKey: 'prt-idemp-1'
        }
      });
      expect(printFailFallback.statusCode).toBe(201);
      expect(printFailFallback.json().data.status).toBe('FALLBACK_BROWSER');
      expect(printFailFallback.json().data.last_error).toMatch(/PAPER_OUT/);

      // Switch to Email Fallback explicitly
      const emailFbRes = await app.inject({
        method: 'POST',
        url: `/api/v1/pos/hardware/print-jobs/${printFailFallback.json().data.id}/resolve`,
        headers: hCashier,
        payload: { action: 'FALLBACK_EMAIL', recipientEmail: 'buyer@uds7.test' }
      });
      expect(emailFbRes.statusCode).toBe(200);
      expect(emailFbRes.json().data.status).toBe('FALLBACK_EMAIL');

      // 4. Dual immutability defense: runtime role lacks UPDATE + owner hits append-only trigger
      await withTenantTransaction(pool, { organizationId: orgId }, async (client) => {
        await expect(
          client.query("UPDATE pos_hardware_diagnostic_logs SET outcome = 'PASS'")
        ).rejects.toThrow(/permission denied|append-only/);
      });
      await withTransaction(pool, async (client) => {
        await expect(
          client.query("UPDATE pos_hardware_diagnostic_logs SET outcome = 'PASS'")
        ).rejects.toThrow(/append-only/);
      });

      // 5. Drawer Kick audit enforcement
      const noSaleDenied = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/hardware/drawer-kicks',
        headers: hCashier,
        payload: { registerId: regAId, triggerReason: 'NO_SALE', auditNote: '' }
      });
      expect(noSaleDenied.statusCode).toBe(422);

      const drawerOpened = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/hardware/drawer-kicks',
        headers: hCashier,
        payload: { registerId: regAId, triggerReason: 'NO_SALE', auditNote: 'Provide bill change' }
      });
      expect(drawerOpened.statusCode).toBe(201);
      expect(drawerOpened.json().data.kick_status).toBe('OPENED');

      // 6. Payment terminal intents: APPROVED + idempotent replay + DECLINED simulator
      const termAuth = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/hardware/terminal-intents',
        headers: hCashier,
        payload: {
          registerId: regAId,
          requestedAmount: '64.00',
          idempotencyKey: 'term-idemp-1'
        }
      });
      expect(termAuth.statusCode).toBe(201);
      expect(termAuth.json().data.status).toBe('APPROVED');

      const termReplay = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/hardware/terminal-intents',
        headers: hCashier,
        payload: {
          registerId: regAId,
          requestedAmount: '64.00',
          idempotencyKey: 'term-idemp-1'
        }
      });
      expect(termReplay.json().data.id).toBe(termAuth.json().data.id);

      await app.inject({
        method: 'PATCH',
        url: `/api/v1/pos/hardware/devices/${terminalId}`,
        headers: hOwner,
        payload: { simulatorMode: 'DECLINED', expectedVersion: 1 }
      });

      const termDeclined = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/hardware/terminal-intents',
        headers: hCashier,
        payload: { registerId: regAId, requestedAmount: '120.00' }
      });
      expect(termDeclined.statusCode).toBe(201);
      expect(termDeclined.json().data.status).toBe('DECLINED');

      // 7. Multi-register Store EOD Consolidation + Open Shift Blocker + SoD + RLS
      const sAOpen = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/sessions',
        headers: hCashier,
        payload: { registerId: regAId, openingFloat: '100.00' }
      });
      const sBOpen = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/sessions',
        headers: hCashier,
        payload: { registerId: regBId, openingFloat: '100.00' }
      });
      const today = new Date().toISOString().slice(0, 10);

      const eodBlocked = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/store-closes',
        headers: hCashier,
        payload: { businessDate: today, warehouseId, countedCashTotal: '200.00' }
      });
      expect(eodBlocked.statusCode).toBe(422);

      await app.inject({
        method: 'POST',
        url: `/api/v1/pos/sessions/${sAOpen.json().data.id}/close`,
        headers: hCashier,
        payload: { countedCashAmount: '100.00' }
      });
      await app.inject({
        method: 'POST',
        url: `/api/v1/pos/sessions/${sBOpen.json().data.id}/close`,
        headers: hCashier,
        payload: { countedCashAmount: '99.00' }
      });

      const eodSubmitted = await app.inject({
        method: 'POST',
        url: '/api/v1/pos/store-closes',
        headers: hCashier,
        payload: { businessDate: today, warehouseId, countedCashTotal: '199.00' }
      });
      expect(eodSubmitted.statusCode).toBe(201);
      expect(eodSubmitted.json().data.register_count).toBe(2);
      expect(eodSubmitted.json().data.session_count).toBe(2);
      expect(eodSubmitted.json().data.variance_total).toBe('-1.0000');

      const sodBlocked = await app.inject({
        method: 'POST',
        url: `/api/v1/pos/store-closes/${eodSubmitted.json().data.id}/reconcile`,
        headers: hCashier,
        payload: { reconciliationNotes: 'Self attempt' }
      });
      expect(sodBlocked.statusCode).toBe(403);

      const eodReconciled = await app.inject({
        method: 'POST',
        url: `/api/v1/pos/store-closes/${eodSubmitted.json().data.id}/reconcile`,
        headers: hManager,
        payload: { reconciliationNotes: 'Verified by store manager' }
      });
      expect(eodReconciled.statusCode).toBe(200);
      expect(eodReconciled.json().data.status).toBe('RECONCILED');

      // Tenant B RLS isolation check
      const tenantBDevices = await app.inject({
        method: 'GET',
        url: '/api/v1/pos/hardware/devices',
        headers: hTenantB
      });
      expect(tenantBDevices.statusCode).toBe(200);
      expect(tenantBDevices.json().data.length).toBe(0);
    } finally {
      await app.close();
    }
  });
});
