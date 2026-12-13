import type { UiTheme } from '@liqora/contracts';

export interface ThemeTokens {
  readonly bgBase: string;
  readonly bgSurface: string;
  readonly bgElevated: string;
  readonly bgOverlay: string;
  readonly borderSubtle: string;
  readonly borderStrong: string;
  readonly textPrimary: string;
  readonly textSecondary: string;
  readonly textMuted: string;
  readonly accent: string;
  readonly accentStrong: string;
  readonly accentTeal: string;
  readonly accentOnFill: string;
  readonly bull: string;
  readonly bear: string;
  readonly bearText: string;
  readonly warn: string;
  readonly warnText: string;
  readonly warnOnFill: string;
  readonly danger: string;
  readonly dangerOnFill: string;
  readonly ok: string;
  readonly okText: string;
  readonly neutralState: string;
  readonly neutralText: string;
}

export interface OverlayTokens {
  readonly obBullStroke: string;
  readonly obBullFill: string;
  readonly obBearStroke: string;
  readonly obBearFill: string;
  readonly fvgBullStroke: string;
  readonly fvgBullFill: string;
  readonly fvgBearStroke: string;
  readonly fvgBearFill: string;
  readonly liquidityStroke: string;
  readonly bosStroke: string;
  readonly chochStroke: string;
  readonly killzoneAsian: string;
  readonly killzoneLondon: string;
  readonly killzoneNyAm: string;
  readonly killzoneNyPm: string;
  readonly killzoneSilverBullet: string;
  readonly poiFill: string;
  readonly referenceStroke: string;
  readonly placeholderStroke: string;
}

export interface ChartTheme {
  readonly theme: UiTheme;
  readonly colorBlindMode: boolean;
  readonly background: string;
  readonly surface: string;
  readonly textPrimary: string;
  readonly textSecondary: string;
  readonly gridLine: string;
  readonly crosshair: string;
  readonly bullCandle: string;
  readonly bearCandle: string;
  readonly accent: string;
  readonly overlays: OverlayTokens;
}

export const DARK_THEME: ThemeTokens = {
  bgBase: '#0B1117',
  bgSurface: '#111A22',
  bgElevated: '#17222D',
  bgOverlay: '#1E2B38',
  borderSubtle: '#243241',
  borderStrong: '#607790',
  textPrimary: '#E6EDF3',
  textSecondary: '#9FB0C0',
  textMuted: '#8596A8',
  accent: '#22D3EE',
  accentStrong: '#06B6D4',
  accentTeal: '#14B8A6',
  accentOnFill: '#0B1117',
  bull: '#22C55E',
  bear: '#EF4444',
  bearText: '#F87171',
  warn: '#F59E0B',
  warnText: '#F59E0B',
  warnOnFill: '#0B1117',
  danger: '#E11D48',
  dangerOnFill: '#FFFFFF',
  ok: '#10B981',
  okText: '#10B981',
  neutralState: '#64748B',
  neutralText: '#9FB0C0',
};

export const LIGHT_THEME: ThemeTokens = {
  bgBase: '#F6F8FA',
  bgSurface: '#FFFFFF',
  bgElevated: '#FFFFFF',
  bgOverlay: '#EEF2F6',
  borderSubtle: '#D0D7DE',
  borderStrong: '#6E7F91',
  textPrimary: '#0F172A',
  textSecondary: '#475569',
  textMuted: '#52637A',
  accent: '#0891B2',
  accentStrong: '#0E7490',
  accentTeal: '#0F766E',
  accentOnFill: '#FFFFFF',
  bull: '#16A34A',
  bear: '#DC2626',
  bearText: '#B91C1C',
  warn: '#B45309',
  warnText: '#B45309',
  warnOnFill: '#FFFFFF',
  danger: '#BE123C',
  dangerOnFill: '#FFFFFF',
  ok: '#059669',
  okText: '#065F46',
  neutralState: '#475569',
  neutralText: '#475569',
};

export const COLOR_BLIND_CANDLE_PALETTE = {
  bull: '#3B82F6',
  bear: '#F97316',
} as const;

export const OVERLAY_TOKENS: OverlayTokens = {
  obBullStroke: 'rgba(59, 130, 246, 0.6)',
  obBullFill: 'rgba(59, 130, 246, 0.18)',
  obBearStroke: 'rgba(168, 85, 247, 0.6)',
  obBearFill: 'rgba(168, 85, 247, 0.18)',
  fvgBullStroke: 'rgba(45, 212, 191, 0.55)',
  fvgBullFill: 'rgba(45, 212, 191, 0.14)',
  fvgBearStroke: 'rgba(244, 114, 182, 0.55)',
  fvgBearFill: 'rgba(244, 114, 182, 0.14)',
  liquidityStroke: 'rgba(226, 232, 240, 0.75)',
  bosStroke: 'rgba(203, 213, 225, 0.8)',
  chochStroke: 'rgba(196, 181, 253, 0.85)',
  killzoneAsian: 'rgba(99, 102, 241, 0.06)',
  killzoneLondon: 'rgba(14, 165, 233, 0.06)',
  killzoneNyAm: 'rgba(20, 184, 166, 0.06)',
  killzoneNyPm: 'rgba(20, 184, 166, 0.05)',
  killzoneSilverBullet: 'rgba(34, 211, 238, 0.09)',
  poiFill: 'rgba(34, 211, 238, 0.08)',
  referenceStroke: 'rgba(148, 163, 184, 0.65)',
  placeholderStroke: 'rgba(148, 163, 184, 0.45)',
};

