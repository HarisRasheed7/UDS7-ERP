'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import shared from '@platform/shared';
import { usePermissions } from '../../../hooks/usePermissions';
import styles from './MasterDataHubNav.module.css';

const { PERMISSIONS } = shared;

const HUB_ITEMS = Object.freeze([
  {
    href: '/master-data',
    label: 'Reference Data & Imports',
    anyPermissions: [PERMISSIONS.MASTER_DATA_REFERENCE_VIEW]
  },
  {
    href: '/master-data/products',
    label: 'Products & Services',
    anyPermissions: [PERMISSIONS.PRODUCTS_CATALOG_VIEW]
  },
  {
    href: '/master-data/customers',
    label: 'Customers',
    anyPermissions: [PERMISSIONS.CUSTOMERS_PROFILE_VIEW]
  },
  {
    href: '/master-data/suppliers',
    label: 'Suppliers',
    anyPermissions: [PERMISSIONS.SUPPLIERS_PROFILE_VIEW]
  }
]);

export function MasterDataHubNav() {
  const pathname = usePathname();
  const { canAny } = usePermissions();

  const visibleItems = HUB_ITEMS.filter(
    (item) => !item.anyPermissions?.length || canAny(item.anyPermissions)
  );

  return (
    <nav aria-label="Master Data Workspaces" className={styles.subnav}>
      {visibleItems.map((item) => {
        const isActive = pathname === item.href;
        return (
          <Link
            key={item.href}
            href={item.href}
            className={`${styles.tabLink} ${isActive ? styles.tabLinkActive : ''}`}
            aria-current={isActive ? 'page' : undefined}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
