'use client';

import styles from './StatusBadge.module.css';

const VARIANT_CLASSES = {
  neutral: styles.neutral,
  info: styles.info,
  success: styles.success,
  warning: styles.warning,
  danger: styles.danger
};

export function StatusBadge({ label, variant, tone, showDot = false }) {
  const variantClass = VARIANT_CLASSES[variant || tone || 'neutral'] || styles.neutral;
  return (
    <span className={`${styles.badge} ${variantClass}`}>
      {showDot ? <span className={styles.dot} aria-hidden="true" /> : null}
      <span>{label}</span>
    </span>
  );
}
