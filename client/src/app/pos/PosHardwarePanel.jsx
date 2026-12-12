'use client';

import { useCallback, useEffect, useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  DataTable,
  EmptyState,
  FormField,
  Modal,
  PermissionGate,
  SelectInput,
  StatusBadge,
  TextInput
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { posHardwareService } from '../../services';
import posStyles from './pos.module.css';

const { PERMISSIONS } = shared;

function unwrapList(res) {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.data)) return res.data;
  if (Array.isArray(res?.data?.items)) return res.data.items;
  return [];
}

function hwBadgeVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'ONLINE':
    case 'ACTIVE':
    case 'PASS':
    case 'PRINTED':
    case 'OPENED':
    case 'APPROVED':
    case 'RECONCILED':
      return 'success';
    case 'DEGRADED':
    case 'FALLBACK_BROWSER':
    case 'FALLBACK_EMAIL':
    case 'FALLBACK_MANUAL':
    case 'SUBMITTED':
    case 'QUEUED':
      return 'warning';
    case 'OFFLINE':
    case 'DISABLED':
    case 'FAIL':
    case 'FAILED':
    case 'DECLINED':
    case 'TIMEOUT':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function PosHardwarePanel({
  mode = 'hardware',
  tenantContext,
  selectedRegisterId,
  activeSession,
  warehouses = [],
  onSelectReceiptPreview
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [profiles, setProfiles] = useState([]);
  const [devices, setDevices] = useState([]);
  const [diagnostics, setDiagnostics] = useState([]);
  const [printJobs, setPrintJobs] = useState([]);
  const [drawerKicks, setDrawerKicks] = useState([]);
  const [terminalIntents, setTerminalIntents] = useState([]);
  const [storeCloses, setStoreCloses] = useState([]);

  const [profileForm, setProfileForm] = useState({
    profileCode: 'STD-80MM',
    name: 'Standard Retail Counter Profile',
    receiptPaperWidth: '80MM',
    printerFallbackMode: 'BROWSER_PRINT',
    barcodePrefixStrip: '',
    maxPrintRetries: '3'
  });

  const [deviceForm, setDeviceForm] = useState({
    deviceCode: 'PRT-01',
    name: 'Counter Thermal Printer',
    deviceType: 'RECEIPT_PRINTER',
    driverProtocol: 'ESC_POS_NETWORK',
    endpointUri: 'tcp://127.0.0.1:9100',
    simulatorMode: 'HEALTHY',
    profileId: ''
  });

  const [scanInput, setScanInput] = useState('2200123015009');
  const [scanResult, setScanResult] = useState(null);
  const [previewPayload, setPreviewPayload] = useState(null);
  const [drawerReason, setDrawerReason] = useState('NO_SALE');
  const [drawerNote, setDrawerNote] = useState('Routine cash float check');
  const [terminalAmount, setTerminalAmount] = useState('45.00');
  const [eodForm, setEodForm] = useState({
    businessDate: new Date().toISOString().slice(0, 10),
    warehouseId: '',
    countedCashTotal: '0.00',
    notes: 'End-of-day consolidated register count'
  });

  const refreshAll = useCallback(async () => {
    if (!tenantContext?.organizationId) return;
    try {
      const regQuery = selectedRegisterId ? { registerId: selectedRegisterId } : {};
      const [pRes, dRes, diagRes, prtRes, drwRes, trmRes, eodRes] = await Promise.all([
        posHardwareService.listHardwareProfiles(tenantContext, { limit: 50 }),
        posHardwareService.listHardwareDevices(tenantContext, { ...regQuery, limit: 50 }),
        posHardwareService.listDiagnosticLogs(tenantContext, { ...regQuery, limit: 25 }),
        posHardwareService.listPrintJobs(tenantContext, { ...regQuery, limit: 25 }),
        posHardwareService.listDrawerKicks(tenantContext, { ...regQuery, limit: 25 }),
        posHardwareService.listTerminalIntents(tenantContext, { ...regQuery, limit: 25 }),
        posHardwareService.listStoreDayCloses(tenantContext, { limit: 25 })
      ]);
      setProfiles(unwrapList(pRes));
      setDevices(unwrapList(dRes));
      setDiagnostics(unwrapList(diagRes));
      setPrintJobs(unwrapList(prtRes));
      setDrawerKicks(unwrapList(drwRes));
      setTerminalIntents(unwrapList(trmRes));
      setStoreCloses(unwrapList(eodRes));
    } catch (err) {
      notify.error(err?.message || 'Failed to load POS hardware diagnostics');
    }
  }, [tenantContext, selectedRegisterId, notify]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const handleCreateProfile = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await posHardwareService.createHardwareProfile(tenantContext, {
        ...profileForm,
        maxPrintRetries: Number(profileForm.maxPrintRetries || 3)
      });
      notify.success('Hardware profile created');
      await refreshAll();
    } catch (err) {
      notify.error(err?.message || 'Unable to create hardware profile');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateDevice = async (e) => {
    e.preventDefault();
    if (!selectedRegisterId) {
      notify.error('Select a POS register first.');
      return;
    }
    setBusy(true);
    try {
      await posHardwareService.createHardwareDevice(tenantContext, {
        ...deviceForm,
        registerId: selectedRegisterId,
        profileId: deviceForm.profileId || null
      });
      notify.success('Peripheral device registered');
      await refreshAll();
    } catch (err) {
      notify.error(err?.message || 'Unable to register hardware device');
    } finally {
      setBusy(false);
    }
  };

  const handleSimulatorChange = async (device, nextMode) => {
    setBusy(true);
    try {
      await posHardwareService.updateHardwareDevice(tenantContext, device.id, {
        simulatorMode: nextMode,
        expectedVersion: device.version
      });
      notify.success(`${device.device_code} simulator mode -> ${nextMode}`);
      await refreshAll();
    } catch (err) {
      notify.error(err?.message || 'Failed to switch simulator mode');
    } finally {
      setBusy(false);
    }
  };

  const handleRunDiagnostic = async (device) => {
    setBusy(true);
    try {
      const res = await posHardwareService.runDeviceDiagnostic(tenantContext, device.id, {
        testType: 'SELF_TEST'
      });
      notify.success(res?.diagnostic?.summary || 'Diagnostic completed');
      await refreshAll();
    } catch (err) {
      notify.error(err?.message || 'Diagnostic check failed');
    } finally {
      setBusy(false);
    }
  };

  const handleParseBarcode = async () => {
    setBusy(true);
    try {
      const res = await posHardwareService.parseBarcodeScan(tenantContext, {
        registerId: selectedRegisterId || undefined,
        rawScan: scanInput
      });
      setScanResult(res);
    } catch (err) {
      notify.error(err?.message || 'Barcode parse error');
    } finally {
      setBusy(false);
    }
  };

  const handleTestPrint = async () => {
    if (!selectedRegisterId) return;
    setBusy(true);
    try {
      await posHardwareService.dispatchPrintJob(tenantContext, {
        registerId: selectedRegisterId,
        sessionId: activeSession?.id || null,
        documentType: 'DRAWER_AUDIT',
        customTitle: 'UDS7 POS DIAGNOSTIC PRINT TEST',
        customBody: `Register Test @ ${new Date().toISOString()}`,
        fallbackOnFailure: true
      });
      notify.success('Print job dispatched to spooler');
      await refreshAll();
    } catch (err) {
      notify.error(err?.message || 'Print dispatch failed');
    } finally {
      setBusy(false);
    }
  };

  const handleResolvePrint = async (job, action) => {
    setBusy(true);
    try {
      const updated = await posHardwareService.resolvePrintJob(tenantContext, job.id, {
        action,
        recipientEmail: action === 'FALLBACK_EMAIL' ? 'receipt@uds7-store.example' : null,
        expectedVersion: job.version
      });
      setPreviewPayload(updated.rendered_payload);
      if (action === 'FALLBACK_BROWSER' && onSelectReceiptPreview) {
        onSelectReceiptPreview(updated.rendered_payload);
      }
      notify.success(`Print job ${updated.job_number} -> ${updated.status}`);
      await refreshAll();
    } catch (err) {
      notify.error(err?.message || 'Print job action failed');
    } finally {
      setBusy(false);
    }
  };

  const handleKickDrawer = async () => {
    if (!selectedRegisterId) return;
    setBusy(true);
    try {
      const res = await posHardwareService.kickCashDrawer(tenantContext, {
        registerId: selectedRegisterId,
        sessionId: activeSession?.id || null,
        triggerReason: drawerReason,
        auditNote: drawerNote
      });
      notify.success(`Drawer kick result: ${res.kick_status}`);
      await refreshAll();
    } catch (err) {
      notify.error(err?.message || 'Cash drawer kick failed');
    } finally {
      setBusy(false);
    }
  };

  const handleTerminalCharge = async () => {
    if (!selectedRegisterId) return;
    setBusy(true);
    try {
      const res = await posHardwareService.createTerminalIntent(tenantContext, {
        registerId: selectedRegisterId,
        sessionId: activeSession?.id || null,
        intentType: 'AUTH_CAPTURE',
        requestedAmount: terminalAmount
      });
      notify.success(`Terminal ${res.intent_number}: ${res.status}`);
      await refreshAll();
    } catch (err) {
      notify.error(err?.message || 'Terminal intent failed');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitEod = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await posHardwareService.submitStoreDayClose(tenantContext, {
        businessDate: eodForm.businessDate,
        warehouseId: eodForm.warehouseId || null,
        countedCashTotal: eodForm.countedCashTotal,
        notes: eodForm.notes
      });
      notify.success(`Submitted Store EOD ${res.store_close_number}`);
      await refreshAll();
    } catch (err) {
      notify.error(err?.message || 'Store EOD submission blocked');
    } finally {
      setBusy(false);
    }
  };

  const handleReconcileEod = async (row) => {
    setBusy(true);
    try {
      await posHardwareService.reconcileStoreDayClose(tenantContext, row.id, {
        reconciliationNotes: 'Verified against safe deposit slip',
        expectedVersion: row.version
      });
      notify.success(`Reconciled ${row.store_close_number}`);
      await refreshAll();
    } catch (err) {
      notify.error(err?.message || 'Store EOD reconciliation failed');
    } finally {
      setBusy(false);
    }
  };

  if (mode === 'storeEod') {
    return (
      <div className={posStyles.hwGrid}>
        <PermissionGate anyPermissions={[PERMISSIONS.POS_SESSION_CLOSE]}>
          <form className={posStyles.panelCard} onSubmit={handleSubmitEod}>
            <h3 className={posStyles.panelTitle}>Multi-Register Store EOD Consolidation</h3>
            <div className={posStyles.formGrid}>
              <FormField label="Business Date" required>
                <TextInput
                  type="date"
                  value={eodForm.businessDate}
                  onChange={(e) => setEodForm((p) => ({ ...p, businessDate: e.target.value }))}
                />
              </FormField>
              <FormField label="Warehouse / Store Scope">
                <SelectInput
                  value={eodForm.warehouseId}
                  onChange={(e) => setEodForm((p) => ({ ...p, warehouseId: e.target.value }))}
                >
                  <option value="">All Store Warehouses</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} — {w.name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Counted Safe/Drawer Cash" required>
                <TextInput
                  value={eodForm.countedCashTotal}
                  onChange={(e) => setEodForm((p) => ({ ...p, countedCashTotal: e.target.value }))}
                />
              </FormField>
              <FormField label="Close Notes">
                <TextInput
                  value={eodForm.notes}
                  onChange={(e) => setEodForm((p) => ({ ...p, notes: e.target.value }))}
                />
              </FormField>
            </div>
            <Button type="submit" variant="primary" disabled={busy}>
              Submit Store Day Close
            </Button>
          </form>
        </PermissionGate>

        <div className={posStyles.panelCard}>
          <h3 className={posStyles.panelTitle}>Store EOD Close History ({storeCloses.length})</h3>
          {storeCloses.length === 0 ? (
            <EmptyState
              title="No store-wide EOD closes yet"
              description="Close active register shifts first, then consolidate daily totals here."
            />
          ) : (
            <DataTable
              columns={[
                {
                  key: 'store_close_number',
                  header: 'EOD #',
                  render: (r) => <strong>{r.store_close_number}</strong>
                },
                {
                  key: 'business_date',
                  header: 'Date',
                  render: (r) => String(r.business_date).slice(0, 10)
                },
                {
                  key: 'counts',
                  header: 'Regs / Shifts',
                  render: (r) => `${r.register_count} / ${r.session_count}`
                },
                {
                  key: 'total_sales_gross',
                  header: 'Gross Sales',
                  render: (r) => r.total_sales_gross
                },
                { key: 'variance_total', header: 'Cash Variance', render: (r) => r.variance_total },
                {
                  key: 'status',
                  header: 'Status',
                  render: (r) => (
                    <StatusBadge status={r.status} variant={hwBadgeVariant(r.status)} />
                  )
                },
                {
                  key: 'actions',
                  header: 'SoD Reconcile',
                  render: (r) =>
                    r.status !== 'RECONCILED' ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.POS_STORE_OPS_RECONCILE]}>
                        <Button size="sm" onClick={() => handleReconcileEod(r)} disabled={busy}>
                          Reconcile (SoD)
                        </Button>
                      </PermissionGate>
                    ) : (
                      'Verified'
                    )
                }
              ]}
              rows={storeCloses}
              rowKey={(r) => r.id}
            />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={posStyles.hwGrid}>
      <PermissionGate anyPermissions={[PERMISSIONS.POS_HARDWARE_MANAGE]}>
        <div className={posStyles.formGrid}>
          <form className={posStyles.panelCard} onSubmit={handleCreateProfile}>
            <h3 className={posStyles.panelTitle}>1. Store Hardware Profile ({profiles.length})</h3>
            <div className={posStyles.formGrid}>
              <FormField label="Profile Code" required>
                <TextInput
                  value={profileForm.profileCode}
                  onChange={(e) => setProfileForm((p) => ({ ...p, profileCode: e.target.value }))}
                />
              </FormField>
              <FormField label="Profile Name" required>
                <TextInput
                  value={profileForm.name}
                  onChange={(e) => setProfileForm((p) => ({ ...p, name: e.target.value }))}
                />
              </FormField>
              <FormField label="Paper Width">
                <SelectInput
                  value={profileForm.receiptPaperWidth}
                  onChange={(e) =>
                    setProfileForm((p) => ({ ...p, receiptPaperWidth: e.target.value }))
                  }
                >
                  <option value="80MM">80mm Thermal</option>
                  <option value="58MM">58mm Compact</option>
                </SelectInput>
              </FormField>
              <FormField label="Printer Fallback">
                <SelectInput
                  value={profileForm.printerFallbackMode}
                  onChange={(e) =>
                    setProfileForm((p) => ({ ...p, printerFallbackMode: e.target.value }))
                  }
                >
                  <option value="BROWSER_PRINT">Browser Print Dialog</option>
                  <option value="EMAIL_RECEIPT">Email Digital Receipt</option>
                  <option value="MANUAL_QUEUE">Hold in Spooler Queue</option>
                </SelectInput>
              </FormField>
            </div>
            <Button type="submit" variant="primary" disabled={busy}>
              Save Hardware Profile
            </Button>
          </form>

          <form className={posStyles.panelCard} onSubmit={handleCreateDevice}>
            <h3 className={posStyles.panelTitle}>2. Attach Peripheral to Selected Register</h3>
            <div className={posStyles.formGrid}>
              <FormField label="Device Code" required>
                <TextInput
                  value={deviceForm.deviceCode}
                  onChange={(e) => setDeviceForm((p) => ({ ...p, deviceCode: e.target.value }))}
                />
              </FormField>
              <FormField label="Peripheral Name" required>
                <TextInput
                  value={deviceForm.name}
                  onChange={(e) => setDeviceForm((p) => ({ ...p, name: e.target.value }))}
                />
              </FormField>
              <FormField label="Device Type">
                <SelectInput
                  value={deviceForm.deviceType}
                  onChange={(e) => setDeviceForm((p) => ({ ...p, deviceType: e.target.value }))}
                >
                  <option value="RECEIPT_PRINTER">Receipt Printer</option>
                  <option value="BARCODE_SCANNER">Barcode Scanner</option>
                  <option value="CASH_DRAWER">Cash Drawer</option>
                  <option value="PAYMENT_TERMINAL">Payment Terminal</option>
                  <option value="WEIGHT_SCALE">Weight Scale</option>
                  <option value="CUSTOMER_DISPLAY">Customer Pole Display</option>
                </SelectInput>
              </FormField>
              <FormField label="Driver Protocol">
                <SelectInput
                  value={deviceForm.driverProtocol}
                  onChange={(e) => setDeviceForm((p) => ({ ...p, driverProtocol: e.target.value }))}
                >
                  <option value="ESC_POS_NETWORK">ESC/POS Network</option>
                  <option value="ESC_POS_USB">ESC/POS USB</option>
                  <option value="BROWSER_PRINT">Browser Print</option>
                  <option value="HID_WEDGE">USB HID Wedge</option>
                  <option value="SERIAL_SCALE">Serial Scale</option>
                  <option value="SIMULATED_TERMINAL">Simulated Card Terminal</option>
                </SelectInput>
              </FormField>
            </div>
            <Button type="submit" variant="primary" disabled={busy || !selectedRegisterId}>
              Register Peripheral
            </Button>
          </form>
        </div>
      </PermissionGate>

      <div className={posStyles.panelCard}>
        <h3 className={posStyles.panelTitle}>
          Attached Peripherals &amp; Simulator Contracts ({devices.length})
        </h3>
        {devices.length === 0 ? (
          <EmptyState
            title="No peripherals attached to this lane"
            description="Register a thermal printer, cash drawer, scanner, or card terminal above."
          />
        ) : (
          <DataTable
            columns={[
              {
                key: 'device_code',
                header: 'Code',
                render: (d) => <strong>{d.device_code}</strong>
              },
              { key: 'device_type', header: 'Type', render: (d) => d.device_type },
              { key: 'driver_protocol', header: 'Protocol', render: (d) => d.driver_protocol },
              {
                key: 'status',
                header: 'Status',
                render: (d) => <StatusBadge status={d.status} variant={hwBadgeVariant(d.status)} />
              },
              {
                key: 'simulator_mode',
                header: 'Simulator State',
                render: (d) => (
                  <SelectInput
                    value={d.simulator_mode}
                    onChange={(e) => handleSimulatorChange(d, e.target.value)}
                    disabled={busy}
                  >
                    <option value="HEALTHY">HEALTHY</option>
                    <option value="PAPER_OUT">PAPER_OUT</option>
                    <option value="JAMMED">JAMMED</option>
                    <option value="OFFLINE">OFFLINE</option>
                    <option value="TIMEOUT">TIMEOUT</option>
                    <option value="DECLINED">DECLINED</option>
                  </SelectInput>
                )
              },
              {
                key: 'diag',
                header: 'Diagnostics',
                render: (d) => (
                  <PermissionGate anyPermissions={[PERMISSIONS.POS_HARDWARE_TEST]}>
                    <Button size="sm" onClick={() => handleRunDiagnostic(d)} disabled={busy}>
                      Run Self-Test
                    </Button>
                  </PermissionGate>
                )
              }
            ]}
            rows={devices}
            rowKey={(d) => d.id}
          />
        )}
      </div>

      <div className={posStyles.formGrid}>
        <div className={posStyles.panelCard}>
          <h3 className={posStyles.panelTitle}>Barcode Wedge &amp; Variable Weight Tester</h3>
          <div className={posStyles.hwActionRow}>
            <TextInput value={scanInput} onChange={(e) => setScanInput(e.target.value)} />
            <Button onClick={handleParseBarcode} disabled={busy}>
              Parse Scan
            </Button>
          </div>
          {scanResult ? (
            <pre className={posStyles.hwLogPre}>{JSON.stringify(scanResult, null, 2)}</pre>
          ) : null}
        </div>

        <div className={posStyles.panelCard}>
          <h3 className={posStyles.panelTitle}>Cash Drawer &amp; Card Terminal Simulator</h3>
          <div className={posStyles.formGrid}>
            <FormField label="Drawer Trigger">
              <SelectInput value={drawerReason} onChange={(e) => setDrawerReason(e.target.value)}>
                <option value="NO_SALE">NO_SALE (Audit Note Required)</option>
                <option value="DIAGNOSTIC_TEST">DIAGNOSTIC_TEST</option>
              </SelectInput>
            </FormField>
            <FormField label="Drawer Audit Note">
              <TextInput value={drawerNote} onChange={(e) => setDrawerNote(e.target.value)} />
            </FormField>
          </div>
          <div className={posStyles.hwActionRow}>
            <Button onClick={handleKickDrawer} disabled={busy || !selectedRegisterId}>
              Kick Cash Drawer
            </Button>
            <TextInput value={terminalAmount} onChange={(e) => setTerminalAmount(e.target.value)} />
            <Button
              variant="primary"
              onClick={handleTerminalCharge}
              disabled={busy || !selectedRegisterId}
            >
              Authorize Card Terminal
            </Button>
          </div>
        </div>
      </div>

      <div className={posStyles.panelCard}>
        <div className={posStyles.hwActionRow}>
          <h3 className={posStyles.panelTitle}>
            Print Spooler &amp; Fallback Queue ({printJobs.length})
          </h3>
          <PermissionGate anyPermissions={[PERMISSIONS.POS_PRINT_EXECUTE]}>
            <Button size="sm" onClick={handleTestPrint} disabled={busy || !selectedRegisterId}>
              Dispatch Test Print
            </Button>
          </PermissionGate>
        </div>
        {printJobs.length > 0 ? (
          <DataTable
            columns={[
              {
                key: 'job_number',
                header: 'Job #',
                render: (j) => <strong>{j.job_number}</strong>
              },
              { key: 'document_type', header: 'Document', render: (j) => j.document_type },
              {
                key: 'status',
                header: 'Status',
                render: (j) => <StatusBadge status={j.status} variant={hwBadgeVariant(j.status)} />
              },
              {
                key: 'last_error',
                header: 'Diagnostics',
                render: (j) => j.last_error || j.fallback_channel || 'OK'
              },
              {
                key: 'actions',
                header: 'Fallback / Retry',
                render: (j) => (
                  <div className={posStyles.hwActionRow}>
                    <Button
                      size="sm"
                      onClick={() => handleResolvePrint(j, 'RETRY_DEVICE')}
                      disabled={busy}
                    >
                      Retry
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => handleResolvePrint(j, 'FALLBACK_BROWSER')}
                      disabled={busy}
                    >
                      Browser Print
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => handleResolvePrint(j, 'FALLBACK_EMAIL')}
                      disabled={busy}
                    >
                      Email
                    </Button>
                  </div>
                )
              }
            ]}
            rows={printJobs}
            rowKey={(j) => j.id}
          />
        ) : null}
      </div>

      <div className={posStyles.panelCard}>
        <h3 className={posStyles.panelTitle}>
          Recent Terminal Intents ({terminalIntents.length}) • Drawer Kicks ({drawerKicks.length}) •
          Diagnostics ({diagnostics.length})
        </h3>
        {diagnostics.length > 0 ? (
          <DataTable
            columns={[
              { key: 'sequence_no', header: 'Seq', render: (r) => `#${r.sequence_no}` },
              { key: 'device_type', header: 'Peripheral', render: (r) => r.device_type },
              {
                key: 'outcome',
                header: 'Outcome',
                render: (r) => (
                  <StatusBadge status={r.outcome} variant={hwBadgeVariant(r.outcome)} />
                )
              },
              { key: 'summary', header: 'Summary', render: (r) => r.summary }
            ]}
            rows={diagnostics}
            rowKey={(r) => r.id}
          />
        ) : null}
      </div>

      <Modal
        open={Boolean(previewPayload)}
        onClose={() => setPreviewPayload(null)}
        title="Thermal Receipt Browser Print Fallback"
      >
        <div className={posStyles.panelCard}>
          <pre className={posStyles.hwLogPre}>{previewPayload || ''}</pre>
          <Button type="button" variant="primary" onClick={() => window.print()}>
            Trigger Browser Print
          </Button>
        </div>
      </Modal>
    </div>
  );
}
