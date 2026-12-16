import { strFromU8, unzipSync } from "fflate";
import readXlsxFile, { type SheetData } from "read-excel-file/browser";
import writeXlsxFile, { type Cell, type SheetData as WriteSheetData } from "write-excel-file/browser";
import {
  taskImportDraftSchema,
  referenceForKind,
  type Frequency,
  type Priority,
  type TaskImportDraft,
  type TaskImportKind,
} from "./schema";
import { priorityLabels, recurrenceLabels } from "./labels";

export const TASK_IMPORT_SCHEMA_VERSION = 1;
export const TASK_IMPORT_FORMAT = "cendro-task-export";
export const TASK_IMPORT_MAX_ROWS = 500;
export const TASK_IMPORT_MAX_SHEETS = 20;
export const TASK_IMPORT_MAX_COLUMNS = 20;
export const TASK_IMPORT_MAX_FILE_BYTES = 10 * 1024 * 1024;
export const TASK_IMPORT_MAX_EXPANDED_BYTES = 50 * 1024 * 1024;

export type WorkbookTaskRow = {
  reference?: string | null;
  title: string;
  description?: string | null;
  notes?: string | null;
  recurrence?: Frequency | null;
  dueDate?: number | null;
  priority?: Priority | null;
  time?: string | null;
  quantity?: number | null;
  assigneeEmails?: string | null;
  isActive?: boolean | null;
  evidenceRequired?: boolean | null;
  confirmationRequired?: boolean | null;
  confirmerEmail?: string | null;
};

export type ExportTask = WorkbookTaskRow & { reference: string };

export type WorkbookMetadata = {
  format: string;
  version: number;
  kind: TaskImportKind;
  companyId: string;
  companyName: string;
  exportedAt: string;
};

export type ParsedWorkbook = {
  rows: TaskImportDraft[];
  missingMetadata: boolean;
};

const jdActiveFallbackIndex = 8;
const evidenceFallbackIndex = 9;
const confirmationFallbackIndex = 10;
const confirmerEmailFallbackIndex = 11;
const jdHeaders = ["Code", "Title", "Description", "Notes", "Frequency", "Time", "Quantity", "Assignee Emails", "Is Active", "Evidence Required", "Confirmation required", "Confirmer email"] as const;
const oneTimeHeaders = ["Code", "Title", "Description", "Notes", "Due Date", "Priority", "Time", "Quantity", "Assignee Emails", "Evidence Required", "Confirmation required", "Confirmer email"] as const;

const metadataKeyAliases: Record<string, keyof WorkbookMetadata> = {
  format: "format",
  "format identifier": "format",
  "schema version": "version",
  version: "version",
  "task kind": "kind",
  kind: "kind",
  "source company id": "companyId",
  "company id": "companyId",
  "source company name": "companyName",
  "company name": "companyName",
  "export timestamp": "exportedAt",
  "exported at": "exportedAt",
};

export function taskSheetName(kind: TaskImportKind) {
  return kind === "jd" ? "JD Tasks" : "One-Time Tasks";
}

export function expectedHeaders(kind: TaskImportKind) {
  return kind === "jd" ? [...jdHeaders] : [...oneTimeHeaders];
}

export function normalizeHeader(value: unknown) {
  return scalarText(value).toLowerCase().replace(/[\s_-]+/g, " ").trim();
}

export function protectFormulaText(value: string) {
  const text = value;
  return /^[=+\-@]/.test(text) ? `'${text}` : text;
}

export function unprotectFormulaText(value: string) {
  return /^'[=+\-@]/.test(value) ? value.slice(1) : value;
}

