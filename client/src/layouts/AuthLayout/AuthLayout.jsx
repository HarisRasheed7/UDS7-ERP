'use client';

import Link from 'next/link';
import { OfflineBanner } from '../../components/feedback/StatePanel';
import { ToastViewport } from '../../components/feedback/ToastViewport';
import { useOfflineStatus } from '../../hooks/useOfflineStatus';
import styles from './AuthLayout.module.css';

export function AuthLayout({ title, subtitle, children }) {
  const { isOffline, lastErrorMessage, checkConnectivity, checkingHealth } = useOfflineStatus();

  return (
    <div className={styles.wrapper}>
      <aside className={styles.aside} aria-label="Platform Overview">
        <div>
          <Link href="/" className={styles.brandRow} style={{ color: '#ffffff' }}>
            <span className={styles.brandMark} aria-hidden="true">
              ERP
            </span>
            <span>Enterprise Operating System</span>
          </Link>
          <h1 className={styles.asideTitle}>Multi-Organization Business Platform</h1>
          <p className={styles.asideCopy}>
            Unified operations across accounting, inventory, purchasing, and governance with strict
            tenant isolation, RBAC/ABAC scope enforcement, and immutable audit history.
          </p>
        </div>

        <ul className={styles.pillList}>
          <li className={styles.pill}>PostgreSQL Row-Level Isolation</li>
          <li className={styles.pill}>HttpOnly + CSRF Sessions</li>
          <li className={styles.pill}>Maker-Checker SoD Controls</li>
        </ul>
      </aside>

      <main className={styles.main}>
        {isOffline ? (
          <div style={{ width: 'min(460px, 100%)', marginBottom: '16px' }}>
            <OfflineBanner
              message={lastErrorMessage}
              onRetry={checkConnectivity}
              checking={checkingHealth}
            />
          </div>
        ) : null}
        <section className={styles.card} aria-labelledby="auth-card-title">
          <div>
            <h2 id="auth-card-title" className={styles.cardTitle}>
              {title}
            </h2>
            {subtitle ? <p className={styles.cardSubtitle}>{subtitle}</p> : null}
          </div>
          {children}
        </section>
      </main>

      <ToastViewport />
    </div>
  );
}
