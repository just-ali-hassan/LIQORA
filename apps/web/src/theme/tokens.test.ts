// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  COLOR_BLIND_CANDLE_PALETTE,
  DARK_THEME,
  LIGHT_THEME,
  applyThemeToDocument,
  buildChartTheme,
  resolveThemeTokens,
  toCssVariables,
} from './tokens.js';

function relativeLuminance(hex: string): number {
  const channels = [1, 3, 5].map((idx) => {
    const c = parseInt(hex.slice(idx, idx + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (channels[0] ?? 0) + 0.7152 * (channels[1] ?? 0) + 0.0722 * (channels[2] ?? 0);
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe('theme/tokens WCAG 2.2 AA & color-blind isolation', () => {
  it('meets >= 4.5:1 text contrast and >= 3:1 control border contrast across Dark & Light', () => {
    for (const theme of [DARK_THEME, LIGHT_THEME]) {
      for (const surface of [theme.bgBase, theme.bgSurface, theme.bgElevated, theme.bgOverlay]) {
        expect(contrastRatio(theme.textPrimary, surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(theme.textSecondary, surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(theme.textMuted, surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(theme.okText, surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(theme.bearText, surface)).toBeGreaterThanOrEqual(4.5);
      }

      expect(contrastRatio(theme.borderStrong, theme.bgOverlay)).toBeGreaterThanOrEqual(3.0);
      expect(contrastRatio(theme.accent, theme.bgBase)).toBeGreaterThanOrEqual(3.0);
      expect(contrastRatio(theme.accentOnFill, theme.accentStrong)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(theme.warnOnFill, theme.warn)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(theme.dangerOnFill, theme.danger)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(theme.okText, theme.bgSurface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(theme.warnText, theme.bgSurface)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('swaps bull/bear candle tokens cleanly for color-blind mode without altering safety chrome', () => {
    const darkCb = resolveThemeTokens('dark', true);
    expect(darkCb.bull).toBe(COLOR_BLIND_CANDLE_PALETTE.bull);
    expect(darkCb.bear).toBe(COLOR_BLIND_CANDLE_PALETTE.bear);
    expect(darkCb.warn).toBe(DARK_THEME.warn);
    expect(darkCb.danger).toBe(DARK_THEME.danger);

    const chartTheme = buildChartTheme('light', true);
    expect(chartTheme.bullCandle).toBe(COLOR_BLIND_CANDLE_PALETTE.bull);
    expect(chartTheme.bearCandle).toBe(COLOR_BLIND_CANDLE_PALETTE.bear);
    expect(chartTheme.background).toBe(LIGHT_THEME.bgBase);
  });

  it('applies CSS custom properties and data-theme attributes to documentElement', () => {
    applyThemeToDocument('light', true, document);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.getAttribute('data-color-blind')).toBe('true');

    const vars = toCssVariables(resolveThemeTokens('light', true));
    expect(document.documentElement.style.getPropertyValue('--bg-base')).toBe(vars['--bg-base']);
    expect(document.documentElement.style.getPropertyValue('--bear')).toBe(
      COLOR_BLIND_CANDLE_PALETTE.bear,
    );
  });
});