export function scalarText(value: unknown) {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function sourceText(value: unknown) {
  return unprotectFormulaText(scalarText(value));
}

export function parseAssigneeEmails(value: unknown) {
  const raw = sourceText(value);
  const emails = raw.split(/[;,\n]+/).map((part) => part.trim().toLowerCase()).filter(Boolean);
  return { raw, emails };
}

export function normalizeFrequency(value: unknown): Frequency | null {
  const normalized = normalizeEnumToken(value);
  const aliases: Record<string, Frequency> = {
    daily: "daily",
    day: "daily",
    everyday: "daily",
    everyotherday: "every_other_day",
    every2days: "every_other_day",
    alternate: "every_other_day",
    alternatedays: "every_other_day",
    everyother: "every_other_day",
    weekly: "weekly",
    week: "weekly",
    semimonthly: "semimonthly",
    semimonth: "semimonthly",
    twiceamonth: "semimonthly",
    twicemonthly: "semimonthly",
    monthly: "monthly",
    month: "monthly",
    quarterly: "quarterly",
    quarter: "quarterly",
    qtr: "quarterly",
    every3months: "quarterly",
    everythreemonths: "quarterly",
    semiannually: "semiannually",
    semiannual: "semiannually",
    biannual: "semiannually",
    biyearly: "semiannually",
    halfyearly: "semiannually",
    every6months: "semiannually",
    everysixmonths: "semiannually",
    annually: "annually",
    annual: "annually",
    yearly: "annually",
    year: "annually",
  };
  return aliases[normalized] ?? null;
}

export function normalizePriority(value: unknown): Priority | null {
  const normalized = normalizeEnumToken(value);
  const aliases: Record<string, Priority> = { low: "low", l: "low", medium: "medium", med: "medium", m: "medium", high: "high", h: "high", critical: "critical", crit: "critical", c: "critical" };
  return aliases[normalized] ?? null;
}

function normalizeEnumToken(value: unknown) {
  return scalarText(value).toLowerCase().replace(/[\s_\-/]+/g, "");
}

export function parseStrictDate(value: unknown): { value: number | null; error?: string } {
  if (value === null || value === undefined || value === "") return { value: null };
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isNaN(time) ? { value: null, error: "Invalid spreadsheet date." } : { value: time };
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return { value: null, error: "Numeric due dates must be stored as real Excel dates." };
  }
  const text = scalarText(value);
  if (!text) return { value: null };
  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(text)) {
    const [, first, second] = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text)!;
    const a = Number(first);
    const b = Number(second);
    if (a <= 12 && b <= 12) return { value: null, error: "Ambiguous due date; use an Excel date or an unambiguous YYYY-MM-DD value." };
  }
  const isoUtcMatch = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?Z$/i.exec(text);
  if (isoUtcMatch) {
    const [, year, month, day, hours, minutes, seconds = "0"] = isoUtcMatch;
    if (Number(hours) > 23 || Number(minutes) > 59 || Number(seconds) > 59) return { value: null, error: "Invalid due date." };
    const date = new Date(text);
    if (Number.isNaN(date.getTime()) || date.getUTCFullYear() !== Number(year) || date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day)) {
      return { value: null, error: "Invalid due date." };
    }
    return { value: date.getTime() };
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
  if (!match) return { value: null, error: "Due date must be an Excel date or YYYY-MM-DD." };
  const [, year, month, day, hours = "23", minutes = "59", seconds = "59"] = match;
  if (Number(hours) > 23 || Number(minutes) > 59 || Number(seconds) > 59) return { value: null, error: "Invalid due date." };
  const date = new Date(Number(year), Number(month) - 1, Number(day), Number(hours), Number(minutes), Number(seconds), 0);
  if (date.getFullYear() !== Number(year) || date.getMonth() !== Number(month) - 1 || date.getDate() !== Number(day)) return { value: null, error: "Invalid due date." };
  return { value: date.getTime() };
}

export function isFormulaLikeValue(value: unknown) {
  return typeof value === "string" && /^[=+\-@]/.test(value);
}

export function rowHasValues(row: readonly unknown[]) {
  return row.some((cell) => cell !== null && cell !== undefined && scalarText(cell) !== "");
}

export function duplicateReferences(rows: readonly Pick<TaskImportDraft, "reference">[]) {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const reference = row.reference?.trim().toUpperCase();
    if (reference) counts.set(reference, (counts.get(reference) ?? 0) + 1);
  }
  return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([reference]) => reference));
}

export function buildExportMetadata(kind: TaskImportKind, companyId: string, companyName: string, exportedAt: string): WorkbookMetadata {
  return { format: TASK_IMPORT_FORMAT, version: TASK_IMPORT_SCHEMA_VERSION, kind, companyId, companyName, exportedAt };
}

function normalizeTaskKind(value: unknown): TaskImportKind | null {
  const normalized = normalizeEnumToken(value);
  if (normalized === "jd" || normalized === "jdtasks" || normalized === "jobdescription") return "jd";
  if (normalized === "onetime" || normalized === "onetimetasks") return "one_time";
  return null;
}

type ParsedMetadata = {
  format: string;
  version: number | null;
  rawVersion: string;
  kind: TaskImportKind | null;
  rawKind: string;
  companyId: string;
  companyName: string;
  exportedAt: string;
};

function metadataFromRows(rows: SheetData): ParsedMetadata {
  const parsed: ParsedMetadata = {
    format: "",
    version: null,
    rawVersion: "",
    kind: null,
    rawKind: "",
    companyId: "",
    companyName: "",
    exportedAt: "",
  };
  for (const row of rows) {
    if (!row) continue;
    const keyIndex = row.findIndex((cell) => sourceText(cell) !== "");
    if (keyIndex < 0) continue;
    const key = metadataKeyAliases[normalizeHeader(row[keyIndex])];
    if (!key) continue;
    let value: unknown = row[keyIndex + 1];
    if (sourceText(value) === "") {
      const nextIndex = row.findIndex((cell, idx) => idx > keyIndex && sourceText(cell) !== "");
      if (nextIndex >= 0) value = row[nextIndex];
    }
    const text = sourceText(value);
    if (key === "version") {
      parsed.rawVersion = text;
      const num = text ? Number(text) : Number.NaN;
      parsed.version = Number.isFinite(num) ? num : null;
    } else if (key === "kind") {
      parsed.rawKind = text;
      parsed.kind = normalizeTaskKind(text);
    } else if (key === "format") {
      parsed.format = text.toLowerCase();
    } else {
      parsed[key] = text;
    }
  }
  return parsed;
}

