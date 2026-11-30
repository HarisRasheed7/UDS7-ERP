'use client';

import { useNotifications } from '../../hooks/useNotifications';
import styles from './ToastViewport.module.css';

const VARIANT_MAP = {
  success: styles.success,
  danger: styles.danger,
  warning: styles.warning,
  info: styles.info
};

export function ToastViewport() {
  const { notifications, dismissNotification } = useNotifications();

  if (!notifications || notifications.length === 0) {
    return null;
  }

  return (
    <aside className={styles.viewport} aria-label="Notifications" aria-live="polite">
      {notifications.map((toast) => {
        const variantClass = VARIANT_MAP[toast.variant] || styles.info;
        return (
          <div key={toast.id} className={`${styles.toast} ${variantClass}`} role="status">
            <div className={styles.body}>
              <p className={styles.title}>{toast.title}</p>
              {toast.message ? <p className={styles.message}>{toast.message}</p> : null}
            </div>
            <button
              type="button"
              className={styles.closeBtn}
              aria-label={`Dismiss notification: ${toast.title}`}
              onClick={() => dismissNotification(toast.id)}
            >
              ×
            </button>
          </div>
        );
      })}
    </aside>
  );
}
