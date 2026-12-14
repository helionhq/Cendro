import { afterEach, expect, test, vi } from "vitest";
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMockElement } from "./test-dom";
import { TaskImportExportMenu } from "./task-import-dialog";
import type { TaskImportDraft } from "@/lib/task-import/schema";

const state = vi.hoisted(() => ({
  missingMetadata: false,
  previewRows: [] as Record<string, unknown>[],
  commitCalls: [] as Record<string, unknown>[],
  notifications: [] as { type: "success" | "error"; message: string }[],
}));

vi.mock("convex/react", () => ({
  useConvex: () => ({
    mutation: async () => ({
      rows: state.previewRows,
      canCreate: true,
      canUpdate: true,
      previewId: "preview-1",
    }),
  }),
  useMutation: () => async (args: Record<string, unknown>) => {
    state.commitCalls.push(args);
    return {
      created: state.previewRows.filter((r) => r.operation === "create").length,
      updated: state.previewRows.filter((r) => r.operation === "update").length,
      skipped: 0,
      failed: 0,
      taskReferences: [],
    };
  },
}));

vi.mock("./company-context", () => ({
  useCompany: () => ({
    activeCompanyId: "company-1",
    active: {
      company: { name: "Acme Corp" },
      capabilities: ["tasks:jd:import", "tasks:jd:export"],
    },
  }),
}));

vi.mock("@/lib/task-import/workbook", () => ({
  parseWorkbook: async () => ({
    rows: state.previewRows.map((row) => row.draft),
    missingMetadata: state.missingMetadata,
  }),
  exportTaskWorkbook: async () => ({ toBlob: async () => new Blob(["wb"]) }),
  downloadBlob: () => {},
}));

vi.mock("@radix-ui/react-dialog", () => ({
  Root: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? children : null),
  Portal: ({ children }: { children: ReactNode }) => children,
  Overlay: () => null,
  Content: ({ children }: { children: ReactNode }) => React.createElement("div", { role: "dialog" }, children),
  Title: ({ children }: { children: ReactNode }) => React.createElement("h2", null, children),
  Description: ({ children }: { children: ReactNode }) => React.createElement("p", null, children),
  Close: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("@radix-ui/react-dropdown-menu", () => {
  const pass = ({ children }: { children: ReactNode }) => children;
  return { Root: pass, Trigger: pass, Portal: pass, Content: pass, Item: pass };
});

function sampleDraft(reference: string, sourceRow: number): TaskImportDraft {
  return {
    rowKey: `JD Tasks:${sourceRow}`,
    sourceSheet: "JD Tasks",
    sourceRow,
    source: "cendro",
    kind: "jd",
    reference,
    title: `Task ${reference}`,
    description: null,
    notes: null,
    recurrence: "daily",
    dueDate: null,
    priority: null,
    time: null,
    quantity: null,
    rawAssigneeText: "a@example.com",
    assigneeEmails: ["a@example.com"],
    status: null,
    isActive: true,
    evidenceRequired: false,
    confirmationRequired: false,
    confirmerEmail: null,
    presentFields: ["reference", "title", "recurrence", "assignees"],
    warnings: [],
  };
}

function collectNodes(node: any, out: any[] = []): any[] {
  if (!node) return out;
  out.push(node);
  for (const child of node.childNodes ?? []) collectNodes(child, out);
  return out;
}

function textContent(node: any): string {
  if (!node) return "";
  if (node.nodeType === 3) return String(node.nodeValue ?? "");
  if (typeof node.textContent === "string" && (!node.childNodes || node.childNodes.length === 0)) return node.textContent;
  return (node.childNodes ?? []).map(textContent).join("");
}

function findButton(root: any, label: string) {
  return collectNodes(root).find((el) => el.tagName === "BUTTON" && textContent(el).trim() === label);
}

function findFileInput(root: any) {
  return collectNodes(root).find((el) => el.tagName === "INPUT" && (el.type === "file" || el.getAttribute("type") === "file"));
}

function triggerFileChange(input: any, file: File) {
  const reactPropsKey = Object.keys(input).find((key) => key.startsWith("__reactProps$"));
  if (!reactPropsKey) throw new Error("React props not found on input");
  const props = input[reactPropsKey];
  input.files = [file];
  props.onChange({ target: input, currentTarget: input });
}

function clickButton(button: any) {
  const reactPropsKey = Object.keys(button).find((key) => key.startsWith("__reactProps$"));
  if (!reactPropsKey) throw new Error("React props not found on button");
  button[reactPropsKey].onClick();
}

let container: any;
let root: Root | undefined;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  state.missingMetadata = false;
  state.previewRows = [];
  state.commitCalls = [];
  state.notifications = [];
});

