import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Candle } from '@liqora/contracts';
import {
  DEFAULT_BASELINE_STRATEGY_VERSION,
  classifyNyTimestamp,
  onCandleClosed,
} from '../index.js';

interface DstFixtureCase {
  label: string;
  utcIso: string;
  expected: {
    nyDate: string;
    nyHour: number;
    nyMinute: number;
    isEdt: boolean;
    session: string;
    activeKillzones: string[];
  };
}

interface DstFixture {
  cases: DstFixtureCase[];
}

function loadDstFixture(): DstFixture {
  const raw = readFileSync(
    new URL('../../fixtures/ny-dst-killzones.json', import.meta.url),
    'utf8',
  );
  return JSON.parse(raw) as DstFixture;
}

describe('@liqora/analysis-engine DST-safe America/New_York Killzones & Reference Levels', () => {
  it('classifies EST and EDT spring-forward and fall-back timestamps accurately', () => {
    const fixture = loadDstFixture();
    for (const testCase of fixture.cases) {
      const utcMs = Date.parse(testCase.utcIso);
      const result = classifyNyTimestamp(utcMs);
      expect(result.nyDate, testCase.label).toBe(testCase.expected.nyDate);
      expect(result.nyHour, testCase.label).toBe(testCase.expected.nyHour);
      expect(result.nyMinute, testCase.label).toBe(testCase.expected.nyMinute);
      expect(result.isEdt, testCase.label).toBe(testCase.expected.isEdt);
      expect(result.session, testCase.label).toBe(testCase.expected.session);
      expect(result.activeKillzones, testCase.label).toEqual(testCase.expected.activeKillzones);
    }
  });

  it('derives PDH/PDL, PWH/PWL, and ASIAN_HIGH/LOW strictly after period completion (zero lookahead)', () => {
    // 2026-03-08 is US spring-forward Sunday; use Mon 2026-03-09 -> Mon 2026-03-16 (EDT)
    // Asian window on 2026-03-09 NY: 20:00..23:59 EDT = 2026-03-10T00:00Z..04:00Z
    const bars: Candle[] = [
      // Monday 2026-03-09 10:00 EDT (2026-03-09T14:00Z)
      {
        openTimeUtcMs: Date.parse('2026-03-09T14:00:00Z'),
        closeTimeUtcMs: Date.parse('2026-03-09T14:15:00Z'),
        open: '200.00',
        high: '205.50',
        low: '198.25',
        close: '204.00',
        volume: '100',
        isClosed: true,
      },
      // Monday 2026-03-09 21:00 EDT (2026-03-10T01:00Z) -> Asian session for 2026-03-09 NY
      {
        openTimeUtcMs: Date.parse('2026-03-10T01:00:00Z'),
        closeTimeUtcMs: Date.parse('2026-03-10T01:15:00Z'),
        open: '204.00',
        high: '207.00',
        low: '201.10',
        close: '202.00',
        volume: '100',
        isClosed: true,
      },
      // Tuesday 2026-03-10 02:00 EDT (2026-03-10T06:00Z) -> London Open & new NY day (confirms Mon PDH/PDL and Mon Asian H/L)
      {
        openTimeUtcMs: Date.parse('2026-03-10T06:00:00Z'),
        closeTimeUtcMs: Date.parse('2026-03-10T06:15:00Z'),
        open: '202.00',
        high: '203.00',
        low: '200.50',
        close: '202.50',
        volume: '100',
        isClosed: true,
      },
      // Next week Monday 2026-03-16 09:00 EDT (2026-03-16T13:00Z) -> confirms prior week PWH/PWL
      {
        openTimeUtcMs: Date.parse('2026-03-16T13:00:00Z'),
        closeTimeUtcMs: Date.parse('2026-03-16T13:15:00Z'),
        open: '202.50',
        high: '204.00',
        low: '201.00',
        close: '203.50',
        volume: '100',
        isClosed: true,
      },
    ];

    // Before Tuesday arrives, Monday's PDH/PDL and Asian H/L must NOT exist yet
    const atMondayAsian = onCandleClosed(
      bars.slice(0, 2),
      [],
      DEFAULT_BASELINE_STRATEGY_VERSION,
      bars[1]!.closeTimeUtcMs,
    );
    expect(atMondayAsian.referenceLevels).toHaveLength(0);

    // At Tuesday 02:15 EDT close, Monday PDH (207.00), PDL (198.25), and ASIAN_HIGH (207.00), ASIAN_LOW (201.10) confirm
    const atTuesdayLondon = onCandleClosed(
      bars.slice(0, 3),
      [],
      DEFAULT_BASELINE_STRATEGY_VERSION,
      bars[2]!.closeTimeUtcMs,
    );
    const pdh = atTuesdayLondon.referenceLevels.find((r) => r.kind === 'PDH');
    const pdl = atTuesdayLondon.referenceLevels.find((r) => r.kind === 'PDL');
    const asianH = atTuesdayLondon.referenceLevels.find((r) => r.kind === 'ASIAN_HIGH');
    const asianL = atTuesdayLondon.referenceLevels.find((r) => r.kind === 'ASIAN_LOW');

    expect(pdh?.price).toBe('207.00');
    expect(pdh?.confirmedAtUtc).toBe(bars[2]!.closeTimeUtcMs);
    expect(pdl?.price).toBe('198.25');
    expect(asianH?.price).toBe('207.00');
    expect(asianL?.price).toBe('201.10');
    expect(atTuesdayLondon.referenceLevels.some((r) => r.kind === 'PWH')).toBe(false);

    // Next week Monday confirms PWH/PWL
    const atNextWeek = onCandleClosed(
      bars,
      [],
      DEFAULT_BASELINE_STRATEGY_VERSION,
      bars[3]!.closeTimeUtcMs,
    );
    const pwh = atNextWeek.referenceLevels.find((r) => r.kind === 'PWH');
    const pwl = atNextWeek.referenceLevels.find((r) => r.kind === 'PWL');
    expect(pwh?.price).toBe('207.00');
    expect(pwl?.price).toBe('198.25');
    expect(pwh?.confirmedAtUtc).toBe(bars[3]!.closeTimeUtcMs);
  });

  it('produces completed KillzoneWindow spans across Asian, London, NY AM, NY PM, and Silver Bullet', () => {
    // 2026-03-09 (EDT, UTC-4): cover Asian (00:00Z), London (06:00Z), NY AM (12:30Z), SB AM (14:00Z), NY PM + SB PM (18:00Z), Off-session (21:00Z)
    const timestamps = [
      '2026-03-09T06:00:00Z', // 02:00 EDT London Open
      '2026-03-09T12:30:00Z', // 08:30 EDT NY AM
      '2026-03-09T14:00:00Z', // 10:00 EDT NY AM + Silver Bullet
      '2026-03-09T18:00:00Z', // 14:00 EDT NY PM + Silver Bullet
      '2026-03-10T00:00:00Z', // 20:00 EDT Asian (2026-03-09 NY)
      '2026-03-10T05:00:00Z', // 01:00 EDT Off-session (closes Asian)
    ];
    const candles: Candle[] = timestamps.map((iso, idx) => {
      const openTimeUtcMs = Date.parse(iso);
      return {
        openTimeUtcMs,
        closeTimeUtcMs: openTimeUtcMs + 900_000,
        open: String(100 + idx),
        high: String(102 + idx),
        low: String(99 + idx),
        close: String(101 + idx),
        volume: '100',
        isClosed: true,
      };
    });

    const res = onCandleClosed(
      candles,
      [],
      DEFAULT_BASELINE_STRATEGY_VERSION,
      candles.at(-1)!.closeTimeUtcMs,
    );

    const kzLabels = res.overlays.filter((o) => o.kind === 'KILLZONE').map((o) => o.label);
    expect(kzLabels).toContain('London Open');
    expect(kzLabels).toContain('NY AM');
    expect(kzLabels).toContain('NY PM');
    expect(kzLabels).toContain('Silver Bullet');
    expect(kzLabels).toContain('Asian');
    expect(res.killzoneWindows.every((w) => w.isComplete)).toBe(true);
  });
});