type ColumnKey =
  | "reference"
  | "title"
  | "description"
  | "notes"
  | "recurrence"
  | "dueDate"
  | "priority"
  | "time"
  | "quantity"
  | "assignees"
  | "isActive"
  | "evidenceRequired"
  | "confirmationRequired"
  | "confirmerEmail";

const headerAliasesForKind: Record<TaskImportKind, Record<string, ColumnKey | "ignored">> = {
  jd: {
    code: "reference",
    reference: "reference",
    title: "title",
    description: "description",
    notes: "notes",
    frequency: "recurrence",
    recurrence: "recurrence",
    time: "time",
    quantity: "quantity",
    "assignee emails": "assignees",
    "assignee email": "assignees",
    assignees: "assignees",
    "is active": "isActive",
    "evidence required": "evidenceRequired",
    "confirmation required": "confirmationRequired",
    "confirmer email": "confirmerEmail",
    status: "ignored",
  },
  one_time: {
    code: "reference",
    reference: "reference",
    title: "title",
    description: "description",
    notes: "notes",
    "due date": "dueDate",
    priority: "priority",
    time: "time",
    quantity: "quantity",
    "assignee emails": "assignees",
    "assignee email": "assignees",
    assignees: "assignees",
    "evidence required": "evidenceRequired",
    "confirmation required": "confirmationRequired",
    "confirmer email": "confirmerEmail",
    status: "ignored",
  },
};

const columnDisplayLabels: Record<ColumnKey, string> = {
  reference: "Code",
  title: "Title",
  description: "Description",
  notes: "Notes",
  recurrence: "Frequency",
  dueDate: "Due Date",
  priority: "Priority",
  time: "Time",
  quantity: "Quantity",
  assignees: "Assignee Emails",
  isActive: "Is Active",
  evidenceRequired: "Evidence Required",
  confirmationRequired: "Confirmation required",
  confirmerEmail: "Confirmer email",
};

type OptionalColumn = { index: number; state: "present" | "shifted" | "blank_header" | "unrecognized" };

type ResolvedColumns = {
  indices: Partial<Record<ColumnKey, number>>;
  recognizedIndices: Set<number>;
  activeColumn: OptionalColumn;
  evidenceColumn: OptionalColumn;
  confirmationColumn: OptionalColumn;
  confirmerEmailColumn: OptionalColumn;
  extraUnknownColumns: { index: number; label: string }[];
};

function optionalColumnState(
  row: readonly unknown[],
  key: ColumnKey,
  indices: Partial<Record<ColumnKey, number>>,
  recognizedIndices: ReadonlySet<number>,
  fallbackIndex: number,
  enabled = true,
): OptionalColumn {
  if (!enabled) return { index: fallbackIndex, state: "shifted" };
  const found = indices[key];
  if (found !== undefined) return { index: found, state: "present" };
  if (recognizedIndices.has(fallbackIndex)) return { index: fallbackIndex, state: "shifted" };
  const header = normalizeHeader(row[fallbackIndex]);
  return { index: fallbackIndex, state: header === "" ? "blank_header" : "unrecognized" };
}

function resolveColumns(headerRow: readonly unknown[], kind: TaskImportKind, sheetName: string): ResolvedColumns {
  const aliases = headerAliasesForKind[kind];
  const otherAliases = headerAliasesForKind[kind === "jd" ? "one_time" : "jd"];
  const indices: Partial<Record<ColumnKey, number>> = {};
  const recognizedIndices = new Set<number>();

  for (let i = 0; i < headerRow.length; i++) {
    const normalized = normalizeHeader(headerRow[i]);
    if (!normalized) continue;
    const mapped = aliases[normalized];
    if (mapped === "ignored") {
      recognizedIndices.add(i);
      continue;
    }
    if (mapped) {
      if (indices[mapped] !== undefined) {
        throw new Error(`The "${sheetName}" sheet has duplicate "${columnDisplayLabels[mapped]}" columns.`);
      }
      indices[mapped] = i;
      recognizedIndices.add(i);
      continue;
    }
    const otherMapped = otherAliases[normalized];
    if (otherMapped && otherMapped !== "ignored") {
      throw new Error(`The "${sheetName}" sheet contains "${scalarText(headerRow[i])}", which belongs to ${taskSheetName(kind === "jd" ? "one_time" : "jd")}.`);
    }
  }

  const requiredKeys: ColumnKey[] = kind === "jd" ? ["reference", "title", "recurrence"] : ["reference", "title", "priority"];
  const missing = requiredKeys.filter((key) => indices[key] === undefined);
  if (missing.length > 0) {
    const found = headerRow.map((cell) => scalarText(cell)).filter(Boolean);
    throw new Error(
      `The "${sheetName}" sheet headers do not match this template. Missing required column${missing.length === 1 ? "" : "s"}: ${missing.map((k) => columnDisplayLabels[k]).join(", ")}${found.length ? ` (found: ${found.join(", ")})` : ""}.`,
    );
  }

  const activeColumn = optionalColumnState(headerRow, "isActive", indices, recognizedIndices, jdActiveFallbackIndex, kind === "jd");
  const evidenceColumn = optionalColumnState(headerRow, "evidenceRequired", indices, recognizedIndices, evidenceFallbackIndex);
  const confirmationColumn = optionalColumnState(headerRow, "confirmationRequired", indices, recognizedIndices, confirmationFallbackIndex);
  const confirmerEmailColumn = optionalColumnState(headerRow, "confirmerEmail", indices, recognizedIndices, confirmerEmailFallbackIndex);

  const fallbackIndices = new Set<number>([
    ...(activeColumn.state === "unrecognized" ? [activeColumn.index] : []),
    ...(evidenceColumn.state === "unrecognized" || evidenceColumn.state === "blank_header" ? [evidenceColumn.index] : []),
    ...(confirmationColumn.state === "unrecognized" || confirmationColumn.state === "blank_header" ? [confirmationColumn.index] : []),
    ...(confirmerEmailColumn.state === "unrecognized" || confirmerEmailColumn.state === "blank_header" ? [confirmerEmailColumn.index] : []),
  ]);

  const extraUnknownColumns: { index: number; label: string }[] = [];
  for (let i = 0; i < headerRow.length; i++) {
    if (recognizedIndices.has(i) || fallbackIndices.has(i)) continue;
    const label = scalarText(headerRow[i]);
    if (label) extraUnknownColumns.push({ index: i, label });
  }

  return { indices, recognizedIndices, activeColumn, evidenceColumn, confirmationColumn, confirmerEmailColumn, extraUnknownColumns };
}

