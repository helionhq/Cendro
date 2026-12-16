import { ConvexError } from "convex/values";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";

export type ReferenceKind = "jd" | "one_time" | "sop";

const prefixes: Record<ReferenceKind, string> = {
  jd: "JD",
  one_time: "TSK",
  sop: "SOP",
};

const padLengths: Record<ReferenceKind, number> = {
  jd: 3,
  one_time: 3,
  sop: 3,
};

export const MAX_REFERENCE_NUMBER = 999_999_999_999_999;

export async function nextReference(ctx: MutationCtx, companyId: Id<"companies">, kind: ReferenceKind) {
  const counter = await ctx.db
    .query("referenceCounters")
    .withIndex("by_companyId_and_kind", (q) => q.eq("companyId", companyId).eq("kind", kind))
    .unique();
  const current = Math.max(0, counter?.lastNumber ?? 0);
  if (current >= MAX_REFERENCE_NUMBER) {
    throw new ConvexError(`Reference limit reached for ${kind}.`);
  }
  const number = current + 1;

  if (counter) await ctx.db.patch(counter._id, { lastNumber: number });
  else await ctx.db.insert("referenceCounters", { companyId, kind, lastNumber: number });

  return `${prefixes[kind]}-${String(number).padStart(padLengths[kind], "0")}`;
}

export async function syncReferenceCounter(
  ctx: MutationCtx,
  companyId: Id<"companies">,
  kind: ReferenceKind,
  reference: string
) {
  const match = /-0*(\d+)$/.exec(reference);
  if (!match) return;
  const num = parseInt(match[1], 10);
  if (!Number.isSafeInteger(num) || num <= 0 || num > MAX_REFERENCE_NUMBER) return;

  const counter = await ctx.db
    .query("referenceCounters")
    .withIndex("by_companyId_and_kind", (q) => q.eq("companyId", companyId).eq("kind", kind))
    .unique();

  if (counter) {
    if (num > counter.lastNumber) {
      await ctx.db.patch(counter._id, { lastNumber: num });
    }
  } else {
    await ctx.db.insert("referenceCounters", { companyId, kind, lastNumber: num });
  }
}

