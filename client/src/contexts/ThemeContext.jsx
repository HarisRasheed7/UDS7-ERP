'use client';

import { createContext, useCallback, useEffect, useMemo, useState } from 'react';

export const ThemeContext = createContext(null);

const THEME_STORAGE_KEY = 'erp_ui_theme';
const DENSITY_STORAGE_KEY = 'erp_ui_density';
const VALID_THEMES = new Set(['ocean-blue', 'midnight-navy']);
const VALID_DENSITIES = new Set(['comfortable', 'compact']);

export function ThemeProvider({ children }) {
  const [theme, setThemeState] = useState('ocean-blue');
  const [density, setDensityState] = useState('comfortable');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const savedTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
    const savedDensity = window.localStorage.getItem(DENSITY_STORAGE_KEY);
    if (savedTheme && VALID_THEMES.has(savedTheme)) {
      setThemeState(savedTheme);
    }
    if (savedDensity && VALID_DENSITIES.has(savedDensity)) {
      setDensityState(savedDensity);
    }
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.setAttribute('data-density', density);
  }, [theme, density]);

  const setTheme = useCallback((nextTheme) => {
    if (!VALID_THEMES.has(nextTheme)) return;
    setThemeState(nextTheme);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
    }
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme(theme === 'ocean-blue' ? 'midnight-navy' : 'ocean-blue');
  }, [theme, setTheme]);

  const setDensity = useCallback((nextDensity) => {
    if (!VALID_DENSITIES.has(nextDensity)) return;
    setDensityState(nextDensity);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(DENSITY_STORAGE_KEY, nextDensity);
    }
  }, []);

  const value = useMemo(
    () => ({
      theme,
      density,
      setTheme,
      toggleTheme,
      setDensity
    }),
    [theme, density, setTheme, toggleTheme, setDensity]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
