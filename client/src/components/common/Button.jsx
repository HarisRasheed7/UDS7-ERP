'use client';

import Link from 'next/link';
import styles from './Button.module.css';

const VARIANT_CLASS = {
  primary: styles.primary,
  secondary: styles.secondary,
  ghost: styles.ghost,
  danger: styles.danger,
  dangerSolid: styles.dangerSolid
};

const SIZE_CLASS = {
  sm: styles.sm,
  md: styles.md,
  lg: styles.lg
};

/**
 * Unified accessible Button supporting semantic hierarchy, loading spinner state,
 * disabled/permission gating, and Next.js Link navigation via `href`.
 */
export function Button({
  children,
  variant = 'primary',
  size = 'md',
  type = 'button',
  loading = false,
  disabled = false,
  fullWidth = false,
  iconOnly = false,
  href = null,
  className = '',
  ...rest
}) {
  const isDisabled = Boolean(disabled || loading);
  const iconSizeClass = iconOnly ? (size === 'sm' ? styles.iconOnlySm : styles.iconOnlyMd) : '';
  const combinedClass = [
    styles.button,
    VARIANT_CLASS[variant] || styles.primary,
    SIZE_CLASS[size] || styles.md,
    iconSizeClass,
    fullWidth ? styles.fullWidth : '',
    isDisabled ? styles.disabled : '',
    className
  ]
    .filter(Boolean)
    .join(' ');

  const content = (
    <>
      {loading ? <span className={styles.spinner} aria-hidden="true" /> : null}
      <span>{children}</span>
    </>
  );

  if (href && !isDisabled) {
    return (
      <Link href={href} className={combinedClass} {...rest}>
        {content}
      </Link>
    );
  }

  return (
    <button
      type={type}
      className={combinedClass}
      disabled={isDisabled}
      aria-busy={loading ? 'true' : undefined}
      {...rest}
    >
      {content}
    </button>
  );
}