function hasExactHeaderRow(rows: SheetData, kind: TaskImportKind) {
  const aliases = headerAliasesForKind[kind];
  const requiredKeys: ColumnKey[] = kind === "jd" ? ["reference", "title", "recurrence"] : ["reference", "title", "priority"];
  return rows.some((row) => {
    const keys = new Set<string>();
    for (const cell of row) {
      const mapped = aliases[normalizeHeader(cell)];
      if (mapped && mapped !== "ignored") keys.add(mapped);
    }
    return requiredKeys.every((key) => keys.has(key));
  });
}

function findHeaderRow(rows: SheetData, kind: TaskImportKind) {
  const aliases = headerAliasesForKind[kind];
  const requiredKeys: ColumnKey[] = kind === "jd" ? ["reference", "title", "recurrence"] : ["reference", "title", "priority"];
  const exactIndex = rows.findIndex((row) => {
    const keys = new Set<string>();
    for (const cell of row) {
      const mapped = aliases[normalizeHeader(cell)];
      if (mapped && mapped !== "ignored") keys.add(mapped);
    }
    return requiredKeys.every((key) => keys.has(key));
  });
  if (exactIndex >= 0) return exactIndex;
  return rows.findIndex((row) => {
    let matched = 0;
    for (const cell of row) {
      const normalized = normalizeHeader(cell);
      if (aliases[normalized] || headerAliasesForKind[kind === "jd" ? "one_time" : "jd"][normalized]) matched += 1;
    }
    return matched >= 2;
  });
}

function valueAt(row: readonly unknown[], index: number | undefined) {
  return index === undefined ? null : (row[index] ?? null);
}

function normalizeYesNo(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  const normalized = normalizeEnumToken(value);
  if (normalized === "yes" || normalized === "true") return true;
  if (normalized === "no" || normalized === "false") return false;
  return null;
}

