'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { buildBreadcrumbs } from '../../navigation/breadcrumbs';
import { useOrganization } from '../../hooks/useOrganization';
import styles from './Breadcrumbs.module.css';

export function Breadcrumbs({ entityLabel = null }) {
  const pathname = usePathname();
  const { activeOrganization } = useOrganization();
  const crumbs = buildBreadcrumbs(pathname, {
    organizationName: activeOrganization?.name || 'Workspace',
    entityLabel
  });

  return (
    <nav className={styles.nav} aria-label="Breadcrumb">
      <ol className={styles.list}>
        {crumbs.map((crumb, index) => (
          <li key={`${crumb.href}-${index}`} className={styles.item}>
            {index > 0 ? (
              <span className={styles.separator} aria-hidden="true">
                /
              </span>
            ) : null}
            {crumb.isCurrent ? (
              <span className={styles.current} aria-current="page">
                {crumb.label}
              </span>
            ) : (
              <Link href={crumb.href} className={styles.link}>
                {crumb.label}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
