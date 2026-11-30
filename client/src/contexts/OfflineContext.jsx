'use client';

import { createContext, useCallback, useEffect, useMemo, useState } from 'react';
import { getClientConfig } from '../config/environment';

export const OfflineContext = createContext(null);

export function OfflineProvider({ children }) {
  const [isBrowserOnline, setIsBrowserOnline] = useState(true);
  const [apiReachable, setApiReachable] = useState(true);
  const [lastErrorMessage, setLastErrorMessage] = useState(null);
  const [checkingHealth, setCheckingHealth] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    setIsBrowserOnline(window.navigator?.onLine !== false);

    const handleOnline = () => {
      setIsBrowserOnline(true);
      setApiReachable(true);
      setLastErrorMessage(null);
    };
    const handleOffline = () => {
      setIsBrowserOnline(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const reportNetworkFailure = useCallback((message) => {
    setApiReachable(false);
    setLastErrorMessage(message || 'Connection to ERP backend was interrupted.');
  }, []);

  const reportNetworkRecovered = useCallback(() => {
    setApiReachable(true);
    setLastErrorMessage(null);
  }, []);

  const checkConnectivity = useCallback(async () => {
    setCheckingHealth(true);
    try {
      const base = getClientConfig().NEXT_PUBLIC_API_BASE_URL.replace(/\/+$/, '');
      const res = await fetch(`${base}/health`, { method: 'GET', credentials: 'include' });
      if (res.ok) {
        setIsBrowserOnline(true);
        setApiReachable(true);
        setLastErrorMessage(null);
        return true;
      }
      setApiReachable(false);
      setLastErrorMessage(`Backend health responded with status ${res.status}.`);
      return false;
    } catch {
      setApiReachable(false);
      setLastErrorMessage('Backend API is unreachable. Check your network or server process.');
      return false;
    } finally {
      setCheckingHealth(false);
    }
  }, []);

  const isOffline = !isBrowserOnline || !apiReachable;

  const value = useMemo(
    () => ({
      isOnline: !isOffline,
      isOffline,
      isBrowserOnline,
      apiReachable,
      lastErrorMessage,
      checkingHealth,
      reportNetworkFailure,
      reportNetworkRecovered,
      checkConnectivity
    }),
    [
      isOffline,
      isBrowserOnline,
      apiReachable,
      lastErrorMessage,
      checkingHealth,
      reportNetworkFailure,
      reportNetworkRecovered,
      checkConnectivity
    ]
  );

  return <OfflineContext.Provider value={value}>{children}</OfflineContext.Provider>;
}
