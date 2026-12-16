import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { internalMutation } from "./functions";
import { currentJdCycle, nextJdCycleStart, matchesJdSchedule } from "./taskCycles";

export type JdLedgerRows = {
  completions: Doc<"jdTaskCompletions">[];
  missed: Doc<"jdTaskCycleRecords">[];
  pending: Doc<"taskConfirmationRequests">[];
};
export type JdOutcome = { start: number; dueAt: number; retired: boolean; status: "done" | "missed" | "waiting" };
type JdReportCount = Doc<"jdReportTotals">["counts"][number];
type JdReportMonthCount = Doc<"jdReportTaskMonths">["counts"][number];

const ledgerMonthLimit = 2_000;
const rebuildPageSize = 4;
const rebuildMonthsPerPage = 6;

export function jdLedgerOutcomes(
  task: Pick<Doc<"jdTasks">, "recurrence" | "cycleEndMonthDay" | "scheduleVersion">,
  timeZone: string | null,
  rows: JdLedgerRows,
): JdOutcome[] {
  const cycles = new Map<string, { start: number; retired: boolean; dueAt: number; completed: boolean }>();
  const put = (start: number, dueAt: number, completed: boolean, retiredAt?: number) => {
    const key = `${start}:${retiredAt ?? "current"}`;
    const existing = cycles.get(key);
    cycles.set(key, {
      start,
      retired: retiredAt !== undefined,
      dueAt: existing?.completed && !completed ? existing.dueAt : dueAt,
      completed: (existing?.completed ?? false) || completed,
    });
  };

  const cycleEndAt = (storedEnd: number | undefined, start: number, fallbackAt: number) =>
    storedEnd ?? (
      currentJdCycle(task, start, timeZone).start === start
        ? nextJdCycleStart(start, task, timeZone)
        : fallbackAt + 1
    );

  const pendingStarts = new Set<number>();
  for (const request of rows.pending) {
    if (request.cycleStart === undefined || !matchesJdSchedule(request, task)) continue;
    pendingStarts.add(request.cycleStart);
    put(request.cycleStart, cycleEndAt(request.cycleEnd, request.cycleStart, request.submittedAt) - 1, false);
  }
  for (const completion of rows.completions) {
    put(completion.cycleStart, cycleEndAt(completion.cycleEnd, completion.cycleStart, completion.completedAt) - 1, true, completion.retiredAt);
  }
  for (const record of rows.missed) put(record.cycleStart, record.cycleEnd - 1, false, record.retiredAt);

  return [...cycles.values()].map((cycle) => ({
    start: cycle.start,
    dueAt: cycle.dueAt,
    retired: cycle.retired,
    status: cycle.completed ? "done" : !cycle.retired && pendingStarts.has(cycle.start) ? "waiting" : "missed",
  }));
}

export function jdOutcomeCountableAt(outcome: Pick<JdOutcome, "start" | "dueAt" | "status">) {
  return outcome.status === "missed" ? Math.max(outcome.start, outcome.dueAt + 1) : outcome.start;
}

function jdReportSegment(at: number, timeZone: string | null) {
  const monthStart = currentJdCycle("monthly", at, timeZone).start;
  return { monthStart, segmentStart: Math.max(monthStart, currentJdCycle("weekly", at, timeZone).start) };
}

async function companyTimeZone(ctx: MutationCtx, companyId: Id<"companies">) {
  return (await ctx.db.get(companyId))?.timeZone ?? null;
}

async function ledgerRowsStartingBetween(ctx: MutationCtx, jdTaskId: Id<"jdTasks">, from: number, to: number): Promise<JdLedgerRows> {
  const bounded = async <T>(rows: Promise<T[]>) => {
    const loaded = await rows;
    if (loaded.length > ledgerMonthLimit) throw new Error(`JD task ${jdTaskId} has more than ${ledgerMonthLimit} ledger rows in one month.`);
    return loaded;
  };
  const [completions, missed, pending] = await Promise.all([
    bounded(ctx.db.query("jdTaskCompletions").withIndex("by_task_and_cycleStart", (q) => q.eq("jdTaskId", jdTaskId).gte("cycleStart", from).lte("cycleStart", to)).take(ledgerMonthLimit + 1)),
    bounded(ctx.db.query("jdTaskCycleRecords").withIndex("by_task_and_cycleStart", (q) => q.eq("jdTaskId", jdTaskId).gte("cycleStart", from).lte("cycleStart", to)).take(ledgerMonthLimit + 1)),
    bounded(ctx.db.query("taskConfirmationRequests").withIndex("by_taskType_and_taskId_and_cycleStart", (q) => q.eq("taskType", "jd").eq("taskId", jdTaskId).gte("cycleStart", from).lte("cycleStart", to)).take(ledgerMonthLimit + 1)),
  ]);
  return { completions, missed, pending };
}