export const LIGHT_OVERLAY_TOKENS: OverlayTokens = {
  obBullStroke: 'rgba(37, 99, 235, 0.72)',
  obBullFill: 'rgba(59, 130, 246, 0.16)',
  obBearStroke: 'rgba(126, 34, 206, 0.72)',
  obBearFill: 'rgba(168, 85, 247, 0.16)',
  fvgBullStroke: 'rgba(13, 148, 136, 0.72)',
  fvgBullFill: 'rgba(20, 184, 166, 0.14)',
  fvgBearStroke: 'rgba(190, 24, 93, 0.72)',
  fvgBearFill: 'rgba(244, 114, 182, 0.14)',
  liquidityStroke: 'rgba(51, 65, 85, 0.82)',
  bosStroke: 'rgba(71, 85, 105, 0.88)',
  chochStroke: 'rgba(109, 40, 217, 0.88)',
  killzoneAsian: 'rgba(99, 102, 241, 0.07)',
  killzoneLondon: 'rgba(14, 165, 233, 0.07)',
  killzoneNyAm: 'rgba(20, 184, 166, 0.07)',
  killzoneNyPm: 'rgba(20, 184, 166, 0.06)',
  killzoneSilverBullet: 'rgba(8, 145, 178, 0.1)',
  poiFill: 'rgba(8, 145, 178, 0.08)',
  referenceStroke: 'rgba(71, 85, 105, 0.68)',
  placeholderStroke: 'rgba(100, 116, 139, 0.45)',
};

export function resolveThemeTokens(theme: UiTheme, colorBlindMode: boolean): ThemeTokens {
  const base = theme === 'light' ? LIGHT_THEME : DARK_THEME;
  if (!colorBlindMode) {
    return base;
  }
  return {
    ...base,
    bull: COLOR_BLIND_CANDLE_PALETTE.bull,
    bear: COLOR_BLIND_CANDLE_PALETTE.bear,
  };
}

export function toCssVariables(tokens: ThemeTokens): Record<`--${string}`, string> {
  return {
    '--bg-base': tokens.bgBase,
    '--bg-surface': tokens.bgSurface,
    '--bg-elevated': tokens.bgElevated,
    '--bg-overlay': tokens.bgOverlay,
    '--border-subtle': tokens.borderSubtle,
    '--border-strong': tokens.borderStrong,
    '--text-primary': tokens.textPrimary,
    '--text-secondary': tokens.textSecondary,
    '--text-muted': tokens.textMuted,
    '--accent': tokens.accent,
    '--accent-strong': tokens.accentStrong,
    '--accent-teal': tokens.accentTeal,
    '--accent-on-fill': tokens.accentOnFill,
    '--bull': tokens.bull,
    '--bear': tokens.bear,
    '--bear-text': tokens.bearText,
    '--warn': tokens.warn,
    '--warn-text': tokens.warnText,
    '--warn-on-fill': tokens.warnOnFill,
    '--danger': tokens.danger,
    '--danger-on-fill': tokens.dangerOnFill,
    '--ok': tokens.ok,
    '--ok-text': tokens.okText,
    '--neutral-state': tokens.neutralState,
    '--neutral-text': tokens.neutralText,
  };
}

export function buildChartTheme(theme: UiTheme, colorBlindMode: boolean): ChartTheme {
  const tokens = resolveThemeTokens(theme, colorBlindMode);
  return {
    theme,
    colorBlindMode,
    background: tokens.bgBase,
    surface: tokens.bgSurface,
    textPrimary: tokens.textPrimary,
    textSecondary: tokens.textSecondary,
    gridLine: tokens.borderSubtle,
    crosshair: tokens.borderStrong,
    bullCandle: tokens.bull,
    bearCandle: tokens.bear,
    accent: tokens.accent,
    overlays: theme === 'light' ? LIGHT_OVERLAY_TOKENS : OVERLAY_TOKENS,
  };
}

export function applyThemeToDocument(
  theme: UiTheme,
  colorBlindMode: boolean,
  targetDocument: Document = document,
): void {
  const root = targetDocument.documentElement;
  root.setAttribute('data-theme', theme);
  root.setAttribute('data-color-blind', colorBlindMode ? 'true' : 'false');
  root.style.colorScheme = theme;

  const vars = toCssVariables(resolveThemeTokens(theme, colorBlindMode));
  for (const [name, value] of Object.entries(vars)) {
    root.style.setProperty(name, value);
  }
}
