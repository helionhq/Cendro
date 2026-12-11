import { ConvexError, v } from "convex/values";
import { query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { currentJdCycle, localDayBoundaryUtc, localDayIndexAt, nextJdCycleStart, previousJdCycleStart, timeZoneOrDefault, type JdRecurrence } from "./taskCycles";
import { requireCapability, requireCompanyAccess } from "./permissions";
import { companyManagementCapabilities, type Capability } from "../src/lib/permissions";
import { nonEmpty } from "./validation";

const dayMs = 86_400_000;
const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/;

export const DEFAULT_WORKING_DAYS = [1, 2, 3, 4, 5, 6];
const MAX_HOLIDAYS = 200;
const MAX_HOLIDAY_SPAN_DAYS = 366;
const WORKING_DAY_SCAN_LIMIT = MAX_HOLIDAY_SPAN_DAYS + 14;

export type HolidayRange = { startDate: string; endDate: string; recursYearly?: boolean };

export type WorkCalendar = {
  workingDays: ReadonlySet<number>;
  holidayRanges: { start: number; end: number }[];
  yearlyRanges: { startMonthDay: number; endMonthDay: number }[];
};

function dayIndexOfParts(year: number, month: number, day: number) {
  return Math.floor(Date.UTC(year, month - 1, day) / dayMs);
}

function calendarDateString(dayIndex: number) {
  const date = new Date(dayIndex * dayMs);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

export function parseCalendarDate(value: string): number | null {
  const match = datePattern.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const index = dayIndexOfParts(year, month, day);
  return calendarDateString(index) === `${match[1]}-${match[2]}-${match[3]}` ? index : null;
}

function weekdayOf(dayIndex: number) {
  return new Date(dayIndex * dayMs).getUTCDay();
}

function mergedRanges(ranges: { start: number; end: number }[]) {
  const merged: { start: number; end: number }[] = [];
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end + 1) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}

function monthDayOf(dayIndex: number) {
  const date = new Date(dayIndex * dayMs);
  return (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
}

function yearlyDayIndex(year: number, monthDay: number) {
  const month = Math.floor(monthDay / 100);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return dayIndexOfParts(year, month, Math.min(monthDay % 100, daysInMonth));
}

export function buildWorkCalendar(workingDays: readonly number[] | null | undefined, holidays: readonly HolidayRange[]): WorkCalendar {
  const valid = (workingDays ?? []).filter((day) => Number.isInteger(day) && day >= 0 && day <= 6);
  const days = new Set(valid.length ? valid : DEFAULT_WORKING_DAYS);
  const parsed = holidays
    .map((holiday) => ({ start: parseCalendarDate(holiday.startDate), end: parseCalendarDate(holiday.endDate), yearly: holiday.recursYearly === true }))
    .filter((range): range is { start: number; end: number; yearly: boolean } => range.start !== null && range.end !== null);
  const yearlyRanges = parsed
    .filter((range) => range.yearly)
    .map((range) => ({ startMonthDay: monthDayOf(range.start), endMonthDay: monthDayOf(range.end) }));
  const merged = mergedRanges(parsed.filter((range) => !range.yearly).map((range) => (range.start <= range.end ? { start: range.start, end: range.end } : { start: range.end, end: range.start })));
  return { workingDays: days, holidayRanges: merged, yearlyRanges };
}

function holidayRangeAt(calendar: WorkCalendar, dayIndex: number) {
  let lo = 0;
  let hi = calendar.holidayRanges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const range = calendar.holidayRanges[mid];
    if (dayIndex < range.start) hi = mid - 1;
    else if (dayIndex > range.end) lo = mid + 1;
    else return range;
  }
  return null;
}

function yearlyRangeAt(calendar: WorkCalendar, dayIndex: number) {
  const year = new Date(dayIndex * dayMs).getUTCFullYear();
  return calendar.yearlyRanges.find((range) => {
    if (dayIndex >= yearlyDayIndex(year, range.startMonthDay)) {
      if (range.startMonthDay <= range.endMonthDay) return dayIndex <= yearlyDayIndex(year, range.endMonthDay);
      return true;
    }
    return range.startMonthDay > range.endMonthDay && dayIndex <= yearlyDayIndex(year, range.endMonthDay);
  }) ?? null;
}

function yearlyRangeEndIndex(range: { startMonthDay: number; endMonthDay: number }, dayIndex: number) {
  const year = new Date(dayIndex * dayMs).getUTCFullYear();
  const endYear = range.startMonthDay <= range.endMonthDay || monthDayOf(dayIndex) <= range.endMonthDay ? year : year + 1;
  return yearlyDayIndex(endYear, range.endMonthDay);
}

export function isWorkingDayIndex(calendar: WorkCalendar, dayIndex: number) {
  return calendar.workingDays.has(weekdayOf(dayIndex)) && holidayRangeAt(calendar, dayIndex) === null && yearlyRangeAt(calendar, dayIndex) === null;
}

export function nextWorkingDayIndex(calendar: WorkCalendar, dayIndex: number) {
  let index = dayIndex + 1;
  for (let i = 0; i < WORKING_DAY_SCAN_LIMIT; i++) {
    if (!calendar.workingDays.has(weekdayOf(index))) { index += 1; continue; }
    const covering = holidayRangeAt(calendar, index);
    if (covering !== null) { index = covering.end + 1; continue; }
    const yearly = yearlyRangeAt(calendar, index);
    if (yearly === null) return index;
    index = yearlyRangeEndIndex(yearly, index) + 1;
  }
  return index;
}

export function maxHolidaySpanDays(calendar: WorkCalendar) {
  const spanSum = (ranges: { start: number; end: number }[]) => ranges.reduce((sum, range) => sum + (range.end - range.start + 1), 0);
  const yearly = mergedRanges(calendar.yearlyRanges.map((range) => {
    const endYear = range.startMonthDay <= range.endMonthDay ? 2024 : 2025;
    return { start: yearlyDayIndex(2024, range.startMonthDay), end: yearlyDayIndex(endYear, range.endMonthDay) };
  }));
  return spanSum(calendar.holidayRanges) + 2 * spanSum(yearly);
}

export function cycleDueDayIndex(cycleEnd: number, timeZone?: string | null) {
  return localDayIndexAt(cycleEnd - 1, timeZone);
}

export function occurrenceDeadline(calendar: WorkCalendar, recurrence: JdRecurrence, cycleEnd: number, timeZone?: string | null): number | null {
  const zone = timeZoneOrDefault(timeZone);
  const dueIndex = cycleDueDayIndex(cycleEnd, zone);
  if (isWorkingDayIndex(calendar, dueIndex)) return cycleEnd;
  if (recurrence === "daily" || recurrence === "every_other_day") return null;
  return localDayBoundaryUtc(nextWorkingDayIndex(calendar, dueIndex) + 1, zone);
}

export function effectiveCurrentJdCycle(calendar: WorkCalendar, recurrence: JdRecurrence, now = Date.now(), timeZone?: string | null) {
  const cycle = currentJdCycle(recurrence, now, timeZone);
  let start = cycle.start;
  for (let i = 0; i < WORKING_DAY_SCAN_LIMIT; i++) {
    const prevDeadline = occurrenceDeadline(calendar, recurrence, start, timeZone);
    if (prevDeadline === null || prevDeadline <= now) break;
    start = previousJdCycleStart(start, recurrence, timeZone);
  }
  if (start !== cycle.start) return { start, end: nextJdCycleStart(start, recurrence, timeZone) };
  if (occurrenceDeadline(calendar, recurrence, cycle.end, timeZone) !== null) return cycle;
  for (let i = 0; i < WORKING_DAY_SCAN_LIMIT; i++) {
    start = nextJdCycleStart(start, recurrence, timeZone);
    const end = nextJdCycleStart(start, recurrence, timeZone);
    if (occurrenceDeadline(calendar, recurrence, end, timeZone) !== null) return { start, end };
  }
  return cycle;
}

export type JdOccurrence = { start: number; end: number; deadline: number };

export function elapsedJdOccurrences(calendar: WorkCalendar, recurrence: JdRecurrence, activeAt: number, now = Date.now(), maxCycles = 200, timeZone?: string | null, throughStart?: number): { occurrences: JdOccurrence[]; nextActiveAt: number } {
  const currentStart = throughStart ?? currentJdCycle(recurrence, now, timeZone).start;
  let start = currentJdCycle(recurrence, activeAt, timeZone).start;
  const occurrences: JdOccurrence[] = [];
  while (start < currentStart && occurrences.length < maxCycles) {
    const end = nextJdCycleStart(start, recurrence, timeZone);
    if (end <= now) {
      const deadline = occurrenceDeadline(calendar, recurrence, end, timeZone);
      if (deadline !== null && deadline <= now) occurrences.push({ start, end, deadline });
      else if (deadline !== null) return { occurrences, nextActiveAt: start };
    }
    start = end;
  }
  return { occurrences, nextActiveAt: start };
}

export function jdOccurrencesDueBetween(calendar: WorkCalendar, recurrence: JdRecurrence, activeAt: number, now: number, rangeStart: number, rangeEnd: number, maxCycles = 200, timeZone?: string | null): { occurrences: JdOccurrence[]; truncated: boolean } {
  const current = currentJdCycle(recurrence, now, timeZone);
  const floor = currentJdCycle(recurrence, activeAt, timeZone).start;
  const occurrences: JdOccurrence[] = [];
  let truncated = false;
  let end = current.start;
  while (end > floor) {
    const start = previousJdCycleStart(end, recurrence, timeZone);
    if (start < floor) break;
    const deadline = occurrenceDeadline(calendar, recurrence, end, timeZone);
    if ((deadline ?? end) - 1 < rangeStart) break;
    if (deadline !== null && deadline - 1 <= rangeEnd) {
      if (occurrences.length >= maxCycles) {
        truncated = true;
        break;
      }
      occurrences.push({ start, end, deadline });
    }
    end = start;
  }
  return { occurrences, truncated };
}

async function loadCalendarRows(ctx: QueryCtx | MutationCtx, companyId: Id<"companies">) {
  const [doc, holidays] = await Promise.all([
    ctx.db.query("companyCalendars").withIndex("by_company", (q) => q.eq("companyId", companyId)).unique(),
    ctx.db.query("companyHolidays").withIndex("by_company", (q) => q.eq("companyId", companyId)).take(MAX_HOLIDAYS + 1),
  ]);
  return { doc, holidays };
}

export async function loadWorkCalendar(ctx: QueryCtx | MutationCtx, companyId: Id<"companies">): Promise<WorkCalendar> {
  const { doc, holidays } = await loadCalendarRows(ctx, companyId);
  return buildWorkCalendar(doc?.workingDays, holidays);
}

export const get = query({
  args: { companyId: v.id("companies") },
  handler: async (ctx, args) => {
    const { capabilities } = await requireCompanyAccess(ctx, args.companyId);
    if (!companyManagementCapabilities.some((capability) => capabilities.has(capability as Capability))) {
      throw new ConvexError("You do not have access to do that.");
    }
    const { doc, holidays } = await loadCalendarRows(ctx, args.companyId);
    return {
      workingDays: doc?.workingDays ?? [...DEFAULT_WORKING_DAYS],
      holidays: holidays.map(({ _id, name, startDate, endDate, recursYearly }) => ({ _id, name, startDate, endDate, recursYearly: recursYearly === true })),
    };
  },
});

export const setWorkingDays = mutation({
  args: { companyId: v.id("companies"), workingDays: v.array(v.number()) },
  handler: async (ctx, args) => {
    const { membership, user } = await requireCapability(ctx, args.companyId, "company:manage_calendar");
    const unique = Array.from(new Set(args.workingDays)).sort((a, b) => a - b);
    if (unique.length === 0 || unique.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) {
      throw new ConvexError("Choose at least one working day.");
    }
    const now = Date.now();
    const existing = await ctx.db.query("companyCalendars").withIndex("by_company", (q) => q.eq("companyId", args.companyId)).unique();
    if (existing) await ctx.db.patch(existing._id, { workingDays: unique, updatedAt: now, updatedByMembershipId: membership._id });
    else await ctx.db.insert("companyCalendars", { companyId: args.companyId, workingDays: unique, updatedAt: now, updatedByMembershipId: membership._id });
    await ctx.db.insert("auditEvents", { companyId: args.companyId, actorUserId: user._id, action: "work_calendar.update_working_days", targetType: "companyCalendar", metadata: { workingDays: unique }, createdAt: now });
    return null;
  },
});

export const addHoliday = mutation({
  args: { companyId: v.id("companies"), name: v.string(), startDate: v.string(), endDate: v.string(), recursYearly: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const { membership, user } = await requireCapability(ctx, args.companyId, "company:manage_calendar");
    const name = nonEmpty(args.name, "Holiday name");
    const start = parseCalendarDate(args.startDate);
    const end = parseCalendarDate(args.endDate);
    if (start === null || end === null) throw new ConvexError("Holiday dates must be real calendar dates.");
    const recursYearly = args.recursYearly === true;
    const first = recursYearly ? start : Math.min(start, end);
    const last = recursYearly ? end : Math.max(start, end);
    if (!recursYearly && last - first > MAX_HOLIDAY_SPAN_DAYS) throw new ConvexError("A holiday range can span at most one year.");
    const existing = await ctx.db.query("companyHolidays").withIndex("by_company", (q) => q.eq("companyId", args.companyId)).take(MAX_HOLIDAYS + 1);
    if (existing.length >= MAX_HOLIDAYS) throw new ConvexError("Holiday limit reached.");
    const now = Date.now();
    const startDate = calendarDateString(first);
    const endDate = calendarDateString(last);
    const id = await ctx.db.insert("companyHolidays", { companyId: args.companyId, name, startDate, endDate, recursYearly, createdByMembershipId: membership._id, createdAt: now });
    await ctx.db.insert("auditEvents", { companyId: args.companyId, actorUserId: user._id, action: "work_calendar.add_holiday", targetType: "companyHoliday", targetId: id, metadata: { name, startDate, endDate, recursYearly }, createdAt: now });
    return id;
  },
});

export const updateHoliday = mutation({
  args: { companyId: v.id("companies"), holidayId: v.id("companyHolidays"), name: v.string(), startDate: v.string(), endDate: v.string(), recursYearly: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const { user } = await requireCapability(ctx, args.companyId, "company:manage_calendar");
    const holiday = await ctx.db.get(args.holidayId);
    if (!holiday || holiday.companyId !== args.companyId) throw new ConvexError("Holiday not found.");
    const name = nonEmpty(args.name, "Holiday name");
    const start = parseCalendarDate(args.startDate);
    const end = parseCalendarDate(args.endDate);
    if (start === null || end === null) throw new ConvexError("Holiday dates must be real calendar dates.");
    const recursYearly = args.recursYearly === true;
    const first = recursYearly ? start : Math.min(start, end);
    const last = recursYearly ? end : Math.max(start, end);
    if (!recursYearly && last - first > MAX_HOLIDAY_SPAN_DAYS) throw new ConvexError("A holiday range can span at most one year.");
    const startDate = calendarDateString(first);
    const endDate = calendarDateString(last);
    await ctx.db.patch(args.holidayId, { name, startDate, endDate, recursYearly });
    await ctx.db.insert("auditEvents", { companyId: args.companyId, actorUserId: user._id, action: "work_calendar.update_holiday", targetType: "companyHoliday", targetId: args.holidayId, metadata: { name, startDate, endDate, recursYearly }, createdAt: Date.now() });
    return null;
  },
});

export const removeHoliday = mutation({
  args: { companyId: v.id("companies"), holidayId: v.id("companyHolidays") },
  handler: async (ctx, args) => {
    const { user } = await requireCapability(ctx, args.companyId, "company:manage_calendar");
    const holiday = await ctx.db.get(args.holidayId);
    if (!holiday || holiday.companyId !== args.companyId) throw new ConvexError("Holiday not found.");
    await ctx.db.delete(args.holidayId);
    await ctx.db.insert("auditEvents", { companyId: args.companyId, actorUserId: user._id, action: "work_calendar.remove_holiday", targetType: "companyHoliday", targetId: args.holidayId, metadata: { name: holiday.name, startDate: holiday.startDate, endDate: holiday.endDate }, createdAt: Date.now() });
    return null;
  },
});

export const backfillManageCalendarCapability = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => {
    const page = await ctx.db.query("roles").paginate({ numItems: 100, cursor: args.cursor ?? null });
    let granted = 0;
    for (const role of page.page) {
      if (role.capabilities.includes("company:manage_calendar")) continue;
      const isFullAdmin = companyManagementCapabilities.every((capability) => capability === "company:manage_calendar" || role.capabilities.includes(capability));
      if (isFullAdmin) {
        await ctx.db.patch(role._id, { capabilities: [...role.capabilities, "company:manage_calendar"], updatedAt: Date.now() });
        granted += 1;
      }
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.workCalendar.backfillManageCalendarCapability, { cursor: page.continueCursor });
    return { scanned: page.page.length, granted, isDone: page.isDone };
  },
});