async function taskMonthCounts(ctx: MutationCtx, task: Doc<"jdTasks">, timeZone: string | null, monthStart: number, now: number) {
  const monthEnd = nextJdCycleStart(monthStart, "monthly", timeZone) - 1;
  const outcomes = jdLedgerOutcomes(task, timeZone, await ledgerRowsStartingBetween(ctx, task._id, monthStart, monthEnd));

  const bySegment = new Map<number, JdReportMonthCount>();
  let nextCountableAt: number | null = null;
  for (const outcome of outcomes) {
    const countableAt = jdOutcomeCountableAt(outcome);
    if (countableAt > now) {
      nextCountableAt = Math.min(nextCountableAt ?? countableAt, countableAt);
      continue;
    }
    const segment = jdReportSegment(outcome.dueAt, timeZone);
    let entry = bySegment.get(segment.segmentStart);
    if (!entry) {
      entry = { monthStart: segment.monthStart, count: { segmentStart: segment.segmentStart, recurrence: task.recurrence, done: 0, missed: 0, waiting: 0 } };
      bySegment.set(segment.segmentStart, entry);
    }
    entry.count[outcome.status] += 1;
  }
  return { counts: [...bySegment.values()].sort((a, b) => a.count.segmentStart - b.count.segmentStart), nextCountableAt };
}

async function addToTotals(ctx: MutationCtx, companyId: Id<"companies">, assigneeIds: readonly Id<"companyMemberships">[], counts: readonly JdReportMonthCount[], sign: 1 | -1) {
  if (assigneeIds.length === 0 || counts.length === 0) return;
  const assigneeMembershipIds = [...new Set(assigneeIds)].sort();
  const assigneeKey = assigneeMembershipIds.join(",");
  const byMonth = new Map<number, JdReportCount[]>();
  for (const { monthStart, count } of counts) byMonth.set(monthStart, [...(byMonth.get(monthStart) ?? []), count]);
  for (const [monthStart, monthCounts] of byMonth) {
    const row = await ctx.db.query("jdReportTotals").withIndex("by_companyId_and_monthStart_and_assigneeKey", (q) => q.eq("companyId", companyId).eq("monthStart", monthStart).eq("assigneeKey", assigneeKey)).unique();
    const merged = new Map((row?.counts ?? []).map((count) => [`${count.segmentStart}:${count.recurrence}`, { ...count }]));
    for (const count of monthCounts) {
      const key = `${count.segmentStart}:${count.recurrence}`;
      const total = merged.get(key) ?? { segmentStart: count.segmentStart, recurrence: count.recurrence, done: 0, missed: 0, waiting: 0 };
      total.done += sign * count.done;
      total.missed += sign * count.missed;
      total.waiting += sign * count.waiting;
      merged.set(key, total);
    }
    const next = [...merged.values()].filter((count) => count.done || count.missed || count.waiting);
    if (row && next.length) await ctx.db.patch(row._id, { counts: next });
    else if (row) await ctx.db.delete(row._id);
    else if (next.length) await ctx.db.insert("jdReportTotals", { companyId, monthStart, assigneeKey, assigneeMembershipIds, counts: next });
  }
}

