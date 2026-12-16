/// <reference types="vite/client" />

import { beforeEach, describe, expect, test, vi } from "vitest";
import { createAuthzFixture } from "./authz.fixture";
import {
  requireCompanyAccess,
  assertCanUpdateTask,
  assertCanDeleteTask,
  canViewTask,
  isManagedMembership,
  assertRoleManagerRemains,
  assertPlatformAdmin,
} from "./permissions";
import { defaultRoleCapabilities } from "../src/lib/permissions";

describe("backend permissions hardening", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  test("requireCompanyAccess throws for unauthenticated, nonexistent, inactive, or cross-company users", async () => {
    const f = await createAuthzFixture();

    await expect(
      f.t.run(async (ctx) => {
        await requireCompanyAccess(ctx, f.companyA);
      })
    ).rejects.toThrow("Please sign in.");

    await expect(
      f.asUser("adminB").run(async (ctx) => {
        await requireCompanyAccess(ctx, f.companyA);
      })
    ).rejects.toThrow("You do not have access to this company.");

    await expect(
      f.asUser("inactiveA").run(async (ctx) => {
        await requireCompanyAccess(ctx, f.companyA);
      })
    ).rejects.toThrow("You do not have access to this company.");

    const { companyId, role, hasJdCreate } = await f.asUser("adminA").run(async (ctx) => {
      const auth = await requireCompanyAccess(ctx, f.companyA);
      return {
        companyId: auth.company._id,
        role: auth.membership.role,
        hasJdCreate: auth.capabilities.has("tasks:jd:create"),
      };
    });
    expect(companyId).toBe(f.companyA);
    expect(role).toBe("Admin");
    expect(hasJdCreate).toBe(true);
  });

  test("editing a role's capabilities updates every member of that role", async () => {
    const f = await createAuthzFixture();
    await f.setRoleCapabilities(
      f.companyA,
      "Employee",
      [...defaultRoleCapabilities.Employee, "tasks:jd:create"],
    );

    const { hasJdCreate } = await f.asUser("employeeA1").run(async (ctx) => {
      const auth = await requireCompanyAccess(ctx, f.companyA);
      return { hasJdCreate: auth.capabilities.has("tasks:jd:create") };
    });
    expect(hasJdCreate).toBe(true);

    const { hasJdCreate: otherHasJdCreate } = await f.asUser("employeeA2").run(async (ctx) => {
      const auth = await requireCompanyAccess(ctx, f.companyA);
      return { hasJdCreate: auth.capabilities.has("tasks:jd:create") };
    });
    expect(otherHasJdCreate).toBe(true);
  });

  test("removing a capability from a role strips it even for Admin", async () => {
    const f = await createAuthzFixture();
    await f.setRoleCapabilities(
      f.companyA,
      "Admin",
      defaultRoleCapabilities.Admin.filter((capability) => capability !== "tasks:jd:create"),
    );

    const { hasJdCreate, hasOneTimeCreate } = await f.asUser("adminA").run(async (ctx) => {
      const auth = await requireCompanyAccess(ctx, f.companyA);
      return {
        hasJdCreate: auth.capabilities.has("tasks:jd:create"),
        hasOneTimeCreate: auth.capabilities.has("tasks:one_time:create"),
      };
    });
    expect(hasJdCreate).toBe(false);
    expect(hasOneTimeCreate).toBe(true);
  });

  test("Employee can update own assigned task but cannot delete it", async () => {
    const f = await createAuthzFixture();

    await expect(
      f.asUser("employeeA1").run(async (ctx) => {
        const auth = await requireCompanyAccess(ctx, f.companyA);
        await assertCanUpdateTask(ctx, f.companyA, auth.membership, [f.employee1M], "jd", auth.capabilities);
      })
    ).resolves.toBeNull();

    await expect(
      f.asUser("employeeA1").run(async (ctx) => {
        const auth = await requireCompanyAccess(ctx, f.companyA);
        await assertCanDeleteTask(ctx, f.companyA, auth.membership, [f.employee1M], "jd", auth.capabilities);
      })
    ).rejects.toThrow("You do not have access to delete this task.");
  });

  test("targeted managed checks scan every branch assignment", async () => {
    const f = await createAuthzFixture();
    const targetMembershipId = await f.t.run(async (ctx) => {
      const now = Date.now();
      const userId = await ctx.db.insert("appUsers", {
        clerkSubject: "clerk|many-branches",
        email: "many-branches@example.com",
        firstName: "Many",
        createdAt: now,
        updatedAt: now,
      });
      const membershipId = await ctx.db.insert("companyMemberships", {
        companyId: f.companyA,
        userId,
        role: "Employee",
        active: true,
        createdAt: now,
        updatedAt: now,
      });

      for (let index = 0; index <= 500; index += 1) {
        const branchId = await ctx.db.insert("branches", {
          companyId: f.companyA,
          name: `Branch ${index}`,
          order: index + 10,
          createdAt: now,
          updatedAt: now,
        });
        await ctx.db.insert("userBranchAssignments", {
          companyId: f.companyA,
          membershipId,
          branchId,
        });
        if (index === 500) {
          await ctx.db.insert("managerBranchScopes", {
            companyId: f.companyA,
            managerMembershipId: f.managerM,
            branchId,
            updatedAt: now,
          });
        }
      }
      return membershipId;
    });

    await expect(
      f.asUser("managerA").run(async (ctx) => {
        const auth = await requireCompanyAccess(ctx, f.companyA);
        return await isManagedMembership(ctx, f.companyA, auth.membership._id, targetMembershipId);
      }),
    ).resolves.toBe(true);
  });

  test("targeted managed checks scan every department assignment", async () => {
    const f = await createAuthzFixture();
    const targetMembershipId = await f.t.run(async (ctx) => {
      const now = Date.now();
      const userId = await ctx.db.insert("appUsers", {
        clerkSubject: "clerk|many-departments",
        email: "many-departments@example.com",
        firstName: "Many",
        createdAt: now,
        updatedAt: now,
      });
      const membershipId = await ctx.db.insert("companyMemberships", {
        companyId: f.companyA,
        userId,
        role: "Employee",
        active: true,
        createdAt: now,
        updatedAt: now,
      });

      for (let index = 0; index <= 500; index += 1) {
        const departmentId = await ctx.db.insert("departments", {
          companyId: f.companyA,
          branchId: f.branchA1,
          name: `Department ${index}`,
          order: index + 10,
          createdAt: now,
          updatedAt: now,
        });
        await ctx.db.insert("userDepartmentAssignments", {
          companyId: f.companyA,
          membershipId,
          departmentId,
        });
        if (index === 500) {
          await ctx.db.insert("managerDepartmentScopes", {
            companyId: f.companyA,
            managerMembershipId: f.managerM,
            departmentId,
            updatedAt: now,
          });
        }
      }
      return membershipId;
    });

    await expect(
      f.asUser("managerA").run(async (ctx) => {
        const auth = await requireCompanyAccess(ctx, f.companyA);
        return await isManagedMembership(ctx, f.companyA, auth.membership._id, targetMembershipId);
      }),
    ).resolves.toBe(true);
  });

  test("Manager can update and delete task within managed scope, but not outside managed scope", async () => {
    const f = await createAuthzFixture();

    await expect(
      f.asUser("managerA").run(async (ctx) => {
        const auth = await requireCompanyAccess(ctx, f.companyA);
        await assertCanUpdateTask(ctx, f.companyA, auth.membership, [f.employee1M], "jd", auth.capabilities);
        await assertCanDeleteTask(ctx, f.companyA, auth.membership, [f.employee1M], "jd", auth.capabilities);
      })
    ).resolves.toBeNull();

    await expect(
      f.asUser("managerA").run(async (ctx) => {
        const auth = await requireCompanyAccess(ctx, f.companyA);
        await assertCanUpdateTask(ctx, f.companyA, auth.membership, [f.employee2M], "jd", auth.capabilities);
      })
    ).rejects.toThrow("You cannot update this task.");

    await expect(
      f.asUser("managerA").run(async (ctx) => {
        const auth = await requireCompanyAccess(ctx, f.companyA);
        await assertCanDeleteTask(ctx, f.companyA, auth.membership, [f.employee2M], "jd", auth.capabilities);
      })
    ).rejects.toThrow("You do not have access to delete this task.");
  });

  test("task view policy respects scope and cross-company boundary", async () => {
    const f = await createAuthzFixture();

    const taskA1 = {
      companyId: f.companyA,
      assigneeMembershipIds: [f.employee1M],
      createdByMembershipId: f.adminM,
    };

    const visibleToEmp1 = await f.asUser("employeeA1").run(async (ctx) => {
      const auth = await requireCompanyAccess(ctx, f.companyA);
      return await canViewTask(ctx, f.companyA, auth.membership, taskA1, "jd", auth.capabilities);
    });
    expect(visibleToEmp1).toBe(true);

    const visibleToEmp2 = await f.asUser("employeeA2").run(async (ctx) => {
      const auth = await requireCompanyAccess(ctx, f.companyA);
      return await canViewTask(ctx, f.companyA, auth.membership, taskA1, "jd", auth.capabilities);
    });
    expect(visibleToEmp2).toBe(false);

    const taskB = {
      companyId: f.companyB,
      assigneeMembershipIds: [f.employeeBM],
      createdByMembershipId: f.adminBM,
    };
    const visibleCrossCompany = await f.asUser("employeeA1").run(async (ctx) => {
      const auth = await requireCompanyAccess(ctx, f.companyA);
      return await canViewTask(ctx, f.companyA, auth.membership, taskB, "jd", auth.capabilities);
    });
    expect(visibleCrossCompany).toBe(false);
  });

  test("assertRoleManagerRemains prevents removing the last role manager", async () => {
    const f = await createAuthzFixture();

    await expect(
      f.t.run(async (ctx) => {
        await assertRoleManagerRemains(ctx, f.companyA, {
          roleChanges: new Map([[f.adminM, "Employee"]]),
        });
      })
    ).rejects.toThrow("At least one active member must be able to manage roles.");

    await expect(
      f.t.run(async (ctx) => {
        await assertRoleManagerRemains(ctx, f.companyA, {
          capabilityChanges: new Map([["Admin", ["tasks:comment"]]]),
        });
      })
    ).rejects.toThrow("At least one active member must be able to manage roles.");
  });

  test("assertPlatformAdmin uses Clerk user IDs and fails closed on email", () => {
    process.env.PLATFORM_ADMIN_CLERK_USER_IDS = "user_clerk_123,user_clerk_456";

    expect(() =>
      assertPlatformAdmin({
        tokenIdentifier: "clerk|user_clerk_123",
        subject: "user_clerk_123",
        issuer: "https://clerk.test",
        email: "other@example.com",
      } as any)
    ).not.toThrow();

    expect(() =>
      assertPlatformAdmin({
        tokenIdentifier: "clerk|user_imposter",
        subject: "user_imposter",
        issuer: "https://clerk.test",
        email: "owner@example.com",
      } as any)
    ).toThrow("You do not have access to this.");
  });
});
