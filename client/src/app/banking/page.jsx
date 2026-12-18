'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import { MetricCard, RouteAccessGuard, Tabs } from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { accountingService, bankingService } from '../../services';
import { AccountsInstrumentsTab } from './AccountsInstrumentsTab';
import { ReconciliationProviderTab } from './ReconciliationProviderTab';
import { TransactionsTransfersTab } from './TransactionsTransfersTab';
import styles from './banking.module.css';

const { DEFAULT_CURRENCY_CODE, formatCurrencyDisplay } = shared;

function unwrapList(res) {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.data)) return res.data;
  if (Array.isArray(res?.data?.items)) return res.data.items;
  return [];
}

function BankingWorkspaceBody() {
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

  const [activeTab, setActiveTab] = useState('accounts');
  const [glAccounts, setGlAccounts] = useState([]);
  const [bankAccounts, setBankAccounts] = useState([]);
  const [instruments, setInstruments] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [transfers, setTransfers] = useState([]);
  const [statements, setStatements] = useState([]);
  const [reconciliations, setReconciliations] = useState([]);
  const [providerEvents, setProviderEvents] = useState([]);
  const [cashPosition, setCashPosition] = useState(null);

  const refreshAll = useCallback(async () => {
    if (!tenantContext?.organizationId) return;
    try {
      const [glRes, acctRes, instRes, txRes, trfRes, stmtRes, reconRes, prvRes, posRes] =
        await Promise.all([
          accountingService.listAccounts(tenantContext, { limit: 100 }).catch(() => []),
          bankingService.listBankAccounts(tenantContext, { limit: 100 }),
          bankingService.listPaymentInstruments(tenantContext, { limit: 100 }),
          bankingService.listBankTransactions(tenantContext, { limit: 100 }),
          bankingService.listBankTransfers(tenantContext, { limit: 100 }),
          bankingService.listBankStatements(tenantContext, { limit: 100 }),
          bankingService.listBankReconciliations(tenantContext, { limit: 100 }),
          bankingService.listProviderEvents(tenantContext, { limit: 100 }),
          bankingService.getCashPositionAndGlReconciliation(tenantContext).catch(() => null)
        ]);

      setGlAccounts(unwrapList(glRes));
      setBankAccounts(unwrapList(acctRes));
      setInstruments(unwrapList(instRes));
      setTransactions(unwrapList(txRes));
      setTransfers(unwrapList(trfRes));
      setStatements(unwrapList(stmtRes));
      setReconciliations(unwrapList(reconRes));
      setProviderEvents(unwrapList(prvRes));
      setCashPosition(posRes || null);
    } catch (err) {
      notify.error(err?.message || 'Unable to load Cash & Banking data');
    }
  }, [tenantContext, notify]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  return (
    <ListWorkspaceTemplate
      title="Cash, Banking & Payment Instruments"
      subtitle="Manage cash boxes, bank accounts, checks & payment instruments, SoD transfers, provider webhooks, and bank statement reconciliation."
    >
      <div className={styles.stack}>
        <div className={styles.kpiGrid}>
          <MetricCard label="Cash & Bank Accounts" value={String(bankAccounts.length)} />
          <MetricCard
            label="Total Book Cash"
            value={formatCurrencyDisplay(
              cashPosition?.totalBookBalance || '0.0000',
              activeOrganization?.defaultCurrency || DEFAULT_CURRENCY_CODE
            )}
          />
          <MetricCard
            label="Total GL Cash"
            value={formatCurrencyDisplay(
              cashPosition?.totalGlBalance || '0.0000',
              activeOrganization?.defaultCurrency || DEFAULT_CURRENCY_CODE
            )}
          />
          <MetricCard
            label="Book-to-GL Variance"
            value={formatCurrencyDisplay(
              cashPosition?.totalVariance || '0.0000',
              activeOrganization?.defaultCurrency || DEFAULT_CURRENCY_CODE
            )}
          />
        </div>

        <Tabs
          label="Cash and Banking Sections"
          activeTabId={activeTab}
          onSelectTab={setActiveTab}
          tabs={[
            { id: 'accounts', label: 'Accounts & Instruments', count: bankAccounts.length },
            { id: 'transactions', label: 'Transactions & Transfers', count: transactions.length },
            { id: 'reconciliation', label: 'Reconciliation & Providers', count: statements.length }
          ]}
        />

        {activeTab === 'accounts' && (
          <AccountsInstrumentsTab
            tenantContext={tenantContext}
            glAccounts={glAccounts}
            bankAccounts={bankAccounts}
            instruments={instruments}
            onRefresh={refreshAll}
          />
        )}

        {activeTab === 'transactions' && (
          <TransactionsTransfersTab
            tenantContext={tenantContext}
            glAccounts={glAccounts}
            bankAccounts={bankAccounts}
            transactions={transactions}
            transfers={transfers}
            onRefresh={refreshAll}
          />
        )}

        {activeTab === 'reconciliation' && (
          <ReconciliationProviderTab
            tenantContext={tenantContext}
            bankAccounts={bankAccounts}
            glAccounts={glAccounts}
            statements={statements}
            reconciliations={reconciliations}
            providerEvents={providerEvents}
            cashPosition={cashPosition}
            onRefresh={refreshAll}
          />
        )}
      </div>
    </ListWorkspaceTemplate>
  );
}

export default function BankingPage() {
  return (
    <RouteAccessGuard routePath="/banking">
      <BankingWorkspaceBody />
    </RouteAccessGuard>
  );
}
