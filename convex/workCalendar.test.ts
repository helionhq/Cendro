/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { buildWorkCalendar, maxHolidaySpanDays } from "./workCalendar";

const modules = import.meta.glob("./**/*.ts");

function identity(key: string, email = `${key}@example.com`) {
  return { tokenIdentifier: `clerk|${key}`, subject: key, issuer: "https://clerk.test", email, name: key };
}

function utc(year: number, month: number, day: number, hour = 0, minute = 0) {
  return Date.UTC(year, month - 1, day, hour, minute);
}

async function seedCompany(timeZone = "UTC") {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const companyId = await ctx.db.insert("companies", { name: "Acme", timeZone, createdAt: now });
    const adminUserId = await ctx.db.insert("appUsers", { clerkSubject: "clerk|admin", email: "admin@example.com", firstName: "Admin", secondName: "", createdAt: now, updatedAt: now });
    const adminMembershipId = await ctx.db.insert("companyMemberships", { companyId, userId: adminUserId, role: "Admin", active: true, createdAt: now, updatedAt: now });
    const employeeUserId = await ctx.db.insert("appUsers", { clerkSubject: "clerk|employee", email: "employee@example.com", firstName: "Employee", secondName: "", createdAt: now, updatedAt: now });
    const employeeMembershipId = await ctx.db.insert("companyMemberships", { companyId, userId: employeeUserId, role: "Employee", active: true, createdAt: now, updatedAt: now });
    return { companyId, adminMembershipId, employeeMembershipId };
  });
  return { t, ...ids };
}