async function refreshTaskMonth(ctx: MutationCtx, jdTaskId: Id<"jdTasks">, monthStart: number) {
  const now = Date.now();
  const [task, previous] = await Promise.all([
    ctx.db.get(jdTaskId),
    ctx.db.query("jdReportTaskMonths").withIndex("by_jdTaskId_and_monthStart", (q) => q.eq("jdTaskId", jdTaskId).eq("monthStart", monthStart)).unique(),
  ]);
  const timeZone = task ? await companyTimeZone(ctx, task.companyId) : null;
  if (task && currentJdCycle("monthly", monthStart, timeZone).start !== monthStart) return;
  const next = task && task.pausedAt === undefined
    ? await taskMonthCounts(ctx, task, timeZone, monthStart, now)
    : { counts: [], nextCountableAt: null };
  if (next.nextCountableAt !== null) {
    await ctx.scheduler.runAfter(next.nextCountableAt - now, internal.jdReport.refreshMonthsLater, { months: [{ jdTaskId, monthStart }] });
  }
  const assigneeMembershipIds = task?.assigneeMembershipIds ?? [];
  if (previous && JSON.stringify([previous.assigneeMembershipIds, previous.counts]) === JSON.stringify([assigneeMembershipIds, next.counts])) return;
  if (previous) await addToTotals(ctx, previous.companyId, previous.assigneeMembershipIds, previous.counts, -1);
  if (task) await addToTotals(ctx, task.companyId, assigneeMembershipIds, next.counts, 1);
  if (task && next.counts.length) {
    const doc = { companyId: task.companyId, jdTaskId, monthStart, assigneeMembershipIds, counts: next.counts };
    if (previous) await ctx.db.replace(previous._id, doc);
    else await ctx.db.insert("jdReportTaskMonths", doc);
  } else if (previous) {
    await ctx.db.delete(previous._id);
  }
}

async function removeTaskContributions(ctx: MutationCtx, jdTaskId: Id<"jdTasks">) {
  const previous = await ctx.db.query("jdReportTaskMonths").withIndex("by_jdTaskId_and_monthStart", (q) => q.eq("jdTaskId", jdTaskId)).take(ledgerMonthLimit);
  for (const contribution of previous) {
    await addToTotals(ctx, contribution.companyId, contribution.assigneeMembershipIds, contribution.counts, -1);
    await ctx.db.delete(contribution._id);
  }
}

export async function rebuildJdTaskReportPage(ctx: MutationCtx, jdTaskId: Id<"jdTasks">, cursor?: number): Promise<number | null> {
  if (cursor === undefined) await removeTaskContributions(ctx, jdTaskId);
  const task = await ctx.db.get(jdTaskId);
  if (!task || task.pausedAt !== undefined) return null;
  const timeZone = await companyTimeZone(ctx, task.companyId);
  const ends = await Promise.all((["asc", "desc"] as const).flatMap((order) => [
    ctx.db.query("jdTaskCompletions").withIndex("by_task_and_cycleStart", (q) => q.eq("jdTaskId", jdTaskId)).order(order).first(),
    ctx.db.query("jdTaskCycleRecords").withIndex("by_task_and_cycleStart", (q) => q.eq("jdTaskId", jdTaskId)).order(order).first(),
    ctx.db.query("taskConfirmationRequests").withIndex("by_taskType_and_taskId_and_cycleStart", (q) => q.eq("taskType", "jd").eq("taskId", jdTaskId).gte("cycleStart", 0)).order(order).first(),
  ]));
  const starts = ends.flatMap((row) => (row?.cycleStart === undefined ? [] : [row.cycleStart]));
  if (starts.length === 0) return null;
  const last = Math.max(...starts);
  let monthStart = cursor ?? currentJdCycle("monthly", Math.min(...starts), timeZone).start;
  for (let refreshed = 0; refreshed < rebuildMonthsPerPage && monthStart <= last; refreshed++) {
    await refreshTaskMonth(ctx, jdTaskId, monthStart);
    monthStart = nextJdCycleStart(monthStart, "monthly", timeZone);
  }
  return monthStart <= last ? monthStart : null;
}

const inlineMonthRefreshes = 25;
const inlineTaskRebuilds = 4;
const monthsValidator = v.array(v.object({ jdTaskId: v.id("jdTasks"), monthStart: v.number() }));

async function refreshMonths(ctx: MutationCtx, months: { jdTaskId: Id<"jdTasks">; monthStart: number }[]) {
  for (const { jdTaskId, monthStart } of months.slice(0, inlineMonthRefreshes)) await refreshTaskMonth(ctx, jdTaskId, monthStart);
  if (months.length > inlineMonthRefreshes) await ctx.scheduler.runAfter(0, internal.jdReport.refreshMonthsLater, { months: months.slice(inlineMonthRefreshes) });
}

