'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ApiClientError, authService } from '../services';
import { OfflineContext } from './OfflineContext';

export const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const offline = useContext(OfflineContext);
  const reportNetworkFailure = offline?.reportNetworkFailure;
  const reportNetworkRecovered = offline?.reportNetworkRecovered;

  const [state, setState] = useState({
    status: 'loading',
    user: null,
    session: null,
    error: null
  });

  const refreshAuth = useCallback(async () => {
    setState((prev) => ({ ...prev, status: 'loading', error: null }));
    try {
      const data = await authService.getCurrentUser();
      reportNetworkRecovered?.();
      setState({
        status: 'authenticated',
        user: data.user || null,
        session: data.session || null,
        error: null
      });
      return data;
    } catch (err) {
      if (err instanceof ApiClientError && err.isUnauthorized) {
        setState({
          status: 'unauthenticated',
          user: null,
          session: null,
          error: null
        });
        return null;
      }

      if (err instanceof ApiClientError && err.isNetworkError) {
        reportNetworkFailure?.(err.message);
      }

      setState({
        status: 'error',
        user: null,
        session: null,
        error: err
      });
      return null;
    }
  }, [reportNetworkFailure, reportNetworkRecovered]);

  useEffect(() => {
    refreshAuth();
  }, [refreshAuth]);

  const login = useCallback(
    async (credentials) => {
      const result = await authService.login(credentials);
      reportNetworkRecovered?.();
      if (!result.mfaRequired) {
        setState({
          status: 'authenticated',
          user: result.user || null,
          session: result.session || null,
          error: null
        });
      }
      return result;
    },
    [reportNetworkRecovered]
  );

  const completeMfa = useCallback(
    async ({ mfaToken, code }) => {
      const result = await authService.completeMfaChallenge({ mfaToken, code });
      reportNetworkRecovered?.();
      setState({
        status: 'authenticated',
        user: result.user || null,
        session: result.session || null,
        error: null
      });
      return result;
    },
    [reportNetworkRecovered]
  );

  const logout = useCallback(async () => {
    try {
      await authService.logoutSession();
    } catch {
      // Clear client state even if session was already expired server-side
    }
    setState({
      status: 'unauthenticated',
      user: null,
      session: null,
      error: null
    });
  }, []);

  const value = useMemo(
    () => ({
      ...state,
      isAuthenticated: state.status === 'authenticated',
      refreshAuth,
      login,
      completeMfa,
      logout
    }),
    [state, refreshAuth, login, completeMfa, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
