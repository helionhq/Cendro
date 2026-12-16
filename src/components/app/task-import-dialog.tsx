"use client";

import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpDown,
  ChevronDown,
  Download,
  LoaderCircle,
  Upload,
  X,
} from "lucide-react";
import { useConvex, useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { useRef, useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { useCompany } from "./company-context";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { TaskImportDraft, TaskImportKind } from "@/lib/task-import/schema";

const loadWorkbook = () => import("@/lib/task-import/workbook");

type PageKind = "jd" | "one";
type ReviewRow = {
  rowKey: string;
  sourceSheet: string;
  sourceRow: number;
  operation: "create" | "update" | "blocked";
  reference: string | null;
  draft: TaskImportDraft;
  current: { updatedAt?: number } | null;
  proposedAssigneeMembershipIds: string[];
  unresolvedAssigneeHints: string[];
  errors: string[];
  warnings: string[];
  include: boolean;
};

type PendingConfirm = {
  fileName: string;
  companyId: Id<"companies">;
  companyName: string;
  rows: ReviewRow[];
  importKey: string;
  previewId: Id<"taskImportPreviews">;
  missingMetadata: boolean;
  hasIgnoredColumnWarnings: boolean;
};

function hasIgnoredColumnWarning(row: ReviewRow) {
  return row.warnings.some((warning) => warning.includes("the value was ignored."));
}

function taskKind(kind: PageKind): TaskImportKind {
  return kind === "jd" ? "jd" : "one_time";
}

function rowBlocksImport(row: ReviewRow) {
  return row.operation === "blocked" || row.errors.length > 0;
}

function importErrorMessage(err: unknown, fallback: string) {
  if (err instanceof ConvexError && typeof err.data === "string") return err.data;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

export function TaskImportExportMenu({
  kind,
  onNotification,
  selectedCount = 0,
  onExportSelected,
}: {
  kind: PageKind;
  onNotification?: (notification: { type: "success" | "error"; message: string }) => void;
  selectedCount?: number;
  onExportSelected?: () => void;
}) {
  const { activeCompanyId, active } = useCompany();
  const kindPrefix = kind === "jd" ? "tasks:jd" : "tasks:one_time";
  const canImport = active?.capabilities.includes(`${kindPrefix}:import`) ?? false;
  const canExport = active?.capabilities.includes(`${kindPrefix}:export`) ?? false;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const convex = useConvex();
  const commit = useMutation(api.taskImports.commitTaskImportBatch);

  const [importBusy, setImportBusy] = useState(false);
  const [issuesOpen, setIssuesOpen] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<ReviewRow[]>([]);

  const [exportBusy, setExportBusy] = useState(false);

  const isBusy = importBusy || exportBusy;

  async function handleExport() {
    if (!activeCompanyId || !active || exportBusy) return;
    setExportBusy(true);
    try {
      const rows: any[] = [];
      let cursor: string | null = null;
      let isDone = false;
      while (!isDone) {
        const page: { page: any[]; continueCursor: string; isDone: boolean } = await convex.query(api.tasks.exportRows, {
          companyId: activeCompanyId,
          kind: taskKind(kind),
          paginationOpts: { numItems: 200, cursor },
        });
        rows.push(...page.page);
        cursor = page.continueCursor;
        isDone = page.isDone;
      }
      const { exportTaskWorkbook, downloadBlob } = await loadWorkbook();
      const workbook = await exportTaskWorkbook(taskKind(kind), activeCompanyId, active.company.name, rows);
      downloadBlob(await workbook.toBlob(), `${kind === "jd" ? "jd-tasks" : "one-time-tasks"}.xlsx`);
      onNotification?.({
        type: "success",
        message: `Successfully exported ${rows.length} task${rows.length === 1 ? "" : "s"}.`,
      });
    } catch (err) {
      onNotification?.({
        type: "error",
        message: importErrorMessage(err, "Could not export tasks."),
      });
    } finally {
      setExportBusy(false);
    }
  }

  async function handleFile(file: File) {
    if (!activeCompanyId) return;
    setImportBusy(true);
    setFileName(file.name);
    const importKey = crypto.randomUUID();
    try {
      const { parseWorkbook } = await loadWorkbook();
      const parsed = await parseWorkbook(file, activeCompanyId, taskKind(kind));
      if (parsed.rows.length === 0) {
        throw new Error("No task rows found in this workbook.");
      }

      const preview = await convex.mutation(api.taskImports.previewTaskImport, {
        companyId: activeCompanyId,
        kind: taskKind(kind),
        drafts: parsed.rows,
      });

      const nextRows = preview.rows as ReviewRow[];
      const hasIgnoredColumnWarnings = nextRows.some(hasIgnoredColumnWarning);
      if (nextRows.some(rowBlocksImport)) {
        setRows(nextRows);
        setIssuesOpen(true);
      } else if (parsed.missingMetadata || hasIgnoredColumnWarnings) {
        setPendingConfirm({
          fileName: file.name,
          companyId: activeCompanyId,
          companyName: active?.company.name ?? "the active company",
          rows: nextRows,
          importKey,
          previewId: preview.previewId,
          missingMetadata: parsed.missingMetadata,
          hasIgnoredColumnWarnings,
        });
      } else {
        await executeImport(nextRows, importKey, preview.previewId);
      }
    } catch (err) {
      onNotification?.({
        type: "error",
        message: importErrorMessage(err, "Could not import workbook."),
      });
    } finally {
      setImportBusy(false);
    }
  }

  async function executeImport(rowsToImport: ReviewRow[], importKey: string, previewId: Id<"taskImportPreviews">) {
    if (!activeCompanyId) return;
    setImportBusy(true);
    try {
      const result = await commit({
        companyId: activeCompanyId,
        kind: taskKind(kind),
        importKey,
        batchKey: `${importKey}:0`,
        source: "cendro",
        previewId,
        rows: rowsToImport.map((row) => ({
          draft: row.draft,
          include: true,
          expectedUpdatedAt: row.current?.updatedAt,
          selectedAssigneeMembershipIds:
            row.draft.assigneeEmails.length || row.draft.rawAssigneeText.trim()
              ? (row.proposedAssigneeMembershipIds as Id<"companyMemberships">[])
              : null,
        })),
      });
      onNotification?.({
        type: "success",
        message: `Successfully imported ${rowsToImport.length} task${rowsToImport.length === 1 ? "" : "s"} (${result.created} created, ${result.updated} updated).`,
      });
    } catch (err) {
      onNotification?.({
        type: "error",
        message: `Nothing was imported. ${importErrorMessage(err, "Import failed.")}`,
      });
    } finally {
      setImportBusy(false);
    }
  }

  async function handleConfirmImport() {
    if (!pendingConfirm || importBusy) return;
    if (pendingConfirm.companyId !== activeCompanyId) {
      setPendingConfirm(null);
      onNotification?.({
        type: "error",
        message: "Active company changed before confirmation. Upload the file again.",
      });
      return;
    }
    const target = pendingConfirm;
    await executeImport(target.rows, target.importKey, target.previewId);
    setPendingConfirm(null);
  }

  const blockedRows = rows.filter(rowBlocksImport);
  const warningOnlyRows = rows.filter((r) => !rowBlocksImport(r) && r.warnings.length > 0);
  const issueRows = [...blockedRows, ...warningOnlyRows];
  const confirmCreateCount = pendingConfirm ? pendingConfirm.rows.filter((r) => r.operation === "create").length : 0;
  const confirmUpdateCount = pendingConfirm ? pendingConfirm.rows.filter((r) => r.operation === "update").length : 0;
  const confirmWarningRows = pendingConfirm ? pendingConfirm.rows.filter((r) => r.warnings.length > 0) : [];

  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button
            variant="secondary"
            size="sm"
            className="whitespace-nowrap"
            disabled={isBusy || !activeCompanyId}
            aria-label="Import or export tasks"
          >
            {isBusy ? (
              <LoaderCircle className="h-4 w-4 animate-spin" />
            ) : (
              <ArrowUpDown className="h-4 w-4" />
            )}
            <span>
              {exportBusy
                ? "Exporting..."
                : importBusy
                ? "Importing..."
                : "Import / Export"}
            </span>
            <ChevronDown className="h-3.5 w-3.5 opacity-60" />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="end" sideOffset={6} className="task-menu min-w-44">
            {canImport && (
              <DropdownMenu.Item
                className="task-menu-item"
                disabled={isBusy}
                onSelect={() => fileInputRef.current?.click()}
              >
                <Upload className="h-4 w-4" />
                <span>Import tasks</span>
              </DropdownMenu.Item>
            )}
            {canExport && (
              <DropdownMenu.Item
                className="task-menu-item"
                disabled={isBusy}
                onSelect={() => selectedCount > 0 && onExportSelected ? onExportSelected() : void handleExport()}
              >
                <Download className="h-4 w-4" />
                <span>{selectedCount > 0 && onExportSelected ? `Export ${selectedCount} selected` : "Export tasks"}</span>
              </DropdownMenu.Item>
            )}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>

      <input
        ref={fileInputRef}
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        className="sr-only"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleFile(file);
          e.currentTarget.value = "";
        }}
      />

      <Dialog.Root open={issuesOpen} onOpenChange={setIssuesOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="motion-dialog-backdrop fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px]" />
          <Dialog.Content
            className="motion-dialog-panel fixed inset-3 z-50 flex max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] text-[var(--ink)] shadow-[var(--shadow-elevated)] md:inset-y-12 md:left-1/2 md:w-full md:-translate-x-1/2"
          >
            <div className="flex shrink-0 items-center justify-between border-b border-[var(--hairline)] px-5 py-4">
              <div className="flex items-center gap-3">
                <AlertCircle className="h-5 w-5 text-[var(--badge-red-fg)]" />
                <div>
                  <Dialog.Title className="text-[15px] font-semibold">Import Blocked</Dialog.Title>
                  <Dialog.Description className="mt-0.5 text-[12px] text-[var(--ink-muted)]">
                    {fileName} · {blockedRows.length} blocked{warningOnlyRows.length > 0 ? ` · ${warningOnlyRows.length} with warnings` : ""} of {rows.length} {rows.length === 1 ? "row" : "rows"}
                  </Dialog.Description>
                </div>
              </div>
              <Dialog.Close asChild>
                <button type="button" className="task-icon-btn" aria-label="Close dialog">
                  <X className="h-4 w-4" />
                </button>
              </Dialog.Close>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-5 space-y-4">
              <div className="flex items-start gap-2 rounded-lg bg-[var(--surface-muted)] p-3 text-[13px] text-[var(--ink-muted)]">
                <span>
                  Nothing was imported. Fix these rows in the original file, then upload the file again.
                </span>
              </div>

              <div className="space-y-3">
                {issueRows.map((row) => (
                  <div
                    key={row.rowKey}
                    className="rounded-xl border border-[var(--hairline)] bg-[var(--surface)] p-4 shadow-sm"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[12px] font-semibold text-[var(--ink)]">
                            {row.reference || "Missing Code"}
                          </span>
                          <span className="text-[11px] text-[var(--ink-muted)]">
                            {row.sourceSheet} · row {row.sourceRow}
                          </span>
                        </div>
                        <p className="mt-1 text-[13px] font-medium text-[var(--ink)]">
                          {row.draft.title || "(Untitled task)"}
                        </p>
                      </div>

                      <span
                        className={cn(
                          "rounded px-2 py-0.5 text-[11px] font-medium",
                          rowBlocksImport(row)
                            ? "bg-[var(--badge-red-bg)] text-[var(--badge-red-fg)]"
                            : "bg-[var(--badge-yellow-bg)] text-[var(--badge-yellow-fg)]"
                        )}
                      >
                        {rowBlocksImport(row) ? "Blocked" : "Warning"}
                      </span>
                    </div>

                    {row.errors.length > 0 && (
                      <div className="mt-2 space-y-1 text-[12px] text-[var(--danger)]">
                        {row.errors.map((msg, i) => (
                          <div key={i}>• {msg}</div>
                        ))}
                      </div>
                    )}

                    {row.warnings.length > 0 && (
                      <div className="mt-2 space-y-1 text-[12px] text-[var(--badge-yellow-fg)]">
                        {row.warnings.map((msg, i) => (
                          <div key={i}>• {msg}</div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="flex shrink-0 items-center justify-end border-t border-[var(--hairline)] px-5 py-4">
              <Dialog.Close asChild>
                <Button variant="primary" size="sm">
                  Close
                </Button>
              </Dialog.Close>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={pendingConfirm !== null}
        onOpenChange={(open) => {
          if (!open && !importBusy) setPendingConfirm(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="motion-dialog-backdrop fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px]" />
          <Dialog.Content
            className="motion-dialog-panel fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-2rem)] w-[calc(100%-1.5rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] text-[var(--ink)] shadow-[var(--shadow-elevated)]"
          >
            <div className="flex shrink-0 items-center justify-between border-b border-[var(--hairline)] px-5 py-4">
              <div className="flex items-center gap-3">
                <AlertTriangle className="h-5 w-5 text-[var(--badge-yellow-fg)]" />
                <div>
                  <Dialog.Title className="text-[15px] font-semibold">Confirm Import</Dialog.Title>
                  <Dialog.Description className="mt-0.5 text-[12px] text-[var(--ink-muted)]">
                    {pendingConfirm?.fileName}
                  </Dialog.Description>
                </div>
              </div>
              <Dialog.Close asChild>
                <button type="button" className="task-icon-btn" aria-label="Close dialog" disabled={importBusy}>
                  <X className="h-4 w-4" />
                </button>
              </Dialog.Close>
            </div>

            {pendingConfirm && (
              <div className="min-h-0 flex-1 overflow-y-auto p-5 space-y-4">
                {pendingConfirm.missingMetadata && (
                  <div className="rounded-lg bg-[var(--badge-yellow-bg)] p-3 text-[13px] text-[var(--badge-yellow-fg)]">
                    This workbook does not have a <span className="font-medium">Cendro Metadata</span> sheet, so Cendro could not verify which company it was exported from. Review the summary below before importing.
                  </div>
                )}

                {pendingConfirm.hasIgnoredColumnWarnings && (
                  <div className="rounded-lg bg-[var(--badge-yellow-bg)] p-3 text-[13px] text-[var(--badge-yellow-fg)]">
                    One or more columns were not recognized, so their values will be ignored. Review the warnings below before importing, or cancel and fix the column headers.
                  </div>
                )}

                <div className="rounded-xl border border-[var(--hairline)] bg-[var(--surface-muted)] p-4 text-[13px] space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[var(--ink-muted)]">Target company</span>
                    <span className="font-medium text-[var(--ink)]">{pendingConfirm.companyName}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[var(--ink-muted)]">Task type</span>
                    <span className="font-medium text-[var(--ink)]">
                      {kind === "jd" ? "Job Description" : "One-Time Tasks"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[var(--ink-muted)]">Rows validated</span>
                    <span className="font-medium text-[var(--ink)]">
                      {pendingConfirm.rows.length} ({confirmCreateCount} new, {confirmUpdateCount} update{confirmUpdateCount === 1 ? "" : "s"})
                    </span>
                  </div>
                </div>

                {confirmWarningRows.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-[12px] font-medium text-[var(--ink-muted)]">
                      Notes ({confirmWarningRows.length} {confirmWarningRows.length === 1 ? "row" : "rows"})
                    </p>
                    <div className="max-h-40 overflow-y-auto space-y-2">
                      {confirmWarningRows.map((row) => (
                        <div
                          key={row.rowKey}
                          className="rounded-lg border border-[var(--hairline)] bg-[var(--surface)] px-3 py-2 text-[12px]"
                        >
                          <div className="font-mono font-medium text-[var(--ink)]">
                            {row.reference} · row {row.sourceRow}
                          </div>
                          <div className="mt-1 space-y-0.5 text-[var(--badge-yellow-fg)]">
                            {row.warnings.map((msg, i) => (
                              <div key={i}>• {msg}</div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--hairline)] px-5 py-4">
              <Button
                variant="secondary"
                size="sm"
                disabled={importBusy}
                onClick={() => setPendingConfirm(null)}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={importBusy}
                onClick={() => void handleConfirmImport()}
              >
                {importBusy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : null}
                <span>
                  {importBusy
                    ? "Importing..."
                    : `Import ${pendingConfirm?.rows.length ?? 0} task${pendingConfirm?.rows.length === 1 ? "" : "s"}`}
                </span>
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
