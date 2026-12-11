import type { Triggers } from "convex-helpers/server/triggers";
import type { DataModel, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { currentJdCycle } from "./taskCycles";

export type JdReportWork = {
  months: { jdTaskId: Id<"jdTasks">; monthStart: number }[];
  tasks: Id<"jdTasks">[];
  companies: Id<"companies">[];
};

type PendingWork = {
  months: Map<string, { jdTaskId: Id<"jdTasks">; monthStart: number }>;
  tasks: Set<Id<"jdTasks">>;
  companies: Set<Id<"companies">>;
  timeZones: Map<Id<"companies">, string | null>;
};

const pendingByMutation = new WeakMap<object, PendingWork>();

function pending(ctx: MutationCtx) {
  let work = pendingByMutation.get(ctx.scheduler);
  if (!work) {
    work = { months: new Map(), tasks: new Set(), companies: new Set(), timeZones: new Map() };
    pendingByMutation.set(ctx.scheduler, work);
  }
  return work;
}

export function takeJdReportWork(ctx: MutationCtx): JdReportWork | null {
  const work = pendingByMutation.get(ctx.scheduler);
  pendingByMutation.delete(ctx.scheduler);
  if (!work || (work.months.size === 0 && work.tasks.size === 0 && work.companies.size === 0)) return null;
  return { months: [...work.months.values()], tasks: [...work.tasks], companies: [...work.companies] };
}

async function noteCycle(ctx: MutationCtx, companyId: Id<"companies">, jdTaskId: Id<"jdTasks">, cycleStart: number) {
  const work = pending(ctx);
  if (!work.timeZones.has(companyId)) work.timeZones.set(companyId, (await ctx.db.get(companyId))?.timeZone ?? null);
  const monthStart = currentJdCycle("monthly", cycleStart, work.timeZones.get(companyId)).start;
  work.months.set(`${jdTaskId}:${monthStart}`, { jdTaskId, monthStart });
}

export function registerJdReportTriggers(triggers: Triggers<DataModel>) {
  triggers.register("jdTaskCompletions", async (ctx, change) => {
    for (const row of [change.oldDoc, change.newDoc]) if (row) await noteCycle(ctx, row.companyId, row.jdTaskId, row.cycleStart);
  });
  triggers.register("jdTaskCycleRecords", async (ctx, change) => {
    for (const row of [change.oldDoc, change.newDoc]) if (row) await noteCycle(ctx, row.companyId, row.jdTaskId, row.cycleStart);
  });
  triggers.register("taskConfirmationRequests", async (ctx, change) => {
    for (const row of [change.oldDoc, change.newDoc]) {
      const jdTaskId = row?.taskType === "jd" ? ctx.db.normalizeId("jdTasks", row.taskId) : null;
      if (row && jdTaskId && row.cycleStart !== undefined) await noteCycle(ctx, row.companyId, jdTaskId, row.cycleStart);
    }
  });
  triggers.register("jdTasks", async (ctx, change) => {
    const { oldDoc, newDoc } = change;
    if (!oldDoc) return;
    if (!newDoc || oldDoc.pausedAt !== newDoc.pausedAt || oldDoc.recurrence !== newDoc.recurrence || oldDoc.assigneeMembershipIds.join() !== newDoc.assigneeMembershipIds.join()) {
      pending(ctx).tasks.add(change.id);
    }
  });
  triggers.register("companies", async (ctx, change) => {
    if (change.oldDoc && change.newDoc && change.oldDoc.timeZone !== change.newDoc.timeZone) pending(ctx).companies.add(change.id);
  });
}
