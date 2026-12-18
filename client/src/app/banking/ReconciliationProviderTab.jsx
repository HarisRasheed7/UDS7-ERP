'use client';

import { useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  DataTable,
  EmptyState,
  FormField,
  PermissionGate,
  SelectInput,
  StatusBadge,
  TextInput
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { bankingService } from '../../services';
import styles from './banking.module.css';

const { PERMISSIONS } = shared;

function reconVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'COMPLETED':
    case 'PROCESSED':
    case 'RECONCILED':
      return 'success';
    case 'OPEN':
    case 'IN_RECONCILIATION':
    case 'IMPORTED':
      return 'warning';
    case 'REVERSED':
    case 'FAILED_RECOVERABLE':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function ReconciliationProviderTab({
  tenantContext,
  bankAccounts = [],
  glAccounts = [],
  statements = [],
  reconciliations = [],
  providerEvents = [],
  cashPosition = null,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [stmtForm, setStmtForm] = useState({
    bankAccountId: bankAccounts[0]?.id || '',
    statementDate: new Date().toISOString().slice(0, 10),
    openingBalance: '0.00',
    closingBalance: '',
    lineDesc: 'Deposit clearing batch',
    lineDir: 'CREDIT',
    lineAmt: ''
  });

  const [providerForm, setProviderForm] = useState({
    providerCode: 'STRIPE',
    externalEventId: '',
    eventType: 'charge.settled',
    bankAccountId: bankAccounts[0]?.id || '',
    offsetGlAccountId: glAccounts[0]?.id || '',
    amount: '',
    eventDate: new Date().toISOString().slice(0, 10)
  });

  async function handleImportStatement(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await bankingService.importBankStatement(tenantContext, {
        bankAccountId: stmtForm.bankAccountId || bankAccounts[0]?.id,
        statementDate: stmtForm.statementDate,
        periodStartDate: stmtForm.statementDate,
        periodEndDate: stmtForm.statementDate,
        openingBalance: stmtForm.openingBalance,
        closingBalance: stmtForm.closingBalance,
        lines: [
          {
            txDate: stmtForm.statementDate,
            description: stmtForm.lineDesc,
            direction: stmtForm.lineDir,
            amount: stmtForm.lineAmt
          }
        ]
      });
      notify.success('Bank statement imported cleanly with auto-match check.');
      setStmtForm((p) => ({ ...p, closingBalance: '', lineAmt: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to import bank statement.');
    } finally {
      setBusy(false);
    }
  }

  async function handleStartReconciliation(statement) {
    setBusy(true);
    try {
      await bankingService.startBankReconciliation(tenantContext, {
        statementId: statement.id
      });
      notify.success(`Started reconciliation session for ${statement.statement_number}.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to start bank reconciliation.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCompleteRecon(recon) {
    setBusy(true);
    try {
      await bankingService.completeBankReconciliation(tenantContext, recon.id, {
        expectedVersion: recon.version
      });
      notify.success(`Completed reconciliation ${recon.reconciliation_number}.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to complete bank reconciliation.');
    } finally {
      setBusy(false);
    }
  }

  async function handleIngestProvider(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await bankingService.ingestProviderEvent(tenantContext, {
        ...providerForm,
        bankAccountId: providerForm.bankAccountId || bankAccounts[0]?.id,
        offsetGlAccountId: providerForm.offsetGlAccountId || glAccounts[0]?.id || null
      });
      notify.success('External provider event ingested.');
      setProviderForm((p) => ({ ...p, externalEventId: '', amount: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to ingest provider event.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRecoverEvent(ev) {
    setBusy(true);
    try {
      await bankingService.recoverProviderEvent(tenantContext, ev.id, {
        offsetGlAccountId: glAccounts[0]?.id || null,
        expectedVersion: ev.version
      });
      notify.success(`Recovered provider event ${ev.external_event_id}.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to recover provider event.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <div className={styles.panelGrid}>
        <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_BANKING_RECONCILE]}>
          <form onSubmit={handleImportStatement} className={styles.stack}>
            <h3>Import Bank Statement</h3>
            <div className={styles.formGrid}>
              <FormField label="Bank Account" required>
                <SelectInput
                  value={stmtForm.bankAccountId}
                  onChange={(e) => setStmtForm((p) => ({ ...p, bankAccountId: e.target.value }))}
                >
                  <option value="">Select Account...</option>
                  {bankAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.account_code} - {a.account_name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Statement Date" required>
                <TextInput
                  type="date"
                  value={stmtForm.statementDate}
                  onChange={(e) => setStmtForm((p) => ({ ...p, statementDate: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Closing Balance" required>
                <TextInput
                  value={stmtForm.closingBalance}
                  onChange={(e) => setStmtForm((p) => ({ ...p, closingBalance: e.target.value }))}
                  placeholder="1000.00"
                  required
                />
              </FormField>
              <FormField label="Line Amount" required>
                <TextInput
                  value={stmtForm.lineAmt}
                  onChange={(e) => setStmtForm((p) => ({ ...p, lineAmt: e.target.value }))}
                  placeholder="1000.00"
                  required
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Import & Auto-Match
              </Button>
            </div>
          </form>
        </PermissionGate>

        <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_BANKING_PROVIDER_INGEST]}>
          <form onSubmit={handleIngestProvider} className={styles.stack}>
            <h3>Ingest External Provider Event</h3>
            <div className={styles.formGrid}>
              <FormField label="Provider" required>
                <SelectInput
                  value={providerForm.providerCode}
                  onChange={(e) => setProviderForm((p) => ({ ...p, providerCode: e.target.value }))}
                >
                  <option value="STRIPE">Stripe</option>
                  <option value="PAYPAL">PayPal</option>
                  <option value="ADYEN">Adyen</option>
                  <option value="BANK_FEED">Bank Feed</option>
                  <option value="LOCAL_GATEWAY">Local Gateway</option>
                </SelectInput>
              </FormField>
              <FormField label="External Event ID" required>
                <TextInput
                  value={providerForm.externalEventId}
                  onChange={(e) =>
                    setProviderForm((p) => ({ ...p, externalEventId: e.target.value }))
                  }
                  placeholder="evt_stripe_9901"
                  required
                />
              </FormField>
              <FormField label="Amount" required>
                <TextInput
                  value={providerForm.amount}
                  onChange={(e) => setProviderForm((p) => ({ ...p, amount: e.target.value }))}
                  placeholder="150.00"
                  required
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Ingest Event Idempotently
              </Button>
            </div>
          </form>
        </PermissionGate>
      </div>

      <h3>Cash Position vs General Ledger Control ({cashPosition?.accounts?.length || 0})</h3>
      {cashPosition?.accounts?.length ? (
        <DataTable
          rows={cashPosition.accounts}
          columns={[
            { key: 'accountCode', label: 'Bank Account' },
            { key: 'glAccountCode', label: 'GL Asset' },
            { key: 'bookBalance', label: 'Book Balance' },
            { key: 'reconciledBalance', label: 'Last Reconciled' },
            { key: 'glControlNetBalance', label: 'GL Balance' },
            { key: 'variance', label: 'Variance' }
          ]}
        />
      ) : (
        <EmptyState
          title="No cash position accounts loaded"
          description="Register bank accounts to compare subledger balances with GL control totals."
        />
      )}

      <h3>
        Bank Statements ({statements.length}) & Reconciliations ({reconciliations.length})
      </h3>
      {statements.length > 0 && (
        <DataTable
          rows={statements}
          columns={[
            { key: 'statement_number', label: 'Statement #' },
            { key: 'account_code', label: 'Account' },
            { key: 'closing_balance', label: 'Closing Balance' },
            {
              key: 'status',
              label: 'Status',
              render: (row) => (
                <StatusBadge variant={reconVariant(row.status)}>{row.status}</StatusBadge>
              )
            },
            {
              key: 'actions',
              label: 'Actions',
              render: (row) =>
                row.status !== 'RECONCILED' ? (
                  <Button size="sm" disabled={busy} onClick={() => handleStartReconciliation(row)}>
                    Reconcile
                  </Button>
                ) : null
            }
          ]}
        />
      )}

      {reconciliations.length > 0 && (
        <DataTable
          rows={reconciliations}
          columns={[
            { key: 'reconciliation_number', label: 'Recon #' },
            { key: 'statement_number', label: 'Statement' },
            { key: 'statement_closing_balance', label: 'Stmt Closing' },
            { key: 'book_balance_snapshot', label: 'Book Balance' },
            { key: 'difference_amount', label: 'Difference' },
            {
              key: 'status',
              label: 'Status',
              render: (row) => (
                <StatusBadge variant={reconVariant(row.status)}>{row.status}</StatusBadge>
              )
            },
            {
              key: 'actions',
              label: 'Actions',
              render: (row) =>
                row.status === 'OPEN' ? (
                  <Button size="sm" disabled={busy} onClick={() => handleCompleteRecon(row)}>
                    Complete
                  </Button>
                ) : null
            }
          ]}
        />
      )}

      <h3>External Payment Provider Events ({providerEvents.length})</h3>
      {providerEvents.length > 0 && (
        <DataTable
          rows={providerEvents}
          columns={[
            { key: 'provider_code', label: 'Provider' },
            { key: 'external_event_id', label: 'External ID' },
            { key: 'event_type', label: 'Event' },
            { key: 'amount', label: 'Amount' },
            {
              key: 'processing_status',
              label: 'Status',
              render: (row) => (
                <StatusBadge variant={reconVariant(row.processing_status)}>
                  {row.processing_status}
                </StatusBadge>
              )
            },
            {
              key: 'actions',
              label: 'Actions',
              render: (row) =>
                row.processing_status === 'FAILED_RECOVERABLE' ? (
                  <Button size="sm" disabled={busy} onClick={() => handleRecoverEvent(row)}>
                    Recover
                  </Button>
                ) : null
            }
          ]}
        />
      )}
    </div>
  );
}
