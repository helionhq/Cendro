import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, type ActionCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { EMPTY_TRACKER_RESPONSE_MESSAGE, fetchTrackerVehicles, trackerSafeMessage } from "./fleetTracker";

export type CompanySyncResult = {
  connected: boolean;
  ok: boolean;
  stale: boolean;
  lastSyncAt: number | null;
  error: string | null;
  vehicleCount: number;
  counts: {
    inserted: number;
    updated: number;
    unchanged: number;
    missing: number;
    present: number;
  } | null;
};

export async function fetchAndApplyCompanyVehicles(
  ctx: ActionCtx,
  companyId: Id<"companies">,
): Promise<CompanySyncResult> {
  const source = await ctx.runQuery(internal.fleetInternal.getSyncSource, { companyId });
  if (!source.connection) {
    return {
      connected: false,
      ok: false,
      stale: false,
      lastSyncAt: null,
      error: "Connect the tracker first.",
      vehicleCount: 0,
      counts: null,
    };
  }

  let parsed: Awaited<ReturnType<typeof fetchTrackerVehicles>>;
  try {
    parsed = await fetchTrackerVehicles(source.connection.secretKey);
  } catch (error) {
    const message = trackerSafeMessage(error);
    await ctx.runMutation(internal.fleetInternal.recordSyncFailure, {
      companyId,
      connectionId: source.connection.id,
      connectionGeneration: source.connection.generation,
      message,
      now: Date.now(),
    });
    return {
      connected: true,
      ok: false,
      stale: false,
      lastSyncAt: source.connection.lastSyncAt,
      error: message,
      vehicleCount: 0,
      counts: null,
    };
  }

  const now = Date.now();
  const applied: {
    inserted: number;
    updated: number;
    unchanged: number;
    missing: number;
    present: number;
    emptyResponse: boolean;
    stale: boolean;
  } = await ctx.runMutation(internal.fleetInternal.applyTrackerSync, {
    companyId,
    connectionId: source.connection.id,
    connectionGeneration: source.connection.generation,
    now,
    vehicles: parsed.vehicles,
  });
  if (applied.stale) {
    return {
      connected: true,
      ok: false,
      stale: true,
      lastSyncAt: source.connection.lastSyncAt,
      error: null,
      vehicleCount: 0,
      counts: null,
    };
  }
  if (applied.emptyResponse) {
    await ctx.runMutation(internal.fleetInternal.recordSyncFailure, {
      companyId,
      connectionId: source.connection.id,
      connectionGeneration: source.connection.generation,
      message: EMPTY_TRACKER_RESPONSE_MESSAGE,
      now,
    });
    return {
      connected: true,
      ok: false,
      stale: false,
      lastSyncAt: source.connection.lastSyncAt,
      error: EMPTY_TRACKER_RESPONSE_MESSAGE,
      vehicleCount: 0,
      counts: null,
    };
  }
  try {
    await ctx.runMutation(internal.fleetMonitoring.reconcileLivePositions, {
      companyId,
      now,
    });
  } catch (error) {
    console.error("Fleet live reconcile failed", error);
  }

  return {
    connected: true,
    ok: true,
    stale: false,
    lastSyncAt: now,
    error: null,
    vehicleCount: parsed.vehicles.length,
    counts: applied,
  };
}

export const syncAllTrackers = internalAction({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (
    ctx,
    args,
  ): Promise<{ processed: number; succeeded: number; failed: number; stale: number }> => {
    const page: {
      connections: { companyId: Id<"companies"> }[];
      isDone: boolean;
      continueCursor: string;
    } = await ctx.runQuery(internal.fleetInternal.listConnectionsPage, {
      cursor: args.cursor ?? null,
    });

    let succeeded = 0;
    let failed = 0;
    let stale = 0;
    for (const connection of page.connections) {
      try {
        const result = await fetchAndApplyCompanyVehicles(ctx, connection.companyId);
        if (result.stale) stale += 1;
        else if (result.ok) succeeded += 1;
        else failed += 1;
      } catch {
        failed += 1;
      }
    }

    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.fleetSync.syncAllTrackers, {
        cursor: page.continueCursor,
      });
    }
    return { processed: page.connections.length, succeeded, failed, stale };
  },
});
