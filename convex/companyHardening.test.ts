/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { createAuthzFixture, identity } from "./authz.fixture";
import { defaultRoleCapabilities } from "../src/lib/permissions";

describe("company management & invitation hardening", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  afterEach(() => vi.useRealTimers());

  test("invites remain usable after two days but are rejected at the 14-day deadline", async () => {
    vi.useFakeTimers();
    const issuedAt = Date.UTC(2026, 0, 1);
    vi.setSystemTime(issuedAt);
    const f = await createAuthzFixture();
    const invite = await f.asUser("adminA").mutation(internal.companyManagement.createInvitationRecord, {
      companyId: f.companyA,
      email: "delayed@example.com",
      role: "Employee",
    });
    const invitee = f.t.withIdentity(identity("delayed", "delayed@example.com"));
    const timelyInvite = await f.asUser("adminA").mutation(internal.companyManagement.createInvitationRecord, {
      companyId: f.companyA,
      email: "timely@example.com",
      role: "Employee",
    });

    vi.setSystemTime(issuedAt + 2 * 86_400_000);
    await expect(f.t.query(api.invitations.preview, { token: invite.token })).resolves.toMatchObject({
      companyName: "Company A",
      expiresAt: issuedAt + 14 * 86_400_000,
    });

    await expect(f.t.withIdentity(identity("timely", "timely@example.com"))
      .mutation(api.invitations.accept, { token: timelyInvite.token })).resolves.toEqual({ companyId: f.companyA });

    vi.setSystemTime(issuedAt + 14 * 86_400_000);
    await expect(invitee.mutation(api.invitations.accept, { token: invite.token })).rejects.toThrow("This invitation has expired.");
    const overview = await f.asUser("adminA").query(api.companyManagement.overview, { companyId: f.companyA });
    expect(overview.invitations.some((row) => row._id === invite.id)).toBe(true);
    expect(overview.users.some((row) => row.user.email === "delayed@example.com")).toBe(false);
  });

  test.each([undefined, "false"])("acceptance rejects an email verification claim of %s", async (emailVerified) => {
    const f = await createAuthzFixture();
    const invite = await f.asUser("adminA").mutation(internal.companyManagement.createInvitationRecord, {
      companyId: f.companyA,
      email: "claim@example.com",
      role: "Employee",
    });
    const invitee = { ...identity("claim", "claim@example.com"), emailVerified: emailVerified as boolean | undefined };
    await expect(f.t.withIdentity(invitee).mutation(api.invitations.accept, { token: invite.token }))
      .rejects.toThrow("Email verification is required to accept an invitation.");
  });

  test("a different signed-in email cannot consume the invitation", async () => {
    const f = await createAuthzFixture();
    const invite = await f.asUser("adminA").mutation(internal.companyManagement.createInvitationRecord, {
      companyId: f.companyA,
      email: "invited@example.com",
      role: "Employee",
    });
    await expect(f.t.withIdentity(identity("other", "other@example.com"))
      .mutation(api.invitations.accept, { token: invite.token }))
      .rejects.toThrow("This invitation was sent to a different email address.");
    await expect(f.t.withIdentity(identity("invited", "invited@example.com"))
      .mutation(api.invitations.accept, { token: invite.token })).resolves.toEqual({ companyId: f.companyA });
  });

  test("accepting an invitation leaves an unchanged profile untouched", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 0, 1));
    const f = await createAuthzFixture();
    const invitee = f.t.withIdentity(identity("returning", "returning@example.com"));
    const userId = await invitee.mutation(api.users.syncCurrentUser, {});
    const before = await f.t.run((ctx) => ctx.db.get(userId!));
    const invite = await f.asUser("adminA").mutation(internal.companyManagement.createInvitationRecord, {
      companyId: f.companyA,
      email: "returning@example.com",
      role: "Employee",
    });

    vi.setSystemTime(Date.UTC(2026, 0, 2));
    await expect(invitee.mutation(api.invitations.accept, { token: invite.token })).resolves.toEqual({ companyId: f.companyA });
    expect(await f.t.run((ctx) => ctx.db.get(userId!))).toEqual(before);
  });

  test("User without company:manage_roles can only invite baseline roles and cannot grant scopes", async () => {
    const f = await createAuthzFixture();

    await f.setRoleCapabilities(f.companyA, "Manager", [...defaultRoleCapabilities.Manager, "company:invite_users"]);

    await expect(
      f.asUser("managerA").mutation(internal.companyManagement.createInvitationRecord, {
        companyId: f.companyA,
        email: "newmanager@example.com",
        role: "Manager",
      })
    ).rejects.toThrow("You do not have access to invite with this role.");

    await expect(
      f.asUser("managerA").mutation(internal.companyManagement.createInvitationRecord, {
        companyId: f.companyA,
        email: "newadmin@example.com",
        role: "Admin",
      })
    ).rejects.toThrow("You do not have access to invite with this role.");

    await expect(
      f.asUser("managerA").mutation(internal.companyManagement.createInvitationRecord, {
        companyId: f.companyA,
        email: "newemployee@example.com",
        role: "Employee",
        managedBranchIds: [f.branchA1],
      })
    ).rejects.toThrow("You cannot grant managed scopes.");

    const baseline = await f.asUser("managerA").mutation(internal.companyManagement.createInvitationRecord, {
      companyId: f.companyA,
      email: "newemployee@example.com",
      role: "Employee",
    });
    expect(baseline.token).toBeDefined();

    const res = await f.asUser("adminA").mutation(internal.companyManagement.createInvitationRecord, {
      companyId: f.companyA,
      email: "newmanager@example.com",
      role: "Manager",
      managedBranchIds: [f.branchA1],
    });
    expect(res.token).toBeDefined();
  });

  test("Cannot invite a user who is already an active member of the company", async () => {
    const f = await createAuthzFixture();

    await expect(
      f.asUser("adminA").mutation(internal.companyManagement.createInvitationRecord, {
        companyId: f.companyA,
        email: "employeeA1@example.com",
        role: "Employee",
      })
    ).rejects.toThrow("A user with this email is already an active member of this company.");
  });

  test("Reissuing invitation replaces previous pending record and invalidates old token", async () => {
    const f = await createAuthzFixture();

    const first = await f.asUser("adminA").mutation(internal.companyManagement.createInvitationRecord, {
      companyId: f.companyA,
      email: "joinme@example.com",
      role: "Employee",
    });

    const second = await f.asUser("adminA").mutation(internal.companyManagement.createInvitationRecord, {
      companyId: f.companyA,
      email: "joinme@example.com",
      role: "Employee",
    });

    expect(first.token).not.toBe(second.token);

    await expect(
      f.t.withIdentity(identity("joinme", "joinme@example.com", true)).mutation(api.invitations.accept, {
        token: first.token,
      })
    ).rejects.toThrow("Invitation not found.");

    await expect(
      f.t.withIdentity(identity("joinme", "joinme@example.com", true)).mutation(api.invitations.accept, {
        token: second.token,
      })
    ).resolves.toBeDefined();
  });

  test("Accepting invitation requires emailVerified === true", async () => {
    const f = await createAuthzFixture();

    const invite = await f.asUser("adminA").mutation(internal.companyManagement.createInvitationRecord, {
      companyId: f.companyA,
      email: "unverified@example.com",
      role: "Employee",
    });

    await expect(
      f.t.withIdentity(identity("unverified", "unverified@example.com", false)).mutation(api.invitations.accept, {
        token: invite.token,
      })
    ).rejects.toThrow("Email verification is required to accept an invitation.");
  });

  test("Deactivating member clears active scopes and writes audit event", async () => {
    const f = await createAuthzFixture();

    await f.asUser("adminA").mutation(api.companyManagement.setUserActive, {
      companyId: f.companyA,
      membershipId: f.employee1M,
      active: false,
    });

    const branchAssignments = await f.t.run(async (ctx) => {
      return await ctx.db
        .query("userBranchAssignments")
        .withIndex("by_membershipId_and_branchId", (q) => q.eq("membershipId", f.employee1M))
        .collect();
    });
    expect(branchAssignments.length).toBe(0);

    const auditEvent = await f.t.run(async (ctx) => {
      return await ctx.db
        .query("auditEvents")
        .withIndex("by_company", (q) => q.eq("companyId", f.companyA))
        .filter((q) => q.eq(q.field("action"), "member.deactivate"))
        .first();
    });
    expect(auditEvent).not.toBeNull();
  });

  test("Sole role manager cannot be deactivated or downgraded", async () => {
    const f = await createAuthzFixture();

    await expect(
      f.asUser("adminA").mutation(api.companyManagement.setUserActive, {
        companyId: f.companyA,
        membershipId: f.adminM,
        active: false,
      })
    ).rejects.toThrow("At least one active member must be able to manage roles.");

    await expect(
      f.asUser("adminA").mutation(api.roles.assign, {
        companyId: f.companyA,
        membershipIds: [f.adminM],
        role: "Employee",
      })
    ).rejects.toThrow("At least one active member must be able to manage roles.");
  });

  test("Reissuing invitation revokes matching pending records even with over 500 invitations in the company", async () => {
    const f = await createAuthzFixture();

    const targetEmail = "crowded@example.com";
    const now = Date.now();

    const oldInvite = await f.asUser("adminA").mutation(internal.companyManagement.createInvitationRecord, {
      companyId: f.companyA,
      email: targetEmail,
      role: "Employee",
    });

    await f.t.run(async (ctx) => {
      for (let i = 0; i < 510; i++) {
        await ctx.db.insert("invitations", {
          companyId: f.companyA,
          email: `dummy${i}@example.com`,
          role: "Employee",
          token: `dummy-token-${i}`,
          status: "pending",
          expiresAt: now + 86400000,
          createdAt: now,
        });
      }
    });

    const newInvite = await f.asUser("adminA").mutation(internal.companyManagement.createInvitationRecord, {
      companyId: f.companyA,
      email: targetEmail,
      role: "Employee",
    });

    await expect(
      f.t.withIdentity(identity("crowded", targetEmail, true)).mutation(api.invitations.accept, {
        token: oldInvite.token,
      })
    ).rejects.toThrow("Invitation not found.");

    await expect(
      f.t.withIdentity(identity("crowded", targetEmail, true)).mutation(api.invitations.accept, {
        token: newInvite.token,
      })
    ).resolves.toBeDefined();
  });

  test("Deactivating member preserves their role, and non-role-admin cannot reactivate a member whose role manages roles", async () => {
    const f = await createAuthzFixture();

    await f.setRoleCapabilities(f.companyA, "Coordinator", ["company:manage_roles", "tasks:comment"]);
    await f.asUser("adminA").mutation(api.roles.assign, {
      companyId: f.companyA,
      membershipIds: [f.employee1M],
      role: "Coordinator",
    });

    await f.asUser("adminA").mutation(api.companyManagement.setUserActive, {
      companyId: f.companyA,
      membershipId: f.employee1M,
      active: false,
    });

    const membership = await f.t.run(async (ctx) => await ctx.db.get(f.employee1M));
    expect(membership?.role).toBe("Coordinator");

    await f.setRoleCapabilities(f.companyA, "Manager", [...defaultRoleCapabilities.Manager, "company:manage_users"]);

    await expect(
      f.asUser("managerA").mutation(api.companyManagement.setUserActive, {
        companyId: f.companyA,
        membershipId: f.employee1M,
        active: true,
      })
    ).rejects.toThrow("You do not have access to activate a role administrator.");

    await expect(
      f.asUser("adminA").mutation(api.companyManagement.setUserActive, {
        companyId: f.companyA,
        membershipId: f.employee1M,
        active: true,
      })
    ).resolves.toBeNull();
  });

  test("clearUserManagementRows deletes all matching rows across multiple batches", async () => {
    const f = await createAuthzFixture();

    await f.t.run(async (ctx) => {
      const now = Date.now();
      for (let i = 0; i < 505; i++) {
        await ctx.db.insert("managerUserScopes", {
          companyId: f.companyA,
          managerMembershipId: f.managerM,
          userMembershipId: f.employee1M,
          updatedAt: now,
        });
      }
    });

    const countBefore = await f.t.run(async (ctx) => {
      const rows = await ctx.db
        .query("managerUserScopes")
        .withIndex("by_managerMembershipId_and_userMembershipId", (q) => q.eq("managerMembershipId", f.managerM))
        .collect();
      return rows.length;
    });
    expect(countBefore).toBeGreaterThan(500);

    await f.asUser("adminA").mutation(api.companyManagement.removeUsers, {
      companyId: f.companyA,
      membershipIds: [f.managerM],
    });

    const countAfter = await f.t.run(async (ctx) => {
      const rows = await ctx.db
        .query("managerUserScopes")
        .withIndex("by_managerMembershipId_and_userMembershipId", (q) => q.eq("managerMembershipId", f.managerM))
        .collect();
      return rows.length;
    });
    expect(countAfter).toBe(0);
  });

  test("Overview lists only pending invitations; an accepted invite moves to Members", async () => {
    const f = await createAuthzFixture();

    const invite = await f.asUser("adminA").mutation(internal.companyManagement.createInvitationRecord, {
      companyId: f.companyA,
      email: "joinme@example.com",
      role: "Employee",
    });

    const before = await f.asUser("adminA").query(api.companyManagement.overview, { companyId: f.companyA });
    expect(before.invitations.map((row) => row.email)).toContain("joinme@example.com");

    await f.t.withIdentity(identity("joinme", "joinme@example.com", true)).mutation(api.invitations.accept, {
      token: invite.token,
    });

    const after = await f.asUser("adminA").query(api.companyManagement.overview, { companyId: f.companyA });
    expect(after.invitations.map((row) => row.email)).not.toContain("joinme@example.com");
    expect(after.invitations.every((row) => row.status === "pending")).toBe(true);
    expect(after.users.map((row) => row.user.email)).toContain("joinme@example.com");
  });

  test("cancelInvitation revokes a pending invitation and requires invite_users", async () => {
    const f = await createAuthzFixture();

    const invite = await f.asUser("adminA").mutation(internal.companyManagement.createInvitationRecord, {
      companyId: f.companyA,
      email: "cancelme@example.com",
      role: "Employee",
    });

    await expect(
      f.asUser("employeeA1").mutation(api.companyManagement.cancelInvitation, {
        companyId: f.companyA,
        invitationId: invite.id,
      })
    ).rejects.toThrow("You do not have access to do that.");

    await f.asUser("adminA").mutation(api.companyManagement.cancelInvitation, {
      companyId: f.companyA,
      invitationId: invite.id,
    });

    await expect(
      f.t.withIdentity(identity("cancelme", "cancelme@example.com", true)).mutation(api.invitations.accept, {
        token: invite.token,
      })
    ).rejects.toThrow("Invitation not found.");

    const overview = await f.asUser("adminA").query(api.companyManagement.overview, { companyId: f.companyA });
    expect(overview.invitations.map((row) => row._id)).not.toContain(invite.id);

    await expect(
      f.asUser("adminA").mutation(api.companyManagement.cancelInvitation, {
        companyId: f.companyA,
        invitationId: invite.id,
      })
    ).rejects.toThrow("This invitation is no longer pending.");
  });

  test("Overview still finds pending invitations buried under newer non-pending rows", async () => {
    const f = await createAuthzFixture();
    const now = Date.now();

    const targeted = await f.t.run(async (ctx) =>
      ctx.db.insert("invitations", {
        companyId: f.companyA,
        email: "targeted-old@example.com",
        role: "Employee",
        token: "targeted-old-token",
        status: "pending",
        expiresAt: now + 86400000,
        createdAt: now - 1,
        targetMembershipId: f.inactiveM,
      })
    );

    const pending = await f.asUser("adminA").mutation(internal.companyManagement.createInvitationRecord, {
      companyId: f.companyA,
      email: "still-pending@example.com",
      role: "Employee",
    });

    await f.t.run(async (ctx) => {
      for (let i = 0; i < 110; i++) {
        await ctx.db.insert("invitations", {
          companyId: f.companyA,
          email: `old${i}@example.com`,
          role: "Employee",
          token: `old-token-${i}`,
          status: i % 2 === 0 ? "accepted" : "revoked",
          expiresAt: now + 86400000,
          createdAt: now + i,
        });
      }
    });

    const overview = await f.asUser("adminA").query(api.companyManagement.overview, { companyId: f.companyA });
    expect(overview.invitations.map((i) => i._id)).toEqual([pending.id, targeted]);
    expect(overview.truncated.invitations).toBe(false);
  });

  test("sendInvitation skips a revoked invitation instead of emailing a dead link", async () => {
    const f = await createAuthzFixture();

    const invite = await f.asUser("adminA").mutation(internal.companyManagement.createInvitationRecord, {
      companyId: f.companyA,
      email: "revoked-before-send@example.com",
      role: "Employee",
    });

    await f.asUser("adminA").mutation(api.companyManagement.cancelInvitation, {
      companyId: f.companyA,
      invitationId: invite.id,
    });

    await expect(
      f.asUser("adminA").action(internal.email.sendInvitation, {
        companyId: f.companyA,
        invitationId: invite.id,
        email: "revoked-before-send@example.com",
        role: "Employee",
        token: invite.token,
      })
    ).resolves.toMatchObject({ skipped: true });
  });
});

