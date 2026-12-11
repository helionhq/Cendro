import type { UserIdentity } from "convex/server";
import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { query, type MutationCtx } from "./_generated/server";
import { mutation } from "./functions";
import { currentUser } from "./permissions";
import { normalizeEmail } from "./validation";

function trimmed(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function nameFields(firstName: string, secondName: string) {
  const second = secondName.trim();
  return second ? { firstName, secondName: second } : { firstName };
}

// Stored names win over the identity's, because people rename themselves in Cendro.
function syncedNames(existing: Doc<"appUsers"> | null, identity: UserIdentity, email: string) {
  return nameFields(
    trimmed(existing?.firstName) || (existing ? email : trimmed(identity.givenName) || trimmed(identity.name) || email),
    existing?.secondName !== undefined ? trimmed(existing.secondName) : trimmed(identity.familyName),
  );
}

export async function upsertCurrentUser(ctx: MutationCtx, identity: UserIdentity) {
  if (!identity.email) throw new ConvexError("Authenticated email is required.");
  const email = normalizeEmail(identity.email);
  const imageUrl = identity.pictureUrl;
  const existing = await ctx.db.query("appUsers").withIndex("by_subject", (q) => q.eq("clerkSubject", identity.tokenIdentifier)).unique();
  const names = syncedNames(existing, identity, email);
  const now = Date.now();
  if (!existing) {
    const id = await ctx.db.insert("appUsers", { clerkSubject: identity.tokenIdentifier, email, ...names, imageUrl, createdAt: now, updatedAt: now });
    return (await ctx.db.get(id))!;
  }
  const unchanged = existing.email === email && existing.firstName === names.firstName
    && existing.secondName === names.secondName && existing.imageUrl === imageUrl;
  if (unchanged) return existing;
  await ctx.db.replace(existing._id, { clerkSubject: existing.clerkSubject, email, ...names, imageUrl, createdAt: existing.createdAt, updatedAt: now });
  return (await ctx.db.get(existing._id))!;
}

export const syncCurrentUser = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    return (await upsertCurrentUser(ctx, identity))._id;
  },
});

export const updateCurrentName = mutation({
  args: { firstName: v.string(), secondName: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { user } = await currentUser(ctx);
    const firstName = args.firstName.trim();
    if (!firstName) throw new ConvexError("First name is required.");
    await ctx.db.replace(user._id, { clerkSubject: user.clerkSubject, email: user.email, ...nameFields(firstName, args.secondName ?? ""), imageUrl: user.imageUrl, createdAt: user.createdAt, updatedAt: Date.now() });
    return user._id;
  },
});

export const me = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    return await ctx.db.query("appUsers").withIndex("by_subject", (q) => q.eq("clerkSubject", identity.tokenIdentifier)).unique();
  },
});
