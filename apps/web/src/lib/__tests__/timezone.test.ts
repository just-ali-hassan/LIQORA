import { describe, expect, it } from 'vitest';
import { formatChartAxisTime, formatTimestampInTimezone } from '../timezone.js';

describe('apps/web timezone formatters for chart axis and panel', () => {
  it('formats UTC epoch ms into NY, KHI, and UTC strings without altering underlying timestamp', () => {
    const utcMs = Date.UTC(2026, 11, 12, 14, 30, 0); // 14:30 UTC
    // Dec 12 is EST (UTC-5) -> 09:30 NY, UTC+5 -> 19:30 KHI
    expect(formatChartAxisTime(utcMs, 'America/New_York')).toBe('09:30');
    expect(formatChartAxisTime(utcMs, 'Asia/Karachi')).toBe('19:30');
    expect(formatChartAxisTime(utcMs, 'UTC')).toBe('14:30');

    expect(formatTimestampInTimezone(utcMs, 'America/New_York')).toContain('NY');
    expect(formatTimestampInTimezone(utcMs, 'America/New_York')).toContain('09:30');
    expect(formatTimestampInTimezone(utcMs, 'Asia/Karachi')).toContain('KHI');
    expect(formatTimestampInTimezone(utcMs, 'Asia/Karachi')).toContain('19:30');
    expect(formatTimestampInTimezone(utcMs, 'UTC')).toContain('UTC');
    expect(formatTimestampInTimezone(utcMs, 'UTC')).toContain('14:30');
  });
});
