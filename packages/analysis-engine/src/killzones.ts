import { formatScaledBigInt, maxBigInt, minBigInt, type ScaledCandleInternal } from './math.js';
import type {
  KillzoneBarMatch,
  KillzoneId,
  KillzoneWindow,
  NyTimeClassification,
  ReferenceLevel,
  SessionName,
} from './types.js';

const NY_PARTS_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZoneName: 'shortOffset',
});

function computeIsoWeekKey(isoDate: string): string {
  const [yStr, mStr, dStr] = isoDate.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);

  // Pure UTC ordinal calendar math (no local-TZ or Date.now() dependency)
  const utcDay = Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
  // 1970-01-01 was Thursday (ISO weekday 4). Shift so Monday=0..Sunday=6
  const isoWeekday = (((utcDay + 3) % 7) + 7) % 7;
  // Thursday of the current ISO week determines the ISO week-year
  const thursdayUtcMs = (utcDay + (3 - isoWeekday)) * 86_400_000;
  const thuDate = new Date(thursdayUtcMs);
  const isoYear = thuDate.getUTCFullYear();
  const jan1UtcDay = Math.floor(Date.UTC(isoYear, 0, 1) / 86_400_000);
  const thursdayDayInYear = Math.floor(thursdayUtcMs / 86_400_000) - jan1UtcDay;
  const isoWeek = Math.floor(thursdayDayInYear / 7) + 1;

  return `${isoYear}-W${String(isoWeek).padStart(2, '0')}`;
}

/**
 * Classifies a UTC epoch ms timestamp into `America/New_York` calendar date, EST/EDT offset,
 * trading session (`ASIAN`, `LONDON`, `NY_AM`, `NY_PM`, `OFF_SESSION`), and ICT Killzones
 * (`FEATURE_DEVELOPMENT.md §3`, `PRD.md §3.4`).
 */
export function classifyNyTimestamp(utcMs: number): NyTimeClassification {
  const parts = NY_PARTS_FORMATTER.formatToParts(utcMs);
  let year = '1970';
  let month = '01';
  let day = '01';
  let hourStr = '00';
  let minuteStr = '00';
  let tzName = 'GMT-5';

  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
    else if (part.type === 'hour') hourStr = part.value;
    else if (part.type === 'minute') minuteStr = part.value;
    else if (part.type === 'timeZoneName') tzName = part.value;
  }

  const nyHour = Number(hourStr) % 24;
  const nyMinute = Number(minuteStr);
  const nyMinutesOfDay = nyHour * 60 + nyMinute;
  const nyDate = `${year}-${month}-${day}`;
  const isEdt = tzName.includes('-4');

  let session: SessionName = 'OFF_SESSION';
  const activeKillzones: KillzoneId[] = [];

  if (nyMinutesOfDay >= 20 * 60 && nyMinutesOfDay < 24 * 60) {
    session = 'ASIAN';
    activeKillzones.push('ASIAN');
  } else if (nyMinutesOfDay >= 2 * 60 && nyMinutesOfDay < 5 * 60) {
    session = 'LONDON';
    activeKillzones.push('LONDON_OPEN');
  } else if (nyMinutesOfDay >= 8 * 60 + 30 && nyMinutesOfDay < 11 * 60) {
    session = 'NY_AM';
    activeKillzones.push('NY_AM');
    if (nyMinutesOfDay >= 10 * 60 && nyMinutesOfDay < 11 * 60) {
      activeKillzones.push('NY_SILVER_BULLET');
    }
  } else if (nyMinutesOfDay >= 13 * 60 + 30 && nyMinutesOfDay < 16 * 60) {
    session = 'NY_PM';
    activeKillzones.push('NY_PM');
    if (nyMinutesOfDay >= 14 * 60 && nyMinutesOfDay < 15 * 60) {
      activeKillzones.push('NY_SILVER_BULLET');
    }
  }

  return {
    nyDate,
    nyIsoWeek: computeIsoWeekKey(nyDate),
    nyHour,
    nyMinute,
    nyMinutesOfDay,
    isEdt,
    session,
    activeKillzones,
  };
}

function sessionForKillzone(kz: KillzoneId): SessionName {
  switch (kz) {
    case 'ASIAN':
      return 'ASIAN';
    case 'LONDON_OPEN':
      return 'LONDON';
    case 'NY_AM':
      return 'NY_AM';
    case 'NY_PM':
      return 'NY_PM';
    case 'NY_SILVER_BULLET':
      return 'NY_AM';
  }
}

