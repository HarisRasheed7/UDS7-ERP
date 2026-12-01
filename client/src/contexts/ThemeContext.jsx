'use client';

import { createContext, useCallback, useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_THEME_ID,
  THEME_REGISTRY,
  VALID_APPEARANCE_MODES,
  VALID_CONTRASTS,
  VALID_DENSITIES,
  normalizeThemeId,
  resolveEffectiveTheme
} from '../themes/themeRegistry';

export const ThemeContext = createContext(null);

const THEME_STORAGE_KEY = 'erp_ui_theme';
const MODE_STORAGE_KEY = 'erp_ui_appearance_mode';
const DENSITY_STORAGE_KEY = 'erp_ui_density';
const CONTRAST_STORAGE_KEY = 'erp_ui_contrast';

export function ThemeProvider({ children }) {
  const [userThemeId, setUserThemeId] = useState(null);
  const [organizationThemeId, setOrganizationThemeId] = useState(DEFAULT_THEME_ID);
  const [organizationBranding, setOrganizationBranding] = useState(null);
  const [appearanceMode, setAppearanceModeState] = useState('light');
  const [systemPrefersDark, setSystemPrefersDark] = useState(false);
  const [density, setDensityState] = useState('comfortable');
  const [contrast, setContrastState] = useState('standard');

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const savedTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
    const savedMode = window.localStorage.getItem(MODE_STORAGE_KEY);
    const savedDensity = window.localStorage.getItem(DENSITY_STORAGE_KEY);
    const savedContrast = window.localStorage.getItem(CONTRAST_STORAGE_KEY);

    if (savedTheme) {
      setUserThemeId(normalizeThemeId(savedTheme));
    }
    if (savedMode && VALID_APPEARANCE_MODES.has(savedMode)) {
      setAppearanceModeState(savedMode);
    }
    if (savedDensity && VALID_DENSITIES.has(savedDensity)) {
      setDensityState(savedDensity);
    }
    if (savedContrast && VALID_CONTRASTS.has(savedContrast)) {
      setContrastState(savedContrast);
    }

    if (typeof window.matchMedia !== 'function') {
      return undefined;
    }

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    setSystemPrefersDark(Boolean(mediaQuery.matches));

    const handleChange = (event) => {
      setSystemPrefersDark(Boolean(event.matches));
    };

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange);
      return () => mediaQuery.removeEventListener('change', handleChange);
    }
    return undefined;
  }, []);

  const resolved = useMemo(
    () =>
      resolveEffectiveTheme({
        userThemeId,
        organizationThemeId,
        appearanceMode,
        systemPrefersDark,
        organizationBranding
      }),
    [userThemeId, organizationThemeId, appearanceMode, systemPrefersDark, organizationBranding]
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    root.setAttribute('data-theme', resolved.themeId);
    root.setAttribute('data-mode', resolved.resolvedColorMode);
    root.setAttribute('data-density', density);
    root.setAttribute('data-contrast', contrast);

    if (resolved.brandPrimaryOverride) {
      root.style.setProperty('--color-primary-600', resolved.brandPrimaryOverride);
      root.style.setProperty('--color-primary-700', resolved.brandPrimaryOverride);
    } else {
      root.style.removeProperty('--color-primary-600');
      root.style.removeProperty('--color-primary-700');
    }
  }, [resolved, density, contrast]);

  const setTheme = useCallback((nextTheme) => {
    const normalized = normalizeThemeId(nextTheme);
    setUserThemeId(normalized);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(THEME_STORAGE_KEY, normalized);
    }
  }, []);

  const setAppearanceMode = useCallback((nextMode) => {
    if (!VALID_APPEARANCE_MODES.has(nextMode)) return;
    setAppearanceModeState(nextMode);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(MODE_STORAGE_KEY, nextMode);
    }
  }, []);

  const toggleTheme = useCallback(() => {
    const nextMode = resolved.resolvedColorMode === 'dark' ? 'light' : 'dark';
    setAppearanceMode(nextMode);
  }, [resolved.resolvedColorMode, setAppearanceMode]);

  const setDensity = useCallback((nextDensity) => {
    if (!VALID_DENSITIES.has(nextDensity)) return;
    setDensityState(nextDensity);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(DENSITY_STORAGE_KEY, nextDensity);
    }
  }, []);

  const setContrast = useCallback((nextContrast) => {
    if (!VALID_CONTRASTS.has(nextContrast)) return;
    setContrastState(nextContrast);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(CONTRAST_STORAGE_KEY, nextContrast);
    }
  }, []);

  const applyOrganizationThemeDefaults = useCallback(({ themeId, branding } = {}) => {
    if (themeId) {
      setOrganizationThemeId(normalizeThemeId(themeId));
    }
    if (branding !== undefined) {
      setOrganizationBranding(branding);
    }
  }, []);

  const value = useMemo(
    () => ({
      theme: resolved.themeId,
      themeMeta: resolved.themeMeta,
      availableThemes: THEME_REGISTRY,
      appearanceMode,
      resolvedColorMode: resolved.resolvedColorMode,
      density,
      contrast,
      organizationBranding,
      setTheme,
      setAppearanceMode,
      toggleTheme,
      setDensity,
      setContrast,
      applyOrganizationThemeDefaults
    }),
    [
      resolved,
      appearanceMode,
      density,
      contrast,
      organizationBranding,
      setTheme,
      setAppearanceMode,
      toggleTheme,
      setDensity,
      setContrast,
      applyOrganizationThemeDefaults
    ]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
