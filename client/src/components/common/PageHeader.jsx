'use client';

import styles from './PageHeader.module.css';

export function PageHeader({
  breadcrumbs = null,
  title,
  subtitle = null,
  statusBadge = null,
  actions = null
}) {
  return (
    <header className={styles.header}>
      {breadcrumbs}
      <div className={styles.topRow}>
        <div className={styles.headingGroup}>
          <div className={styles.titleRow}>
            <h1 className={styles.title}>{title}</h1>
            {statusBadge}
          </div>
          {subtitle ? <p className={styles.subtitle}>{subtitle}</p> : null}
        </div>
        {actions ? <div className={styles.actions}>{actions}</div> : null}
      </div>
    </header>
  );
}
