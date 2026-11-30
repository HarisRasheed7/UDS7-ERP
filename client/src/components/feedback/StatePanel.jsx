'use client';

import Link from 'next/link';
import styles from './StatePanel.module.css';

export function LoadingState({
  title = 'Loading workspace',
  description = 'Synchronizing session and active tenant configuration...'
}) {
  return (
    <section className={styles.panel} aria-busy="true" aria-live="polite">
      <span className={styles.eyebrow}>Loading</span>
      <h2 className={styles.title}>{title}</h2>
      <p className={styles.description}>{description}</p>
      <div className={styles.skeletonStack} aria-hidden="true">
        <div className={`${styles.skeletonBar} ${styles.skeletonShort}`} />
        <div className={`${styles.skeletonBar} ${styles.skeletonMedium}`} />
        <div className={styles.skeletonBar} />
      </div>
    </section>
  );
}

export function EmptyState({
  eyebrow = 'No Records Found',
  title,
  description,
  primaryAction = null,
  secondaryAction = null
}) {
  return (
    <section className={`${styles.panel} ${styles.centered}`}>
      <span className={styles.eyebrow}>{eyebrow}</span>
      <h2 className={styles.title}>{title}</h2>
      <p className={styles.description}>{description}</p>
      {primaryAction || secondaryAction ? (
        <div className={styles.actionsRow}>
          {primaryAction}
          {secondaryAction}
        </div>
      ) : null}
    </section>
  );
}

export function ForbiddenState({
  title = 'Access Restricted',
  description = 'You do not have permission to view or perform operations on this resource in the active organization.',
  requiredPermission = null,
  backHref = '/',
  backLabel = 'Return to Workspace Overview'
}) {
  return (
    <section className={`${styles.panel} ${styles.centered} ${styles.panelWarning}`} role="alert">
      <span className={`${styles.eyebrow} ${styles.eyebrowWarning}`}>403 · Forbidden</span>
      <h2 className={styles.title}>{title}</h2>
      <p className={styles.description}>{description}</p>
      {requiredPermission ? (
        <div>
          <span className={styles.metaText}>Required permission: </span>
          <code className={styles.codeBlock}>{requiredPermission}</code>
        </div>
      ) : null}
      <p className={styles.description}>
        Contact an organization administrator if your role requires elevated access.
      </p>
      <div className={styles.actionsRow}>
        <Link href={backHref} className={styles.secondaryButton}>
          {backLabel}
        </Link>
      </div>
    </section>
  );
}

export function ErrorRetryState({
  title = 'Unable to load data',
  error = null,
  onRetry = null,
  retrying = false,
  backHref = null,
  backLabel = 'Back to Overview'
}) {
  const message =
    error?.message ||
    (typeof error === 'string' ? error : null) ||
    'An unexpected server communication error occurred.';

  return (
    <section className={`${styles.panel} ${styles.centered} ${styles.panelDanger}`} role="alert">
      <span className={`${styles.eyebrow} ${styles.eyebrowDanger}`}>
        {error?.isNetworkError ? 'Connectivity Interrupted' : 'Operation Failed'}
      </span>
      <h2 className={styles.title}>{title}</h2>
      <p className={styles.description}>{message}</p>
      {error?.code || error?.requestId ? (
        <div className={styles.metaText}>
          {error.code ? `Code: ${error.code}` : ''}
          {error.code && error.requestId ? ' · ' : ''}
          {error.requestId ? `Request ID: ${error.requestId}` : ''}
        </div>
      ) : null}
      <div className={styles.actionsRow}>
        {typeof onRetry === 'function' ? (
          <button
            type="button"
            className={styles.primaryButton}
            onClick={onRetry}
            disabled={retrying}
          >
            {retrying ? 'Retrying...' : 'Retry'}
          </button>
        ) : null}
        {backHref ? (
          <Link href={backHref} className={styles.secondaryButton}>
            {backLabel}
          </Link>
        ) : null}
      </div>
    </section>
  );
}

export function ValidationSummary({
  title = 'Review the following validation issues',
  message,
  details = []
}) {
  if (!message && (!Array.isArray(details) || details.length === 0)) {
    return null;
  }

  return (
    <div className={styles.validationAlert} role="alert">
      <p className={styles.validationTitle}>{title}</p>
      {message ? <p style={{ margin: '0 0 6px 0' }}>{message}</p> : null}
      {Array.isArray(details) && details.length > 0 ? (
        <ul className={styles.validationList}>
          {details.map((issue, idx) => (
            <li key={`${issue.field || 'err'}-${idx}`}>
              {issue.field ? <strong>{issue.field}: </strong> : null}
              {issue.message}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function OfflineBanner({ message, onRetry, checking = false }) {
  return (
    <div className={styles.offlineBanner} role="status" aria-live="polite">
      <span>
        <strong>Offline / Connectivity Alert:</strong>{' '}
        {message || 'Network or backend API connectivity is degraded.'}
      </span>
      {typeof onRetry === 'function' ? (
        <button
          type="button"
          className={styles.secondaryButton}
          onClick={onRetry}
          disabled={checking}
        >
          {checking ? 'Checking...' : 'Retry Connection'}
        </button>
      ) : null}
    </div>
  );
}
