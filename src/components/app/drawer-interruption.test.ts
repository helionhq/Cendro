import { afterEach, expect, test, vi } from "vitest";
import React, { act, createContext, useContext, useRef, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { createMockElement } from "./test-dom";
import Company from "./company-pages";
import { DetailDrawerLayout } from "./detail-drawer-layout";

Object.assign(window, {
  matchMedia: () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }),
});

type MotionTarget = {
  opacity?: number;
  transform?: string;
  pointerEvents?: string;
  transitionEnd?: { transform?: string };
};

const state = vi.hoisted(() => ({
  routerPush: vi.fn(),
  dialogOpen: false,
  holdExit: true,
  exitingChild: null as ReactElement | null,
}));

const PresenceExitContext = createContext(false);

function makeMotionComponent(tag: "div" | "aside") {
  return function MockMotion({
    children,
    className,
    animate,
    exit,
  }: {
    children?: ReactNode;
    className?: string;
    initial?: MotionTarget;
    animate?: MotionTarget;
    exit?: MotionTarget;
    transition?: unknown;
  }) {
    const isExiting = useContext(PresenceExitContext);
    const active = isExiting ? exit : animate;
    return React.createElement(
      tag,
      {
        className,
        "data-motion-exiting": isExiting ? "true" : "false",
        "data-motion-pointer-events": active?.pointerEvents ?? "",
        "data-motion-transform": active?.transform ?? "",
        "data-motion-transition-end-transform": active?.transitionEnd?.transform ?? "",
      },
      children,
    );
  };
}

vi.mock("motion/react", () => ({
  AnimatePresence: ({ children }: { children?: ReactNode }) => {
    const child = React.isValidElement(children) ? children : null;
    const prevRef = useRef<ReactElement | null>(null);
    if (child) {
      prevRef.current = child;
      state.exitingChild = null;
      return React.createElement(PresenceExitContext.Provider, { value: false }, child);
    }
    if (state.holdExit && prevRef.current) {
      state.exitingChild = prevRef.current;
      return React.createElement(PresenceExitContext.Provider, { value: true }, prevRef.current);
    }
    return null;
  },
  useReducedMotion: () => false,
  motion: {
    div: makeMotionComponent("div"),
    aside: makeMotionComponent("aside"),
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: state.routerPush }),
}));

vi.mock("./company-context", () => ({
  useCompany: () => ({
    activeCompanyId: "company-1",
    active: {
      company: { _id: "company-1", name: "Acme" },
      membership: { _id: "member-admin", role: "Admin", active: true },
      capabilities: [
        "company:manage_users",
        "company:manage_roles",
      ],
    },
  }),
}));

const companyOverview = {
  company: { _id: "company-1", name: "Acme", timeZone: "UTC", hasTimeZone: true },
  branches: [],
  departments: [],
  roles: [
    { _id: "role-admin", name: "Admin", capabilities: ["company:manage_users"], isSystem: true },
    { _id: "role-employee", name: "Employee", capabilities: [], isSystem: true },
  ],
  users: [
    {
      membership: {
        _id: "member-alice",
        role: "Employee",
        active: true,
        createdAt: 1_700_000_000_000,
      },
      branchIds: [],
      departmentIds: [],
      scope: { branchIds: [], departmentIds: [], userMembershipIds: [] },
      user: { _id: "user-alice", name: "Alice Smith", email: "alice@example.com" },
    },
    {
      membership: {
        _id: "member-bob",
        role: "Employee",
        active: true,
        createdAt: 1_700_000_100_000,
      },
      branchIds: [],
      departmentIds: [],
      scope: { branchIds: [], departmentIds: [], userMembershipIds: [] },
      user: { _id: "user-bob", name: "Bob Jones", email: "bob@example.com" },
    },
  ],
  invitations: [],
};

vi.mock("convex/react", () => {
  const mutate = vi.fn(async () => undefined);
  Object.assign(mutate, { withOptimisticUpdate: () => mutate });
  return {
    useQuery: (ref: Parameters<typeof getFunctionName>[0]) => {
      switch (getFunctionName(ref)) {
        case "companyManagement:overview": return companyOverview;
        case "workCalendar:get": return { workingDays: [1, 2, 3, 4, 5], holidays: [] };
        case "tasks:eligibleConfirmers": return { users: [], isTruncated: false };
        default: return undefined;
      }
    },
    useMutation: () => mutate,
    useAction: () => vi.fn(async () => undefined),
  };
});

const DialogOpenContext = createContext(false);

vi.mock("@radix-ui/react-dialog", () => ({
  Root: ({ open, children }: { open: boolean; children: ReactNode }) => {
    state.dialogOpen = open;
    return React.createElement(
      DialogOpenContext.Provider,
      { value: open },
      React.createElement("div", { "data-dialog-open": String(open) }, children),
    );
  },
  Portal: ({ children, forceMount }: { children: ReactNode; forceMount?: boolean }) => {
    const open = useContext(DialogOpenContext);
    return open || forceMount ? children : null;
  },
  Overlay: ({ children }: { children?: ReactNode; asChild?: boolean; forceMount?: boolean }) => children ?? null,
  Content: ({ children }: { children?: ReactNode; asChild?: boolean; forceMount?: boolean }) => children ?? null,
  Title: ({ children }: { children?: ReactNode }) => React.createElement("h2", null, children),
  Description: ({ children }: { children?: ReactNode }) => React.createElement("p", null, children),
  Close: ({ children }: { children?: ReactNode }) => children ?? null,
}));