function makeDraft(kind: TaskImportKind, sourceSheet: string, sourceRow: number, row: readonly unknown[], columns: ResolvedColumns): TaskImportDraft {
  const { indices, activeColumn, evidenceColumn, confirmationColumn, confirmerEmailColumn, extraUnknownColumns } = columns;
  const rawReference = sourceText(valueAt(row, indices.reference));
  const referenceResult = referenceForKind(rawReference, kind);
  const assignees = indices.assignees !== undefined ? parseAssigneeEmails(valueAt(row, indices.assignees)) : { raw: "", emails: [] };
  const title = sourceText(valueAt(row, indices.title)) || null;
  const description = indices.description !== undefined ? (sourceText(valueAt(row, indices.description)) || null) : null;
  const notes = indices.notes !== undefined ? (sourceText(valueAt(row, indices.notes)) || null) : null;
  const time = indices.time !== undefined ? (sourceText(valueAt(row, indices.time)) || null) : null;
  const quantityText = indices.quantity !== undefined ? sourceText(valueAt(row, indices.quantity)) : "";
  const quantity = quantityText ? Number(quantityText) : null;
  const validQuantity = typeof quantity === "number" && Number.isFinite(quantity) && quantity > 0 ? quantity : null;
  const parsedDate = kind === "one_time" && indices.dueDate !== undefined ? parseStrictDate(valueAt(row, indices.dueDate)) : { value: null };
  const rawFrequency = kind === "jd" ? sourceText(valueAt(row, indices.recurrence)) : "";
  const recurrence = kind === "jd" ? normalizeFrequency(valueAt(row, indices.recurrence)) : null;
  const rawPriority = kind === "one_time" ? sourceText(valueAt(row, indices.priority)) : "";
  const priority = kind === "one_time" ? normalizePriority(valueAt(row, indices.priority)) : null;

  const activeCellText = activeColumn.state === "shifted" ? "" : sourceText(valueAt(row, activeColumn.index));
  const isActiveText = activeColumn.state === "present" ? activeCellText : "";
  const isActive = isActiveText ? normalizeYesNo(valueAt(row, activeColumn.index)) : null;

  const evidenceCellText = evidenceColumn.state === "shifted" ? "" : sourceText(valueAt(row, evidenceColumn.index));
  const evidenceText = evidenceColumn.state === "present" ? evidenceCellText : "";
  const evidenceRequired = evidenceText ? normalizeYesNo(valueAt(row, evidenceColumn.index)) : null;

  const confirmationCellText = confirmationColumn.state === "shifted" ? "" : sourceText(valueAt(row, confirmationColumn.index));
  const confirmationText = confirmationColumn.state === "present" ? confirmationCellText : "";
  const confirmationRequired = confirmationText ? normalizeYesNo(valueAt(row, confirmationColumn.index)) : null;

  const confirmerCellText = confirmerEmailColumn.state === "shifted" ? "" : sourceText(valueAt(row, confirmerEmailColumn.index));
  const confirmerText = confirmerEmailColumn.state === "present" ? confirmerCellText : "";
  const confirmerEmail = confirmerText ? confirmerText.toLowerCase() : null;

  const unknownColumnWarnings = extraUnknownColumns.flatMap(({ index, label }) =>
    sourceText(valueAt(row, index))
      ? [`Column ${index + 1} ("${label}") is not a recognized Cendro column; the value was ignored.`]
      : [],
  );

  const warnings = [
    ...(referenceResult.error ? [referenceResult.error] : []),
    ...(parsedDate.error ? [parsedDate.error] : []),
    ...(quantityText && validQuantity === null ? ["Quantity must be a positive number."] : []),
    ...(kind === "jd" && rawFrequency && !recurrence ? [`Frequency "${rawFrequency}" is not supported. Use Daily, Alternate days, Weekly, Semi-monthly, Monthly, Quarterly, Bi-yearly, or Yearly.`] : []),
    ...(kind === "one_time" && rawPriority && !priority ? [`Priority "${rawPriority}" is not supported. Use Low, Medium, High, or Critical.`] : []),
    ...(isActiveText && isActive === null ? ["Is active must be Yes or No."] : []),
    ...(activeColumn.state === "unrecognized" && activeCellText ? [`Column ${activeColumn.index + 1} has a value but its header is not "Is Active"; the value was ignored.`] : []),
    ...(evidenceText && evidenceRequired === null ? ["Evidence required must be Yes or No."] : []),
    ...((evidenceColumn.state === "unrecognized" || evidenceColumn.state === "blank_header") && evidenceCellText ? [`Column ${evidenceColumn.index + 1} has a value but its header is not "Evidence Required"; the value was ignored.`] : []),
    ...(confirmationText && confirmationRequired === null ? ["Confirmation required must be Yes or No."] : []),
    ...(confirmationRequired === true && !confirmerText ? ["Confirmation required needs a confirmer email."] : []),
    ...(confirmationRequired !== true && confirmerText ? ["Confirmer email is only allowed when confirmation is required."] : []),
    ...((confirmationColumn.state === "unrecognized" || confirmationColumn.state === "blank_header") && confirmationCellText ? [`Column ${confirmationColumn.index + 1} has a value but its header is not "Confirmation required"; the value was ignored.`] : []),
    ...((confirmerEmailColumn.state === "unrecognized" || confirmerEmailColumn.state === "blank_header") && confirmerCellText ? [`Column ${confirmerEmailColumn.index + 1} has a value but its header is not "Confirmer email"; the value was ignored.`] : []),
    ...unknownColumnWarnings,
  ];

  const presentFields = [
    ...(rawReference ? ["reference"] : []),
    "title",
    ...(indices.description !== undefined ? ["description"] : []),
    ...(indices.notes !== undefined ? ["notes"] : []),
    ...(kind === "jd" ? ["recurrence"] : [...(indices.dueDate !== undefined ? ["dueDate"] : []), "priority"]),
    ...(indices.time !== undefined ? ["time"] : []),
    ...(indices.quantity !== undefined ? ["quantity"] : []),
    ...(indices.assignees !== undefined ? ["assignees"] : []),
    ...(isActiveText ? ["isActive"] : []),
    ...(evidenceText ? ["evidenceRequired"] : []),
    ...(confirmationText ? ["confirmationRequired"] : []),
    ...(confirmerText ? ["confirmerEmail"] : []),
  ] as TaskImportDraft["presentFields"];

  return taskImportDraftSchema.parse({
    rowKey: `${sourceSheet}:${sourceRow}`,
    sourceSheet,
    sourceRow,
    source: "cendro",
    kind,
    reference: referenceResult.value,
    title,
    description,
    notes,
    recurrence,
    dueDate: parsedDate.value,
    priority,
    time,
    quantity: validQuantity,
    rawAssigneeText: assignees.raw,
    assigneeEmails: assignees.emails,
    status: null,
    isActive,
    evidenceRequired,
    confirmationRequired,
    confirmerEmail,
    presentFields,
    warnings,
  });
}

