/// <reference types="vite/client" />

import { beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { createAuthzFixture } from "./authz.fixture";
import { defaultRoleCapabilities } from "../src/lib/permissions";

describe("SOP authorization hardening", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  test("Employee can only view company SOPs or SOPs scoped to them / their branch / department", async () => {
    const f = await createAuthzFixture();

    // Admin creates Company-wide SOP
    const companySopId = await f.asUser("adminA").mutation(api.sops.create, {
      companyId: f.companyA,
      title: "Company Safety Policy",
      content: "Always wear a helmet",
      scopeType: "company",
      branchIds: [],
      departmentIds: [],
      userMembershipIds: [],
    });

    // Admin creates Branch SOP for Branch 1 (Employee 1 is in Branch 1)
    const branch1SopId = await f.asUser("adminA").mutation(api.sops.create, {
      companyId: f.companyA,
      title: "Branch 1 Guidelines",
      content: "Lock the front door",
      scopeType: "branch",
      branchIds: [f.branchA1],
      departmentIds: [],
      userMembershipIds: [],
    });

    // Admin creates Branch SOP for Branch 2 (Employee 1 is NOT in Branch 2)
    const branch2SopId = await f.asUser("adminA").mutation(api.sops.create, {
      companyId: f.companyA,
      title: "Branch 2 Guidelines",
      content: "Lock the back door",
      scopeType: "branch",
      branchIds: [f.branchA2],
      departmentIds: [],
      userMembershipIds: [],
    });

    // Admin creates User SOP for Employee 2
    const user2SopId = await f.asUser("adminA").mutation(api.sops.create, {
      companyId: f.companyA,
      title: "Employee 2 Instructions",
      content: "Special duties",
      scopeType: "user",
      branchIds: [],
      departmentIds: [],
      userMembershipIds: [f.employee2M],
    });

    // Employee 1 CAN view Company SOP
    const companySop = await f.asUser("employeeA1").query(api.sops.get, {
      companyId: f.companyA,
      sopId: companySopId,
    });
    expect(companySop.title).toBe("Company Safety Policy");

    // Employee 1 CAN view Branch 1 SOP
    const branch1Sop = await f.asUser("employeeA1").query(api.sops.get, {
      companyId: f.companyA,
      sopId: branch1SopId,
    });
    expect(branch1Sop.title).toBe("Branch 1 Guidelines");

    // Employee 1 CANNOT view Branch 2 SOP (returns NOT_FOUND / throws)
    await expect(
      f.asUser("employeeA1").query(api.sops.get, {
        companyId: f.companyA,
        sopId: branch2SopId,
      })
    ).rejects.toThrow("SOP not found.");

    // Employee 1 CANNOT view Employee 2's user SOP
    await expect(
      f.asUser("employeeA1").query(api.sops.get, {
        companyId: f.companyA,
        sopId: user2SopId,
      })
    ).rejects.toThrow("SOP not found.");
  });

  test("Employee cannot delete any SOP", async () => {
    const f = await createAuthzFixture();

    const sopId = await f.asUser("adminA").mutation(api.sops.create, {
      companyId: f.companyA,
      title: "Company SOP",
      content: "Test",
      scopeType: "company",
      branchIds: [],
      departmentIds: [],
      userMembershipIds: [],
    });

    await expect(
      f.asUser("employeeA1").mutation(api.sops.remove, {
        companyId: f.companyA,
        sopId,
      })
    ).rejects.toThrow();
  });

  test("Manager can delete branch SOP in managed scope, but CANNOT delete company SOP", async () => {
    const f = await createAuthzFixture();

    const companySopId = await f.asUser("adminA").mutation(api.sops.create, {
      companyId: f.companyA,
      title: "Company SOP",
      content: "Test",
      scopeType: "company",
      branchIds: [],
      departmentIds: [],
      userMembershipIds: [],
    });

    const managedBranchSopId = await f.asUser("adminA").mutation(api.sops.create, {
      companyId: f.companyA,
      title: "Branch 1 SOP",
      content: "Test",
      scopeType: "branch",
      branchIds: [f.branchA1],
      departmentIds: [],
      userMembershipIds: [],
    });

    // Manager CANNOT delete Company SOP
    await expect(
      f.asUser("managerA").mutation(api.sops.remove, {
        companyId: f.companyA,
        sopId: companySopId,
      })
    ).rejects.toThrow();

    // Manager CAN delete Branch 1 SOP (within managed branch scope)
    await expect(
      f.asUser("managerA").mutation(api.sops.remove, {
        companyId: f.companyA,
        sopId: managedBranchSopId,
      })
    ).resolves.toBeNull();
  });

  test("Manager cannot transition SOP to company scope or unmanaged scope", async () => {
    const f = await createAuthzFixture();

    const branch1SopId = await f.asUser("managerA").mutation(api.sops.create, {
      companyId: f.companyA,
      title: "Manager Created SOP",
      content: "Content",
      scopeType: "branch",
      branchIds: [f.branchA1],
      departmentIds: [],
      userMembershipIds: [],
    });

    // Manager CANNOT update to company scope
    await expect(
      f.asUser("managerA").mutation(api.sops.updateScope, {
        companyId: f.companyA,
        sopId: branch1SopId,
        scopeType: "company",
        branchIds: [],
        departmentIds: [],
        userMembershipIds: [],
      })
    ).rejects.toThrow();

    // Manager CANNOT update to unmanaged branch 2
    await expect(
      f.asUser("managerA").mutation(api.sops.updateScope, {
        companyId: f.companyA,
        sopId: branch1SopId,
        scopeType: "branch",
        branchIds: [f.branchA2],
        departmentIds: [],
        userMembershipIds: [],
      })
    ).rejects.toThrow("You can only target branches in your managed scope.");
  });

  test("SOP DTOs return server-computed canUpdate and canDelete flags", async () => {
    const f = await createAuthzFixture();

    const companySopId = await f.asUser("adminA").mutation(api.sops.create, {
      companyId: f.companyA,
      title: "All Hands",
      content: "Annual meeting",
      scopeType: "company",
      branchIds: [],
      departmentIds: [],
      userMembershipIds: [],
    });

    const adminView = await f.asUser("adminA").query(api.sops.get, {
      companyId: f.companyA,
      sopId: companySopId,
    });
    expect(adminView.canUpdate).toBe(true);
    expect(adminView.canDelete).toBe(true);

    const employeeView = await f.asUser("employeeA1").query(api.sops.get, {
      companyId: f.companyA,
      sopId: companySopId,
    });
    expect(employeeView.canUpdate).toBe(false);
    expect(employeeView.canDelete).toBe(false);

    const managerView = await f.asUser("managerA").query(api.sops.get, {
      companyId: f.companyA,
      sopId: companySopId,
    });
    // Company SOP: Manager cannot update or delete company SOP
    expect(managerView.canUpdate).toBe(false);
    expect(managerView.canDelete).toBe(false);
  });

  test("Employee cannot view SOPs when sops:view:self is explicitly denied", async () => {
    const f = await createAuthzFixture();

    await f.asUser("adminA").mutation(api.sops.create, {
      companyId: f.companyA,
      title: "Company SOP",
      content: "Important SOP",
      scopeType: "company",
      branchIds: [],
      departmentIds: [],
      userMembershipIds: [],
    });

    const rows = () => f.asUser("employeeA1").query(api.sops.listOrderingRows, { companyId: f.companyA, paginationOpts: { cursor: null, numItems: 10 } });
    expect((await rows()).page).toHaveLength(1);

    // Remove sops:view:self from the Employee role
    await f.setRoleCapabilities(
      f.companyA,
      "Employee",
      defaultRoleCapabilities.Employee.filter((capability) => capability !== "sops:view:self"),
    );

    expect((await rows()).page).toHaveLength(0);
  });

  test("Task or analytics capabilities do not widen SOP managed scope or filter options", async () => {
    const f = await createAuthzFixture();

    // Grant the Manager role tasks:jd:view:any and analytics:view:company
    await f.setRoleCapabilities(f.companyA, "Manager", [
      ...defaultRoleCapabilities.Manager,
      "tasks:jd:view:any",
      "analytics:view:company",
    ]);

    // Get filter options for managerA
    const filters = await f.asUser("managerA").query(api.sops.filterOptions, {
      companyId: f.companyA,
    });

    // Manager should only see their managed branch (branchA1) and managed department (deptA1), NOT branchA2 or deptA2
    const branchIds = filters.branches.map((b) => b._id);
    expect(branchIds).toContain(f.branchA1);
    expect(branchIds).not.toContain(f.branchA2);

    const deptIds = filters.departments.map((d) => d._id);
    expect(deptIds).toContain(f.deptA1);
    expect(deptIds).not.toContain(f.deptA2);

    // Manager cannot create an SOP targeted to branchA2 (outside managed scope)
    await expect(
      f.asUser("managerA").mutation(api.sops.create, {
        companyId: f.companyA,
        title: "Unauthorized scope SOP",
        content: "Content",
        scopeType: "branch",
        branchIds: [f.branchA2],
        departmentIds: [],
        userMembershipIds: [],
      })
    ).rejects.toThrow("You can only target branches in your managed scope.");
  });

  test("Manager with sops:view:company and sops:manage:user cannot target users outside manager scope", async () => {
    const f = await createAuthzFixture();

    // Grant the Manager role sops:view:company and sops:manage:user
    await f.setRoleCapabilities(f.companyA, "Manager", [
      ...defaultRoleCapabilities.Manager,
      "sops:view:company",
      "sops:manage:user",
    ]);

    // Manager can target employee1M (within manager scope)
    const validUserSopId = await f.asUser("managerA").mutation(api.sops.create, {
      companyId: f.companyA,
      title: "Employee 1 SOP",
      content: "Content",
      scopeType: "user",
      branchIds: [],
      departmentIds: [],
      userMembershipIds: [f.employee1M],
    });
    expect(validUserSopId).toBeDefined();

    // Manager CANNOT target employee2M (outside manager scope), even with sops:view:company
    await expect(
      f.asUser("managerA").mutation(api.sops.create, {
        companyId: f.companyA,
        title: "Employee 2 SOP",
        content: "Content",
        scopeType: "user",
        branchIds: [],
        departmentIds: [],
        userMembershipIds: [f.employee2M],
      })
    ).rejects.toThrow("You can only target users in your managed scope.");

    // Manager role with sops:manage:company bypass CAN target any user
    await f.setRoleCapabilities(f.companyA, "Manager", [
      ...defaultRoleCapabilities.Manager,
      "sops:view:company",
      "sops:manage:user",
      "sops:manage:company",
    ]);
    const bypassUserSopId = await f.asUser("managerA").mutation(api.sops.create, {
      companyId: f.companyA,
      title: "Employee 2 SOP (bypassed)",
      content: "Content",
      scopeType: "user",
      branchIds: [],
      departmentIds: [],
      userMembershipIds: [f.employee2M],
    });
    expect(bypassUserSopId).toBeDefined();
  });

  test("Ordering rows expose only self-view SOPs and deny all of them without sops:view:self", async () => {
    const f = await createAuthzFixture();
    const admin = f.asUser("adminA");
    const create = (title: string, scopeType: "company" | "branch" | "user", scopeArgs: { branchIds?: [typeof f.branchA1]; userMembershipIds?: [typeof f.employee1M] } = {}) => admin.mutation(api.sops.create, {
      companyId: f.companyA,
      title,
      content: `${title} body`,
      scopeType,
      branchIds: scopeArgs.branchIds ?? [],
      departmentIds: [],
      userMembershipIds: scopeArgs.userMembershipIds ?? [],
    });
    const companySop = await create("Company SOP", "company");
    const branch1Sop = await create("Branch 1 SOP", "branch", { branchIds: [f.branchA1] });
    const branch2Sop = await create("Branch 2 SOP", "branch", { branchIds: [f.branchA2] });
    const employee2Sop = await create("Employee 2 SOP", "user", { userMembershipIds: [f.employee2M] });

    const rows = await f.asUser("employeeA1").query(api.sops.listOrderingRows, {
      companyId: f.companyA,
      paginationOpts: { cursor: null, numItems: 50 },
    });
    const ids = rows.page.map((row) => row._id);
    expect(ids).toEqual(expect.arrayContaining([companySop, branch1Sop]));
    expect(ids).not.toContain(branch2Sop);
    expect(ids).not.toContain(employee2Sop);

    await f.setRoleCapabilities(
      f.companyA,
      "Employee",
      defaultRoleCapabilities.Employee.filter((capability) => capability !== "sops:view:self"),
    );
    const denied = await f.asUser("employeeA1").query(api.sops.listOrderingRows, {
      companyId: f.companyA,
      paginationOpts: { cursor: null, numItems: 50 },
    });
    expect(denied.page).toEqual([]);
    expect(denied.isDone).toBe(true);
  });

  test("Ordering rows stay inside a manager's managed scope and mark My-view rows", async () => {
    const f = await createAuthzFixture();
    const admin = f.asUser("adminA");
    const companySop = await admin.mutation(api.sops.create, { companyId: f.companyA, title: "Company SOP", content: "Body", scopeType: "company", branchIds: [], departmentIds: [], userMembershipIds: [] });
    const branch1Sop = await admin.mutation(api.sops.create, { companyId: f.companyA, title: "Branch 1 SOP", content: "Body", scopeType: "branch", branchIds: [f.branchA1], departmentIds: [], userMembershipIds: [] });
    const branch2Sop = await admin.mutation(api.sops.create, { companyId: f.companyA, title: "Branch 2 SOP", content: "Body", scopeType: "branch", branchIds: [f.branchA2], departmentIds: [], userMembershipIds: [] });
    const dept1Sop = await admin.mutation(api.sops.create, { companyId: f.companyA, title: "Dept 1 SOP", content: "Body", scopeType: "department", branchIds: [], departmentIds: [f.deptA1], userMembershipIds: [] });
    const dept2Sop = await admin.mutation(api.sops.create, { companyId: f.companyA, title: "Dept 2 SOP", content: "Body", scopeType: "department", branchIds: [], departmentIds: [f.deptA2], userMembershipIds: [] });
    const employee1Sop = await admin.mutation(api.sops.create, { companyId: f.companyA, title: "Employee 1 SOP", content: "Body", scopeType: "user", branchIds: [], departmentIds: [], userMembershipIds: [f.employee1M] });
    const employee2Sop = await admin.mutation(api.sops.create, { companyId: f.companyA, title: "Employee 2 SOP", content: "Body", scopeType: "user", branchIds: [], departmentIds: [], userMembershipIds: [f.employee2M] });

    const rows = await f.asUser("managerA").query(api.sops.listOrderingRows, {
      companyId: f.companyA,
      paginationOpts: { cursor: null, numItems: 50 },
    });
    const byId = new Map(rows.page.map((row) => [row._id, row]));
    expect([...byId.keys()]).toEqual(expect.arrayContaining([companySop, branch1Sop, dept1Sop, employee1Sop]));
    expect(byId.has(branch2Sop)).toBe(false);
    expect(byId.has(dept2Sop)).toBe(false);
    expect(byId.has(employee2Sop)).toBe(false);

    // The manager has no branch, department, or user assignment of their own.
    expect(byId.get(companySop)).toMatchObject({ matchesMyView: true, filterBranchIds: [] });
    expect(byId.get(branch1Sop)).toMatchObject({ matchesMyView: false, filterBranchIds: [f.branchA1] });
    expect(byId.get(dept1Sop)).toMatchObject({ matchesMyView: false, filterBranchIds: [f.branchA1] });
    expect(byId.get(employee1Sop)).toMatchObject({ matchesMyView: false, filterBranchIds: [] });

    const employeeRows = await f.asUser("employeeA1").query(api.sops.listOrderingRows, {
      companyId: f.companyA,
      paginationOpts: { cursor: null, numItems: 50 },
    });
    const employeeById = new Map(employeeRows.page.map((row) => [row._id, row]));
    expect(employeeById.get(companySop)).toMatchObject({ matchesMyView: true, filterBranchIds: [] });
    expect(employeeById.get(branch1Sop)).toMatchObject({ matchesMyView: true, filterBranchIds: [f.branchA1] });
    expect(employeeById.get(dept1Sop)).toMatchObject({ matchesMyView: true, filterBranchIds: [f.branchA1] });
    // List rows intentionally omit full content; the detail query owns it.
    expect(employeeById.get(companySop)).not.toHaveProperty("content");
  });

  test("Ordering rows paginate over more than 200 SOPs", async () => {
    const f = await createAuthzFixture();
    const admin = f.asUser("adminA");
    const sopIds = await f.t.run(async (ctx) => {
      const now = Date.now();
      const created: string[] = [];
      for (let index = 0; index < 205; index += 1) {
        created.push(await ctx.db.insert("sops", {
          companyId: f.companyA,
          reference: `SOP-${index + 1}`,
          title: `Procedure ${index}`,
          content: "Body",
          scopeType: "company",
          creatorMembershipId: f.adminM,
          updatedByMembershipId: f.adminM,
          createdAt: now + index,
          updatedAt: now + index,
        }));
      }
      return created;
    });

    const firstPage = await admin.query(api.sops.listOrderingRows, {
      companyId: f.companyA,
      paginationOpts: { cursor: null, numItems: 200 },
    });
    expect(firstPage.page).toHaveLength(200);
    expect(firstPage.isDone).toBe(false);
    const secondPage = await admin.query(api.sops.listOrderingRows, {
      companyId: f.companyA,
      paginationOpts: { cursor: firstPage.continueCursor, numItems: 200 },
    });
    expect(secondPage.page).toHaveLength(5);
    expect(secondPage.isDone).toBe(true);
    expect(new Set([...firstPage.page, ...secondPage.page].map((row) => row._id))).toEqual(new Set(sopIds));
  });

  test("Ordering rows keep the continuation across empty authorized pages", async () => {
    const f = await createAuthzFixture();
    const admin = f.asUser("adminA");
    const visible: string[] = [];
    for (const title of ["Visible 0", "Visible 1"]) {
      visible.push(await admin.mutation(api.sops.create, {
        companyId: f.companyA,
        title,
        content: `${title} body`,
        scopeType: "company",
        branchIds: [],
        departmentIds: [],
        userMembershipIds: [],
      }));
    }
    for (let index = 0; index < 12; index += 1) {
      await admin.mutation(api.sops.create, {
        companyId: f.companyA,
        title: `Hidden ${index}`,
        content: "Body",
        scopeType: "user",
        branchIds: [],
        departmentIds: [],
        userMembershipIds: [f.employee2M],
      });
    }

    const employee = f.asUser("employeeA1");
    const collected: string[] = [];
    let cursor: string | null = null;
    let emptyPages = 0;
    let pages = 0;
    let isDone = false;
    do {
      const result: { page: { _id: string }[]; isDone: boolean; continueCursor: string } =
        await employee.query(api.sops.listOrderingRows, {
          companyId: f.companyA,
          paginationOpts: { cursor, numItems: 5 },
        });
      if (result.page.length === 0) emptyPages += 1;
      collected.push(...result.page.map((row) => row._id));
      cursor = result.continueCursor;
      isDone = result.isDone;
      pages += 1;
      if (pages > 12) throw new Error("Pagination did not finish.");
    } while (!isDone);

    expect(emptyPages).toBeGreaterThan(0);
    expect(collected.sort()).toEqual([...visible].sort());
  });
});

