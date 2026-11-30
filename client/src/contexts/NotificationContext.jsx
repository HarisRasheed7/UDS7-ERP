'use client';

import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';

export const NotificationContext = createContext(null);

export function NotificationProvider({ children }) {
  const [notifications, setNotifications] = useState([]);
  const timersRef = useRef(new Map());

  const dismissNotification = useCallback((id) => {
    const existingTimer = timersRef.current.get(id);
    if (existingTimer) {
      clearTimeout(existingTimer);
      timersRef.current.delete(id);
    }
    setNotifications((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushNotification = useCallback(
    ({ title, message, variant = 'info', durationMs = 5000 }) => {
      const id = `ntf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      setNotifications((prev) => [...prev.slice(-4), { id, title, message, variant }]);

      if (durationMs > 0) {
        const timer = setTimeout(() => {
          timersRef.current.delete(id);
          setNotifications((prev) => prev.filter((item) => item.id !== id));
        }, durationMs);
        timersRef.current.set(id, timer);
      }

      return id;
    },
    []
  );

  useEffect(() => {
    const activeTimers = timersRef.current;
    return () => {
      for (const timer of activeTimers.values()) {
        clearTimeout(timer);
      }
      activeTimers.clear();
    };
  }, []);

  const value = useMemo(
    () => ({
      notifications,
      pushNotification,
      dismissNotification,
      success: (title, message) => pushNotification({ title, message, variant: 'success' }),
      error: (title, message) => pushNotification({ title, message, variant: 'danger' }),
      warning: (title, message) => pushNotification({ title, message, variant: 'warning' }),
      info: (title, message) => pushNotification({ title, message, variant: 'info' })
    }),
    [notifications, pushNotification, dismissNotification]
  );

  return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>;
}
