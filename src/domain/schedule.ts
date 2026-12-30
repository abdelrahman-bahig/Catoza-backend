import { DomainError } from "./split.js";

/**
 * Calendar recurrence for recurring expenses and chores.
 *
 * Supports this subset of iCal RRULE: FREQ (DAILY, WEEKLY, MONTHLY, YEARLY), INTERVAL,
 * BYDAY (weekly only) and BYMONTHDAY (monthly/yearly, 1-31 or -1 for the last day).
 * Unlike iCal, a day the month doesn't have falls on its last day, so rent due on
 * the 31st is still charged in February.
 *
 * Dates are calendar days held as UTC timestamps; the time of day is carried along unchanged.
 */
export interface Schedule {
  freq: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
  interval: number;
  byDay: number[]; // 0 = Sunday
  byMonthDay?: number;
}

const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const FREQS = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"];

export function parseSchedule(rrule: string): Schedule {
  const invalid = (why: string) => new DomainError(`Invalid recurrence rule: ${why}`, "INVALID_RRULE");
  const parts = new Map<string, string>();
  for (const part of rrule.trim().toUpperCase().replace(/^RRULE:/, "").split(";").filter(Boolean)) {
    const [key, value, extra] = part.split("=");
    if (!value || extra !== undefined || parts.has(key)) throw invalid(`cannot read "${part}"`);
    if (!["FREQ", "INTERVAL", "BYDAY", "BYMONTHDAY"].includes(key)) throw invalid(`${key} is not supported`);
    parts.set(key, value);
  }

  const freq = parts.get("FREQ") as Schedule["freq"];
  if (!FREQS.includes(freq)) throw invalid(`FREQ must be one of ${FREQS.join(", ")}`);

  const interval = Number(parts.get("INTERVAL") ?? 1);
  if (!Number.isInteger(interval) || interval < 1 || interval > 366) throw invalid("INTERVAL must be 1-366");

  const byDay = (parts.get("BYDAY")?.split(",") ?? []).map((d) => DAYS.indexOf(d));
  if (byDay.includes(-1)) throw invalid(`BYDAY must use ${DAYS.join(", ")}`);
  if (byDay.length && freq !== "WEEKLY") throw invalid("BYDAY is only supported with FREQ=WEEKLY");

  let byMonthDay: number | undefined;
  if (parts.has("BYMONTHDAY")) {
    byMonthDay = Number(parts.get("BYMONTHDAY"));
    if (freq !== "MONTHLY" && freq !== "YEARLY") throw invalid("BYMONTHDAY needs FREQ=MONTHLY or YEARLY");
    if (!Number.isInteger(byMonthDay) || byMonthDay === 0 || byMonthDay < -1 || byMonthDay > 31) {
      throw invalid("BYMONTHDAY must be 1-31 or -1");
    }
  }
  return { freq, interval, byDay, byMonthDay };
}

export function formatSchedule(s: Schedule): string {
  return [
    `FREQ=${s.freq}`,
    s.interval > 1 && `INTERVAL=${s.interval}`,
    s.byDay.length > 0 && `BYDAY=${s.byDay.map((d) => DAYS[d]).join(",")}`,
    s.byMonthDay !== undefined && `BYMONTHDAY=${s.byMonthDay}`,
  ]
    .filter(Boolean)
    .join(";");
}

/** Pins monthly/yearly rules to the start day, so Jan 31 -> Feb 28 returns to Mar 31. */
export function anchorSchedule(s: Schedule, start: Date): Schedule {
  return (s.freq === "MONTHLY" || s.freq === "YEARLY") && s.byMonthDay === undefined
    ? { ...s, byMonthDay: start.getUTCDate() }
    : s;
}

function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

/** The scheduled day in the month `months` after the date's month, clamped to that month's length. */
function monthDay(date: Date, months: number, day: number): Date {
  const d = new Date(date);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(day === -1 ? last : Math.min(day, last));
  return d;
}

/** First occurrence on or after `start`. */
export function firstOccurrence(s: Schedule, start: Date): Date {
  if (s.byDay.length > 0) {
    let d = start;
    while (!s.byDay.includes(d.getUTCDay())) d = addDays(d, 1);
    return d;
  }
  if (s.byMonthDay !== undefined) {
    const thisMonth = monthDay(start, 0, s.byMonthDay);
    return thisMonth >= start ? thisMonth : monthDay(start, 1, s.byMonthDay);
  }
  return new Date(start);
}

/** The occurrence that follows `current`, which must itself be an occurrence. */
export function nextOccurrence(s: Schedule, current: Date): Date {
  switch (s.freq) {
    case "DAILY":
      return addDays(current, s.interval);
    case "WEEKLY": {
      if (s.byDay.length === 0) return addDays(current, 7 * s.interval);
      const mondayBased = (day: number) => (day + 6) % 7;
      const today = mondayBased(current.getUTCDay());
      const days = s.byDay.map(mondayBased).sort((a, b) => a - b);
      const laterThisWeek = days.find((d) => d > today);
      return laterThisWeek !== undefined
        ? addDays(current, laterThisWeek - today)
        : addDays(current, 7 * s.interval - today + days[0]);
    }
    case "MONTHLY":
      return monthDay(current, s.interval, s.byMonthDay ?? current.getUTCDate());
    case "YEARLY":
      return monthDay(current, 12 * s.interval, s.byMonthDay ?? current.getUTCDate());
  }
}

/** The calendar day an instant falls on in a time zone, as midnight UTC. */
export function localDay(instant: Date, timeZone: string): Date {
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
  return new Date(`${day}T00:00:00.000Z`);
}

export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const CHORE_SCHEDULES: Record<string, Schedule> = {
  daily: { freq: "DAILY", interval: 1, byDay: [] },
  weekly: { freq: "WEEKLY", interval: 1, byDay: [] },
  biweekly: { freq: "WEEKLY", interval: 2, byDay: [] },
  monthly: { freq: "MONTHLY", interval: 1, byDay: [] },
};

/** Falls back to UTC for a stored zone this server doesn't know. */
export const safeTimeZone = (value: string | undefined) => (value && isTimeZone(value) ? value : "UTC");
