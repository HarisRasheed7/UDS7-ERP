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
  StatusBadge
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { apService } from '../../services';
import styles from './payables.module.css';

const { PERMISSIONS } = shared;

export function AgingReconciliationTab({
  tenantContext,
  suppliers = [],
  agingReport = null,
  reconciliation = null,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);
  const [statementSupplierId, setStatementSupplierId] = useState('');
  const [statementData, setStatementData] = useState(null);

  const handleLoadStatement = async () => {
    if (!statementSupplierId) {
      notify.error('Select a supplier to load statement.');
      return;
    }
    setBusy(true);
    try {
      const data = await apService.getSupplierStatement(tenantContext, statementSupplierId);
      setStatementData(data || null);
    } catch (err) {
      notify.error(err?.message || 'Failed to load supplier statement');
    } finally {
      setBusy(false);
    }
  };

  const handleRunReconcile = async () => {
    setBusy(true);
    try {
      await apService.reconcileSubledgerToGl(tenantContext);
      notify.success('AP subledger-to-GL reconciliation refreshed');
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to run AP GL reconciliation');
    } finally {
      setBusy(false);
    }
  };

  const agingSuppliers = agingReport?.suppliers || [];

  return (
    <div className={styles.sectionStack}>
      <div className={styles.panelCard}>
        <div className={styles.actionRow}>
          <h3 className={styles.panelTitle}>AP Subledger-to-GL Control Account Reconciliation</h3>
          <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AP_RECONCILE]}>
            <Button size="sm" variant="primary" disabled={busy} onClick={handleRunReconcile}>
              Run GL Reconciliation
            </Button>
          </PermissionGate>
        </div>
        {reconciliation ? (
          <div className={styles.summaryBanner}>
            <span>
              Control Account:{' '}
              <strong>
                {reconciliation.controlAccount?.accountCode || '—'}{' '}
                {reconciliation.controlAccount?.name || ''}
              </strong>
            </span>
            <span>
              Net AP Subledger: <strong>{reconciliation.netSubledgerPayables}</strong>
            </span>
            <span>
              GL Control Balance: <strong>{reconciliation.glControlNetBalance}</strong>
            </span>
            <span>
              Variance: <strong>{reconciliation.variance}</strong>{' '}
              <StatusBadge
                label={reconciliation.reconciled ? 'RECONCILED' : 'OUT OF BALANCE'}
                variant={reconciliation.reconciled ? 'success' : 'danger'}
              />
            </span>
          </div>
        ) : (
          <EmptyState
            title="Reconciliation not available"
            description="Configure AP control accounts and run GL reconciliation."
          />
        )}
      </div>

      <div className={styles.panelCard}>
        <h3 className={styles.panelTitle}>
          Supplier Aging Summary (As Of {agingReport?.asOfDate || 'Today'})
        </h3>
        {agingSuppliers.length === 0 ? (
          <EmptyState
            title="No open payables"
            description="All posted bills are settled or no open supplier balances exist."
          />
        ) : (
          <DataTable
            columns={[
              { key: 'supplierName', header: 'Supplier' },
              { key: 'current', header: 'Current' },
              { key: 'bucket1', header: '1-30 Days' },
              { key: 'bucket2', header: '31-60 Days' },
              { key: 'bucket3', header: '61-90 Days' },
              { key: 'bucketOver', header: '90+ Days' },
              { key: 'unappliedPaymentsAndDebits', header: 'Unapplied' },
              { key: 'netPayable', header: 'Net Payable' }
            ]}
            rows={agingSuppliers}
            rowKey={(r) => r.supplierId}
          />
        )}
      </div>

      <div className={styles.panelCard}>
        <h3 className={styles.panelTitle}>Supplier Statement of Account</h3>
        <div className={styles.formGrid}>
          <FormField label="Supplier">
            <SelectInput
              value={statementSupplierId}
              onChange={(e) => setStatementSupplierId(e.target.value)}
            >
              <option value="">Select Supplier...</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.supplier_code} — {s.name}
                </option>
              ))}
            </SelectInput>
          </FormField>
          <div className={styles.actionRow}>
            <Button variant="secondary" disabled={busy} onClick={handleLoadStatement}>
              Load Statement
            </Button>
          </div>
        </div>
        {statementData ? (
          <>
            <div className={styles.summaryBanner}>
              <span>
                Billed: <strong>{statementData.totalBilled}</strong>
              </span>
              <span>
                Payments: <strong>{statementData.totalPayments}</strong>
              </span>
              <span>
                Debit Notes: <strong>{statementData.totalDebitNotes}</strong>
              </span>
              <span>
                Closing Balance: <strong>{statementData.closingBalance}</strong>
              </span>
            </div>
            <DataTable
              columns={[
                { key: 'date', header: 'Date' },
                { key: 'documentType', header: 'Type' },
                { key: 'documentNumber', header: 'Document #' },
                { key: 'debitAmount', header: 'Debit' },
                { key: 'creditAmount', header: 'Credit' },
                { key: 'runningBalance', header: 'Running Balance' }
              ]}
              rows={statementData.entries || []}
              rowKey={(e) => `${e.documentType}-${e.documentId}`}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}
