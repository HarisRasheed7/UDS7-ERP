/**
 * Canonical Built-in Theme Registry, WCAG Contrast Validator, & Multi-Layer Precedence Resolver.
 * Authority: docs/05-DESIGN-SYSTEM.md (Sec 12) & docs/07-THEME-SYSTEM.md (Sec 7–27)
 */

export const DEFAULT_THEME_ID = 'ocean-blue';

export const THEME_REGISTRY = Object.freeze([
  {
    id: 'ocean-blue',
    name: 'Ocean Blue',
    description: 'Clean slate canvas with crisp corporate blue accents.',
    defaultMode: 'light',
    previewPrimary: '#2563eb',
    previewSurface: '#f4f7fb',
    status: 'ACTIVE'
  },
  {
    id: 'royal-blue',
    name: 'Royal Blue',
    description: 'Deep navy enterprise header with bold royal blue controls.',
    defaultMode: 'light',
    previewPrimary: '#1d4ed8',
    previewSurface: '#f1f5f9',
    status: 'ACTIVE'
  },
  {
    id: 'indigo',
    name: 'Royal Indigo',
    description: 'Indigo-led financial workspace palette for structured clarity.',
    defaultMode: 'light',
    previewPrimary: '#4f46e5',
    previewSurface: '#f5f7ff',
    status: 'ACTIVE'
  },
  {
    id: 'emerald',
    name: 'Emerald',
    description: 'Refined emerald primary accents suited for treasury and compliance.',
    defaultMode: 'light',
    previewPrimary: '#059669',
    previewSurface: '#f2faf6',
    status: 'ACTIVE'
  },
  {
    id: 'forest',
    name: 'Forest',
    description: 'Low-glare botanical green highlights for supply chain and inventory.',
    defaultMode: 'light',
    previewPrimary: '#15803d',
    previewSurface: '#f4f8f5',
    status: 'ACTIVE'
  },
  {
    id: 'purple',
    name: 'Purple',
    description: 'Deep violet accents for analytics, automation, and administration.',
    defaultMode: 'light',
    previewPrimary: '#7c3aed',
    previewSurface: '#f7f5ff',
    status: 'ACTIVE'
  },
  {
    id: 'sunset',
    name: 'Amber Sunset',
    description: 'Warm amber-orange emphasis for logistics and field operations.',
    defaultMode: 'light',
    previewPrimary: '#d97706',
    previewSurface: '#faf7f2',
    status: 'ACTIVE'
  },
  {
    id: 'crimson',
    name: 'Crimson',
    description: 'Controlled crimson-rose primary controls for high-priority workflows.',
    defaultMode: 'light',
    previewPrimary: '#dc2626',
    previewSurface: '#fdf6f6',
    status: 'ACTIVE'
  },
  {
    id: 'light-neutral',
    name: 'Light Neutral',
    description: 'High-clarity monochrome charcoal & slate light theme.',
    defaultMode: 'light',
    previewPrimary: '#334155',
    previewSurface: '#f8fafc',
    status: 'ACTIVE'
  },
  {
    id: 'dark-professional',
    name: 'Dark Professional',
    description: 'Deep charcoal-navy surfaces engineered for long dark-mode sessions.',
    defaultMode: 'dark',
    previewPrimary: '#3b82f6',
    previewSurface: '#0b1120',
    status: 'ACTIVE'
  }
]);

const THEME_ID_ALIASES = Object.freeze({
  'midnight-navy': 'dark-professional',
  'corporate-blue': 'royal-blue',
  amber: 'sunset'
});

const THEME_MAP = new Map(THEME_REGISTRY.map((item) => [item.id, item]));
const HEX_COLOR_RE = /^#([0-9a-fA-F]{6})$/;

export const VALID_APPEARANCE_MODES = new Set(['light', 'dark', 'system']);
export const VALID_DENSITIES = new Set(['comfortable', 'compact']);
export const VALID_CONTRASTS = new Set(['standard', 'high']);

