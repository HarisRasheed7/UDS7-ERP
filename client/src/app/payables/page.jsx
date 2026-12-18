'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import { MetricCard, RouteAccessGuard } from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { accountingService, apService, masterDataService, purchasingService } from '../../services';
import { AgingReconciliationTab } from './AgingReconciliationTab';
import { BillsMatchTab } from './BillsMatchTab';
import { PaymentsSchedulesTab } from './PaymentsSchedulesTab';
import styles from './payables.module.css';

const { DEFAULT_CURRENCY_CODE, formatCurrencyDisplay } = shared;

function unwrapList(res) {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.suppliers)) return res.suppliers;
  if (Array.isArray(res?.data)) return res.data;
  if (Array.isArray(res?.data?.items)) return res.data.items;
  return [];
}

function PayablesWorkspaceBody() {
  const { activeOrganization, activeScope } = useOrganization();
  const notify = useNotifications();

  const tenantContext = useMemo(
    () =>
      activeOrganization
        ? {
            organizationId: activeOrganization.id,
            companyId: activeScope?.companyId || null,
            branchId: activeScope?.branchId || null
          }
        : null,
    [activeOrganization, activeScope]
  );

  const [activeTab, setActiveTab] = useState('bills');
  const [controlSettings, setControlSettings] = useState(null);
  const [accounts, setAccounts] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [handoffs, setHandoffs] = useState([]);
  const [bills, setBills] = useState([]);
  const [debitNotes, setDebitNotes] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [payments, setPayments] = useState([]);
  const [agingReport, setAgingReport] = useState(null);
  const [reconciliation, setReconciliation] = useState(null);

  const refreshAll = useCallback(async () => {
    if (!tenantContext?.organizationId) return;
    try {
      const [
        ctrlRes,
        billsRes,
        debitRes,
        schedRes,
        payRes,
        agingRes,
        acctRes,
        suppRes,
        handoffRes,
        reconRes
      ] = await Promise.all([
        apService.getControlSettings(tenantContext).catch(() => null),
        apService.listBills(tenantContext, { limit: 100 }),
        apService.listDebitNotes(tenantContext, { limit: 100 }),
        apService.listPaymentSchedules(tenantContext, { limit: 100 }),
        apService.listPayments(tenantContext, { limit: 100 }),
        apService.getAgingReport(tenantContext),
        accountingService.listAccounts(tenantContext, { limit: 100 }).catch(() => []),
        masterDataService.listSuppliers(tenantContext, { limit: 100 }).catch(() => ({
          suppliers: []
        })),
        purchasingService.listApHandoffs(tenantContext, { limit: 50 }).catch(() => []),
        apService.reconcileSubledgerToGl(tenantContext).catch(() => null)
      ]);

      setControlSettings(ctrlRes || null);
      setBills(unwrapList(billsRes));
      setDebitNotes(unwrapList(debitRes));
      setSchedules(unwrapList(schedRes));
      setPayments(unwrapList(payRes));
      setAgingReport(agingRes || null);
      setAccounts(unwrapList(acctRes));
      setSuppliers(unwrapList(suppRes));
      setHandoffs(unwrapList(handoffRes));
      setReconciliation(reconRes || null);
    } catch (err) {
      notify.error(err?.message || 'Unable to load Accounts Payable data');
    }
  }, [tenantContext, notify]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  return (
    <ListWorkspaceTemplate
      title="Accounts Payable & Supplier Payments"
      subtitle="Supplier AP bills, 3-way PO/GR match verification, holds, payment schedules, maker-checker payments, debit notes, AP aging, and GL control reconciliation."
    >
      <div className={styles.apWrap}>
        <div className={styles.metricsRow}>
          <MetricCard label="Supplier Bills" value={String(bills.length)} />
          <MetricCard label="Supplier Payments" value={String(payments.length)} />
          <MetricCard
            label="Net Open Payables"
            value={formatCurrencyDisplay(
              agingReport?.totals?.netPayable || '0.0000',
              activeOrganization?.defaultCurrency || DEFAULT_CURRENCY_CODE
            )}
          />
          <MetricCard
            label="GL Reconciliation"
            value={
              reconciliation
                ? reconciliation.reconciled
                  ? 'Balanced (0.0000)'
                  : `Variance ${reconciliation.variance}`
                : 'Not Configured'
            }
          />
        </div>

        <div className={styles.tabBar} role="tablist" aria-label="Accounts Payable tabs">
          {[
            { id: 'bills', label: `Bills, 3-Way Match & Debits (${bills.length})` },
            { id: 'payments', label: `Payments & Schedules (${payments.length})` },
            { id: 'reporting', label: 'AP Aging, Statements & GL Reconciliation' }
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={activeTab === t.id}
              className={`${styles.tabBtn} ${activeTab === t.id ? styles.tabBtnActive : ''}`}
              onClick={() => setActiveTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        {activeTab === 'bills' ? (
          <BillsMatchTab
            tenantContext={tenantContext}
            controlSettings={controlSettings}
            accounts={accounts}
            suppliers={suppliers}
            handoffs={handoffs}
            bills={bills}
            debitNotes={debitNotes}
            onRefresh={refreshAll}
          />
        ) : null}

        {activeTab === 'payments' ? (
          <PaymentsSchedulesTab
            tenantContext={tenantContext}
            suppliers={suppliers}
            bills={bills}
            schedules={schedules}
            payments={payments}
            onRefresh={refreshAll}
          />
        ) : null}

        {activeTab === 'reporting' ? (
          <AgingReconciliationTab
            tenantContext={tenantContext}
            suppliers={suppliers}
            agingReport={agingReport}
            reconciliation={reconciliation}
            onRefresh={refreshAll}
          />
        ) : null}
      </div>
    </ListWorkspaceTemplate>
  );
}

export default function PayablesPage() {
  return (
    <RouteAccessGuard routePath="/payables">
      <PayablesWorkspaceBody />
    </RouteAccessGuard>
  );
}
