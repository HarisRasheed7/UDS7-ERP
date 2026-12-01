'use client';

import styles from './Card.module.css';

export function Card({
  title = null,
  subtitle = null,
  actions = null,
  footer = null,
  compact = false,
  children
}) {
  return (
    <section className={styles.card}>
      {title || subtitle || actions ? (
        <header className={styles.cardHeader}>
          <div className={styles.cardTitleGroup}>
            {title ? <h2 className={styles.cardTitle}>{title}</h2> : null}
            {subtitle ? <p className={styles.cardSubtitle}>{subtitle}</p> : null}
          </div>
          {actions ? <div>{actions}</div> : null}
        </header>
      ) : null}

      <div className={`${styles.cardBody} ${compact ? styles.cardBodyCompact : ''}`}>
        {children}
      </div>

      {footer ? <footer className={styles.cardFooter}>{footer}</footer> : null}
    </section>
  );
}

export function MetricCard({ label, value, hint = null, badge = null }) {
  return (
    <article className={styles.metricCard}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '8px'
        }}
      >
        <span className={styles.metricLabel}>{label}</span>
        {badge}
      </div>
      <span className={styles.metricValue}>{value}</span>
      {hint ? <span className={styles.metricHint}>{hint}</span> : null}
    </article>
  );
}