/**
 * Resolves a theme ID cleanly with backward compatibility aliases and fallback.
 * @param {string | null | undefined} rawId
 * @returns {string}
 */
export function normalizeThemeId(rawId) {
  if (typeof rawId !== 'string' || !rawId.trim()) {
    return DEFAULT_THEME_ID;
  }
  const clean = rawId.trim().toLowerCase();
  const resolved = THEME_ID_ALIASES[clean] || clean;
  return THEME_MAP.has(resolved) ? resolved : DEFAULT_THEME_ID;
}

export function getThemeMeta(themeId) {
  return THEME_MAP.get(normalizeThemeId(themeId)) || THEME_REGISTRY[0];
}

/**
 * Computes WCAG 2.1 relative luminance for a 6-digit hex color string.
 * @param {string} hex
 * @returns {number | null}
 */
export function computeRelativeLuminance(hex) {
  if (typeof hex !== 'string' || !HEX_COLOR_RE.test(hex.trim())) {
    return null;
  }
  const clean = hex.trim().slice(1);
  const channels = [0, 2, 4].map((offset) => {
    const srgb = Number.parseInt(clean.slice(offset, offset + 2), 16) / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/**
 * Computes WCAG contrast ratio between two hex colors (range 1..21).
 * @param {string} foregroundHex
 * @param {string} backgroundHex
 * @returns {number}
 */
export function getContrastRatio(foregroundHex, backgroundHex) {
  const lumA = computeRelativeLuminance(foregroundHex);
  const lumB = computeRelativeLuminance(backgroundHex);
  if (lumA === null || lumB === null) {
    return 1;
  }
  const brighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return Number(((brighter + 0.05) / (darker + 0.05)).toFixed(2));
}

export function meetsWcagAA(foregroundHex, backgroundHex, { largeText = false } = {}) {
  const threshold = largeText ? 3 : 4.5;
  return getContrastRatio(foregroundHex, backgroundHex) >= threshold;
}

/**
 * Validates optional custom organization brand colors before injecting CSS variable overrides,
 * guaranteeing crisp white button text (`#ffffff`) remains legible at WCAG AA (>= 4.5).
 * Returns validated color or `null` on unsafe / malformed values.
 */
export function validateOrganizationPrimaryColor(hexColor) {
  if (typeof hexColor !== 'string' || !HEX_COLOR_RE.test(hexColor.trim())) {
    return null;
  }
  const normalized = hexColor.trim().toLowerCase();
  if (!meetsWcagAA('#ffffff', normalized)) {
    return null;
  }
  return normalized;
}

/**
 * Applies canonical multi-layer theme precedence (`docs/07-THEME-SYSTEM.md` Sec 7):
 * Runtime Override > User Preference > Organization Theme > Built-in Fallback.
 */
export function resolveEffectiveTheme({
  runtimeThemeId = null,
  userThemeId = null,
  organizationThemeId = null,
  appearanceMode = 'light',
  systemPrefersDark = false,
  organizationBranding = null
} = {}) {
  const selectedThemeId = normalizeThemeId(
    runtimeThemeId || userThemeId || organizationThemeId || DEFAULT_THEME_ID
  );
  const meta = getThemeMeta(selectedThemeId);

  const safeMode = VALID_APPEARANCE_MODES.has(appearanceMode) ? appearanceMode : 'light';
  let resolvedColorMode = safeMode === 'system' ? (systemPrefersDark ? 'dark' : 'light') : safeMode;

  if (
    selectedThemeId === 'dark-professional' &&
    safeMode === 'light' &&
    !runtimeThemeId &&
    !userThemeId
  ) {
    resolvedColorMode = 'dark';
  }

  const safeBrandPrimary = validateOrganizationPrimaryColor(
    organizationBranding?.primaryColor || null
  );

  return Object.freeze({
    themeId: selectedThemeId,
    themeMeta: meta,
    appearanceMode: safeMode,
    resolvedColorMode,
    brandPrimaryOverride: safeBrandPrimary
  });
}