function parseTaskSheet(rows: SheetData, kind: TaskImportKind, sheetName: string) {
  const headerIndex = findHeaderRow(rows, kind);
  if (headerIndex < 0) {
    const firstNonEmpty = rows.find((row) => rowHasValues(row));
    const found = firstNonEmpty ? firstNonEmpty.map((cell) => scalarText(cell)).filter(Boolean).slice(0, 10) : [];
    const required = kind === "jd" ? "Code, Title, Frequency" : "Code, Title, Priority";
    throw new Error(
      `The "${sheetName}" sheet headers do not match this version. Expected columns including ${required}${found.length ? ` (row 1 has: ${found.join(", ")})` : ""}.`,
    );
  }
  const columns = resolveColumns(rows[headerIndex], kind, sheetName);
  const drafts = rows
    .slice(headerIndex + 1)
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => rowHasValues(row))
    .map(({ row, index }) => makeDraft(kind, sheetName, headerIndex + index + 2, row, columns));
  return { rows: drafts, headerIndex };
}

function formatSheetList(sheets: readonly { sheet: string }[]) {
  return sheets.map((sheet) => `"${sheet.sheet}"`).join(", ");
}

function findSheetByName(
  sheets: readonly { sheet: string; data: SheetData }[],
  expectedName: string,
) {
  const normalizedTarget = normalizeHeader(expectedName);
  const matches = sheets.filter((sheet) => normalizeHeader(sheet.sheet) === normalizedTarget);
  if (matches.length <= 1) return matches[0];
  const exactMatches = matches.filter((sheet) => sheet.sheet === expectedName);
  if (exactMatches.length === 1) return exactMatches[0];
  throw new Error(
    `Multiple sheets match "${expectedName}" (${formatSheetList(matches)}). Keep only one "${expectedName}" sheet before importing.`,
  );
}

function findTaskSheetWithoutMetadata(
  sheets: readonly { sheet: string; data: SheetData }[],
  kind: TaskImportKind,
) {
  const expectedSheetName = taskSheetName(kind);
  const otherKind: TaskImportKind = kind === "jd" ? "one_time" : "jd";
  const otherSheetName = taskSheetName(otherKind);

  const byName = findSheetByName(sheets, expectedSheetName);
  if (byName) return byName;

  const otherByName = findSheetByName(sheets, otherSheetName);
  if (otherByName) {
    throw new Error(
      `This workbook contains "${otherByName.sheet}", not "${expectedSheetName}". Switch to the ${otherSheetName} page to import it.`,
    );
  }

  if (sheets.length === 1) return sheets[0];

  const matchingSheets = sheets.filter((sheet) => hasExactHeaderRow(sheet.data, kind));
  if (matchingSheets.length === 1) return matchingSheets[0];
  if (matchingSheets.length > 1) {
    throw new Error(
      `Multiple sheets match ${expectedSheetName} headers (${formatSheetList(matchingSheets)}). Rename the sheet you want to import to "${expectedSheetName}".`,
    );
  }

  const otherMatching = sheets.filter((sheet) => hasExactHeaderRow(sheet.data, otherKind));
  if (otherMatching.length > 0) {
    throw new Error(
      `This workbook looks like ${otherSheetName} (${formatSheetList(otherMatching)}), not ${expectedSheetName}. Switch to the ${otherSheetName} page to import it.`,
    );
  }

  const found = formatSheetList(sheets);
  throw new Error(
    `This workbook does not contain the "${expectedSheetName}" sheet for the selected task page${found ? ` (found: ${found})` : ""}.`,
  );
}