async function rebuildTaskQueue(ctx: MutationCtx, jdTaskIds: Id<"jdTasks">[], cursor?: number): Promise<{ remaining: Id<"jdTasks">[]; monthStart?: number }> {
  let remaining = jdTaskIds;
  let next = cursor;
  for (let rebuilt = 0; rebuilt < inlineTaskRebuilds && remaining.length > 0; rebuilt++) {
    const monthStart = await rebuildJdTaskReportPage(ctx, remaining[0], next);
    if (monthStart !== null) return { remaining, monthStart };
    remaining = remaining.slice(1);
    next = undefined;
  }
  return { remaining };
}

async function rebuildTasks(ctx: MutationCtx, jdTaskIds: Id<"jdTasks">[], cursor?: number) {
  const { remaining, monthStart } = await rebuildTaskQueue(ctx, jdTaskIds, cursor);
  if (remaining.length === 0) return;
  await ctx.scheduler.runAfter(0, internal.jdReport.rebuildTasksLater, { jdTaskIds: remaining, ...(monthStart === undefined ? {} : { monthStart }) });
}

export const applyLedgerWrites = internalMutation({
  args: { months: monthsValidator, tasks: v.array(v.id("jdTasks")), companies: v.array(v.id("companies")) },
  handler: async (ctx, args) => {
    const rebuilt = new Set(args.tasks);
    await refreshMonths(ctx, args.months.filter((month) => !rebuilt.has(month.jdTaskId)));
    await rebuildTasks(ctx, args.tasks);
    for (const companyId of args.companies) await ctx.scheduler.runAfter(0, internal.jdReport.rebuildCompany, { companyId });
    return null;
  },
});

export const refreshMonthsLater = internalMutation({
  args: { months: monthsValidator },
  handler: async (ctx, args) => {
    await refreshMonths(ctx, args.months);
    return null;
  },
});

export const rebuildTasksLater = internalMutation({
  args: { jdTaskIds: v.array(v.id("jdTasks")), monthStart: v.optional(v.number()) },
  handler: async (ctx, args) => {
    await rebuildTasks(ctx, args.jdTaskIds, args.monthStart);
    return null;
  },
});

export const rebuildCompany = internalMutation({
  args: { companyId: v.id("companies"), cursor: v.optional(v.union(v.string(), v.null())), jdTaskIds: v.optional(v.array(v.id("jdTasks"))), monthStart: v.optional(v.number()) },
  handler: async (ctx, args) => {
    if (args.jdTaskIds?.length) {
      const { remaining, monthStart } = await rebuildTaskQueue(ctx, args.jdTaskIds, args.monthStart);
      if (remaining.length > 0) {
        await ctx.scheduler.runAfter(0, internal.jdReport.rebuildCompany, { companyId: args.companyId, cursor: args.cursor ?? null, jdTaskIds: remaining, ...(monthStart === undefined ? {} : { monthStart }) });
      } else {
        await ctx.scheduler.runAfter(0, internal.jdReport.rebuildCompany, { companyId: args.companyId, cursor: args.cursor ?? null });
      }
      return null;
    }
    const page = await ctx.db.query("jdTasks").withIndex("by_company", (q) => q.eq("companyId", args.companyId)).paginate({ numItems: rebuildPageSize, cursor: args.cursor ?? null });
    const { remaining, monthStart } = await rebuildTaskQueue(ctx, page.page.map((task) => task._id));
    if (remaining.length > 0) {
      await ctx.scheduler.runAfter(0, internal.jdReport.rebuildCompany, { companyId: args.companyId, cursor: page.continueCursor, jdTaskIds: remaining, ...(monthStart === undefined ? {} : { monthStart }) });
    } else if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.jdReport.rebuildCompany, { companyId: args.companyId, cursor: page.continueCursor });
    }
    return null;
  },
});

export const rebuildAll = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => {
    const page = await ctx.db.query("companies").paginate({ numItems: 50, cursor: args.cursor ?? null });
    for (const company of page.page) await ctx.scheduler.runAfter(0, internal.jdReport.rebuildCompany, { companyId: company._id });
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.jdReport.rebuildAll, { cursor: page.continueCursor });
    return null;
  },
});