vi.mock("@radix-ui/react-dropdown-menu", () => {
  const passthrough = ({ children }: { children?: ReactNode }) => children ?? null;
  return {
    Root: passthrough, Trigger: passthrough, Portal: passthrough, Content: passthrough,
    Sub: passthrough, SubTrigger: passthrough, SubContent: passthrough,
    Item: passthrough, Separator: () => null,
  };
});

vi.mock("@dnd-kit/react", () => ({
  DragDropProvider: ({ children }: { children?: ReactNode }) => children ?? null,
  useDroppable: () => ({ ref: () => {}, isDropTarget: false }),
}));

vi.mock("@dnd-kit/react/sortable", () => ({
  isSortable: () => false,
  useSortable: () => ({ ref: () => {}, handleRef: () => {}, isDragging: false }),
}));

let root: Root | undefined;
let container: ReturnType<typeof createMockElement>;

afterEach(async () => {
  vi.useRealTimers();
  state.routerPush.mockReset();
  state.dialogOpen = false;
  state.holdExit = true;
  state.exitingChild = null;
  if (root) await act(async () => root!.unmount());
  root = undefined;
});

function nodes(node: any): any[] {
  return [node, ...(node.children ?? []).flatMap(nodes)];
}

function text(node: any): string {
  return node.nodeValue ?? node.textContent ?? (node.children ?? []).map(text).join("");
}

function byAriaLabel(label: string) {
  return nodes(container).find((node) => node.getAttribute?.("aria-label") === label);
}

async function clickNode(node: any) {
  expect(node).toBeDefined();
  await act(async () => {
    node.dispatchEvent(new Event("click", { bubbles: true, cancelable: true }));
  });
}

test("MemberAccessDialog closes immediately mid-entrance, releases pointer events behind it, and switches members without a stale close", async () => {
  vi.useFakeTimers();
  container = createMockElement();
  root = createRoot(container);
  await act(async () => root!.render(React.createElement(Company)));

  await clickNode(byAriaLabel("Manage access for Alice Smith"));

  const getOverlay = () => nodes(container).find((node) => node.tagName === "DIV" && node.getAttribute?.("class")?.includes("z-40 bg-transparent"));
  const getDrawer = () => nodes(container).find((node) => node.tagName === "ASIDE" && node.getAttribute?.("class")?.includes("task-drawer"));

  expect(state.dialogOpen).toBe(true);
  expect(text(getDrawer())).toContain("Alice Smith");
  expect(getOverlay().getAttribute("data-motion-pointer-events")).toBe("auto");
  expect(getDrawer().getAttribute("data-motion-pointer-events")).toBe("auto");
  expect(getDrawer().getAttribute("data-motion-transition-end-transform")).toBe("none");

  await clickNode(byAriaLabel("Close access settings"));

  expect(state.dialogOpen).toBe(false);
  expect(getOverlay().getAttribute("data-motion-exiting")).toBe("true");
  expect(getOverlay().getAttribute("data-motion-pointer-events")).toBe("none");
  expect(getDrawer().getAttribute("data-motion-exiting")).toBe("true");
  expect(getDrawer().getAttribute("data-motion-pointer-events")).toBe("none");

  await clickNode(byAriaLabel("Manage access for Bob Jones"));

  expect(state.dialogOpen).toBe(true);
  expect(text(getDrawer())).toContain("Bob Jones");
  expect(getOverlay().getAttribute("data-motion-exiting")).toBe("false");
  expect(getOverlay().getAttribute("data-motion-pointer-events")).toBe("auto");
  expect(getDrawer().getAttribute("data-motion-exiting")).toBe("false");
  expect(getDrawer().getAttribute("data-motion-pointer-events")).toBe("auto");
  expect(getDrawer().getAttribute("data-motion-transition-end-transform")).toBe("none");

  await act(async () => {
    vi.advanceTimersByTime(1000);
  });

  expect(state.dialogOpen).toBe(true);
  expect(text(getDrawer())).toContain("Bob Jones");
});

test("DetailDrawerLayout blocks input while closing and restores pointer events and untransformed resting state on interrupted exit", async () => {
  container = createMockElement();
  root = createRoot(container);

  const renderDrawer = (detailId?: string) =>
    React.createElement(
      DetailDrawerLayout,
      {
        base: "/one-time-tasks",
        detailId,
        drawerKey: "one-drawer",
        label: "task",
        list: React.createElement("div", null, "List"),
      },
      React.createElement("div", null, detailId ?? "none"),
    );

  await act(async () => root!.render(renderDrawer("task-1")));

  const getDrawer = () => nodes(container).find((node) => node.tagName === "DIV" && node.getAttribute?.("class") === "task-drawer");

  expect(byAriaLabel("Close task details")).toBeDefined();
  expect(getDrawer().getAttribute("data-motion-pointer-events")).toBe("auto");
  expect(getDrawer().getAttribute("data-motion-transition-end-transform")).toBe("none");

  await clickNode(byAriaLabel("Close task details"));

  expect(state.routerPush).toHaveBeenCalledWith("/one-time-tasks");
  expect(byAriaLabel("Close task details")).toBeUndefined();
  expect(getDrawer().getAttribute("data-motion-pointer-events")).toBe("none");

  await act(async () => root!.render(renderDrawer(undefined)));
  expect(getDrawer().getAttribute("data-motion-exiting")).toBe("true");
  expect(getDrawer().getAttribute("data-motion-pointer-events")).toBe("none");

  await act(async () => root!.render(renderDrawer("task-2")));
  expect(byAriaLabel("Close task details")).toBeDefined();
  expect(getDrawer().getAttribute("data-motion-exiting")).toBe("false");
  expect(getDrawer().getAttribute("data-motion-pointer-events")).toBe("auto");
  expect(getDrawer().getAttribute("data-motion-transition-end-transform")).toBe("none");
});
