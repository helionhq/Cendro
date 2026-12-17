/// <reference types="vite/client" />

import { describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { createAuthzFixture } from "./authz.fixture";
import { defaultRoleCapabilities } from "../src/lib/permissions";

describe("task list preferences", () => {
  test("deadline clock uses fresh server time and requires company membership", async () => {
    const f = await createAuthzFixture();
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    try {
      const admin = f.asUser("adminA");
      expect(await admin.mutation(api.tasks.getServerTime, { companyId: f.companyA })).toBe(1_800_000_000_000);
      clock.mockReturnValue(1_800_000_001_000);
      expect(await admin.mutation(api.tasks.getServerTime, { companyId: f.companyA })).toBe(1_800_000_001_000);
      await expect(f.t.mutation(api.tasks.getServerTime, { companyId: f.companyA })).rejects.toThrow();
      await expect(f.asUser("adminB").mutation(api.tasks.getServerTime, { companyId: f.companyA })).rejects.toThrow("You do not have access to this company");
    } finally {
      clock.mockRestore();
    }
  });
  test("custom views persist only the owner's tasks, independently by user and task type", async () => {
    const f = await createAuthzFixture();
    const admin = f.asUser("adminA");
    const own = await admin.mutation(api.tasks.createJd, { companyId: f.companyA, title: "Own", recurrence: "daily", assigneeMembershipIds: [f.adminM] });
    const another = await admin.mutation(api.tasks.createJd, { companyId: f.companyA, title: "Another", recurrence: "daily", assigneeMembershipIds: [f.adminM] });
    const managed = await admin.mutation(api.tasks.createJd, { companyId: f.companyA, title: "Not mine", recurrence: "daily", assigneeMembershipIds: [f.employee1M] });
    const oneTime = await admin.mutation(api.tasks.createOneTime, { companyId: f.companyA, title: "Once", priority: "low", assigneeMembershipIds: [f.adminM] });

    expect(await admin.query(api.tasks.getCustomView, { companyId: f.companyA, taskType: "jd" })).toEqual({ orderedIds: [], revision: 0 });
    expect(await admin.mutation(api.tasks.saveCustomView, { companyId: f.companyA, taskType: "jd", orderedIds: [another, own], expectedRevision: 0 })).toEqual({ orderedIds: [another, own], revision: 1 });
    await expect(admin.mutation(api.tasks.saveCustomView, { companyId: f.companyA, taskType: "jd", orderedIds: [managed], expectedRevision: 1 })).rejects.toThrow("Task not found");
    await expect(admin.mutation(api.tasks.saveCustomView, { companyId: f.companyA, taskType: "jd", orderedIds: [own], expectedRevision: 0 })).rejects.toThrow("was updated");
    await expect(admin.mutation(api.tasks.saveCustomView, { companyId: f.companyA, taskType: "jd", orderedIds: [oneTime], expectedRevision: 1 })).rejects.toThrow("Task not found");
    expect(await admin.query(api.tasks.getCustomView, { companyId: f.companyA, taskType: "jd" })).toEqual({ orderedIds: [another, own], revision: 1 });
    expect(await f.asUser("employeeA1").query(api.tasks.getCustomView, { companyId: f.companyA, taskType: "jd" })).toEqual({ orderedIds: [], revision: 0 });
    expect(await admin.query(api.tasks.getCustomView, { companyId: f.companyA, taskType: "one_time" })).toEqual({ orderedIds: [], revision: 0 });
    expect(await admin.mutation(api.tasks.saveCustomView, { companyId: f.companyA, taskType: "one_time", orderedIds: [oneTime], expectedRevision: 0 })).toEqual({ orderedIds: [oneTime], revision: 1 });
    expect(await admin.query(api.tasks.getCustomView, { companyId: f.companyA, taskType: "jd" })).toEqual({ orderedIds: [another, own], revision: 1 });
    expect(await f.asUser("adminB").query(api.tasks.getCustomView, { companyId: f.companyB, taskType: "jd" })).toEqual({ orderedIds: [], revision: 0 });
    expect(await admin.query(api.tasks.getListPreference, { companyId: f.companyA, taskType: "jd" })).toMatchObject({ sort: { mode: "default" }, customOrder: null });
  });

  test("preserves JD tasks in the opposite active/paused partition when saving custom views and list orders", async () => {
    const f = await createAuthzFixture();
    const admin = f.asUser("adminA");
    const t1 = await admin.mutation(api.tasks.createJd, { companyId: f.companyA, title: "First", recurrence: "daily", assigneeMembershipIds: [f.adminM] });
    const t2 = await admin.mutation(api.tasks.createJd, { companyId: f.companyA, title: "Second", recurrence: "daily", assigneeMembershipIds: [f.adminM] });
    const t3 = await admin.mutation(api.tasks.createJd, { companyId: f.companyA, title: "Third", recurrence: "daily", assigneeMembershipIds: [f.adminM] });
    const t4 = await admin.mutation(api.tasks.createJd, { companyId: f.companyA, title: "Fourth", recurrence: "daily", assigneeMembershipIds: [f.adminM] });

    await admin.mutation(api.tasks.saveCustomView, {
      companyId: f.companyA, taskType: "jd", orderedIds: [t4, t2, t3, t1], expectedRevision: 0,
    });
    await admin.mutation(api.tasks.saveListOrder, {
      companyId: f.companyA, taskType: "jd", orderedIds: [t4, t2, t3, t1], expectedRevision: 0,
    });

    // Pause t2 and t3, then reorder active tasks in Custom view and inactive tasks in All/My list order.
    await admin.mutation(api.tasks.setJdPausedBulk, { companyId: f.companyA, taskIds: [t2, t3], paused: true });

    const customAfterActiveDrag = await admin.mutation(api.tasks.saveCustomView, {
      companyId: f.companyA, taskType: "jd", orderedIds: [t1, t4], expectedRevision: 1,
    });
    expect(customAfterActiveDrag).toEqual({ orderedIds: [t1, t2, t3, t4], revision: 2 });

    const listAfterPausedDrag = await admin.mutation(api.tasks.saveListOrder, {
      companyId: f.companyA, taskType: "jd", orderedIds: [t3, t2], expectedRevision: 1,
    });
    expect(listAfterPausedDrag).toMatchObject({ customOrder: [t4, t3, t2, t1], revision: 2 });

    // Deleting a paused task drops it cleanly without failing the next active reorder.
    await admin.mutation(api.tasks.deleteJd, { companyId: f.companyA, taskId: t3 });
    const customAfterDelete = await admin.mutation(api.tasks.saveCustomView, {
      companyId: f.companyA, taskType: "jd", orderedIds: [t4, t1], expectedRevision: 2,
    });
    expect(customAfterDelete).toEqual({ orderedIds: [t4, t2, t1], revision: 3 });
  });

  test("stale deleted IDs ahead of a paused task do not exhaust the output slot budget", { timeout: 15_000 }, async () => {
    const f = await createAuthzFixture();
    const admin = f.asUser("adminA");
    const now = Date.now();
    const { activeIds, pausedId, addedActiveId } = await f.t.run(async (ctx) => {
      const insertJd = (index: number, pausedAt?: number) => ctx.db.insert("jdTasks", {
        companyId: f.companyA,
        reference: `JD-${index}`,
        title: `Task ${index}`,
        recurrence: "daily",
        cycleStartedAt: now,
        status: "due",
        assigneeMembershipIds: [f.adminM],
        createdByMembershipId: f.adminM,
        createdAt: now + index,
        updatedAt: now + index,
        ...(pausedAt !== undefined ? { pausedAt } : {}),
      });
      const activeIds: Id<"jdTasks">[] = [];
      for (let i = 1; i <= 1_998; i += 1) activeIds.push(await insertJd(i));
      const deletedId = await insertJd(1_999);
      const pausedId = await insertJd(2_000, now);
      const addedActiveId = await insertJd(2_001);
      await ctx.db.insert("taskCustomViews", {
        companyId: f.companyA,
        membershipId: f.adminM,
        taskType: "jd",
        orderedIds: [...activeIds, deletedId, pausedId],
        revision: 1,
      });
      await ctx.db.delete(deletedId);
      return { activeIds, pausedId, addedActiveId };
    });

    const saved = await admin.mutation(api.tasks.saveCustomView, {
      companyId: f.companyA,
      taskType: "jd",
      orderedIds: [...activeIds, addedActiveId],
      expectedRevision: 1,
    });
    expect(saved.revision).toBe(2);
    expect(saved.orderedIds).toHaveLength(2_000);
    expect(saved.orderedIds).toContain(pausedId);
    expect(saved.orderedIds).toContain(addedActiveId);
  });
  test("converts legacy keys even from field sorting and rejects a stale save", async () => {
    const f = await createAuthzFixture();
    const admin = f.asUser("adminA");
    const ids: Id<"jdTasks">[] = [];
    for (const title of ["A", "B", "C", "D"]) {
      ids.push(await admin.mutation(api.tasks.createJd, {
        companyId: f.companyA, title, recurrence: "daily", assigneeMembershipIds: [f.adminM],
      }));
    }
    await f.t.run(async (ctx) => {
      await ctx.db.insert("taskListPreferences", { companyId: f.companyA, membershipId: f.adminM, taskType: "jd", sort: { mode: "field", field: "title", direction: "desc" }, revision: 2, updatedAt: 0 });
      await ctx.db.insert("taskListOrderEntries", { companyId: f.companyA, membershipId: f.adminM, taskType: "jd", taskId: ids[2], orderKey: "-1024/1", updatedAt: 0 });
    });
    const legacyRows = await admin.query(api.tasks.listJdRows, {
      companyId: f.companyA, paginationOpts: { cursor: null, numItems: 10 },
    });
    expect(legacyRows.page.find((row) => row._id === ids[2])?.customOrderKey).toBe("-1024/1");
    const desired = [ids[0], ids[3], ids[2], ids[1]];
    await admin.mutation(api.tasks.saveListOrder, {
      companyId: f.companyA, taskType: "jd", orderedIds: desired, expectedRevision: 2,
    });
    await expect(admin.mutation(api.tasks.saveListOrder, {
      companyId: f.companyA, taskType: "jd", orderedIds: ids, expectedRevision: 2,
    })).rejects.toThrow("was updated");
    await expect(admin.query(api.tasks.getListPreference, {
      companyId: f.companyA, taskType: "jd",
    })).resolves.toMatchObject({ customOrder: desired, orderFormat: "vector", revision: 3 });
    const rows = await admin.query(api.tasks.listJdRows, {
      companyId: f.companyA, paginationOpts: { cursor: null, numItems: 10 },
    });
    expect(rows.page.every((row) => row.customOrderKey === undefined)).toBe(true);
    const preferenceId = await f.t.run(async (ctx) => (await ctx.db.query("taskListPreferences").first())!._id);
    await f.t.mutation(internal.tasks.cleanupLegacyListOrder, { preferenceId });
    expect(await f.t.run((ctx) => ctx.db.query("taskListOrderEntries").take(1))).toEqual([]);
  });
  test("defaults lazily, persists a custom order, and keeps that order while field sorting", async () => {
    const f = await createAuthzFixture();
    const admin = f.asUser("adminA");
    const first = await admin.mutation(api.tasks.createJd, {
      companyId: f.companyA,
      title: "First task",
      recurrence: "daily",
      assigneeMembershipIds: [f.adminM],
    });
    const second = await admin.mutation(api.tasks.createJd, {
      companyId: f.companyA,
      title: "Second task",
      recurrence: "weekly",
      assigneeMembershipIds: [f.adminM],
    });

    await expect(admin.query(api.tasks.getListPreference, {
      companyId: f.companyA,
      taskType: "jd",
    })).resolves.toEqual({
      taskType: "jd",
      sort: { mode: "default" },
      customOrder: null,
      revision: 0,
      updatedAt: null,
    });

    const saved = await admin.mutation(api.tasks.saveListOrder, {
      companyId: f.companyA,
      taskType: "jd",
      orderedIds: [second, first],
      expectedRevision: 0,
    });
    expect(saved).toMatchObject({
      taskType: "jd",
      sort: { mode: "custom" },
      customOrder: [second, first],
      revision: 1,
    });

    const fieldSort = await admin.mutation(api.tasks.setListSort, {
      companyId: f.companyA,
      taskType: "jd",
      sort: { mode: "field", field: "code", direction: "asc" },
      expectedRevision: 1,
    });
    expect(fieldSort).toMatchObject({
      sort: { mode: "field", field: "code", direction: "asc" },
      customOrder: [second, first],
      revision: 2,
    });

    await expect(admin.query(api.tasks.getListPreference, {
      companyId: f.companyA,
      taskType: "jd",
    })).resolves.toMatchObject({
      sort: { mode: "field", field: "code", direction: "asc" },
      customOrder: [second, first],
      revision: 2,
    });
  });

  test("scopes preferences by user, company, and task type", async () => {
    const f = await createAuthzFixture();
    const adminA = f.asUser("adminA");
    const task = await adminA.mutation(api.tasks.createOneTime, {
      companyId: f.companyA,
      title: "Company A one-time task",
      priority: "high",
      assigneeMembershipIds: [f.adminM],
    });

    await adminA.mutation(api.tasks.saveListOrder, {
      companyId: f.companyA,
      taskType: "one_time",
      orderedIds: [task],
      expectedRevision: 0,
    });

    await expect(f.asUser("employeeA1").query(api.tasks.getListPreference, {
      companyId: f.companyA,
      taskType: "one_time",
    })).resolves.toMatchObject({ revision: 0, sort: { mode: "default" }, customOrder: null });
    await expect(adminA.query(api.tasks.getListPreference, {
      companyId: f.companyA,
      taskType: "jd",
    })).resolves.toMatchObject({ revision: 0, sort: { mode: "default" }, customOrder: null });
    await expect(f.asUser("adminB").query(api.tasks.getListPreference, {
      companyId: f.companyB,
      taskType: "one_time",
    })).resolves.toMatchObject({ revision: 0, sort: { mode: "default" }, customOrder: null });
  });

  test("validates the saved vector and rejects stale writes without changing state", async () => {
    const f = await createAuthzFixture();
    const adminA = f.asUser("adminA");
    const adminB = f.asUser("adminB");
    const jd = await adminA.mutation(api.tasks.createJd, {
      companyId: f.companyA,
      title: "Visible JD",
      recurrence: "daily",
      assigneeMembershipIds: [f.adminM],
    });
    const oneTime = await adminA.mutation(api.tasks.createOneTime, {
      companyId: f.companyA,
      title: "Wrong task type",
      priority: "low",
      assigneeMembershipIds: [f.adminM],
    });
    const foreign = await adminB.mutation(api.tasks.createJd, {
      companyId: f.companyB,
      title: "Foreign JD",
      recurrence: "daily",
      assigneeMembershipIds: [f.adminBM],
    });

    const initial = await adminA.mutation(api.tasks.saveListOrder, {
      companyId: f.companyA,
      taskType: "jd",
      orderedIds: [jd],
      expectedRevision: 0,
    });
    expect(initial.revision).toBe(1);

    await expect(adminA.mutation(api.tasks.setListSort, {
      companyId: f.companyA,
      taskType: "jd",
      sort: { mode: "field", field: "priority", direction: "asc" },
      expectedRevision: 1,
    })).rejects.toThrow("not available");
    await expect(adminA.mutation(api.tasks.saveListOrder, {
      companyId: f.companyA,
      taskType: "jd",
      orderedIds: [jd, jd],
      expectedRevision: 1,
    })).rejects.toThrow("duplicate");
    await expect(adminA.mutation(api.tasks.saveListOrder, {
      companyId: f.companyA,
      taskType: "jd",
      orderedIds: [oneTime],
      expectedRevision: 1,
    })).rejects.toThrow("Task not found");
    await expect(adminA.mutation(api.tasks.saveListOrder, {
      companyId: f.companyA,
      taskType: "jd",
      orderedIds: [foreign],
      expectedRevision: 1,
    })).rejects.toThrow("Task not found");
    await expect(adminA.mutation(api.tasks.saveListOrder, {
      companyId: f.companyA,
      taskType: "jd",
      orderedIds: Array.from({ length: 2_001 }, () => jd),
      expectedRevision: 1,
    })).rejects.toThrow("at most 2000");

    const firstWrite = await adminA.mutation(api.tasks.setListSort, {
      companyId: f.companyA,
      taskType: "jd",
      sort: { mode: "field", field: "title", direction: "asc" },
      expectedRevision: 1,
    });
    expect(firstWrite.revision).toBe(2);
    await expect(adminA.mutation(api.tasks.setListSort, {
      companyId: f.companyA,
      taskType: "jd",
      sort: { mode: "default" },
      expectedRevision: 1,
    })).rejects.toThrow("was updated");

    await expect(adminA.query(api.tasks.getListPreference, {
      companyId: f.companyA,
      taskType: "jd",
    })).resolves.toMatchObject({
      revision: 2,
      sort: { mode: "field", field: "title", direction: "asc" },
      customOrder: [jd],
    });
  });

  test("allows a visible read-only task member to organize a personal list", async () => {
    const f = await createAuthzFixture();
    const task = await f.asUser("adminA").mutation(api.tasks.createOneTime, {
      companyId: f.companyA,
      title: "Employee task",
      priority: "medium",
      assigneeMembershipIds: [f.employee1M],
    });
    await f.setRoleCapabilities(
      f.companyA,
      "Employee",
      defaultRoleCapabilities.Employee.filter((capability) => capability !== "tasks:one_time:update:self"),
    );

    await expect(f.asUser("employeeA1").mutation(api.tasks.saveListOrder, {
      companyId: f.companyA,
      taskType: "one_time",
      orderedIds: [task],
      expectedRevision: 0,
    })).resolves.toMatchObject({
      sort: { mode: "custom" },
      customOrder: [task],
      revision: 1,
    });

    await expect(f.asUser("inactiveA").query(api.tasks.getListPreference, {
      companyId: f.companyA,
      taskType: "one_time",
    })).rejects.toThrow("access to this company");
  });

  test("allows a manager to organize a task visible through a partial assignment scope", async () => {
    const f = await createAuthzFixture();
    const admin = f.asUser("adminA");
    const task = await admin.mutation(api.tasks.createJd, {
      companyId: f.companyA,
      title: "Shared scoped task",
      recurrence: "daily",
      assigneeMembershipIds: [f.employee1M, f.employee2M],
    });
    const hiddenTask = await admin.mutation(api.tasks.createJd, {
      companyId: f.companyA,
      title: "Unmanaged task",
      recurrence: "daily",
      assigneeMembershipIds: [f.employee2M],
    });

    await expect(f.asUser("managerA").mutation(api.tasks.saveListOrder, {
      companyId: f.companyA,
      taskType: "jd",
      orderedIds: [hiddenTask],
      expectedRevision: 0,
    })).rejects.toThrow("Task not found");

    await expect(f.asUser("managerA").mutation(api.tasks.saveListOrder, {
      companyId: f.companyA,
      taskType: "jd",
      orderedIds: [task],
      expectedRevision: 0,
    })).resolves.toMatchObject({
      sort: { mode: "custom" },
      customOrder: [task],
      revision: 1,
    });
  });
});