interface PeriodAccumulator {
  readonly key: string;
  highScaled: bigint;
  lowScaled: bigint;
  displayScale: number;
  anchorTimeUtc: number;
}

/**
 * Classifies closed candles into Killzone matches, completed Killzone windows,
 * and strictly causal `PDH/PDL`, `PWH/PWL`, and `ASIAN_HIGH/LOW` reference levels.
 * A period's reference level or completed Killzone window is ONLY emitted once a
 * subsequent closed timestamp strictly crosses out of that period (`confirmedAtUtc <= now`).
 */
export function detectKillzonesAndReferenceLevels(bars: readonly ScaledCandleInternal[]): {
  killzoneBars: KillzoneBarMatch[];
  killzoneWindows: KillzoneWindow[];
  activeKillzoneSpans: KillzoneWindow[];
  referenceLevels: ReferenceLevel[];
} {
  const killzoneBars: KillzoneBarMatch[] = [];
  const completedWindows: KillzoneWindow[] = [];
  const referenceLevels: ReferenceLevel[] = [];

  // Active spans keyed by KillzoneId
  const openKzSpans = new Map<
    KillzoneId,
    {
      killzone: KillzoneId;
      session: SessionName;
      nyDate: string;
      isEdt: boolean;
      startUtcMs: number;
      endUtcMs: number;
    }
  >();

  let currentDay: PeriodAccumulator | null = null;
  let currentWeek: PeriodAccumulator | null = null;
  let currentAsian: PeriodAccumulator | null = null;

  for (const bar of bars) {
    const openClass = classifyNyTimestamp(bar.openTimeUtcMs);
    const closeClass = classifyNyTimestamp(bar.closeTimeUtcMs);

    killzoneBars.push({
      anchorTimeUtc: bar.openTimeUtcMs,
      confirmedAtUtc: bar.closeTimeUtcMs,
      nyDate: openClass.nyDate,
      isEdt: openClass.isEdt,
      session: openClass.session,
      activeKillzones: openClass.activeKillzones,
    });

    // Finalize any Killzone spans that are NOT active on this bar's openTime
    for (const [kzId, span] of openKzSpans.entries()) {
      const stillSameSpan =
        openClass.activeKillzones.includes(kzId) &&
        span.nyDate === openClass.nyDate &&
        span.session ===
          (kzId === 'NY_SILVER_BULLET' ? openClass.session : sessionForKillzone(kzId));

      if (!stillSameSpan) {
        completedWindows.push({
          id: `kz_${kzId.toLowerCase()}_${span.startUtcMs}`,
          killzone: span.killzone,
          session: span.session,
          nyDate: span.nyDate,
          isEdt: span.isEdt,
          startUtcMs: span.startUtcMs,
          endUtcMs: span.endUtcMs,
          anchorTimeUtc: span.startUtcMs,
          confirmedAtUtc: bar.closeTimeUtcMs,
          isComplete: true,
        });
        openKzSpans.delete(kzId);
      }
    }

    // Open or extend active Killzone spans for this bar
    for (const kzId of openClass.activeKillzones) {
      const existing = openKzSpans.get(kzId);
      if (existing) {
        existing.endUtcMs = bar.closeTimeUtcMs;
      } else {
        openKzSpans.set(kzId, {
          killzone: kzId,
          session: kzId === 'NY_SILVER_BULLET' ? openClass.session : sessionForKillzone(kzId),
          nyDate: openClass.nyDate,
          isEdt: openClass.isEdt,
          startUtcMs: bar.openTimeUtcMs,
          endUtcMs: bar.closeTimeUtcMs,
        });
      }
    }

    // Check if any open Killzone span already ended right at `bar.closeTimeUtcMs`
    for (const [kzId, span] of openKzSpans.entries()) {
      if (
        !closeClass.activeKillzones.includes(kzId) ||
        closeClass.nyDate !== span.nyDate ||
        (kzId === 'NY_SILVER_BULLET' && closeClass.session !== span.session)
      ) {
        completedWindows.push({
          id: `kz_${kzId.toLowerCase()}_${span.startUtcMs}`,
          killzone: span.killzone,
          session: span.session,
          nyDate: span.nyDate,
          isEdt: span.isEdt,
          startUtcMs: span.startUtcMs,
          endUtcMs: span.endUtcMs,
          anchorTimeUtc: span.startUtcMs,
          confirmedAtUtc: bar.closeTimeUtcMs,
          isComplete: true,
        });
        openKzSpans.delete(kzId);
      }
    }

    // Reference Levels: finalize previous day/week/asian when bar.openTime enters a new period
    if (currentDay && openClass.nyDate > currentDay.key) {
      referenceLevels.push(
        {
          id: `pdh_${currentDay.key}`,
          kind: 'PDH',
          price: formatScaledBigInt(currentDay.highScaled, currentDay.displayScale),
          periodKey: currentDay.key,
          anchorTimeUtc: currentDay.anchorTimeUtc,
          confirmedAtUtc: bar.closeTimeUtcMs,
        },
        {
          id: `pdl_${currentDay.key}`,
          kind: 'PDL',
          price: formatScaledBigInt(currentDay.lowScaled, currentDay.displayScale),
          periodKey: currentDay.key,
          anchorTimeUtc: currentDay.anchorTimeUtc,
          confirmedAtUtc: bar.closeTimeUtcMs,
        },
      );
      currentDay = null;
    }

    if (!currentDay || currentDay.key !== openClass.nyDate) {
      currentDay = {
        key: openClass.nyDate,
        highScaled: bar.highScaled,
        lowScaled: bar.lowScaled,
        displayScale: bar.displayScale,
        anchorTimeUtc: bar.openTimeUtcMs,
      };
    } else {
      currentDay.highScaled = maxBigInt(currentDay.highScaled, bar.highScaled);
      currentDay.lowScaled = minBigInt(currentDay.lowScaled, bar.lowScaled);
      currentDay.displayScale = Math.max(currentDay.displayScale, bar.displayScale);
    }

    if (currentWeek && openClass.nyIsoWeek > currentWeek.key) {
      referenceLevels.push(
        {
          id: `pwh_${currentWeek.key}`,
          kind: 'PWH',
          price: formatScaledBigInt(currentWeek.highScaled, currentWeek.displayScale),
          periodKey: currentWeek.key,
          anchorTimeUtc: currentWeek.anchorTimeUtc,
          confirmedAtUtc: bar.closeTimeUtcMs,
        },
        {
          id: `pwl_${currentWeek.key}`,
          kind: 'PWL',
          price: formatScaledBigInt(currentWeek.lowScaled, currentWeek.displayScale),
          periodKey: currentWeek.key,
          anchorTimeUtc: currentWeek.anchorTimeUtc,
          confirmedAtUtc: bar.closeTimeUtcMs,
        },
      );
      currentWeek = null;
    }

    if (!currentWeek || currentWeek.key !== openClass.nyIsoWeek) {
      currentWeek = {
        key: openClass.nyIsoWeek,
        highScaled: bar.highScaled,
        lowScaled: bar.lowScaled,
        displayScale: bar.displayScale,
        anchorTimeUtc: bar.openTimeUtcMs,
      };
    } else {
      currentWeek.highScaled = maxBigInt(currentWeek.highScaled, bar.highScaled);
      currentWeek.lowScaled = minBigInt(currentWeek.lowScaled, bar.lowScaled);
      currentWeek.displayScale = Math.max(currentWeek.displayScale, bar.displayScale);
    }

    // Asian window (20:00..23:59 NY) confirms once any bar crosses 00:00 NY of next day
    if (currentAsian && openClass.nyDate > currentAsian.key) {
      referenceLevels.push(
        {
          id: `asian_high_${currentAsian.key}`,
          kind: 'ASIAN_HIGH',
          price: formatScaledBigInt(currentAsian.highScaled, currentAsian.displayScale),
          periodKey: currentAsian.key,
          anchorTimeUtc: currentAsian.anchorTimeUtc,
          confirmedAtUtc: bar.closeTimeUtcMs,
        },
        {
          id: `asian_low_${currentAsian.key}`,
          kind: 'ASIAN_LOW',
          price: formatScaledBigInt(currentAsian.lowScaled, currentAsian.displayScale),
          periodKey: currentAsian.key,
          anchorTimeUtc: currentAsian.anchorTimeUtc,
          confirmedAtUtc: bar.closeTimeUtcMs,
        },
      );
      currentAsian = null;
    }

    if (openClass.session === 'ASIAN') {
      if (!currentAsian || currentAsian.key !== openClass.nyDate) {
        currentAsian = {
          key: openClass.nyDate,
          highScaled: bar.highScaled,
          lowScaled: bar.lowScaled,
          displayScale: bar.displayScale,
          anchorTimeUtc: bar.openTimeUtcMs,
        };
      } else {
        currentAsian.highScaled = maxBigInt(currentAsian.highScaled, bar.highScaled);
        currentAsian.lowScaled = minBigInt(currentAsian.lowScaled, bar.lowScaled);
        currentAsian.displayScale = Math.max(currentAsian.displayScale, bar.displayScale);
      }
    }

    // Also finalize currentDay / currentWeek / currentAsian if bar.closeTimeUtcMs itself landed on the new period
    if (currentDay && closeClass.nyDate > currentDay.key) {
      referenceLevels.push(
        {
          id: `pdh_${currentDay.key}`,
          kind: 'PDH',
          price: formatScaledBigInt(currentDay.highScaled, currentDay.displayScale),
          periodKey: currentDay.key,
          anchorTimeUtc: currentDay.anchorTimeUtc,
          confirmedAtUtc: bar.closeTimeUtcMs,
        },
        {
          id: `pdl_${currentDay.key}`,
          kind: 'PDL',
          price: formatScaledBigInt(currentDay.lowScaled, currentDay.displayScale),
          periodKey: currentDay.key,
          anchorTimeUtc: currentDay.anchorTimeUtc,
          confirmedAtUtc: bar.closeTimeUtcMs,
        },
      );
      currentDay = null;
    }

    if (currentWeek && closeClass.nyIsoWeek > currentWeek.key) {
      referenceLevels.push(
        {
          id: `pwh_${currentWeek.key}`,
          kind: 'PWH',
          price: formatScaledBigInt(currentWeek.highScaled, currentWeek.displayScale),
          periodKey: currentWeek.key,
          anchorTimeUtc: currentWeek.anchorTimeUtc,
          confirmedAtUtc: bar.closeTimeUtcMs,
        },
        {
          id: `pwl_${currentWeek.key}`,
          kind: 'PWL',
          price: formatScaledBigInt(currentWeek.lowScaled, currentWeek.displayScale),
          periodKey: currentWeek.key,
          anchorTimeUtc: currentWeek.anchorTimeUtc,
          confirmedAtUtc: bar.closeTimeUtcMs,
        },
      );
      currentWeek = null;
    }

    if (currentAsian && closeClass.nyDate > currentAsian.key) {
      referenceLevels.push(
        {
          id: `asian_high_${currentAsian.key}`,
          kind: 'ASIAN_HIGH',
          price: formatScaledBigInt(currentAsian.highScaled, currentAsian.displayScale),
          periodKey: currentAsian.key,
          anchorTimeUtc: currentAsian.anchorTimeUtc,
          confirmedAtUtc: bar.closeTimeUtcMs,
        },
        {
          id: `asian_low_${currentAsian.key}`,
          kind: 'ASIAN_LOW',
          price: formatScaledBigInt(currentAsian.lowScaled, currentAsian.displayScale),
          periodKey: currentAsian.key,
          anchorTimeUtc: currentAsian.anchorTimeUtc,
          confirmedAtUtc: bar.closeTimeUtcMs,
        },
      );
      currentAsian = null;
    }
  }

  const activeKillzoneSpans: KillzoneWindow[] = Array.from(openKzSpans.values()).map((span) => ({
    id: `kz_${span.killzone.toLowerCase()}_${span.startUtcMs}`,
    killzone: span.killzone,
    session: span.session,
    nyDate: span.nyDate,
    isEdt: span.isEdt,
    startUtcMs: span.startUtcMs,
    endUtcMs: span.endUtcMs,
    anchorTimeUtc: span.startUtcMs,
    confirmedAtUtc: span.endUtcMs,
    isComplete: false,
  }));

  completedWindows.sort((a, b) => a.startUtcMs - b.startUtcMs || a.id.localeCompare(b.id));

  return {
    killzoneBars,
    killzoneWindows: completedWindows,
    activeKillzoneSpans,
    referenceLevels,
  };
}
