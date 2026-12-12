import type { DisplayTimezone } from '@liqora/contracts';

export const TIMEZONE_OPTIONS: readonly {
  readonly value: DisplayTimezone;
  readonly shortLabel: string;
  readonly label: string;
}[] = [
  {
    value: 'America/New_York',
    shortLabel: 'NY',
    label: 'New York (America/New_York)',
  },
  {
    value: 'Asia/Karachi',
    shortLabel: 'KHI',
    label: 'Karachi (Asia/Karachi)',
  },
  {
    value: 'UTC',
    shortLabel: 'UTC',
    label: 'UTC (Coordinated Universal Time)',
  },
];

const SHORT_LABELS: Record<DisplayTimezone, string> = {
  'America/New_York': 'NY',
  'Asia/Karachi': 'KHI',
  UTC: 'UTC',
};

const hmsCache = new Map<DisplayTimezone, Intl.DateTimeFormat>();
const hmCache = new Map<DisplayTimezone, Intl.DateTimeFormat>();
const dateTimeCache = new Map<DisplayTimezone, Intl.DateTimeFormat>();
const dayLabelCache = new Map<DisplayTimezone, Intl.DateTimeFormat>();

function getHmsFormatter(timezone: DisplayTimezone): Intl.DateTimeFormat {
  let formatter = hmsCache.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    hmsCache.set(timezone, formatter);
  }
  return formatter;
}

function getHmFormatter(timezone: DisplayTimezone): Intl.DateTimeFormat {
  let formatter = hmCache.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    hmCache.set(timezone, formatter);
  }
  return formatter;
}

function getDateTimeFormatter(timezone: DisplayTimezone): Intl.DateTimeFormat {
  let formatter = dateTimeCache.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    dateTimeCache.set(timezone, formatter);
  }
  return formatter;
}

function getDayLabelFormatter(timezone: DisplayTimezone): Intl.DateTimeFormat {
  let formatter = dayLabelCache.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      day: '2-digit',
      month: 'short',
    });
    dayLabelCache.set(timezone, formatter);
  }
  return formatter;
}

export function getTimezoneShortLabel(timezone: DisplayTimezone): string {
  return SHORT_LABELS[timezone];
}

export function formatClockInTimezone(utcMs: number, timezone: DisplayTimezone): string {
  const timeText = getHmsFormatter(timezone).format(new Date(utcMs));
  return `${SHORT_LABELS[timezone]} ${timeText}`;
}

export function formatChartAxisTime(utcMs: number, timezone: DisplayTimezone): string {
  return getHmFormatter(timezone).format(new Date(utcMs));
}

export function formatChartDayLabel(utcMs: number, timezone: DisplayTimezone): string {
  return getDayLabelFormatter(timezone).format(new Date(utcMs));
}

export function formatTimestampInTimezone(utcMs: number, timezone: DisplayTimezone): string {
  const formatted = getDateTimeFormatter(timezone).format(new Date(utcMs));
  return `${SHORT_LABELS[timezone]} ${formatted}`;
}

export function cycleTimezone(current: DisplayTimezone): DisplayTimezone {
  if (current === 'America/New_York') {
    return 'Asia/Karachi';
  }
  if (current === 'Asia/Karachi') {
    return 'UTC';
  }
  return 'America/New_York';
}
