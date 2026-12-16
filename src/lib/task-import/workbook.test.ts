import readXlsxFile from "read-excel-file/browser";
import { strToU8, zipSync } from "fflate";
import { describe, expect, test } from "vitest";
import {
  buildExportMetadata,
  formulaCellsInXml,
  duplicateReferences,
  exportTaskWorkbook,
  parseCendroWorkbookSheets,
  parseWorkbook,
  preflightWorkbook,
  normalizeFrequency,
  normalizePriority,
  parseStrictDate,
  parseAssigneeEmails,
  protectFormulaText,
} from "./workbook";
import { referenceForKind } from "./schema";

describe("task workbook pure helpers", () => {
  test("normalizes canonical enum aliases", () => {
    expect(normalizeFrequency("Every other day")).toBe("every_other_day");
    expect(normalizeFrequency("qtr")).toBe("quarterly");
    expect(normalizeFrequency("bi-yearly")).toBe("semiannually");
    expect(normalizePriority("MED")).toBe("medium");
    expect(normalizePriority("Critical")).toBe("critical");
    expect(normalizePriority("CRIT")).toBe("critical");
    expect(normalizePriority("urgent")).toBeNull();
  });

  test("rejects ambiguous dates and accepts unambiguous dates", () => {
    expect(parseStrictDate("01/02/2026").error).toMatch(/Ambiguous/);
    const parsed = new Date(parseStrictDate("2026-02-01").value!);
    expect([parsed.getFullYear(), parsed.getMonth(), parsed.getDate()]).toEqual([2026, 1, 1]);
    expect([parsed.getHours(), parsed.getMinutes(), parsed.getSeconds()]).toEqual([23, 59, 59]);
    expect(parseStrictDate("2026-02-01 25:00").error).toBe("Invalid due date.");
  });

  test("normalizes semicolon separated emails without fuzzy names", () => {
    expect(parseAssigneeEmails(" A@Example.com; b@example.com; ")).toEqual({ raw: "A@Example.com; b@example.com;", emails: ["a@example.com", "b@example.com"] });
  });

  test("protects formula-leading text and validates references", () => {
    expect(protectFormulaText("=1+1")).toBe("'=1+1");
    expect(referenceForKind("JD-001", "jd")).toEqual({ value: "JD-001" });
    expect(referenceForKind("JD-0001", "jd")).toEqual({ value: "JD-0001" });
    expect(referenceForKind("JD-10000", "jd")).toEqual({ value: "JD-10000" });
    expect(referenceForKind("TSK-001", "jd").error).toBeTruthy();
    expect(referenceForKind("OT-001", "jd").error).toBeTruthy();
    expect(referenceForKind("TSK-001", "one_time")).toEqual({ value: "TSK-001" });
    expect(referenceForKind("OT-0001", "one_time")).toEqual({ value: "OT-0001" });
    expect(referenceForKind("", "jd").error).toBe("Task code is required and must match JD-001.");
    expect(referenceForKind(null, "one_time").error).toBe("Task code is required and must match TSK-001.");
    expect(referenceForKind("INVALID", "jd").error).toBe("Code must match JD-001.");
    expect(referenceForKind("JD-1", "jd").error).toBe("Code must match JD-001.");
    expect(referenceForKind("JD-9007199254740992", "jd").error).toBe("Code must match JD-001.");
    expect(referenceForKind("JD-99999999999999999999", "jd").error).toBe("Code must match JD-001.");
  });

  test("finds duplicate workbook references", () => {
    expect(duplicateReferences([{ reference: "JD-001" }, { reference: "jd-001" }, { reference: null }])).toEqual(new Set(["JD-001"]));
  });

  test("rejects formula XML rather than executing it", () => {
    expect(formulaCellsInXml("<worksheet><c r=\"A1\"><f>1+1</f><v>2</v></c></worksheet>")).toBe(true);
    expect(formulaCellsInXml("<worksheet><c r=\"A1\"><v>2</v></c></worksheet>")).toBe(false);
  });

  test("builds versioned metadata", () => {
    expect(buildExportMetadata("one_time", "company-1", "Acme", "2026-01-01T00:00:00.000Z")).toMatchObject({ format: "cendro-task-export", version: 1, kind: "one_time" });
  });

  test("rejects invalid metadata from an unsupported workbook", () => {
    expect(() => parseCendroWorkbookSheets([
      { sheet: "Cendro Metadata", data: [["Format identifier", "other-format"], ["Schema version", 1], ["Task kind", "jd"], ["Source company ID", "company-1"], ["Source company name", "Acme"], ["Export timestamp", "2026-01-01T00:00:00.000Z"]] },
      { sheet: "JD Tasks", data: [["Reference", "Title", "Description", "Notes", "Frequency", "Time", "Quantity", "Assignee Emails", "Status"]] },
    ], "company-1", "jd")).toThrow(/not a valid Cendro task workbook/);
  });

  test("exports and parses a Cendro workbook without task IDs or a Status column", async () => {
    const workbook = await exportTaskWorkbook("one_time", "company-1", "Acme", [
      { reference: "TSK-001", title: "=literal text", description: "Body", notes: "Important note", dueDate: Date.UTC(2026, 1, 1, 23, 59, 59), priority: "high", time: "30m", quantity: 2, assigneeEmails: "a@example.com", evidenceRequired: true, confirmationRequired: true, confirmerEmail: "Manager@Example.com" },
      { reference: "TSK-002", title: "Critical task", priority: "critical" },
    ]);
    const sheets = await readXlsxFile(await workbook.toBlob());
    const taskSheet = sheets.find((sheet) => sheet.sheet === "One-Time Tasks")!;
    expect(taskSheet.data[0]).toEqual(["Code", "Title", "Description", "Notes", "Due Date", "Priority", "Time", "Quantity", "Assignee Emails", "Evidence Required", "Confirmation required", "Confirmer email"]);
    expect(taskSheet.data[1][9]).toBe("Yes");
    expect(taskSheet.data[2][9]).toBe("No");
    expect(taskSheet.data[1][10]).toBe("Yes");
    expect(taskSheet.data[2][10]).toBeNull();
    expect(taskSheet.data[1][11]).toBe("Manager@Example.com");
    expect(taskSheet.data[2][11]).toBeNull();
    const parsed = parseCendroWorkbookSheets(sheets, "company-1", "one_time");
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toMatchObject({ reference: "TSK-001", title: "=literal text", description: "Body", notes: "Important note", priority: "high", quantity: 2, assigneeEmails: ["a@example.com"], status: null, evidenceRequired: true, confirmationRequired: true, confirmerEmail: "manager@example.com" });
    expect(parsed.rows[0].dueDate).toBeTypeOf("number");
    expect(parsed.rows[1]).toMatchObject({ reference: "TSK-002", title: "Critical task", priority: "critical", status: null, evidenceRequired: false, confirmationRequired: null, confirmerEmail: null });
  });

  test("exports and parses a JD task workbook preserving description, notes and active state", async () => {
    const workbook = await exportTaskWorkbook("jd", "company-1", "Acme", [
      { reference: "JD-001", title: "Daily maintenance", description: "Inspect equipment", notes: "Check oil level", recurrence: "daily", time: "1h", quantity: 1, assigneeEmails: "admin@example.com", isActive: true, evidenceRequired: true, confirmationRequired: true, confirmerEmail: "manager@example.com" },
      { reference: "JD-002", title: "Paused checklist", recurrence: "weekly", isActive: false },
    ]);
    const sheets = await readXlsxFile(await workbook.toBlob());
    const taskSheet = sheets.find((sheet) => sheet.sheet === "JD Tasks")!;
    expect(taskSheet.data[0]).toEqual(["Code", "Title", "Description", "Notes", "Frequency", "Time", "Quantity", "Assignee Emails", "Is Active", "Evidence Required", "Confirmation required", "Confirmer email"]);
    expect(taskSheet.data[1][8]).toBe("Yes");
    expect(taskSheet.data[2][8]).toBe("No");
    expect(taskSheet.data[1][9]).toBe("Yes");
    expect(taskSheet.data[2][9]).toBe("No");
    expect(taskSheet.data[1][10]).toBe("Yes");
    expect(taskSheet.data[2][10]).toBeNull();
    expect(taskSheet.data[1][11]).toBe("manager@example.com");
    expect(taskSheet.data[2][11]).toBeNull();
    const parsed = parseCendroWorkbookSheets(sheets, "company-1", "jd");
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toMatchObject({ reference: "JD-001", title: "Daily maintenance", description: "Inspect equipment", notes: "Check oil level", recurrence: "daily", status: null, isActive: true, evidenceRequired: true, confirmationRequired: true, confirmerEmail: "manager@example.com" });
    expect(parsed.rows[0].presentFields).toContain("isActive");
    expect(parsed.rows[0].presentFields).toContain("evidenceRequired");
    expect(parsed.rows[0].presentFields).toContain("confirmationRequired");
    expect(parsed.rows[0].presentFields).toContain("confirmerEmail");
    expect(parsed.rows[1]).toMatchObject({ reference: "JD-002", isActive: false, evidenceRequired: false, confirmationRequired: null, confirmerEmail: null });
  });

  test("leaves confirmation cells blank when the confirmation state is unknown", async () => {
    const workbook = await exportTaskWorkbook("one_time", "company-1", "Acme", [
      { reference: "TSK-001", title: "Unknown state", priority: "medium" },
      { reference: "TSK-002", title: "Not required", priority: "medium", confirmationRequired: false },
    ]);
    const sheets = await readXlsxFile(await workbook.toBlob());
    const taskSheet = sheets.find((sheet) => sheet.sheet === "One-Time Tasks")!;
    expect(taskSheet.data[1][10]).toBeNull();
    expect(taskSheet.data[1][11]).toBeNull();
    expect(taskSheet.data[2][10]).toBe("No");
  });

  test("parses older JD sheets without an Is active column", () => {
    const parsed = parseCendroWorkbookSheets([
      { sheet: "Cendro Metadata", data: [["Format identifier", "cendro-task-export"], ["Schema version", 1], ["Task kind", "jd"], ["Source company ID", "company-1"], ["Source company name", "Acme"], ["Export timestamp", "2026-01-01T00:00:00.000Z"]] },
      { sheet: "JD Tasks", data: [["Code", "Title", "Description", "Notes", "Frequency", "Time", "Quantity", "Assignee Emails"], ["JD-001", "Daily maintenance", "", "", "daily", "", "", "admin@example.com"]] },
    ], "company-1", "jd");
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]).toMatchObject({ reference: "JD-001", isActive: null });
    expect(parsed.rows[0].presentFields).not.toContain("isActive");
  });

  test("flags an invalid Is active value on a JD row", () => {
    const parsed = parseCendroWorkbookSheets([
      { sheet: "Cendro Metadata", data: [["Format identifier", "cendro-task-export"], ["Schema version", 1], ["Task kind", "jd"], ["Source company ID", "company-1"], ["Source company name", "Acme"], ["Export timestamp", "2026-01-01T00:00:00.000Z"]] },
      { sheet: "JD Tasks", data: [["Code", "Title", "Description", "Notes", "Frequency", "Time", "Quantity", "Assignee Emails", "Is Active"], ["JD-001", "Daily maintenance", "", "", "daily", "", "", "admin@example.com", "maybe"]] },
    ], "company-1", "jd");
    expect(parsed.rows[0]).toMatchObject({ reference: "JD-001", isActive: null });
    expect(parsed.rows[0].presentFields).toContain("isActive");
    expect(parsed.rows[0].warnings).toContain("Is active must be Yes or No.");
  });

  test("warns when a ninth-column value sits under an unrecognized header", () => {
    const parsed = parseCendroWorkbookSheets([
      { sheet: "Cendro Metadata", data: [["Format identifier", "cendro-task-export"], ["Schema version", 1], ["Task kind", "jd"], ["Source company ID", "company-1"], ["Source company name", "Acme"], ["Export timestamp", "2026-01-01T00:00:00.000Z"]] },
      { sheet: "JD Tasks", data: [["Code", "Title", "Description", "Notes", "Frequency", "Time", "Quantity", "Assignee Emails", "Is Actve"], ["JD-001", "Daily maintenance", "", "", "daily", "", "", "admin@example.com", "No"], ["JD-002", "Other", "", "", "weekly", "", "", "admin@example.com", ""]] },
    ], "company-1", "jd");
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toMatchObject({ reference: "JD-001", isActive: null });
    expect(parsed.rows[0].presentFields).not.toContain("isActive");
    expect(parsed.rows[0].warnings).toContain("Column 9 has a value but its header is not \"Is Active\"; the value was ignored.");
    expect(parsed.rows[1].warnings).toHaveLength(0);
  });

  test("parses Evidence Required case-insensitively, treats blank as absent, and warns on invalid values", () => {
    const parsed = parseCendroWorkbookSheets([
      { sheet: "Cendro Metadata", data: [["Format identifier", "cendro-task-export"], ["Schema version", 1], ["Task kind", "one_time"], ["Source company ID", "company-1"], ["Source company name", "Acme"], ["Export timestamp", "2026-01-01T00:00:00.000Z"]] },
      { sheet: "One-Time Tasks", data: [
        ["Code", "Title", "Description", "Notes", "Due Date", "Priority", "Time", "Quantity", "Assignee Emails", "Evidence Required"],
        ["TSK-001", "Yes task", "", "", "", "medium", "", "", "admin@example.com", "YES"],
        ["TSK-002", "No task", "", "", "", "medium", "", "", "admin@example.com", "no"],
        ["TSK-003", "Blank task", "", "", "", "medium", "", "", "admin@example.com", ""],
        ["TSK-004", "Invalid task", "", "", "", "medium", "", "", "admin@example.com", "maybe"],
      ] },
    ], "company-1", "one_time");
    expect(parsed.rows[0]).toMatchObject({ evidenceRequired: true });
    expect(parsed.rows[0].presentFields).toContain("evidenceRequired");
    expect(parsed.rows[1]).toMatchObject({ evidenceRequired: false });
    expect(parsed.rows[2]).toMatchObject({ evidenceRequired: null });
    expect(parsed.rows[2].presentFields).not.toContain("evidenceRequired");
    expect(parsed.rows[3]).toMatchObject({ evidenceRequired: null });
    expect(parsed.rows[3].presentFields).toContain("evidenceRequired");
    expect(parsed.rows[3].warnings).toContain("Evidence required must be Yes or No.");
  });

  test("resolves Evidence Required by header when the optional Is Active column is absent", () => {
    const parsed = parseCendroWorkbookSheets([
      { sheet: "Cendro Metadata", data: [["Format identifier", "cendro-task-export"], ["Schema version", 1], ["Task kind", "jd"], ["Source company ID", "company-1"], ["Source company name", "Acme"], ["Export timestamp", "2026-01-01T00:00:00.000Z"]] },
      { sheet: "JD Tasks", data: [
        ["Code", "Title", "Description", "Notes", "Frequency", "Time", "Quantity", "Assignee Emails", "Evidence Required"],
        ["JD-001", "Daily maintenance", "", "", "daily", "", "", "admin@example.com", "Yes"],
      ] },
    ], "company-1", "jd");
    expect(parsed.rows[0]).toMatchObject({ reference: "JD-001", isActive: null, evidenceRequired: true });
    expect(parsed.rows[0].presentFields).toContain("evidenceRequired");
    expect(parsed.rows[0].warnings).toEqual([]);
  });

  test("warns when a tenth-column Evidence value sits under an unrecognized header", () => {
    const parsed = parseCendroWorkbookSheets([
      { sheet: "Cendro Metadata", data: [["Format identifier", "cendro-task-export"], ["Schema version", 1], ["Task kind", "one_time"], ["Source company ID", "company-1"], ["Source company name", "Acme"], ["Export timestamp", "2026-01-01T00:00:00.000Z"]] },
      { sheet: "One-Time Tasks", data: [
        ["Code", "Title", "Description", "Notes", "Due Date", "Priority", "Time", "Quantity", "Assignee Emails", "Evidence"],
        ["TSK-001", "Dropped value", "", "", "", "medium", "", "", "admin@example.com", "Yes"],
        ["TSK-002", "Empty value", "", "", "", "medium", "", "", "admin@example.com", ""],
      ] },
    ], "company-1", "one_time");
    expect(parsed.rows[0]).toMatchObject({ evidenceRequired: null });
    expect(parsed.rows[0].presentFields).not.toContain("evidenceRequired");
    expect(parsed.rows[0].warnings).toContain("Column 10 has a value but its header is not \"Evidence Required\"; the value was ignored.");
    expect(parsed.rows[1].warnings).toHaveLength(0);
  });

  test("warns when a tenth-column value sits under a missing Evidence Required header", () => {
    const parsed = parseCendroWorkbookSheets([
      { sheet: "Cendro Metadata", data: [["Format identifier", "cendro-task-export"], ["Schema version", 1], ["Task kind", "one_time"], ["Source company ID", "company-1"], ["Source company name", "Acme"], ["Export timestamp", "2026-01-01T00:00:00.000Z"]] },
      { sheet: "One-Time Tasks", data: [
        ["Code", "Title", "Description", "Notes", "Due Date", "Priority", "Time", "Quantity", "Assignee Emails"],
        ["TSK-001", "Dropped value", "", "", "", "medium", "", "", "admin@example.com", "Yes"],
        ["TSK-002", "Empty value", "", "", "", "medium", "", "", "admin@example.com", ""],
      ] },
    ], "company-1", "one_time");
    expect(parsed.rows[0]).toMatchObject({ evidenceRequired: null });
    expect(parsed.rows[0].presentFields).not.toContain("evidenceRequired");
    expect(parsed.rows[0].warnings).toContain("Column 10 has a value but its header is not \"Evidence Required\"; the value was ignored.");
    expect(parsed.rows[1].warnings).toHaveLength(0);
  });

  test("parses confirmation columns case-insensitively and rejects contradictory values", () => {
    const parsed = parseCendroWorkbookSheets([
      { sheet: "Cendro Metadata", data: [["Format identifier", "cendro-task-export"], ["Schema version", 1], ["Task kind", "one_time"], ["Source company ID", "company-1"], ["Source company name", "Acme"], ["Export timestamp", "2026-01-01T00:00:00.000Z"]] },
      { sheet: "One-Time Tasks", data: [
        ["Code", "Title", "Description", "Notes", "Due Date", "Priority", "Time", "Quantity", "Assignee Emails", "Evidence Required", "Confirmation required", "Confirmer email"],
        ["TSK-001", "Confirmed", "", "", "", "medium", "", "", "admin@example.com", "", "YES", "Manager@Example.com"],
        ["TSK-002", "Not confirmed", "", "", "", "medium", "", "", "admin@example.com", "", "no", ""],
        ["TSK-003", "Blank", "", "", "", "medium", "", "", "admin@example.com", "", "", ""],
        ["TSK-004", "Missing email", "", "", "", "medium", "", "", "admin@example.com", "", "Yes", ""],
        ["TSK-005", "Email without confirmation", "", "", "", "medium", "", "", "admin@example.com", "", "No", "manager@example.com"],
        ["TSK-006", "Invalid", "", "", "", "medium", "", "", "admin@example.com", "", "maybe", ""],
      ] },
    ], "company-1", "one_time");
    expect(parsed.rows[0]).toMatchObject({ confirmationRequired: true, confirmerEmail: "manager@example.com" });
    expect(parsed.rows[0].presentFields).toEqual(expect.arrayContaining(["confirmationRequired", "confirmerEmail"]));
    expect(parsed.rows[1]).toMatchObject({ confirmationRequired: false, confirmerEmail: null });
    expect(parsed.rows[2]).toMatchObject({ confirmationRequired: null, confirmerEmail: null });
    expect(parsed.rows[2].presentFields).not.toContain("confirmationRequired");
    expect(parsed.rows[3].warnings).toContain("Confirmation required needs a confirmer email.");
    expect(parsed.rows[4].warnings).toContain("Confirmer email is only allowed when confirmation is required.");
    expect(parsed.rows[5].warnings).toContain("Confirmation required must be Yes or No.");
  });

  test("handles sheets with trailing empty rows like Google Sheets exports and ignores an old Status column", () => {
    const emptyRows = Array.from({ length: 998 }, () => [null, null, null, null, null, null, null, null, null]);
    const parsed = parseCendroWorkbookSheets([
      { sheet: "Cendro Metadata", data: [["Format identifier", "cendro-task-export"], ["Schema version", 1], ["Task kind", "jd"], ["Source company ID", "company-1"], ["Source company name", "Acme"], ["Export timestamp", "2026-01-01T00:00:00.000Z"], ...emptyRows] },
      { sheet: "JD Tasks", data: [["Reference", "Title", "Description", "Notes", "Frequency", "Time", "Quantity", "Assignee Emails", "Status"], ["JD-0001", "Updated Title in Google Sheets", "", "", "daily", "", null, "admin@example.com", "Completed"], ...emptyRows] },
    ], "company-1", "jd");
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0].title).toBe("Updated Title in Google Sheets");
    expect(parsed.rows[0].reference).toBe("JD-0001");
    expect(parsed.rows[0].status).toBeNull();
    expect(parsed.rows[0].presentFields).not.toContain("status");
  });

  test("round-trips exportTaskWorkbook through parseWorkbook including preflight", async () => {
    const workbook = await exportTaskWorkbook("jd", "company-1", "-Acme Co", [
      { reference: "JD-001", title: "- Check inventory", description: "Daily check", notes: "Verify counts", recurrence: "daily", time: "4:15 TO 4:30", quantity: 2, assigneeEmails: "a@example.com; b@example.com", isActive: true, evidenceRequired: false, confirmationRequired: false },
    ]);
    const blob = await workbook.toBlob();
    const file = new File([blob], "jd-tasks.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const parsed = await parseWorkbook(file, "company-1", "jd");
    expect(parsed.missingMetadata).toBe(false);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]).toMatchObject({
      reference: "JD-001",
      title: "- Check inventory",
      time: "4:15 TO 4:30",
      assigneeEmails: ["a@example.com", "b@example.com"],
      warnings: [],
    });
  });

  test("parses valid workbooks without a Cendro Metadata sheet and flags missingMetadata for confirmation", () => {
    const namedSheet = parseCendroWorkbookSheets([
      { sheet: "JD Tasks", data: [["Code", "Title", "Frequency", "Assignee Emails"], ["JD-001", "Task", "daily", "a@example.com"]] },
    ], "company-1", "jd");
    expect(namedSheet.missingMetadata).toBe(true);
    expect(namedSheet.rows).toHaveLength(1);
    expect(namedSheet.rows[0]).toMatchObject({ reference: "JD-001", title: "Task", recurrence: "daily", warnings: [] });

    const singleRenamedSheet = parseCendroWorkbookSheets([
      { sheet: "Sheet1", data: [["Code", "Title", "Frequency", "Assignee Emails"], ["JD-002", "Single sheet", "weekly", "a@example.com"]] },
    ], "company-1", "jd");
    expect(singleRenamedSheet.missingMetadata).toBe(true);
    expect(singleRenamedSheet.rows[0]).toMatchObject({ reference: "JD-002", recurrence: "weekly" });

    expect(() => parseCendroWorkbookSheets([
      { sheet: "One-Time Tasks", data: [["Code", "Title", "Priority"], ["TSK-001", "Task", "high"]] },
    ], "company-1", "jd")).toThrow(/contains "One-Time Tasks", not "JD Tasks"/i);

    expect(() => parseCendroWorkbookSheets([
      { sheet: "Budget", data: [["Item", "Amount"], ["Paper", 10]] },
    ], "company-1", "jd")).toThrow(/headers do not match/i);
  });

  test("gives specific diagnostics for invalid metadata fields, wrong task kind, and wrong company when Cendro Metadata is present", () => {
    expect(() => parseCendroWorkbookSheets([
      { sheet: "Cendro Metadata", data: [["Format identifier", "cendro-task-export"], ["Schema version", 1]] },
      { sheet: "JD Tasks", data: [["Code", "Title", "Frequency"], ["JD-001", "Task", "daily"]] },
    ], "company-1", "jd")).toThrow(/missing Task kind, Source company ID/i);

    expect(() => parseCendroWorkbookSheets([
      { sheet: "Cendro Metadata", data: [["Format identifier", "cendro-task-export"], ["Schema version", 1], ["Task kind", "one_time"], ["Source company ID", "company-1"]] },
      { sheet: "One-Time Tasks", data: [["Code", "Title", "Priority"], ["TSK-001", "Task", "high"]] },
    ], "company-1", "jd")).toThrow(/for One-Time Tasks, not JD Tasks/i);

    expect(() => parseCendroWorkbookSheets([
      { sheet: "Cendro Metadata", data: [["Format identifier", "cendro-task-export"], ["Schema version", 1], ["Task kind", "jd"], ["Source company ID", "company-2"], ["Source company name", "Other Co"]] },
      { sheet: "JD Tasks", data: [["Code", "Title", "Frequency"], ["JD-001", "Task", "daily"]] },
    ], "company-1", "jd")).toThrow(/another company \("Other Co"\)/i);
  });

  test("handles spreadsheet-editor quirks: trimmed/case sheet names, optional metadata omitted, reordered columns, booleans, comma-separated emails, and leading punctuation titles", () => {
    const parsed = parseCendroWorkbookSheets([
      { sheet: " cendro metadata ", data: [
        [null, "Format identifier", "cendro-task-export"],
        [null, "Schema version", "1"],
        [null, "Task kind", "JD"],
        [null, "Source company ID", "company-1"],
      ] },
      { sheet: "jd tasks ", data: [
        ["Title", "Code", "Frequency", "Assignee Emails", "Is Active", "Evidence Required"],
        ["@Ansar review orders", "jd-483", "Every 2 days", "a@example.com, b@example.com", true, false],
      ] },
    ], "company-1", "jd");
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]).toMatchObject({
      reference: "JD-483",
      title: "@Ansar review orders",
      recurrence: "every_other_day",
      assigneeEmails: ["a@example.com", "b@example.com"],
      isActive: true,
      evidenceRequired: false,
      warnings: [],
    });
    expect(parsed.rows[0].presentFields).not.toContain("notes");
  });

  test("does not emit bogus Evidence Required warnings when confirmation columns shift left", () => {
    const parsed = parseCendroWorkbookSheets([
      { sheet: "Cendro Metadata", data: [["Format identifier", "cendro-task-export"], ["Schema version", 1], ["Task kind", "jd"], ["Source company ID", "company-1"]] },
      { sheet: "JD Tasks", data: [
        ["Code", "Title", "Description", "Notes", "Frequency", "Time", "Quantity", "Assignee Emails", "Confirmation required", "Confirmer email"],
        ["JD-001", "Daily maintenance", "", "", "daily", "", "", "admin@example.com", "Yes", "manager@example.com"],
      ] },
    ], "company-1", "jd");
    expect(parsed.rows[0]).toMatchObject({ confirmationRequired: true, confirmerEmail: "manager@example.com", warnings: [] });
  });

  test("reports exact cell coordinates for formula cells (skipping self-closing cells) and clear errors for corrupted zips", async () => {
    const formulaZip = zipSync({
      "xl/workbook.xml": strToU8(`<workbook><sheets><sheet name="JD Tasks" sheetId="1" r:id="rId1"/></sheets></workbook>`),
      "xl/worksheets/sheet1.xml": strToU8(
        `<worksheet><sheetData><row r="2"><c r="A2" s="1"/><c r="B2"><v>ok</v></c><c r="C2"><f>1+1</f><v>2</v></c><c r="D2"><f>2+2</f></c><c r="E2"><f>3+3</f></c><c r="F2"><f>4+4</f></c><c r="G2"><f>5+5</f></c><c r="H2"><f>6+6</f></c></row></sheetData></worksheet>`,
      ),
    });
    await expect(preflightWorkbook(new Blob([new Uint8Array(formulaZip)]))).rejects.toThrow(/formula cells \(cells C2, D2, E2, F2, G2\)/i);
    await expect(preflightWorkbook(new Blob(["not a zip"]))).rejects.toThrow(/not a readable \.xlsx workbook/i);
  });

  test("prefers exact sheet name over normalized duplicates and rejects ambiguous duplicate sheet names", () => {
    const exactPreferred = parseCendroWorkbookSheets([
      { sheet: "Cendro_Metadata", data: [["Format identifier", "other-format"]] },
      { sheet: "Cendro Metadata", data: [["Format identifier", "cendro-task-export"], ["Schema version", 1], ["Task kind", "jd"], ["Source company ID", "company-1"]] },
      { sheet: "JD_Tasks", data: [["Code", "Title", "Frequency"], ["JD-999", "Old backup", "daily"]] },
      { sheet: "JD Tasks", data: [["Code", "Title", "Frequency"], ["JD-001", "Current task", "daily"]] },
    ], "company-1", "jd");
    expect(exactPreferred.rows).toHaveLength(1);
    expect(exactPreferred.rows[0]).toMatchObject({ reference: "JD-001", title: "Current task" });

    expect(() => parseCendroWorkbookSheets([
      { sheet: "Cendro Metadata", data: [["Format identifier", "cendro-task-export"], ["Schema version", 1], ["Task kind", "jd"], ["Source company ID", "company-1"]] },
      { sheet: "JD_Tasks", data: [["Code", "Title", "Frequency"], ["JD-001", "A", "daily"]] },
      { sheet: "jd tasks", data: [["Code", "Title", "Frequency"], ["JD-002", "B", "daily"]] },
    ], "company-1", "jd")).toThrow(/Multiple sheets match "JD Tasks"/i);

    expect(() => parseCendroWorkbookSheets([
      { sheet: "Cendro_Metadata", data: [["Format identifier", "cendro-task-export"], ["Schema version", 1], ["Task kind", "jd"], ["Source company ID", "company-1"]] },
      { sheet: "cendro metadata", data: [["Format identifier", "cendro-task-export"], ["Schema version", 1], ["Task kind", "jd"], ["Source company ID", "company-1"]] },
      { sheet: "JD Tasks", data: [["Code", "Title", "Frequency"], ["JD-001", "A", "daily"]] },
    ], "company-1", "jd")).toThrow(/Multiple sheets match "Cendro Metadata"/i);
  });

  test("accepts unambiguous ISO UTC due dates and single-digit hours", () => {
    expect(parseStrictDate("2026-02-01T14:30:00.000Z").value).toBe(Date.UTC(2026, 1, 1, 14, 30, 0));
    const singleDigit = new Date(parseStrictDate("2026-02-01 9:30").value!);
    expect([singleDigit.getHours(), singleDigit.getMinutes()]).toEqual([9, 30]);
  });
});
