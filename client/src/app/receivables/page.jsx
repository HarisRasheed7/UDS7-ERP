'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import { MetricCard, RouteAccessGuard } from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { accountingService, arService, masterDataService, salesService } from '../../services';
import { CollectionsAgingTab } from './CollectionsAgingTab';
import { InvoicesCreditsTab } from './InvoicesCreditsTab';
import { ReceiptsAllocationsTab } from './ReceiptsAllocationsTab';
import styles from './receivables.module.css';

const { DEFAULT_CURRENCY_CODE, formatCurrencyDisplay } = shared;

function unwrapList(res) {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.customers)) return res.customers;
  if (Array.isArray(res?.data)) return res.data;
  if (Array.isArray(res?.data?.items)) return res.data.items;
  return [];
}

function ReceivablesWorkspaceBody() {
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

  const [activeTab, setActiveTab] = useState('invoices');
  const [controlSettings, setControlSettings] = useState(null);
  const [accounts, setAccounts] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [handoffs, setHandoffs] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [receipts, setReceipts] = useState([]);
  const [creditNotes, setCreditNotes] = useState([]);
  const [disputes, setDisputes] = useState([]);
  const [reminders, setReminders] = useState([]);
  const [agingReport, setAgingReport] = useState(null);
  const [reconciliation, setReconciliation] = useState(null);

  const refreshAll = useCallback(async () => {
    if (!tenantContext?.organizationId) return;
    try {
      const [
        ctrlRes,
        invRes,
        recRes,
        crRes,
        dispRes,
        remRes,
        agingRes,
        acctRes,
        custRes,
        handoffRes,
        reconRes
      ] = await Promise.all([
        arService.getControlSettings(tenantContext).catch(() => null),
        arService.listInvoices(tenantContext, { limit: 100 }),
        arService.listReceipts(tenantContext, { limit: 100 }),
        arService.listCreditNotes(tenantContext, { limit: 100 }),
        arService.listDisputes(tenantContext, { limit: 100 }),
        arService.listReminders(tenantContext, { limit: 100 }),
        arService.getAgingReport(tenantContext),
        accountingService.listAccounts(tenantContext, { limit: 100 }).catch(() => []),
        masterDataService.listCustomers(tenantContext, { limit: 100 }).catch(() => ({
          customers: []
        })),
        salesService.listInvoicingHandoffs(tenantContext, { limit: 50 }).catch(() => []),
        arService.reconcileSubledgerToGl(tenantContext).catch(() => null)
      ]);

      setControlSettings(ctrlRes?.data || ctrlRes || null);
      setInvoices(unwrapList(invRes));
      setReceipts(unwrapList(recRes));
      setCreditNotes(unwrapList(crRes));
      setDisputes(unwrapList(dispRes));
      setReminders(unwrapList(remRes));
      setAgingReport(agingRes?.data || agingRes || null);
      setAccounts(unwrapList(acctRes));
      setCustomers(unwrapList(custRes));
      setHandoffs(unwrapList(handoffRes));
      setReconciliation(reconRes?.data || reconRes || null);
    } catch (err) {
      notify.error(err?.message || 'Unable to load Accounts Receivable data');
    }
  }, [tenantContext, notify]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  return (
    <ListWorkspaceTemplate
      title="Accounts Receivable & Customer Collections"
      subtitle="Customer invoices, idempotent receipts, partial payment allocations, credit notes, aging, disputes, and GL control reconciliation."
    >
      <div className={styles.arWrap}>
        <div className={styles.metricsRow}>
          <MetricCard label="AR Invoices" value={String(invoices.length)} />
          <MetricCard label="Customer Receipts" value={String(receipts.length)} />
          <MetricCard
            label="Net Open Receivables"
            value={formatCurrencyDisplay(
              agingReport?.totals?.netReceivable || '0.0000',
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

        <div className={styles.tabBar} role="tablist" aria-label="Accounts Receivable tabs">
          {[
            { id: 'invoices', label: `Invoices & Credits (${invoices.length})` },
            { id: 'receipts', label: `Receipts & Allocations (${receipts.length})` },
            { id: 'collections', label: `Aging, Collections & GL Reconciliation` }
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

        {activeTab === 'invoices' ? (
          <InvoicesCreditsTab
            tenantContext={tenantContext}
            controlSettings={controlSettings}
            accounts={accounts}
            customers={customers}
            handoffs={handoffs}
            invoices={invoices}
            creditNotes={creditNotes}
            onRefresh={refreshAll}
          />
        ) : null}

        {activeTab === 'receipts' ? (
          <ReceiptsAllocationsTab
            tenantContext={tenantContext}
            customers={customers}
            invoices={invoices}
            receipts={receipts}
            onRefresh={refreshAll}
          />
        ) : null}

        {activeTab === 'collections' ? (
          <CollectionsAgingTab
            tenantContext={tenantContext}
            customers={customers}
            invoices={invoices}
            disputes={disputes}
            reminders={reminders}
            agingReport={agingReport}
            reconciliation={reconciliation}
            onRefresh={refreshAll}
          />
        ) : null}
      </div>
    </ListWorkspaceTemplate>
  );
}

export default function ReceivablesPage() {
  return (
    <RouteAccessGuard routePath="/receivables">
      <ReceivablesWorkspaceBody />
    </RouteAccessGuard>
  );
}
