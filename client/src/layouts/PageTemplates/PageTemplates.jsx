'use client';

import {
  Breadcrumbs,
  ErrorRetryState,
  LoadingState,
  PageHeader,
  ValidationSummary
} from '../../components';
import styles from './PageTemplates.module.css';

export function DashboardTemplate({
  title,
  subtitle,
  statusBadge = null,
  actions = null,
  metrics = [],
  primaryContent,
  secondaryContent = null
}) {
  return (
    <div className={styles.stack}>
      <PageHeader
        breadcrumbs={<Breadcrumbs />}
        title={title}
        subtitle={subtitle}
        statusBadge={statusBadge}
        actions={actions}
      />

      {metrics.length > 0 ? (
        <section className={styles.kpiGrid} aria-label="Workspace Key Metrics">
          {metrics.map((metric) => (
            <article key={metric.id} className={styles.kpiCard}>
              <span className={styles.kpiLabel}>{metric.label}</span>
              <span className={styles.kpiValue}>{metric.value}</span>
              {metric.hint ? <span className={styles.kpiHint}>{metric.hint}</span> : null}
            </article>
          ))}
        </section>
      ) : null}

      {secondaryContent ? (
        <div className={styles.twoColumn}>
          <div>{primaryContent}</div>
          <aside>{secondaryContent}</aside>
        </div>
      ) : (
        <div>{primaryContent}</div>
      )}
    </div>
  );
}

export function ListWorkspaceTemplate({
  title,
  subtitle,
  statusBadge = null,
  actions = null,
  toolbar = null,
  loading = false,
  error = null,
  onRetry = null,
  emptyState = null,
  isEmpty = false,
  children,
  footer = null
}) {
  return (
    <div className={styles.stack}>
      <PageHeader
        breadcrumbs={<Breadcrumbs />}
        title={title}
        subtitle={subtitle}
        statusBadge={statusBadge}
        actions={actions}
      />

      {toolbar ? <section className={styles.toolbar}>{toolbar}</section> : null}

      {loading ? (
        <LoadingState title={`Loading ${title}`} />
      ) : error ? (
        <ErrorRetryState title={`Failed to load ${title}`} error={error} onRetry={onRetry} />
      ) : isEmpty && emptyState ? (
        emptyState
      ) : (
        <section className={styles.card}>{children}</section>
      )}

      {footer ? <div>{footer}</div> : null}
    </div>
  );
}

export function DetailWorkspaceTemplate({
  title,
  subtitle = null,
  entityLabel = null,
  statusBadge = null,
  actions = null,
  summaryFields = [],
  tabs = [],
  activeTabId = null,
  onSelectTab = null,
  mainContent,
  relatedContent = null
}) {
  return (
    <div className={styles.stack}>
      <PageHeader
        breadcrumbs={<Breadcrumbs entityLabel={entityLabel || title} />}
        title={title}
        subtitle={subtitle}
        statusBadge={statusBadge}
        actions={actions}
      />

      {summaryFields.length > 0 ? (
        <section className={styles.metaSummaryGrid} aria-label="Record Summary">
          {summaryFields.map((field) => (
            <div key={field.label} className={styles.metaCell}>
              <span className={styles.metaLabel}>{field.label}</span>
              <span className={styles.metaValue}>{field.value}</span>
            </div>
          ))}
        </section>
      ) : null}

      {tabs.length > 0 ? (
        <div className={styles.tabBar} role="tablist" aria-label="Record Sections">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={tab.id === activeTabId}
              className={`${styles.tabBtn} ${tab.id === activeTabId ? styles.tabBtnActive : ''}`}
              onClick={() => onSelectTab?.(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      ) : null}

      {relatedContent ? (
        <div className={styles.twoColumn}>
          <section className={styles.card}>{mainContent}</section>
          <aside className={styles.card}>{relatedContent}</aside>
        </div>
      ) : (
        <section className={styles.card}>{mainContent}</section>
      )}
    </div>
  );
}

export function FormWorkspaceTemplate({
  title,
  subtitle = null,
  statusBadge = null,
  validationError = null,
  onSubmit,
  submitLabel = 'Save Record',
  submitting = false,
  secondaryActions = null,
  children
}) {
  return (
    <div className={styles.stack}>
      <PageHeader
        breadcrumbs={<Breadcrumbs />}
        title={title}
        subtitle={subtitle}
        statusBadge={statusBadge}
      />

      <form className={styles.card} onSubmit={onSubmit} noValidate>
        {validationError ? (
          <ValidationSummary
            message={validationError.message}
            details={validationError.details || []}
          />
        ) : null}

        {children}

        <div className={styles.formActions}>
          {secondaryActions}
          <button
            type="submit"
            disabled={submitting}
            style={{
              minHeight: '40px',
              padding: '0 20px',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--color-primary-700)',
              background: 'var(--color-primary-600)',
              color: '#ffffff',
              fontWeight: 600,
              cursor: submitting ? 'not-allowed' : 'pointer',
              opacity: submitting ? 0.65 : 1
            }}
          >
            {submitting ? 'Submitting...' : submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}

export function SettingsWorkspaceTemplate({
  title,
  subtitle,
  statusBadge = null,
  sections = [],
  activeSectionId,
  onSelectSection,
  children
}) {
  return (
    <div className={styles.stack}>
      <PageHeader
        breadcrumbs={<Breadcrumbs />}
        title={title}
        subtitle={subtitle}
        statusBadge={statusBadge}
      />

      <div className={styles.settingsLayout}>
        <nav className={styles.settingsNav} aria-label="Settings Categories">
          {sections.map((section) => (
            <button
              key={section.id}
              type="button"
              className={`${styles.settingsNavItem} ${
                section.id === activeSectionId ? styles.settingsNavItemActive : ''
              }`}
              onClick={() => onSelectSection?.(section.id)}
            >
              {section.label}
            </button>
          ))}
        </nav>

        <section className={styles.card}>{children}</section>
      </div>
    </div>
  );
}
