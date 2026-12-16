/// <reference types="vite/client" />

import { beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { createAuthzFixture } from "./authz.fixture";
import { defaultRoleCapabilities } from "../src/lib/permissions";

describe("task authorization hardening", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  test("Employee cannot delete assigned JD or one-time task", async () => {
    const f = await createAuthzFixture();

    const jdTaskId = await f.asUser("adminA").mutation(api.tasks.createJd, {
      companyId: f.companyA,
      title: "Clean Kitchen",
      recurrence: "daily",
      assigneeMembershipIds: [f.employee1M],
    });

    const oneTimeTaskId = await f.asUser("adminA").mutation(api.tasks.createOneTime, {
      companyId: f.companyA,
      title: "File taxes",
      priority: "medium",
      dueDate: Date.now() + 86_400_000,
      assigneeMembershipIds: [f.employee1M],
    });

    await expect(
      f.asUser("employeeA1").mutation(api.tasks.updateJdFields, {
        companyId: f.companyA,
        taskId: jdTaskId,
        notes: "Started cleaning",
      })
    ).resolves.toBeNull();

    await expect(
      f.asUser("employeeA1").mutation(api.tasks.deleteJd, {
        companyId: f.companyA,
        taskId: jdTaskId,
      })
    ).rejects.toThrow("You do not have access to delete this task.");

    await expect(
      f.asUser("employeeA1").mutation(api.tasks.deleteOneTime, {
        companyId: f.companyA,
        taskId: oneTimeTaskId,
      })
    ).rejects.toThrow("You do not have access to delete this task.");
  });

  test("Attachment cannot be claimed twice or across companies", async () => {
    const f = await createAuthzFixture();

    const jdTaskId = await f.asUser("adminA").mutation(api.tasks.createJd, {
      companyId: f.companyA,
      title: "Daily Audit",
      recurrence: "daily",
      assigneeMembershipIds: [f.adminM],
    });

    const jdTaskBId = await f.asUser("adminB").mutation(api.tasks.createJd, {
      companyId: f.companyB,
      title: "Company B Task",
      recurrence: "daily",
      assigneeMembershipIds: [f.adminBM],
    });

    const storageId = await f.t.run(async (ctx) => {
      return await ctx.storage.store(new Blob(["test-attachment-content"], { type: "text/plain" }));
    });

    await expect(
      f.asUser("adminA").mutation(api.tasks.addAttachment, {
        companyId: f.companyA,
        taskType: "jd",
        taskId: jdTaskId,
        storageId,
        fileName: "audit.txt",
        contentType: "text/plain",
        size: 23,
      })
    ).resolves.toBeDefined();

    await expect(
      f.asUser("adminA").mutation(api.tasks.addAttachment, {
        companyId: f.companyA,
        taskType: "jd",
        taskId: jdTaskId,
        storageId,
        fileName: "duplicate.txt",
        contentType: "text/plain",
        size: 23,
      })
    ).rejects.toThrow("This file is already attached.");

    await expect(
      f.asUser("adminB").mutation(api.tasks.addAttachment, {
        companyId: f.companyB,
        taskType: "jd",
        taskId: jdTaskBId,
        storageId,
        fileName: "cross-company-stolen.txt",
        contentType: "text/plain",
        size: 23,
      })
    ).rejects.toThrow("This file is already attached.");
  });

  test("a blob reserved by an upload claim cannot be attached without that claim", async () => {
    const f = await createAuthzFixture();

    const jdTaskId = await f.asUser("adminA").mutation(api.tasks.createJd, {
      companyId: f.companyA,
      title: "Reserved upload target",
      recurrence: "daily",
      assigneeMembershipIds: [f.adminM],
    });
    const { claimId } = await f.asUser("adminA").mutation(api.tasks.generateAttachmentUploadUrl, { companyId: f.companyA });
    const storageId = await f.t.run(async (ctx) => ctx.storage.store(new Blob(["reserved"], { type: "text/plain" })));
    await f.asUser("adminA").mutation(api.tasks.bindUploadClaim, { companyId: f.companyA, claimId, storageId });

    await expect(
      f.asUser("adminA").mutation(api.tasks.addAttachment, {
        companyId: f.companyA,
        taskType: "jd",
        taskId: jdTaskId,
        storageId,
        fileName: "reserved.txt",
        contentType: "text/plain",
        size: 8,
      })
    ).rejects.toThrow("This file is already attached.");

    await f.asUser("adminA").mutation(api.tasks.addAttachment, {
      companyId: f.companyA,
      taskType: "jd",
      taskId: jdTaskId,
      storageId,
      fileName: "reserved.txt",
      contentType: "text/plain",
      size: 8,
      claimId,
    });
    expect(await f.t.run(async (ctx) => ctx.db.get(claimId))).toBeNull();
  });

  test("Upload claims bind a single blob and gate orphan cleanup", async () => {
    const f = await createAuthzFixture();

    const { claimId } = await f.asUser("adminA").mutation(api.tasks.generateAttachmentUploadUrl, { companyId: f.companyA });
    const storageId = await f.t.run(async (ctx) => ctx.storage.store(new Blob(["orphan"], { type: "text/plain" })));

    await expect(
      f.asUser("adminB").mutation(api.tasks.bindUploadClaim, { companyId: f.companyB, claimId, storageId })
    ).rejects.toThrow("Upload claim not found.");
    await expect(
      f.asUser("adminB").mutation(api.tasks.deleteOrphanedUpload, { companyId: f.companyB, claimId })
    ).rejects.toThrow("Upload claim not found.");

    await expect(
      f.asUser("adminA").mutation(api.tasks.bindUploadClaim, { companyId: f.companyA, claimId, storageId })
    ).resolves.toBeNull();
    const otherStorageId = await f.t.run(async (ctx) => ctx.storage.store(new Blob(["other"], { type: "text/plain" })));
    await expect(
      f.asUser("adminA").mutation(api.tasks.bindUploadClaim, { companyId: f.companyA, claimId, storageId: otherStorageId })
    ).rejects.toThrow("Upload claim is already bound.");
    await expect(
      f.asUser("adminA").mutation(api.tasks.deleteOrphanedUpload, { companyId: f.companyA, claimId })
    ).resolves.toBeNull();
    expect(await f.t.run(async (ctx) => ctx.db.system.get("_storage", storageId))).toBeNull();
    expect(await f.t.run(async (ctx) => ctx.db.get(claimId))).toBeNull();
    expect(await f.t.run(async (ctx) => ctx.db.system.get("_storage", otherStorageId))).not.toBeNull();
  });

  test("Orphan cleanup deletes only the claim's bound blob and never a referenced one", async () => {
    const f = await createAuthzFixture();

    const { claimId } = await f.asUser("adminA").mutation(api.tasks.generateAttachmentUploadUrl, { companyId: f.companyA });
    const storageId = await f.t.run(async (ctx) => ctx.storage.store(new Blob(["late-bind"], { type: "text/plain" })));

    await expect(
      f.asUser("adminA").mutation(api.tasks.deleteOrphanedUpload, { companyId: f.companyA, claimId })
    ).resolves.toBeNull();
    expect(await f.t.run(async (ctx) => ctx.db.get(claimId))).toBeNull();
    expect(await f.t.run(async (ctx) => ctx.db.system.get("_storage", storageId))).not.toBeNull();

    const jdTaskId = await f.asUser("adminA").mutation(api.tasks.createJd, {
      companyId: f.companyA,
      title: "Attach target",
      recurrence: "daily",
      assigneeMembershipIds: [f.adminM],
    });
    const attachedStorageId = await f.t.run(async (ctx) => ctx.storage.store(new Blob(["attached"], { type: "text/plain" })));
    await f.asUser("adminA").mutation(api.tasks.addAttachment, {
      companyId: f.companyA,
      taskType: "jd",
      taskId: jdTaskId,
      storageId: attachedStorageId,
      fileName: "attached.txt",
      contentType: "text/plain",
      size: 8,
    });
    const attachedClaimId = await f.t.run(async (ctx) =>
      ctx.db.insert("taskUploadClaims", { companyId: f.companyA, membershipId: f.adminM, storageId: attachedStorageId, createdAt: Date.now() })
    );
    await expect(
      f.asUser("adminA").mutation(api.tasks.deleteOrphanedUpload, { companyId: f.companyA, claimId: attachedClaimId })
    ).resolves.toBeNull();
    expect(await f.t.run(async (ctx) => ctx.db.system.get("_storage", attachedStorageId))).not.toBeNull();
  });

  test("Attachment deletion distinguishes own attachment from moderation", async () => {
    const f = await createAuthzFixture();

    const taskId = await f.asUser("adminA").mutation(api.tasks.createOneTime, {
      companyId: f.companyA,
      title: "Task with attachments",
      priority: "low",
      assigneeMembershipIds: [f.employee1M],
    });

    const storageId1 = await f.t.run(async (ctx) => {
      return await ctx.storage.store(new Blob(["emp1-file"], { type: "text/plain" }));
    });
    const storageId2 = await f.t.run(async (ctx) => {
      return await ctx.storage.store(new Blob(["admin-file"], { type: "text/plain" }));
    });

    const emp1AttachmentId = await f.asUser("employeeA1").mutation(api.tasks.addAttachment, {
      companyId: f.companyA,
      taskType: "one_time",
      taskId,
      storageId: storageId1,
      fileName: "emp1.txt",
      contentType: "text/plain",
      size: 9,
    });

    const adminAttachmentId = await f.asUser("adminA").mutation(api.tasks.addAttachment, {
      companyId: f.companyA,
      taskType: "one_time",
      taskId,
      storageId: storageId2,
      fileName: "admin.txt",
      contentType: "text/plain",
      size: 10,
    });

    await expect(
      f.asUser("employeeA1").mutation(api.tasks.deleteAttachment, {
        companyId: f.companyA,
        attachmentId: emp1AttachmentId,
      })
    ).rejects.toThrow("You do not have access to delete this attachment.");

    await f.setRoleCapabilities(f.companyA, "Employee", [...defaultRoleCapabilities.Employee, "tasks:attachment:delete:own"]);

    await expect(
      f.asUser("employeeA1").mutation(api.tasks.deleteAttachment, {
        companyId: f.companyA,
        attachmentId: emp1AttachmentId,
      })
    ).resolves.toBeNull();

    await expect(
      f.asUser("employeeA1").mutation(api.tasks.deleteAttachment, {
        companyId: f.companyA,
        attachmentId: adminAttachmentId,
      })
    ).rejects.toThrow("You do not have access to moderate attachments.");

    await expect(
      f.asUser("managerA").mutation(api.tasks.deleteAttachment, {
        companyId: f.companyA,
        attachmentId: adminAttachmentId,
      })
    ).resolves.toBeNull();
  });

  test("Export requires export capability and redacts unmanaged co-assignees", async () => {
    const f = await createAuthzFixture();

    await f.asUser("adminA").mutation(api.tasks.createJd, {
      companyId: f.companyA,
      title: "Shared Project",
      recurrence: "weekly",
      assigneeMembershipIds: [f.employee1M, f.employee2M],
    });

    await expect(
      f.asUser("employeeA1").query(api.tasks.exportRows, {
        companyId: f.companyA,
        kind: "jd",
        paginationOpts: { cursor: null, numItems: 50 },
      })
    ).rejects.toThrow("You do not have access to do that.");

    const exportResult = await f.asUser("managerA").query(api.tasks.exportRows, {
      companyId: f.companyA,
      kind: "jd",
      paginationOpts: { cursor: null, numItems: 50 },
    });
    expect(exportResult.page.length).toBe(1);
    const row = exportResult.page[0];
    expect(row.assigneeEmails).toContain("employeea1@example.com");
    expect(row.assigneeEmails).not.toContain("employeea2@example.com");
  });

  test("Task rows and detail return server-computed canUpdate and canDelete flags", async () => {
    const f = await createAuthzFixture();

    const jdTaskId = await f.asUser("adminA").mutation(api.tasks.createJd, {
      companyId: f.companyA,
      title: "Daily Store Check",
      recurrence: "daily",
      assigneeMembershipIds: [f.employee1M],
    });

    const oneTimeTaskId = await f.asUser("adminA").mutation(api.tasks.createOneTime, {
      companyId: f.companyA,
      title: "Fix lighting",
      priority: "high",
      assigneeMembershipIds: [f.employee1M],
    });

    const empJdDetail = await f.asUser("employeeA1").query(api.tasks.getJd, {
      companyId: f.companyA,
      taskId: jdTaskId,
    });
    expect(empJdDetail.canUpdate).toBe(true);
    expect(empJdDetail.canDelete).toBe(false);

    const empJdRows = await f.asUser("employeeA1").query(api.tasks.listJdRows, {
      companyId: f.companyA,
      paginationOpts: { cursor: null, numItems: 10 },
    });
    const empJdRow = empJdRows.page.find((r) => r._id === jdTaskId);
    expect(empJdRow?.canUpdate).toBe(true);
    expect(empJdRow?.canDelete).toBe(false);

    const empOneTimeDetail = await f.asUser("employeeA1").query(api.tasks.getOneTime, {
      companyId: f.companyA,
      taskId: oneTimeTaskId,
    });
    expect(empOneTimeDetail.canUpdate).toBe(true);
    expect(empOneTimeDetail.canDelete).toBe(false);

    const empOneTimeRows = await f.asUser("employeeA1").query(api.tasks.listOneTimeRows, {
      companyId: f.companyA,
      paginationOpts: { cursor: null, numItems: 10 },
    });
    const empOneTimeRow = empOneTimeRows.page.find((r) => r._id === oneTimeTaskId);
    expect(empOneTimeRow?.canUpdate).toBe(true);
    expect(empOneTimeRow?.canDelete).toBe(false);

    const adminJdDetail = await f.asUser("adminA").query(api.tasks.getJd, {
      companyId: f.companyA,
      taskId: jdTaskId,
    });
    expect(adminJdDetail.canUpdate).toBe(true);
    expect(adminJdDetail.canDelete).toBe(true);

    const adminJdRows = await f.asUser("adminA").query(api.tasks.listJdRows, {
      companyId: f.companyA,
      paginationOpts: { cursor: null, numItems: 10 },
    });
    const adminJdRow = adminJdRows.page.find((r) => r._id === jdTaskId);
    expect(adminJdRow?.canUpdate).toBe(true);
    expect(adminJdRow?.canDelete).toBe(true);
  });

  test("shared tasks filter assignees through caller's permitted scope in list and detail queries", async () => {
    const f = await createAuthzFixture();

    const jdTaskId = await f.asUser("adminA").mutation(api.tasks.createJd, {
      companyId: f.companyA,
      title: "Shared Kitchen Duty",
      recurrence: "daily",
      assigneeMembershipIds: [f.employee1M, f.employee2M],
    });

    const oneTimeTaskId = await f.asUser("adminA").mutation(api.tasks.createOneTime, {
      companyId: f.companyA,
      title: "Shared Sprint Review",
      priority: "medium",
      dueDate: Date.now() + 86_400_000,
      assigneeMembershipIds: [f.employee1M, f.employee2M],
    });

    const managerJdDetail = await f.asUser("managerA").query(api.tasks.getJd, {
      companyId: f.companyA,
      taskId: jdTaskId,
    });
    expect(managerJdDetail.task.assignees).toHaveLength(1);
    expect(managerJdDetail.task.assignees[0].membership._id).toBe(f.employee1M);
    expect(managerJdDetail.task.assignees.some((a) => a.membership._id === f.employee2M)).toBe(false);

    const managerJdRows = await f.asUser("managerA").query(api.tasks.listJdRows, {
      companyId: f.companyA,
      paginationOpts: { cursor: null, numItems: 10 },
    });
    const managerJdRow = managerJdRows.page.find((r) => r._id === jdTaskId);
    expect(managerJdRow).toBeDefined();
    expect(managerJdRow?.assignees).toHaveLength(1);
    expect(managerJdRow?.assignees[0].membership._id).toBe(f.employee1M);
    expect(managerJdRow?.assignees.some((a) => a.membership._id === f.employee2M)).toBe(false);

    const managerOneTimeDetail = await f.asUser("managerA").query(api.tasks.getOneTime, {
      companyId: f.companyA,
      taskId: oneTimeTaskId,
    });
    expect(managerOneTimeDetail.task.assignees).toHaveLength(1);
    expect(managerOneTimeDetail.task.assignees[0].membership._id).toBe(f.employee1M);
    expect(managerOneTimeDetail.task.assignees.some((a) => a.membership._id === f.employee2M)).toBe(false);

    const managerOneTimeRows = await f.asUser("managerA").query(api.tasks.listOneTimeRows, {
      companyId: f.companyA,
      paginationOpts: { cursor: null, numItems: 10 },
    });
    const managerOneTimeRow = managerOneTimeRows.page.find((r) => r._id === oneTimeTaskId);
    expect(managerOneTimeRow).toBeDefined();
    expect(managerOneTimeRow?.assignees).toHaveLength(1);
    expect(managerOneTimeRow?.assignees[0].membership._id).toBe(f.employee1M);
    expect(managerOneTimeRow?.assignees.some((a) => a.membership._id === f.employee2M)).toBe(false);

    const adminJdDetail = await f.asUser("adminA").query(api.tasks.getJd, {
      companyId: f.companyA,
      taskId: jdTaskId,
    });
    expect(adminJdDetail.task.assignees).toHaveLength(2);

    const adminOneTimeDetail = await f.asUser("adminA").query(api.tasks.getOneTime, {
      companyId: f.companyA,
      taskId: oneTimeTaskId,
    });
    expect(adminOneTimeDetail.task.assignees).toHaveLength(2);

    const emp1JdDetail = await f.asUser("employeeA1").query(api.tasks.getJd, {
      companyId: f.companyA,
      taskId: jdTaskId,
    });
    expect(emp1JdDetail.task.assignees).toHaveLength(1);
    expect(emp1JdDetail.task.assignees[0].membership._id).toBe(f.employee1M);

    const emp2JdDetail = await f.asUser("employeeA2").query(api.tasks.getJd, {
      companyId: f.companyA,
      taskId: jdTaskId,
    });
    expect(emp2JdDetail.task.assignees).toHaveLength(1);
    expect(emp2JdDetail.task.assignees[0].membership._id).toBe(f.employee2M);
  });

  test.each([
    ["full edit by admin", "adminA", api.tasks.updateOneTime],
    ["partial edit by permitted manager", "managerA", api.tasks.updateOneTimeFields],
  ] as const)("rescheduling overdue one-time tasks restores their prior status: %s", async (_label, actor, update) => {
    const f = await createAuthzFixture();
    const admin = f.asUser("adminA");
    const editor = f.asUser(actor);
    const employee = f.asUser("employeeA1");
    const pastDueDate = Date.now() - 86_400_000;
    const futureDueDate = Date.now() + 86_400_000;

    for (const status of ["due", "in_progress"] as const) {
      const fields = { companyId: f.companyA, title: "Reschedule task", priority: "medium" as const, assigneeMembershipIds: [f.employee1M] };
      const taskId = await admin.mutation(api.tasks.createOneTime, { ...fields, dueDate: futureDueDate });
      await employee.mutation(api.tasks.updateOneTimeStatus, { companyId: f.companyA, taskId, status });
      await editor.mutation(update, { ...fields, taskId, dueDate: pastDueDate });
      await editor.mutation(api.tasks.updateOneTimeFields, { companyId: f.companyA, taskId, notes: "Still overdue" });
      const overdue = await admin.query(api.tasks.getOneTime, { companyId: f.companyA, taskId });
      expect(overdue.task.state.rawStatus).toBe("overdue");
      expect(overdue.task.overdueAt).toBeDefined();
      await expect(employee.mutation(api.tasks.updateOneTimeStatus, { status: "completed", companyId: f.companyA, taskId })).rejects.toThrow(/Overdue tasks are locked/);

      await editor.mutation(update, { ...fields, taskId, dueDate: futureDueDate });
      const restored = await admin.query(api.tasks.getOneTime, { companyId: f.companyA, taskId });
      expect(restored.task.state).toMatchObject({ rawStatus: status, isOverdue: false });
      expect(restored.task.overdueAt).toBeUndefined();
      await expect(employee.mutation(api.tasks.updateOneTimeStatus, { status: "completed", companyId: f.companyA, taskId })).resolves.toBeNull();
    }
  });

  test.each([
    ["full edit", api.tasks.updateOneTime],
    ["partial edit", api.tasks.updateOneTimeFields],
  ] as const)("due-date edits preserve non-overdue one-time statuses and completion details: %s", async (_label, update) => {
    const f = await createAuthzFixture();
    const admin = f.asUser("adminA");
    const futureDueDate = Date.now() + 86_400_000;

    for (const status of ["due", "in_progress", "completed"] as const) {
      const fields = { companyId: f.companyA, title: "Keep status", priority: "medium" as const, assigneeMembershipIds: [f.employee1M] };
      const taskId = await admin.mutation(api.tasks.createOneTime, { ...fields, dueDate: futureDueDate });
      await admin.mutation(api.tasks.updateOneTimeStatus, { companyId: f.companyA, taskId, status });
      const before = await admin.query(api.tasks.getOneTime, { companyId: f.companyA, taskId });
      const dueDate = status === "completed" ? Date.now() - 86_400_000 : futureDueDate + 86_400_000;
      await admin.mutation(update, { ...fields, taskId, dueDate });
      const after = await admin.query(api.tasks.getOneTime, { companyId: f.companyA, taskId });
      expect(after.task.state).toMatchObject({ rawStatus: status, isOverdue: false });
      expect(after.task.completedAt).toBe(before.task.completedAt);
      expect(after.task.completedByMembershipId).toBe(before.task.completedByMembershipId);
    }
  });

  test("assignees can update task status without update capabilities", async () => {
    const f = await createAuthzFixture();

    const jdTaskId = await f.asUser("adminA").mutation(api.tasks.createJd, {
      companyId: f.companyA,
      title: "Daily Standup",
      recurrence: "daily",
      assigneeMembershipIds: [f.employee1M],
    });
    const oneTimeTaskId = await f.asUser("adminA").mutation(api.tasks.createOneTime, {
      companyId: f.companyA,
      title: "File paperwork",
      priority: "medium",
      assigneeMembershipIds: [f.employee1M],
    });

    await f.setRoleCapabilities(f.companyA, "Employee", [
      "tasks:jd:view:self",
      "tasks:one_time:view:self",
    ]);

    const employee = f.asUser("employeeA1");
    await expect(employee.mutation(api.tasks.updateJdStatus, { companyId: f.companyA, taskId: jdTaskId, status: "in_progress" })).resolves.toBeNull();
    await expect(employee.mutation(api.tasks.updateJdStatus, { status: "completed", companyId: f.companyA, taskId: jdTaskId })).resolves.toBeNull();
    await expect(employee.mutation(api.tasks.updateOneTimeStatus, { companyId: f.companyA, taskId: oneTimeTaskId, status: "in_progress" })).resolves.toBeNull();
    await expect(employee.mutation(api.tasks.updateOneTimeStatus, { status: "completed", companyId: f.companyA, taskId: oneTimeTaskId })).resolves.toBeNull();
  });

  test("status updates stay closed to non-assignees without update access", async () => {
    const f = await createAuthzFixture();

    const jdTaskId = await f.asUser("adminA").mutation(api.tasks.createJd, {
      companyId: f.companyA,
      title: "Daily Standup",
      recurrence: "daily",
      assigneeMembershipIds: [f.employee1M],
    });
    const oneTimeTaskId = await f.asUser("adminA").mutation(api.tasks.createOneTime, {
      companyId: f.companyA,
      title: "File paperwork",
      priority: "medium",
      assigneeMembershipIds: [f.employee1M],
    });
    const unassignedTaskId = await f.t.run(async (ctx) =>
      ctx.db.insert("oneTimeTasks", {
        companyId: f.companyA,
        reference: "TSK-900",
        title: "Legacy unassigned",
        priority: "low",
        status: "due",
        assigneeMembershipIds: [],
        createdByMembershipId: f.adminM,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    );

    const other = f.asUser("employeeA2");
    await expect(other.mutation(api.tasks.updateJdStatus, { companyId: f.companyA, taskId: jdTaskId, status: "in_progress" })).rejects.toThrow("You cannot update this task.");
    await expect(other.mutation(api.tasks.updateOneTimeStatus, { companyId: f.companyA, taskId: oneTimeTaskId, status: "completed" })).rejects.toThrow("You cannot update this task.");
    await expect(other.mutation(api.tasks.updateOneTimeStatus, { status: "completed", companyId: f.companyA, taskId: oneTimeTaskId })).rejects.toThrow("You cannot update this task.");
    await expect(other.mutation(api.tasks.updateOneTimeStatus, { companyId: f.companyA, taskId: unassignedTaskId, status: "completed" })).rejects.toThrow("You cannot update this task.");

    await expect(f.asUser("adminA").mutation(api.tasks.updateJdStatus, { companyId: f.companyA, taskId: jdTaskId, status: "completed" })).resolves.toBeNull();
    await expect(f.asUser("adminA").mutation(api.tasks.updateOneTimeStatus, { companyId: f.companyA, taskId: unassignedTaskId, status: "completed" })).resolves.toBeNull();
  });
});

