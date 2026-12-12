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

const formatterCache = new Map<DisplayTimezone, Intl.DateTimeFormat>();

function getTimeFormatter(timezone: DisplayTimezone): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    formatterCache.set(timezone, formatter);
  }
  return formatter;
}

export function getTimezoneShortLabel(timezone: DisplayTimezone): string {
  return SHORT_LABELS[timezone];
}

export function formatClockInTimezone(utcMs: number, timezone: DisplayTimezone): string {
  const timeText = getTimeFormatter(timezone).format(new Date(utcMs));
  return `${SHORT_LABELS[timezone]} ${timeText}`;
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
