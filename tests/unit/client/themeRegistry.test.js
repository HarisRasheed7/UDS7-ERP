'use strict';

describe('Phase 11 Theme Registry, Precedence & WCAG Contrast Validation', () => {
  let themeRegistry;

  beforeAll(async () => {
    themeRegistry = await import('../../../client/src/themes/themeRegistry.js');
  });

  it('registers at least 10 distinct built-in themes starting with ocean-blue', () => {
    expect(themeRegistry.DEFAULT_THEME_ID).toBe('ocean-blue');
    expect(themeRegistry.THEME_REGISTRY.length).toBeGreaterThanOrEqual(10);

    const ids = themeRegistry.THEME_REGISTRY.map((t) => t.id);
    expect(new Set(ids).size).toBe(themeRegistry.THEME_REGISTRY.length);
    expect(ids).toEqual(
      expect.arrayContaining([
        'ocean-blue',
        'royal-blue',
        'indigo',
        'emerald',
        'forest',
        'purple',
        'sunset',
        'crimson',
        'light-neutral',
        'dark-professional'
      ])
    );

    expect(themeRegistry.normalizeThemeId('midnight-navy')).toBe('dark-professional');
    expect(themeRegistry.normalizeThemeId('corporate-blue')).toBe('royal-blue');
    expect(themeRegistry.normalizeThemeId('nonexistent-theme')).toBe('ocean-blue');
  });

  it('validates WCAG 2.1 AA contrast ratios and rejects unsafe organization brand colors', () => {
    expect(themeRegistry.getContrastRatio('#ffffff', '#1d4ed8')).toBeGreaterThanOrEqual(4.5);
    expect(themeRegistry.meetsWcagAA('#ffffff', '#2563eb')).toBe(true);
    expect(themeRegistry.meetsWcagAA('#ffffff', '#fef08a')).toBe(false);

    expect(themeRegistry.validateOrganizationPrimaryColor('#1D4ED8')).toBe('#1d4ed8');
    expect(themeRegistry.validateOrganizationPrimaryColor('#ffff99')).toBeNull();
    expect(themeRegistry.validateOrganizationPrimaryColor('not-a-color')).toBeNull();
  });

  it('applies documented theme resolution precedence and system dark mode fallback', () => {
    const resolved = themeRegistry.resolveEffectiveTheme({
      runtimeThemeId: 'emerald',
      userThemeId: 'indigo',
      organizationThemeId: 'royal-blue',
      appearanceMode: 'system',
      systemPrefersDark: true,
      organizationBranding: { primaryColor: '#1e40af' }
    });

    expect(resolved.themeId).toBe('emerald');
    expect(resolved.resolvedColorMode).toBe('dark');
    expect(resolved.brandPrimaryOverride).toBe('#1e40af');

    const fallback = themeRegistry.resolveEffectiveTheme({
      organizationThemeId: 'dark-professional',
      appearanceMode: 'light',
      organizationBranding: { primaryColor: '#eeeeee' }
    });
    expect(fallback.themeId).toBe('dark-professional');
    expect(fallback.resolvedColorMode).toBe('dark');
    expect(fallback.brandPrimaryOverride).toBeNull();
  });
});
