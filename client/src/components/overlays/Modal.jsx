'use client';

import { useEffect, useId, useRef } from 'react';
import styles from './Modal.module.css';

function useOverlayAccessibility(isOpen, onClose, closeButtonRef) {
  const previousFocusRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return undefined;

    previousFocusRef.current = typeof document !== 'undefined' ? document.activeElement : null;

    const frame = requestAnimationFrame(() => {
      closeButtonRef.current?.focus();
    });

    function onKeyDown(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose?.();
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', onKeyDown);
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus();
      }
    };
  }, [isOpen, onClose, closeButtonRef]);
}

const SIZE_CLASSES = {
  sm: styles.sizeSm,
  md: '',
  lg: styles.sizeLg
};

export function Modal({
  isOpen,
  onClose,
  title,
  subtitle = null,
  size = 'md',
  footer = null,
  children
}) {
  const titleId = useId();
  const closeButtonRef = useRef(null);
  useOverlayAccessibility(isOpen, onClose, closeButtonRef);

  if (!isOpen) return null;

  return (
    <div className={styles.overlay} role="presentation">
      <button
        type="button"
        className={styles.backdrop}
        aria-label={`Close ${title} dialog`}
        onClick={onClose}
      />
      <div
        className={`${styles.modalDialog} ${SIZE_CLASSES[size] || ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header className={styles.header}>
          <div className={styles.titleGroup}>
            <h2 id={titleId} className={styles.title}>
              {title}
            </h2>
            {subtitle ? <p className={styles.subtitle}>{subtitle}</p> : null}
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className={styles.closeBtn}
            aria-label={`Close ${title}`}
            onClick={onClose}
          >
            ×
          </button>
        </header>
        <div className={styles.body}>{children}</div>
        {footer ? <footer className={styles.footer}>{footer}</footer> : null}
      </div>
    </div>
  );
}

export function Drawer({
  isOpen,
  onClose,
  title,
  subtitle = null,
  side = 'right',
  footer = null,
  children
}) {
  const titleId = useId();
  const closeButtonRef = useRef(null);
  useOverlayAccessibility(isOpen, onClose, closeButtonRef);

  if (!isOpen) return null;

  return (
    <div
      className={`${styles.drawerRoot} ${side === 'left' ? styles.drawerLeft : ''}`}
      role="presentation"
    >
      <button
        type="button"
        className={styles.backdrop}
        aria-label={`Close ${title} drawer`}
        onClick={onClose}
      />
      <div className={styles.drawerPanel} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header className={styles.header}>
          <div className={styles.titleGroup}>
            <h2 id={titleId} className={styles.title}>
              {title}
            </h2>
            {subtitle ? <p className={styles.subtitle}>{subtitle}</p> : null}
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className={styles.closeBtn}
            aria-label={`Close ${title}`}
            onClick={onClose}
          >
            ×
          </button>
        </header>
        <div className={styles.body}>{children}</div>
        {footer ? <footer className={styles.footer}>{footer}</footer> : null}
      </div>
    </div>
  );
}