test("prompts for confirmation when Cendro Metadata is missing and commits only after confirming", async () => {
  state.missingMetadata = true;
  state.previewRows = [
    {
      rowKey: "JD Tasks:2",
      sourceSheet: "JD Tasks",
      sourceRow: 2,
      operation: "create",
      reference: "JD-001",
      draft: sampleDraft("JD-001", 2),
      current: null,
      proposedAssigneeMembershipIds: ["m1"],
      unresolvedAssigneeHints: [],
      errors: [],
      warnings: [],
      include: true,
    },
    {
      rowKey: "JD Tasks:3",
      sourceSheet: "JD Tasks",
      sourceRow: 3,
      operation: "update",
      reference: "JD-002",
      draft: sampleDraft("JD-002", 3),
      current: { updatedAt: 100 },
      proposedAssigneeMembershipIds: ["m1"],
      unresolvedAssigneeHints: [],
      errors: [],
      warnings: [],
      include: true,
    },
  ];

  container = createMockElement("div");
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(TaskImportExportMenu, {
        kind: "jd",
        onNotification: (n) => state.notifications.push(n),
      }),
    );
  });

  const fileInput = findFileInput(container);
  await act(async () => {
    triggerFileChange(fileInput, new File(["wb"], "edited-tasks.xlsx"));
    await Promise.resolve();
  });

  expect(state.commitCalls).toHaveLength(0);
  const dialogText = textContent(container);
  expect(dialogText).toContain("Confirm Import");
  expect(dialogText).toContain("Acme Corp");
  expect(dialogText).toContain("2 (1 new, 1 update)");

  const cancelButton = findButton(container, "Cancel");
  await act(async () => {
    clickButton(cancelButton);
  });
  expect(state.commitCalls).toHaveLength(0);
  expect(textContent(container)).not.toContain("Confirm Import");

  await act(async () => {
    triggerFileChange(fileInput, new File(["wb"], "edited-tasks.xlsx"));
    await Promise.resolve();
  });

  const confirmButton = findButton(container, "Import 2 tasks");
  await act(async () => {
    clickButton(confirmButton);
    await Promise.resolve();
  });

  expect(state.commitCalls).toHaveLength(1);
  expect(state.notifications).toEqual([
    { type: "success", message: "Successfully imported 2 tasks (1 created, 1 updated)." },
  ]);
});

test("commits immediately without confirmation dialog when Cendro Metadata is present", async () => {
  state.missingMetadata = false;
  state.previewRows = [
    {
      rowKey: "JD Tasks:2",
      sourceSheet: "JD Tasks",
      sourceRow: 2,
      operation: "create",
      reference: "JD-001",
      draft: sampleDraft("JD-001", 2),
      current: null,
      proposedAssigneeMembershipIds: ["m1"],
      unresolvedAssigneeHints: [],
      errors: [],
      warnings: [],
      include: true,
    },
  ];

  container = createMockElement("div");
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(TaskImportExportMenu, {
        kind: "jd",
        onNotification: (n) => state.notifications.push(n),
      }),
    );
  });

  const fileInput = findFileInput(container);
  await act(async () => {
    triggerFileChange(fileInput, new File(["wb"], "jd-tasks.xlsx"));
    await Promise.resolve();
  });

  expect(state.commitCalls).toHaveLength(1);
  expect(textContent(container)).not.toContain("Confirm Import");
  expect(state.notifications).toEqual([
    { type: "success", message: "Successfully imported 1 task (1 created, 0 updated)." },
  ]);
});

test("prompts for confirmation when metadata is present but a misspelled header caused values to be ignored", async () => {
  state.missingMetadata = false;
  state.previewRows = [
    {
      rowKey: "JD Tasks:2",
      sourceSheet: "JD Tasks",
      sourceRow: 2,
      operation: "update",
      reference: "JD-001",
      draft: sampleDraft("JD-001", 2),
      current: { updatedAt: 100 },
      proposedAssigneeMembershipIds: ["m1"],
      unresolvedAssigneeHints: [],
      errors: [],
      warnings: ['Column 5 ("Due Dat") is not a recognized Cendro column; the value was ignored.'],
      include: true,
    },
  ];

  container = createMockElement("div");
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(TaskImportExportMenu, {
        kind: "jd",
        onNotification: (n) => state.notifications.push(n),
      }),
    );
  });

  const fileInput = findFileInput(container);
  await act(async () => {
    triggerFileChange(fileInput, new File(["wb"], "jd-tasks.xlsx"));
    await Promise.resolve();
  });

  expect(state.commitCalls).toHaveLength(0);
  const dialogText = textContent(container);
  expect(dialogText).toContain("Confirm Import");
  expect(dialogText).toContain("One or more columns were not recognized");
  expect(dialogText).toContain('Column 5 ("Due Dat") is not a recognized Cendro column; the value was ignored.');
});
