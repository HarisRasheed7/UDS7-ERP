'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import shared from '@platform/shared';
import {
  EmptyState,
  PageHeader,
  RouteAccessGuard,
  StatusBadge,
  Breadcrumbs
} from '../../../components';
import styles from '../../workspace.module.css';

const { PERMISSIONS } = shared;

const MODULE_META = Object.freeze({
  finance: {
    title: 'Finance & General Ledger',
    subtitle: 'Double-entry journals, fiscal period locking, and maker-checker payment controls.',
    permission: PERMISSIONS.FINANCE_JOURNAL_VIEW,
    targetPhase: 'Phase 16'
  },
  inventory: {
    title: 'Inventory & Stock Control',
    subtitle: 'Immutable stock ledger, multi-warehouse balances, and valuation adjustments.',
    permission: PERMISSIONS.INVENTORY_STOCK_VIEW,
    targetPhase: 'Phase 17'
  },
  procurement: {
    title: 'Purchasing & Suppliers',
    subtitle: 'Purchase requisitions, approved vendor orders, and goods receipt.',
    permission: PERMISSIONS.PURCHASE_ORDER_VIEW,
    targetPhase: 'Phase 18'
  }
});

export default function ModuleWorkspacePlaceholderPage() {
  const params = useParams();
  const slug = Array.isArray(params?.slug) ? params.slug[0] : params?.slug;
  const meta = MODULE_META[slug];

  if (!meta) {
    return (
      <RouteAccessGuard requiresAuth requiresOrg title="Unknown Module">
        <EmptyState
          eyebrow="404 · Module Route"
          title="Module workspace not registered"
          description="The requested domain module route does not match any configured workspace."
          primaryAction={
            <Link href="/" className={styles.primaryBtn}>
              Return to Overview
            </Link>
          }
        />
      </RouteAccessGuard>
    );
  }

  return (
    <RouteAccessGuard
      requiresAuth
      requiresOrg
      title={meta.title}
      anyPermissions={[meta.permission]}
    >
      <PageHeader
        breadcrumbs={<Breadcrumbs entityLabel={meta.title} />}
        title={meta.title}
        subtitle={meta.subtitle}
        statusBadge={<StatusBadge label={`Planned · ${meta.targetPhase}`} variant="info" />}
      />

      <EmptyState
        eyebrow="Authorized Workspace Shell Ready"
        title={`${meta.title} Access Verified`}
        description={`Your account holds ${meta.permission} in the active organization. Operational domain screens and transaction workflows will mount cleanly inside this shell template in ${meta.targetPhase}.`}
        primaryAction={
          <Link href="/" className={styles.primaryBtn}>
            Back to Workspace Overview
          </Link>
        }
        secondaryAction={
          <Link href="/access-control" className={styles.secondaryBtn}>
            Inspect RBAC Permissions
          </Link>
        }
      />
    </RouteAccessGuard>
  );
}
