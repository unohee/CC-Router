export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Read from its parts: `Date` parses "YYYY-MM-DD" as UTC midnight, the previous day anywhere west of UTC. */
export function dayLabel(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${DAYS[weekday]}, ${MONTHS[m - 1]} ${d}`;
}

export function monthOf(date: string): number {
  return Number(date.split("-")[1]) - 1;
}

export interface ZonedParts {
  month: number;
  day: number;
  hour: number;
  weekday: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23", weekday: "short" });
    } catch {
      f = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23", weekday: "short" });
    }
    formatters.set(tz, f);
  }
  return f;
}

export function zoned(ms: number, tz: string): ZonedParts {
  const parts = Object.fromEntries(formatter(tz).formatToParts(new Date(ms)).map(p => [p.type, p.value]));
  return {
    month: Number(parts.month) - 1,
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    weekday: DAYS.indexOf(String(parts.weekday)),
  };
}

export const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n));

export function hourLabelLong(ms: number, tz: string): string {
  const z = zoned(ms, tz);
  return `${DAYS[z.weekday]}, ${MONTHS[z.month]} ${z.day} · ${pad2(z.hour)}:00`;
}

export function viewerZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
}
