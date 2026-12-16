import { ConvexError, v, type Infer } from "convex/values";
import {
  currentJdCycle,
  localDayStart,
  nextJdCycleStart,
  previousJdCycleStart,
  type JdRecurrence,
} from "./taskCycles";

export const dashboardPeriodValidator = v.object({
  unit: v.union(v.literal("week"), v.literal("month"), v.literal("quarter"), v.literal("year")),
  date: v.optional(v.string()),
});
export type DashboardPeriodArg = Infer<typeof dashboardPeriodValidator>;
export type DashboardUnit = DashboardPeriodArg["unit"];

export type DashboardBucket = { start: number; end: number };
export type DashboardPeriod = {
  unit: DashboardUnit;
  start: number;
  end: number;
  isCurrent: boolean;
  previous: { start: number; end: number };
  next: { start: number } | null;
  buckets: DashboardBucket[];
};

const customDatePattern = /^(\d{4})-(\d{2})-(\d{2})$/;

const unitRecurrence: Record<DashboardUnit, JdRecurrence> = {
  week: "weekly",
  month: "monthly",
  quarter: "quarterly",
  year: "annually",
};

function customDayStart(timeZone: string | null | undefined, value: string) {
  const match = customDatePattern.exec(value);
  if (!match) return null;
  return localDayStart(timeZone, Number(match[1]), Number(match[2]), Number(match[3]));
}

export function resolveDashboardPeriod(
  arg: DashboardPeriodArg,
  now: number,
  timeZone: string | null | undefined,
): DashboardPeriod {
  const dayStart = arg.date === undefined ? now : customDayStart(timeZone, arg.date);
  if (dayStart === null) throw new ConvexError("Invalid date.");

  const recurrence = unitRecurrence[arg.unit];
  const current = currentJdCycle(recurrence, now, timeZone);
  const start = Math.min(currentJdCycle(recurrence, dayStart, timeZone).start, current.start);
  const end = nextJdCycleStart(start, recurrence, timeZone) - 1;
  const isCurrent = start === current.start;
  const previousStart = previousJdCycleStart(start, recurrence, timeZone);

  const buckets: DashboardBucket[] = [];
  if (arg.unit === "week") {
    const starts = [start];
    for (let index = 0; index < 7; index += 1) starts.push(previousJdCycleStart(starts[starts.length - 1], recurrence, timeZone));
    for (const bucketStart of starts.reverse()) buckets.push({ start: bucketStart, end: nextJdCycleStart(bucketStart, recurrence, timeZone) - 1 });
  } else if (arg.unit === "month") {
    let cursor = start;
    let boundary = nextJdCycleStart(currentJdCycle("weekly", start, timeZone).start, "weekly", timeZone);
    while (boundary - 1 < end) {
      buckets.push({ start: cursor, end: boundary - 1 });
      cursor = boundary;
      boundary = nextJdCycleStart(boundary, "weekly", timeZone);
    }
    buckets.push({ start: cursor, end });
  } else {
    const months = arg.unit === "quarter" ? 3 : 12;
    let cursor = start;
    for (let index = 0; index < months; index += 1) {
      const boundary = nextJdCycleStart(cursor, "monthly", timeZone);
      buckets.push({ start: cursor, end: boundary - 1 });
      cursor = boundary;
    }
  }

  return {
    unit: arg.unit,
    start,
    end,
    isCurrent,
    previous: { start: previousStart, end: start - 1 },
    next: isCurrent ? null : { start: nextJdCycleStart(start, recurrence, timeZone) },
    buckets,
  };
}

export function bucketIndexFor(buckets: DashboardBucket[], at: number): number {
  let low = 0;
  let high = buckets.length - 1;
  let index = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (buckets[mid].start <= at) {
      index = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  if (index === -1 || at > buckets[index].end) return -1;
  return index;
}