export function parseCendroWorkbookSheets(sheets: readonly { sheet: string; data: SheetData }[], activeCompanyId: string, kind: TaskImportKind): ParsedWorkbook {
  const expectedSheetName = taskSheetName(kind);
  const metadataSheet = findSheetByName(sheets, "Cendro Metadata");
  const missingMetadata = !metadataSheet;

  let taskSheet: { sheet: string; data: SheetData } | undefined;

  if (metadataSheet) {
    const metadata = metadataFromRows(metadataSheet.data);
    if (metadata.format && metadata.format !== TASK_IMPORT_FORMAT) {
      throw new Error(
        `This file is not a valid Cendro task workbook (format is "${metadata.format}", expected "${TASK_IMPORT_FORMAT}"). Export a Cendro workbook first to get the correct template.`,
      );
    }

    const missingFields: string[] = [];
    if (!metadata.format) missingFields.push("Format identifier");
    if (!metadata.rawVersion) missingFields.push("Schema version");
    if (!metadata.rawKind) missingFields.push("Task kind");
    if (!metadata.companyId) missingFields.push("Source company ID");
    if (missingFields.length > 0) {
      throw new Error(
        `This file is not a valid Cendro task workbook: the "Cendro Metadata" sheet is missing ${missingFields.join(", ")}. Export a fresh Cendro workbook and keep the "Cendro Metadata" sheet intact.`,
      );
    }

    if (metadata.version !== TASK_IMPORT_SCHEMA_VERSION) {
      throw new Error(
        `This Cendro workbook uses an unsupported schema version ("${metadata.rawVersion}"; expected ${TASK_IMPORT_SCHEMA_VERSION}). Export a fresh workbook from Cendro.`,
      );
    }
    if (!metadata.kind) {
      throw new Error(
        `The "Cendro Metadata" sheet has an unrecognized task kind ("${metadata.rawKind}"). Expected "jd" or "one_time".`,
      );
    }
    if (metadata.kind !== kind) {
      throw new Error(
        `This workbook is for ${taskSheetName(metadata.kind)}, not ${expectedSheetName}. Switch to the ${taskSheetName(metadata.kind)} page to import it.`,
      );
    }
    if (metadata.companyId !== activeCompanyId) {
      throw new Error(
        `This workbook belongs to another company${metadata.companyName ? ` ("${metadata.companyName}")` : ""}, not the currently selected company.`,
      );
    }

    taskSheet = findSheetByName(sheets, expectedSheetName);
    if (!taskSheet) {
      const found = formatSheetList(sheets);
      throw new Error(
        `This workbook does not contain the "${expectedSheetName}" sheet for the selected task page${found ? ` (found: ${found})` : ""}.`,
      );
    }
  } else {
    taskSheet = findTaskSheetWithoutMetadata(sheets, kind);
  }

  const parsed = parseTaskSheet(taskSheet.data, kind, taskSheet.sheet);
  if (parsed.rows.length === 0) throw new Error(`The "${taskSheet.sheet}" sheet contains no task rows to import.`);
  if (parsed.rows.length > TASK_IMPORT_MAX_ROWS) {
    throw new Error(`An import may contain at most ${TASK_IMPORT_MAX_ROWS} task rows (this file has ${parsed.rows.length}). Split it into smaller files and import each.`);
  }
  const duplicateRefs = duplicateReferences(parsed.rows);
  const rows = parsed.rows.map((row) => duplicateRefs.has(row.reference?.toUpperCase() ?? "") ? { ...row, warnings: [...row.warnings, "Duplicate reference in workbook."] } : row);
  return { rows, missingMetadata };
}

export function formulaCellsInXml(xml: string) {
  return /<f(?:\s|>)/i.test(xml);
}

function formulaCellRefsInXml(xml: string, limit = 5) {
  const refs: string[] = [];
  const cellPattern = /<c\b([^>]*?)(\/?)>/gi;
  let match: RegExpExecArray | null;
  while ((match = cellPattern.exec(xml)) !== null) {
    if (match[2] === "/") continue;
    const closeIndex = xml.indexOf("</c>", cellPattern.lastIndex);
    if (closeIndex < 0) break;
    const body = xml.slice(cellPattern.lastIndex, closeIndex);
    cellPattern.lastIndex = closeIndex + 4;
    if (!formulaCellsInXml(body)) continue;
    const refMatch = /\br="([A-Z]+\d+)"/i.exec(match[1]);
    if (refMatch) refs.push(refMatch[1]);
    if (refs.length >= limit) break;
  }
  return refs;
}

function normalizeZipPath(name: string) {
  return name.replace(/^\/+/, "").toLowerCase();
}

export async function preflightWorkbook(file: Blob) {
  let expandedBytes = 0;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(new Uint8Array(await file.arrayBuffer()), { filter: (entry) => {
      expandedBytes += entry.originalSize;
      if (expandedBytes > TASK_IMPORT_MAX_EXPANDED_BYTES) throw new Error("Workbook expands beyond the supported size limit.");
      const normalized = normalizeZipPath(entry.name);
      return normalized === "xl/workbook.xml" || /^xl\/worksheets\/[^/]+\.xml$/.test(normalized) || /vbaproject\.bin$/.test(normalized);
    } });
  } catch (err) {
    if (err instanceof Error && err.message === "Workbook expands beyond the supported size limit.") throw err;
    throw new Error("This file is not a readable .xlsx workbook. Save it again as a standard .xlsx file and retry.");
  }
  const normalizedEntries = Object.entries(entries).map(([path, bytes]) => [normalizeZipPath(path), bytes] as const);
  if (normalizedEntries.some(([path]) => /vbaproject\.bin$/.test(path))) {
    throw new Error("Macro-enabled workbook content is not supported. Save a macro-free copy as .xlsx first.");
  }
  const workbookEntry = normalizedEntries.find(([path]) => path === "xl/workbook.xml");
  const workbookXml = workbookEntry ? strFromU8(workbookEntry[1]) : "";
  const sheetCount = (workbookXml.match(/<sheet\b/gi) ?? []).length;
  if (!workbookXml || sheetCount === 0) throw new Error("This file is not a readable .xlsx workbook.");
  if (sheetCount > TASK_IMPORT_MAX_SHEETS) throw new Error(`Workbook may contain at most ${TASK_IMPORT_MAX_SHEETS} sheets.`);
  for (const [path, bytes] of normalizedEntries) {
    if (!/^xl\/worksheets\/[^/]+\.xml$/.test(path)) continue;
    const xml = strFromU8(bytes);
    if (formulaCellsInXml(xml)) {
      const refs = formulaCellRefsInXml(xml);
      const location = refs.length ? ` (cells ${refs.join(", ")})` : "";
      throw new Error(`This workbook contains formula cells${location}. Replace formulas with pasted literal values before importing.`);
    }
  }
  return entries;
}