async function missedCycleStarts(t: Awaited<ReturnType<typeof seedCompany>>["t"], taskId: Id<"jdTasks">) {
  const records = await t.run(async (ctx) =>
    await ctx.db.query("jdTaskCycleRecords").withIndex("by_task_and_cycleStart", (q) => q.eq("jdTaskId", taskId)).collect()
  );
  return records.map((record) => record.cycleStart).sort();
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("work calendar settings", () => {
  test("defaults to Monday through Saturday with no holidays", async () => {
    const { t, companyId } = await seedCompany();
    const calendar = await t.withIdentity(identity("admin")).query(api.workCalendar.get, { companyId });
    expect(calendar.workingDays).toEqual([1, 2, 3, 4, 5, 6]);
    expect(calendar.holidays).toEqual([]);
  });

  test("admin can set working days and manage holidays; employee cannot", async () => {
    const { t, companyId } = await seedCompany();
    await t.withIdentity(identity("admin")).mutation(api.workCalendar.setWorkingDays, { companyId, workingDays: [0, 1, 2, 3, 4, 5] });
    const holidayId = await t.withIdentity(identity("admin")).mutation(api.workCalendar.addHoliday, { companyId, name: "Office closed", startDate: "2026-12-24", endDate: "2026-12-31" });

    const calendar = await t.withIdentity(identity("admin")).query(api.workCalendar.get, { companyId });
    expect(calendar.workingDays).toEqual([0, 1, 2, 3, 4, 5]);
    expect(calendar.holidays).toEqual([{ _id: holidayId, name: "Office closed", startDate: "2026-12-24", endDate: "2026-12-31", recursYearly: false }]);

    await t.withIdentity(identity("admin")).mutation(api.workCalendar.removeHoliday, { companyId, holidayId });
    expect((await t.withIdentity(identity("admin")).query(api.workCalendar.get, { companyId })).holidays).toEqual([]);

    await expect(
      t.withIdentity(identity("employee")).mutation(api.workCalendar.setWorkingDays, { companyId, workingDays: [1] })
    ).rejects.toThrow();
    await expect(
      t.withIdentity(identity("employee")).mutation(api.workCalendar.addHoliday, { companyId, name: "Nope", startDate: "2026-01-01", endDate: "2026-01-01" })
    ).rejects.toThrow();
    await expect(
      t.withIdentity(identity("admin")).mutation(api.workCalendar.setWorkingDays, { companyId, workingDays: [] })
    ).rejects.toThrow();
  });

  test("updateHoliday edits fields and normalizes a reversed one-time range", async () => {
    const { t, companyId } = await seedCompany();
    const holidayId = await t.withIdentity(identity("admin")).mutation(api.workCalendar.addHoliday, { companyId, name: "Office closed", startDate: "2026-12-24", endDate: "2026-12-24" });

    await t.withIdentity(identity("admin")).mutation(api.workCalendar.updateHoliday, { companyId, holidayId, name: "Winter break", startDate: "2026-12-31", endDate: "2026-12-24", recursYearly: false });
    let calendar = await t.withIdentity(identity("admin")).query(api.workCalendar.get, { companyId });
    expect(calendar.holidays).toEqual([{ _id: holidayId, name: "Winter break", startDate: "2026-12-24", endDate: "2026-12-31", recursYearly: false }]);

    await t.withIdentity(identity("admin")).mutation(api.workCalendar.updateHoliday, { companyId, holidayId, name: "Winter break", startDate: "2026-12-24", endDate: "2026-01-06", recursYearly: true });
    calendar = await t.withIdentity(identity("admin")).query(api.workCalendar.get, { companyId });
    expect(calendar.holidays).toEqual([{ _id: holidayId, name: "Winter break", startDate: "2026-12-24", endDate: "2026-01-06", recursYearly: true }]);

    await expect(
      t.withIdentity(identity("employee")).mutation(api.workCalendar.updateHoliday, { companyId, holidayId, name: "Nope", startDate: "2026-01-01", endDate: "2026-01-01" })
    ).rejects.toThrow();
    await expect(
      t.withIdentity(identity("admin")).mutation(api.workCalendar.updateHoliday, { companyId, holidayId, name: "Too long", startDate: "2026-01-01", endDate: "2028-01-01" })
    ).rejects.toThrow();

    const otherHolidayId = await t.run(async (ctx) => {
      const otherCompanyId = await ctx.db.insert("companies", { name: "Other", timeZone: "UTC", createdAt: Date.now() });
      return await ctx.db.insert("companyHolidays", { companyId: otherCompanyId, name: "Theirs", startDate: "2026-01-01", endDate: "2026-01-01", recursYearly: false, createdAt: Date.now() });
    });
    await expect(
      t.withIdentity(identity("admin")).mutation(api.workCalendar.updateHoliday, { companyId, holidayId: otherHolidayId, name: "Other company", startDate: "2026-01-01", endDate: "2026-01-01" })
    ).rejects.toThrow();
  });
});

describe("JD tasks on a work calendar", () => {
  test("daily task skips Sundays: no missed occurrence and no overdue record for the off day", async () => {
    vi.setSystemTime(utc(2026, 1, 2, 12));
    const { t, companyId, adminMembershipId } = await seedCompany();
    const taskId = await t.withIdentity(identity("admin")).mutation(api.tasks.createJd, { companyId, title: "Daily check", description: "", recurrence: "daily", assigneeMembershipIds: [adminMembershipId] });

    vi.setSystemTime(utc(2026, 1, 5, 12));
    await t.mutation(internal.tasks.recordMissedJdCyclesBatch, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(await missedCycleStarts(t, taskId)).toEqual([utc(2026, 1, 2), utc(2026, 1, 3)]);
  });

  test("every-other-day task skips a non-working due date and keeps its two-day cadence", async () => {
    vi.setSystemTime(utc(2026, 1, 1, 12));
    const { t, companyId, adminMembershipId } = await seedCompany();
    const taskId = await t.withIdentity(identity("admin")).mutation(api.tasks.createJd, { companyId, title: "Alternate check", description: "", recurrence: "every_other_day", assigneeMembershipIds: [adminMembershipId] });

    vi.setSystemTime(utc(2026, 1, 7, 12));
    await t.mutation(internal.tasks.recordMissedJdCyclesBatch, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(await missedCycleStarts(t, taskId)).toEqual([utc(2026, 1, 1), utc(2026, 1, 5)]);
  });

  test("weekly task due on Sunday is due at the end of the next working day", async () => {
    vi.setSystemTime(utc(2026, 1, 22, 12));
    const { t, companyId, adminMembershipId } = await seedCompany();
    const taskId = await t.withIdentity(identity("admin")).mutation(api.tasks.createJd, { companyId, title: "Weekly review", description: "", recurrence: "weekly", assigneeMembershipIds: [adminMembershipId] });

    const detail = await t.withIdentity(identity("admin")).query(api.tasks.getJd, { companyId, taskId });
    expect(detail.task.state.currentCycleStart).toBe(utc(2026, 1, 19));
    expect(detail.task.state.dueAt).toBe(utc(2026, 1, 27));

    vi.setSystemTime(utc(2026, 1, 26, 12));
    const pending = await t.withIdentity(identity("admin")).query(api.tasks.getJd, { companyId, taskId });
    expect(pending.task.state.currentCycleStart).toBe(utc(2026, 1, 19));
    expect(pending.task.state.dueAt).toBe(utc(2026, 1, 27));
    await t.mutation(internal.tasks.recordMissedJdCyclesBatch, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await missedCycleStarts(t, taskId)).toEqual([]);

    vi.setSystemTime(utc(2026, 1, 27, 12));
    await t.mutation(internal.tasks.recordMissedJdCyclesBatch, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const records = await t.run(async (ctx) =>
      await ctx.db.query("jdTaskCycleRecords").withIndex("by_task_and_cycleStart", (q) => q.eq("jdTaskId", taskId)).collect()
    );
    expect(records).toMatchObject([{ cycleStart: utc(2026, 1, 19), cycleEnd: utc(2026, 1, 27), status: "missed" }]);
  });

  test("a holiday moves the shifted due date further to the next working day", async () => {
    vi.setSystemTime(utc(2026, 1, 22, 12));
    const { t, companyId, adminMembershipId } = await seedCompany();
    const taskId = await t.withIdentity(identity("admin")).mutation(api.tasks.createJd, { companyId, title: "Weekly review", description: "", recurrence: "weekly", assigneeMembershipIds: [adminMembershipId] });
    await t.withIdentity(identity("admin")).mutation(api.workCalendar.addHoliday, { companyId, name: "Founders' day", startDate: "2026-01-26", endDate: "2026-01-26" });

    const detail = await t.withIdentity(identity("admin")).query(api.tasks.getJd, { companyId, taskId });
    expect(detail.task.state.dueAt).toBe(utc(2026, 1, 28));
  });

  test("completing while a shifted deadline is pending counts toward that occurrence", async () => {
    vi.setSystemTime(utc(2026, 1, 22, 12));
    const { t, companyId, adminMembershipId } = await seedCompany();
    const taskId = await t.withIdentity(identity("admin")).mutation(api.tasks.createJd, { companyId, title: "Weekly review", description: "", recurrence: "weekly", assigneeMembershipIds: [adminMembershipId] });

    vi.setSystemTime(utc(2026, 1, 26, 12));
    await t.withIdentity(identity("admin")).mutation(api.tasks.updateJdStatus, { status: "completed", companyId, taskId });
    const completions = await t.run(async (ctx) =>
      await ctx.db.query("jdTaskCompletions").withIndex("by_task_and_cycleStart", (q) => q.eq("jdTaskId", taskId)).collect()
    );
    expect(completions).toMatchObject([{ cycleStart: utc(2026, 1, 19), cycleEnd: utc(2026, 1, 27) }]);

    vi.setSystemTime(utc(2026, 1, 27, 12));
    await t.mutation(internal.tasks.recordMissedJdCyclesBatch, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await missedCycleStarts(t, taskId)).toEqual([]);
  });

  test("completing during a closure that spans several cycles credits the earliest open occurrence", async () => {
    vi.setSystemTime(utc(2026, 1, 22, 12));
    const { t, companyId, adminMembershipId } = await seedCompany();
    const taskId = await t.withIdentity(identity("admin")).mutation(api.tasks.createJd, { companyId, title: "Weekly review", description: "", recurrence: "weekly", assigneeMembershipIds: [adminMembershipId] });
    await t.withIdentity(identity("admin")).mutation(api.workCalendar.addHoliday, { companyId, name: "Shutdown", startDate: "2026-01-26", endDate: "2026-02-15" });

    vi.setSystemTime(utc(2026, 2, 16, 12));
    const detail = await t.withIdentity(identity("admin")).query(api.tasks.getJd, { companyId, taskId });
    expect(detail.task.state.currentCycleStart).toBe(utc(2026, 1, 19));
    expect(detail.task.state.dueAt).toBe(utc(2026, 2, 17));

    await t.withIdentity(identity("admin")).mutation(api.tasks.updateJdStatus, { status: "completed", companyId, taskId });
    const completions = await t.run(async (ctx) =>
      await ctx.db.query("jdTaskCompletions").withIndex("by_task_and_cycleStart", (q) => q.eq("jdTaskId", taskId)).collect()
    );
    expect(completions).toMatchObject([{ cycleStart: utc(2026, 1, 19), cycleEnd: utc(2026, 2, 17) }]);
  });

  test("an occurrence pending when the recurrence changes is still recorded", async () => {
    vi.setSystemTime(utc(2026, 1, 22, 12));
    const { t, companyId, adminMembershipId } = await seedCompany();
    const taskId = await t.withIdentity(identity("admin")).mutation(api.tasks.createJd, { companyId, title: "Weekly review", description: "", recurrence: "weekly", assigneeMembershipIds: [adminMembershipId] });

    vi.setSystemTime(utc(2026, 1, 26, 12));
    await t.withIdentity(identity("admin")).mutation(api.tasks.updateJdFields, { companyId, taskId, recurrence: "monthly" });

    vi.setSystemTime(utc(2026, 1, 28, 12));
    await t.mutation(internal.tasks.recordMissedJdCyclesBatch, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const records = await t.run(async (ctx) =>
      await ctx.db.query("jdTaskCycleRecords").withIndex("by_task_and_cycleStart", (q) => q.eq("jdTaskId", taskId)).collect()
    );
    expect(records).toMatchObject([{ cycleStart: utc(2026, 1, 19), cycleEnd: utc(2026, 1, 27), status: "missed" }]);
  });

  test("a calendar edit cannot turn completed old-grid work into a delayed miss", async () => {
    vi.setSystemTime(utc(2026, 6, 2, 12));
    const { t, companyId, adminMembershipId } = await seedCompany();
    const admin = t.withIdentity(identity("admin"));
    const taskId = await admin.mutation(api.tasks.createJd, { companyId, title: "Completed weekly review", recurrence: "weekly", assigneeMembershipIds: [adminMembershipId] });
    await admin.mutation(api.tasks.updateJdStatus, { status: "completed", companyId, taskId });

    vi.setSystemTime(utc(2026, 6, 8, 12));
    await admin.mutation(api.tasks.updateJdFields, { companyId, taskId, recurrence: "monthly" });
    await admin.mutation(api.workCalendar.setWorkingDays, { companyId, workingDays: [0, 1, 2, 3, 4, 5, 6] });
    vi.setSystemTime(utc(2026, 6, 10, 12));
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(await missedCycleStarts(t, taskId)).toEqual([]);
    const completions = await t.run(async (ctx) => await ctx.db.query("jdTaskCompletions").withIndex("by_task_and_cycleStart", (q) => q.eq("jdTaskId", taskId)).collect());
    expect(completions).toMatchObject([{ cycleStart: utc(2026, 6, 1), cycleEnd: utc(2026, 6, 9), retiredAt: utc(2026, 6, 8, 12) }]);
  });

  test("delayed catch-up cannot credit a completion retired before its grid began", async () => {
    vi.setSystemTime(utc(2026, 6, 2, 12));
    const { t, companyId, adminMembershipId } = await seedCompany();
    const admin = t.withIdentity(identity("admin"));
    const taskId = await admin.mutation(api.tasks.createJd, { companyId, title: "Repeated weekly grid", recurrence: "weekly", assigneeMembershipIds: [adminMembershipId] });
    await admin.mutation(api.tasks.updateJdStatus, { status: "completed", companyId, taskId });
    vi.setSystemTime(utc(2026, 6, 2, 13));
    await admin.mutation(api.tasks.updateJdFields, { companyId, taskId, recurrence: "monthly" });
    vi.setSystemTime(utc(2026, 6, 3, 12));
    await admin.mutation(api.tasks.updateJdFields, { companyId, taskId, recurrence: "weekly" });

    vi.setSystemTime(utc(2026, 6, 9, 12));
    await admin.mutation(api.tasks.updateJdFields, { companyId, taskId, recurrence: "monthly" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.run((ctx) => ctx.db.query("jdTaskCycleRecords").withIndex("by_task_and_cycleStart", (q) => q.eq("jdTaskId", taskId)).collect())).toMatchObject([
      { cycleStart: utc(2026, 6, 1), cycleEnd: utc(2026, 6, 9), status: "missed" },
    ]);
  });

  test("a recurrence change during a multi-cycle pending window stops the old schedule at the change", async () => {
    vi.setSystemTime(utc(2026, 1, 22, 12));
    const { t, companyId, adminMembershipId } = await seedCompany();
    const taskId = await t.withIdentity(identity("admin")).mutation(api.tasks.createJd, { companyId, title: "Weekly review", description: "", recurrence: "weekly", assigneeMembershipIds: [adminMembershipId] });
    await t.withIdentity(identity("admin")).mutation(api.workCalendar.addHoliday, { companyId, name: "Shutdown", startDate: "2026-01-26", endDate: "2026-02-15" });

    vi.setSystemTime(utc(2026, 2, 16, 12));
    await t.withIdentity(identity("admin")).mutation(api.tasks.updateJdFields, { companyId, taskId, recurrence: "monthly" });

    vi.setSystemTime(utc(2026, 2, 18, 12));
    await t.mutation(internal.tasks.recordMissedJdCyclesBatch, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const records = await t.run(async (ctx) =>
      await ctx.db.query("jdTaskCycleRecords").withIndex("by_task_and_cycleStart", (q) => q.eq("jdTaskId", taskId)).collect()
    );
    expect(records.map((record) => record.cycleStart)).toEqual([utc(2026, 1, 1), utc(2026, 1, 19), utc(2026, 1, 26), utc(2026, 2, 2), utc(2026, 2, 9)]);
    expect(records.every((record) => record.cycleEnd === utc(2026, 2, 17))).toBe(true);
  });

  test("a merged holiday closure longer than the scan cap still finds the next working day", async () => {
    vi.setSystemTime(utc(2026, 1, 22, 12));
    const { t, companyId, adminMembershipId } = await seedCompany();
    const taskId = await t.withIdentity(identity("admin")).mutation(api.tasks.createJd, { companyId, title: "Weekly review", description: "", recurrence: "weekly", assigneeMembershipIds: [adminMembershipId] });
    await t.withIdentity(identity("admin")).mutation(api.workCalendar.addHoliday, { companyId, name: "Shutdown A", startDate: "2026-01-26", endDate: "2027-01-26" });
    await t.withIdentity(identity("admin")).mutation(api.workCalendar.addHoliday, { companyId, name: "Shutdown B", startDate: "2027-01-27", endDate: "2028-01-27" });

    const detail = await t.withIdentity(identity("admin")).query(api.tasks.getJd, { companyId, taskId });
    expect(detail.task.state.dueAt).toBe(utc(2028, 1, 29));
  });

  test("a yearly holiday moves due dates in every year without being re-added", async () => {
    vi.setSystemTime(utc(2026, 1, 15, 12));
    const { t, companyId, adminMembershipId } = await seedCompany();
    const taskId = await t.withIdentity(identity("admin")).mutation(api.tasks.createJd, { companyId, title: "Month-end close", description: "", recurrence: "monthly", assigneeMembershipIds: [adminMembershipId] });
    await t.withIdentity(identity("admin")).mutation(api.workCalendar.addHoliday, { companyId, name: "Annual shutdown", startDate: "2026-01-31", endDate: "2026-02-02", recursYearly: true });

    const first = await t.withIdentity(identity("admin")).query(api.tasks.getJd, { companyId, taskId });
    expect(first.task.state.dueAt).toBe(utc(2026, 2, 4));

    vi.setSystemTime(utc(2027, 1, 15, 12));
    const next = await t.withIdentity(identity("admin")).query(api.tasks.getJd, { companyId, taskId });
    expect(next.task.state.dueAt).toBe(utc(2027, 2, 4));
  });

  test("a yearly Feb 29 holiday clamps to Feb 28 in non-leap years", async () => {
    vi.setSystemTime(utc(2026, 2, 10, 12));
    const { t, companyId, adminMembershipId } = await seedCompany();
    const taskId = await t.withIdentity(identity("admin")).mutation(api.tasks.createJd, { companyId, title: "Month-end close", description: "", recurrence: "monthly", assigneeMembershipIds: [adminMembershipId] });
    await t.withIdentity(identity("admin")).mutation(api.workCalendar.addHoliday, { companyId, name: "Leap day", startDate: "2028-02-29", endDate: "2028-02-29", recursYearly: true });

    const nonLeap = await t.withIdentity(identity("admin")).query(api.tasks.getJd, { companyId, taskId });
    expect(nonLeap.task.state.dueAt).toBe(utc(2026, 3, 3));

    vi.setSystemTime(utc(2028, 2, 10, 12));
    const leap = await t.withIdentity(identity("admin")).query(api.tasks.getJd, { companyId, taskId });
    expect(leap.task.state.dueAt).toBe(utc(2028, 3, 2));
  });

  test("a yearly range wrapping the year boundary recurs as one range", async () => {
    vi.setSystemTime(utc(2026, 12, 22, 12));
    const { t, companyId, adminMembershipId } = await seedCompany();
    const taskId = await t.withIdentity(identity("admin")).mutation(api.tasks.createJd, { companyId, title: "Weekly review", description: "", recurrence: "weekly", assigneeMembershipIds: [adminMembershipId] });
    await t.withIdentity(identity("admin")).mutation(api.workCalendar.addHoliday, { companyId, name: "Holiday shutdown", startDate: "2026-12-24", endDate: "2027-01-06", recursYearly: true });

    const first = await t.withIdentity(identity("admin")).query(api.tasks.getJd, { companyId, taskId });
    expect(first.task.state.dueAt).toBe(utc(2027, 1, 8));

    vi.setSystemTime(utc(2027, 12, 29, 12));
    const next = await t.withIdentity(identity("admin")).query(api.tasks.getJd, { companyId, taskId });
    expect(next.task.state.dueAt).toBe(utc(2028, 1, 8));
  });

  test("completing a daily task on Sunday counts toward Monday's occurrence", async () => {
    vi.setSystemTime(utc(2026, 1, 2, 12));
    const { t, companyId, adminMembershipId } = await seedCompany();
    const taskId = await t.withIdentity(identity("admin")).mutation(api.tasks.createJd, { companyId, title: "Daily check", description: "", recurrence: "daily", assigneeMembershipIds: [adminMembershipId] });

    vi.setSystemTime(utc(2026, 1, 4, 12));
    await t.withIdentity(identity("admin")).mutation(api.tasks.updateJdStatus, { status: "completed", companyId, taskId });

    const completions = await t.run(async (ctx) =>
      await ctx.db.query("jdTaskCompletions").withIndex("by_task_and_cycleStart", (q) => q.eq("jdTaskId", taskId)).collect()
    );
    expect(completions).toMatchObject([{ cycleStart: utc(2026, 1, 5) }]);

    vi.setSystemTime(utc(2026, 1, 7, 12));
    await t.mutation(internal.tasks.recordMissedJdCyclesBatch, {});
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
    expect(await missedCycleStarts(t, taskId)).toEqual([utc(2026, 1, 2), utc(2026, 1, 3), utc(2026, 1, 6)]);
  });

  test("the closure bound covers a one-time range joining yearly closures", () => {
    const calendar = buildWorkCalendar([1, 2, 3, 4, 5, 6], [
      { startDate: "2026-12-24", endDate: "2027-01-06", recursYearly: true },
      { startDate: "2027-01-06", endDate: "2027-01-20" },
      { startDate: "2027-01-20", endDate: "2027-01-31", recursYearly: true },
    ]);
    expect(maxHolidaySpanDays(calendar)).toBeGreaterThanOrEqual(39);
  });

  test("one-time tasks ignore the calendar entirely", async () => {
    vi.setSystemTime(utc(2026, 1, 2, 12));
    const { t, companyId, adminMembershipId } = await seedCompany();
    const taskId = await t.withIdentity(identity("admin")).mutation(api.tasks.createOneTime, {
      companyId,
      title: "One-off",
      description: "",
      priority: "medium",
      dueDate: utc(2026, 1, 4), // Sunday — explicitly chosen, must not move.
      assigneeMembershipIds: [adminMembershipId],
    });
    const detail = await t.withIdentity(identity("admin")).query(api.tasks.getOneTime, { companyId, taskId });
    expect(detail.task.dueDate).toBe(utc(2026, 1, 4));
  });
});