export async function parseWorkbook(file: File, activeCompanyId: string, kind: TaskImportKind): Promise<ParsedWorkbook> {
  validateWorkbookFile(file);
  if (file.size > TASK_IMPORT_MAX_FILE_BYTES) throw new Error("Workbook must be 10 MB or smaller.");
  await preflightWorkbook(file);
  const sheets = await readXlsxFile(file);
  return parseCendroWorkbookSheets(sheets, activeCompanyId, kind);
}

export function validateWorkbookFile(file: Pick<File, "name" | "size" | "type">) {
  const name = file.name.toLowerCase();
  if (name.endsWith(".xls") || name.endsWith(".xlsm")) throw new Error("Legacy .xls and macro-enabled .xlsm files are not supported. Save a copy as .xlsx first.");
  if (!name.endsWith(".xlsx")) throw new Error("Choose an .xlsx workbook.");
}

function textCell(value: unknown) {
  return { value: protectFormulaText(scalarText(value)), type: String };
}

function dateCell(value: number | null | undefined) {
  return value == null ? null : { value: new Date(value), type: Date, format: "yyyy-mm-dd hh:mm" };
}

function taskRows(kind: TaskImportKind, tasks: readonly ExportTask[]): WriteSheetData {
  const headers = expectedHeaders(kind).map((value) => ({ value, fontWeight: "bold" as const, backgroundColor: "#EDEBE6" }));
  const rows: WriteSheetData = [headers];
  for (const task of tasks) {
    const evidenceCell = textCell(task.evidenceRequired === true ? "Yes" : "No");
    const confirmationCell = task.confirmationRequired == null ? null : textCell(task.confirmationRequired ? "Yes" : "No");
    const confirmerEmailCell = textCell(task.confirmationRequired === true ? task.confirmerEmail : null);
    const values: Cell[] = kind === "jd"
      ? [textCell(task.reference), textCell(task.title), textCell(task.description), textCell(task.notes), textCell(task.recurrence), textCell(task.time), task.quantity == null ? null : { value: task.quantity, type: Number }, textCell(task.assigneeEmails), textCell(task.isActive === false ? "No" : "Yes"), evidenceCell, confirmationCell, confirmerEmailCell]
      : [textCell(task.reference), textCell(task.title), textCell(task.description), textCell(task.notes), dateCell(task.dueDate), textCell(task.priority), textCell(task.time), task.quantity == null ? null : { value: task.quantity, type: Number }, textCell(task.assigneeEmails), evidenceCell, confirmationCell, confirmerEmailCell];
    rows.push(values);
  }
  return rows;
}

function metadataRows(metadata: WorkbookMetadata): WriteSheetData {
  return [
    [textCell("Format identifier"), textCell(metadata.format)],
    [textCell("Schema version"), { value: metadata.version, type: Number }],
    [textCell("Task kind"), textCell(metadata.kind)],
    [textCell("Source company ID"), textCell(metadata.companyId)],
    [textCell("Source company name"), textCell(metadata.companyName)],
    [textCell("Export timestamp"), textCell(metadata.exportedAt)],
    [],
    [textCell("Instructions"), textCell("Edit task fields. Use task code to create or update tasks. If the code exists, the task is updated; if not, a new task is created with that code. Blank assignee cells preserve existing assignees; new tasks need an assignee.")],
    [textCell("Frequency values"), textCell(Object.entries(recurrenceLabels).map(([key, label]) => `${key} = ${label}`).join("; "))],
    [textCell("Priority values"), textCell(Object.entries(priorityLabels).map(([key, label]) => `${key} = ${label}`).join("; "))],
    [textCell("Is active values"), textCell("JD tasks only: Yes or No. No makes the task inactive; blank leaves the current state unchanged.")],
    [textCell("Evidence required values"), textCell("Yes or No. Blank leaves the current state unchanged; new tasks default to No.")],
    [textCell("Confirmation required values"), textCell("Yes or No. Blank leaves the current state unchanged; new tasks default to No. Yes requires a confirmer email.")],
    [textCell("Confirmer email values"), textCell("Email of the company member who confirms completion. Required when confirmation is required; blank otherwise.")],
  ];
}

export async function exportTaskWorkbook(kind: TaskImportKind, companyId: string, companyName: string, tasks: readonly ExportTask[]) {
  const metadata = buildExportMetadata(kind, companyId, companyName, new Date().toISOString());
  return await writeXlsxFile([
    { sheet: taskSheetName(kind), data: taskRows(kind, tasks), columns: expectedHeaders(kind).map((header) => ({ width: Math.max(header.length + 2, 16) })), stickyRowsCount: 1, dateFormat: "yyyy-mm-dd hh:mm" },
    { sheet: "Cendro Metadata", data: metadataRows(metadata), columns: [{ width: 24 }, { width: 100 }] },
  ]);
}

export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
