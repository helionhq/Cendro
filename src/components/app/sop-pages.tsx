"use client";

import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsRight,
  FileText,
  Hash,
  History,
  Inbox,
  Layers,
  PanelRight,
  Pencil,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  User,
  Users,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useMutation, usePaginatedQuery, useQuery, useQuery_experimental } from "convex/react";
import { DragDropProvider } from "@dnd-kit/react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { useCompany } from "./company-context";
import { requestDetailDrawerClose } from "./detail-drawer-motion";
import { PageHeader } from "./page-header";
import { TaskCellPopover } from "./task-cell-popover";
import { ListDragOverlay, ListDragRailRow, ListSortableRow, useListDrag, type ListDrag } from "./list-dnd";
import { ListSortHeader } from "./list-sort-header";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { RequiredIndicator } from "@/components/ui/required-indicator";
import { ListPreferenceController, type ListPreference, type ListPreferenceControllerOptions } from "@/lib/list-preference-controller";
import { insertListItem } from "@/lib/list-drag";
import { useIsCoarsePointer } from "@/lib/use-is-coarse-pointer";
import { mergeFilteredListOrder, sameListOrder } from "@/lib/list-order";
import { filterSopListRows, restoreSopListCustomOrder, sortSopListRows, type SopListOrderingRow } from "@/lib/sop-list-order";
import {
  defaultSopListSort,
  defaultSopListSortDirection,
  defaultSopListSortField,
  initialSopListSortDirection,
  sopListOrderLimit,
  type SopListSort,
  type SopListSortDirection,
  type SopListSortField,
} from "@/lib/sop-list-sort";
import { sopTargetName } from "@/lib/sop-target-name";
import { SopRichTextEditor, SopRichTextViewer } from "./sop-rich-text";
import { getDetailPreview, seedDetailPreview } from "@/lib/detail-preview";
import { removeFromListPages } from "@/lib/convex-optimistic";
import { cn, formatDate, initials } from "@/lib/utils";

type ScopeType = "company" | "branch" | "department" | "user";
type EditableScopeType = "company" | "branch" | "department" | "user";
type CreateScopeType = EditableScopeType;
type SopView = "all" | "my";
type SopScopeFilter = "all" | ScopeType;
type SopScopeOptions = { branches: { _id: Id<"branches">; name: string }[]; departments: { _id: Id<"departments">; name: string; branchId: Id<"branches">; branchName?: string }[]; users: { membership: { _id: Id<"companyMemberships">; role: string }; user: { name: string; firstName?: string; imageUrl?: string | null } }[] };
type SopTargetUser = { firstName?: string; name?: string; imageUrl?: string | null } | null | undefined;

const editableScopeTypes: EditableScopeType[] = ["company", "branch", "department", "user"];

const scopeLabels: Record<ScopeType, string> = {
  company: "Company",
  branch: "Branch",
  department: "Department",
  user: "User",
};

const toneClasses: Record<string, string> = {
  blue: "bg-[var(--badge-blue-bg)] text-[var(--badge-blue-fg)]",
  green: "bg-[var(--badge-green-bg)] text-[var(--badge-green-fg)]",
  yellow: "bg-[var(--badge-yellow-bg)] text-[var(--badge-yellow-fg)]",
  neutral: "bg-[var(--badge-neutral-bg)] text-[var(--badge-neutral-fg)]",
  proposal: "bg-[#f0dfbc] text-[#6b552d]",
};

function scopeTone(scopeType: ScopeType): string {
  if (scopeType === "company") return "blue";
  if (scopeType === "branch") return "green";
  if (scopeType === "department") return "yellow";
  return "proposal";
}

function canManageSop(active: { capabilities: string[] } | null | undefined, scopeType: ScopeType) {
  return active?.capabilities.includes(`sops:manage:${scopeType}`) ?? false;
}
function canCreateSops(active: { capabilities: string[] } | null | undefined) {
  return Boolean(active?.capabilities.includes("sops:create") && editableScopeTypes.some((scope) => active.capabilities.includes(`sops:manage:${scope}`)));
}
function canLoadSopScopeOptions(active: { capabilities: string[] } | null | undefined) {
  return Boolean(active?.capabilities.some((capability) => capability === "sops:manage:branch" || capability === "sops:manage:department" || capability === "sops:manage:user"));
}

function relativeTime(ms?: number) {
  if (!ms) return "";
  const diff = Date.now() - ms;
  const min = 60_000, hr = 3_600_000, day = 86_400_000;
  if (diff < 0) return "just now";
  if (diff < min) return "just now";
  if (diff < hr) return `${Math.floor(diff / min)}m ago`;
  if (diff < day) return `${Math.floor(diff / hr)}h ago`;
  if (diff < 7 * day) return `${Math.floor(diff / day)}d ago`;
  return formatDate(ms);
}

function useDebouncedValue<T>(value: T, delay = 220): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

function autoSize(ref: React.RefObject<HTMLTextAreaElement | null>) {
  const el = ref.current;
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

function ScopePill({ scopeType, size = "sm" }: { scopeType: ScopeType; size?: "sm" | "md" }) {
  return (
    <span className={cn("sop-scope-pill", toneClasses[scopeTone(scopeType)], size === "md" && "sop-scope-pill-md")}>
      {scopeLabels[scopeType]}
    </span>
  );
}

function DialogSelectPicker<T extends string>({ ariaLabel, value, options, onChange, placeholder = "Select", disabled = false, required = false }: { ariaLabel: string; required?: boolean; value: T | ""; options: { value: T; label: string; helper?: string }[]; onChange: (value: T) => void; placeholder?: string; disabled?: boolean }) {
  const selectedOption = options.find((option) => option.value === value);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" aria-label={`${ariaLabel}${required ? " (required)" : ""}: ${selectedOption?.label ?? placeholder}`} className="task-inline-control" data-interactive="true" disabled={disabled} onClick={(event) => event.stopPropagation()}>
          <span className={cn("truncate", !selectedOption && "text-[var(--ink-faint)]")}>{selectedOption?.label ?? placeholder}</span>
          <ChevronDown className="h-4 w-4 shrink-0 text-[var(--ink-faint)]" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="start" sideOffset={6} className="task-menu w-[var(--radix-dropdown-menu-trigger-width)]" aria-label={ariaLabel} onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
          {options.map((option) => (
            <DropdownMenu.Item key={option.value} onSelect={() => onChange(option.value)} className="task-menu-item">
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-[var(--ink)]">{option.label}</span>
                {option.helper && <span className="block text-[11.5px] text-[var(--ink-muted)]">{option.helper}</span>}
              </span>
              {value === option.value && <Check className="h-4 w-4 shrink-0 text-[var(--primary)]" />}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const SOP_PAGE_SIZE = 200;

const sopListPreferenceMessages: ListPreferenceControllerOptions = {
  conflict: "SOP order changed in another session. Please repeat the move.",
  saveFailed: "Could not save the SOP order.",
};

type SopRow = SopListOrderingRow & {
  reference: string;
  title: string;
  content?: string;
  scopeType: ScopeType;
  branchIds: string[];
  departmentIds: string[];
  userMembershipIds: string[];
  createdAt: number;
  updatedAt: number;
  scopeTargetUser?: SopTargetUser;
  canUpdate?: boolean;
  canDelete?: boolean;
  matchesMyView?: boolean;
  filterBranchIds?: string[];
};

function sopSortDirectionForField(sort: SopListSort, field: SopListSortField): SopListSortDirection | null {
  if (sort.mode === "field" && sort.field === field) return sort.direction;
  if (sort.mode === "default" && defaultSopListSortField() === field) return defaultSopListSortDirection();
  return null;
}

function sopSortDirections(sort: SopListSort, field: SopListSortField) {
  const direction = sopSortDirectionForField(sort, field);
  const nextDirection: SopListSortDirection = direction === null
    ? initialSopListSortDirection(field)
    : direction === "asc" ? "desc" : "asc";
  return { direction, nextDirection };
}

function firstDisplayName(user: SopTargetUser, fallback: string) {
  const first = user?.firstName?.trim();
  if (first) return first;
  return fallback.trim().split(/\s+/)[0] || fallback;
}

function valuesMatch(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => valuesMatch(item, b[index]));
  if (a && b && typeof a === "object" && typeof b === "object") {
    const aRecord = a as Record<string, unknown>;
    const bRecord = b as Record<string, unknown>;
    const keys = Object.keys(aRecord);
    return keys.length === Object.keys(bRecord).length && keys.every((key) => valuesMatch(aRecord[key], bRecord[key]));
  }
  return false;
}

function patchMatches(row: any, patch: Record<string, unknown>) {
  return Object.entries(patch).every(([key, value]) => valuesMatch(row[key], value));
}

function SopUserAvatar({ name, imageUrl }: { name: string; imageUrl?: string | null }) {
  return (
    <span className="relative inline-flex h-5 w-5 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[linear-gradient(135deg,var(--surface-hover),var(--surface-pressed))] text-[9.5px] font-semibold text-[var(--ink-secondary)] ring-1 ring-[var(--canvas)]" title={name}>
      {initials(name)}
      {imageUrl && <span aria-hidden="true" className="absolute inset-0 bg-cover bg-center" style={{ backgroundImage: `url(${imageUrl})` }} />}
    </span>
  );
}

function StarIcon({ className }: { className?: string }) {
  return (
    <svg className={className} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
      <path d="M234.29,114.85l-45,38.83L203,211.75a16.4,16.4,0,0,1-24.5,17.82L128,198.49,77.47,229.57A16.4,16.4,0,0,1,53,211.75l13.76-58.07-45-38.83A16.46,16.46,0,0,1,31.08,86l59-4.76,22.76-55.08a16.36,16.36,0,0,1,30.27,0l22.75,55.08,59,4.76a16.46,16.46,0,0,1,9.37,28.86Z" />
    </svg>
  );
}

function SopFilterSubmenu<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string; avatar?: React.ReactNode }[]; onChange: (value: T) => void }) {
  return (
    <DropdownMenu.Sub>
      <DropdownMenu.SubTrigger className="task-menu-item">
        <span className="flex-1">{label}</span>
        <ChevronRight className="h-3.5 w-3.5" />
      </DropdownMenu.SubTrigger>
      <DropdownMenu.Portal>
        <DropdownMenu.SubContent sideOffset={7} alignOffset={-5} className="task-menu min-w-52">
          {options.map((option) => (
            <DropdownMenu.Item key={option.value} onSelect={() => onChange(option.value)} className="task-menu-item">
              {option.avatar}
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
              {value === option.value && <Check className="h-3.5 w-3.5 text-[var(--primary)]" />}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.SubContent>
      </DropdownMenu.Portal>
    </DropdownMenu.Sub>
  );
}

function SopFilterMenu({
  scopeFilter,
  branchFilter,
  personFilter,
  branches,
  users,
  activeCount,
  showPersonFilter,
  onScopeChange,
  onBranchChange,
  onPersonChange,
}: {
  scopeFilter: SopScopeFilter;
  branchFilter: string;
  personFilter: string;
  branches: SopScopeOptions["branches"];
  users: SopScopeOptions["users"];
  activeCount: number;
  showPersonFilter: boolean;
  onScopeChange: (value: SopScopeFilter) => void;
  onBranchChange: (value: string) => void;
  onPersonChange: (value: string) => void;
}) {
  const scopeOptions: { value: SopScopeFilter; label: string }[] = [{ value: "all", label: "All types" }, ...(["company", "branch", "department", "user"] as ScopeType[]).map((scope) => ({ value: scope, label: scopeLabels[scope] }))];
  const branchOptions = [{ value: "all", label: "All branches" }, ...branches.map((branch) => ({ value: branch._id as string, label: branch.name }))];
  const personOptions = [{ value: "all", label: "All people" }, ...users.map((user) => ({ value: user.membership._id as string, label: user.user.name, avatar: <SopUserAvatar name={user.user.name} imageUrl={user.user.imageUrl} /> }))];

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="task-toolbar-icon" data-active={activeCount > 0} aria-label="Filter SOPs">
          <SlidersHorizontal className="h-4 w-4" />
          {activeCount > 0 && <span className="task-toolbar-badge">{activeCount}</span>}
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={6} className="task-menu min-w-48" aria-label="SOP filters">
          <SopFilterSubmenu label="Type" value={scopeFilter} options={scopeOptions} onChange={onScopeChange} />
          <SopFilterSubmenu label="Branch" value={branchFilter} options={branchOptions} onChange={onBranchChange} />
          {showPersonFilter && <SopFilterSubmenu label="Person" value={personFilter} options={personOptions} onChange={onPersonChange} />}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function SopTargetValue({ scopeType, targetName, user, showFullName = false }: { scopeType: ScopeType; targetName: string; user?: SopTargetUser; showFullName?: boolean }) {
  if (scopeType !== "user") return <span className="block truncate" title={targetName}>{targetName}</span>;
  const displayName = showFullName ? (user?.name?.trim() || targetName) : firstDisplayName(user, targetName);
  const avatarName = user?.name?.trim() || targetName;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5" title={avatarName}>
      <SopUserAvatar name={avatarName} imageUrl={user?.imageUrl} />
      <span className="min-w-0 truncate">{displayName}</span>
    </span>
  );
}

function SopDialog({
  mode,
  open,
  onOpenChange,
  sop,
  onCreated,
}: {
  mode: "create" | "edit";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sop?: any;
  onCreated?: (id: string) => void;
}) {
  const { activeCompanyId, active } = useCompany();
  const create = useMutation(api.sops.create);
  const update = useMutation(api.sops.update);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [scopeType, setScopeType] = useState<CreateScopeType>("company");
  const [branchId, setBranchId] = useState("");
  const [departmentId, setDepartmentId] = useState("");
  const [userMembershipId, setUserMembershipId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const titleId = useId();
  const titleRef = useRef<HTMLTextAreaElement>(null);

  const availableScopes = useMemo<CreateScopeType[]>(() => {
    if (mode === "create") {
      return active?.capabilities.includes("sops:create")
        ? editableScopeTypes.filter((scope) => canManageSop(active, scope))
        : [];
    }
    return editableScopeTypes.filter((scope) => canManageSop(active, scope));
  }, [active, mode]);
  const defaultCreateScope = availableScopes[0] ?? "company";
  const scopeOptions = useQuery(api.sops.scopeOptions, open && activeCompanyId && canLoadSopScopeOptions(active) ? { companyId: activeCompanyId } : "skip") as SopScopeOptions | undefined;
  const scopeTargetValid = scopeType === "company" || (scopeType === "branch" ? Boolean(branchId) : scopeType === "department" ? Boolean(departmentId) : Boolean(userMembershipId));

  const fullSopResult = useQuery_experimental({
    query: api.sops.get,
    args: open && mode === "edit" && sop?._id && sop?.content === undefined && activeCompanyId
      ? { companyId: activeCompanyId, sopId: sop._id as Id<"sops"> }
      : "skip",
  });
  const fullSop = fullSopResult.status === "success" ? fullSopResult.data : undefined;
  const originalContent = sop?.content ?? fullSop?.content;
  const contentLoaded = mode !== "edit" || originalContent !== undefined;
  const titleBaseline = useRef("");
  const contentBaseline = useRef("");
  const contentSeeded = useRef(false);
  useEffect(() => { if (open) contentSeeded.current = false; }, [open]);
  useEffect(() => {
    if (mode !== "edit" || contentSeeded.current || fullSop?.content === undefined) return;
    contentSeeded.current = true;
    contentBaseline.current = fullSop.content;
    setContent(fullSop.content);
  }, [fullSop, mode]);

  const branchPickerOptions = useMemo(() => {
    const list = scopeOptions?.branches.map((branch) => ({ value: branch._id as string, label: branch.name })) ?? [];
    if (mode === "edit" && sop?.scopeType === "branch" && sop?.branchIds?.[0] && !list.some((o) => o.value === sop.branchIds[0])) {
      return [{ value: sop.branchIds[0] as string, label: sopTargetName(sop, active?.company?.name) }, ...list];
    }
    return list;
  }, [active?.company?.name, mode, scopeOptions?.branches, sop]);

  const departmentPickerOptions = useMemo(() => {
    const list = scopeOptions?.departments.map((department) => ({ value: department._id as string, label: department.name, helper: department.branchName })) ?? [];
    if (mode === "edit" && sop?.scopeType === "department" && sop?.departmentIds?.[0] && !list.some((o) => o.value === sop.departmentIds[0])) {
      return [{ value: sop.departmentIds[0] as string, label: sopTargetName(sop, active?.company?.name) }, ...list];
    }
    return list;
  }, [active?.company?.name, mode, scopeOptions?.departments, sop]);

  const userPickerOptions = useMemo(() => {
    const list = scopeOptions?.users.map((user) => ({ value: user.membership._id as string, label: user.user.name, helper: user.membership.role })) ?? [];
    if (mode === "edit" && sop?.scopeType === "user" && sop?.userMembershipIds?.[0] && !list.some((o) => o.value === sop.userMembershipIds[0])) {
      return [{ value: sop.userMembershipIds[0] as string, label: sopTargetName(sop, active?.company?.name) }, ...list];
    }
    return list;
  }, [active?.company?.name, mode, scopeOptions?.users, sop]);

  useEffect(() => {
    if (!open) return;
    titleBaseline.current = sop?.title ?? "";
    setTitle(titleBaseline.current);
    if (mode === "create") {
      contentBaseline.current = "";
      setContent("");
      setScopeType(defaultCreateScope);
      setBranchId("");
      setDepartmentId("");
      setUserMembershipId("");
    } else {
      if (!contentSeeded.current && sop?.content !== undefined) {
        contentSeeded.current = true;
        contentBaseline.current = sop.content;
        setContent(sop.content);
      }
      setScopeType(sop?.scopeType ?? "company");
      setBranchId(sop?.branchIds?.[0] ?? "");
      setDepartmentId(sop?.departmentIds?.[0] ?? "");
      setUserMembershipId(sop?.userMembershipIds?.[0] ?? "");
    }
    setError(null);
    setSaving(false);
  }, [open, sop, mode, defaultCreateScope]);

  useEffect(() => {
    if (mode !== "create" || !open) return;
    if (!availableScopes.includes(scopeType)) setScopeType(defaultCreateScope);
  }, [availableScopes, defaultCreateScope, mode, open, scopeType]);

  useEffect(() => {
    if (!open || !scopeOptions) return;
    if (mode === "create") {
      if (scopeType === "branch" && !scopeOptions.branches.some((branch) => branch._id === branchId)) setBranchId(scopeOptions.branches[0]?._id ?? "");
      if (scopeType === "department" && !scopeOptions.departments.some((department) => department._id === departmentId)) setDepartmentId(scopeOptions.departments[0]?._id ?? "");
      if (scopeType === "user" && !scopeOptions.users.some((user) => user.membership._id === userMembershipId)) setUserMembershipId(scopeOptions.users[0]?.membership._id ?? "");
    } else {
      const isInitialBranch = sop?.scopeType === "branch" && branchId === (sop?.branchIds?.[0] ?? "");
      const isInitialDepartment = sop?.scopeType === "department" && departmentId === (sop?.departmentIds?.[0] ?? "");
      const isInitialUser = sop?.scopeType === "user" && userMembershipId === (sop?.userMembershipIds?.[0] ?? "");

      if (scopeType === "branch" && !isInitialBranch && !scopeOptions.branches.some((branch) => branch._id === branchId)) {
        setBranchId(scopeOptions.branches[0]?._id ?? "");
      }
      if (scopeType === "department" && !isInitialDepartment && !scopeOptions.departments.some((department) => department._id === departmentId)) {
        setDepartmentId(scopeOptions.departments[0]?._id ?? "");
      }
      if (scopeType === "user" && !isInitialUser && !scopeOptions.users.some((user) => user.membership._id === userMembershipId)) {
        setUserMembershipId(scopeOptions.users[0]?.membership._id ?? "");
      }
    }
  }, [branchId, departmentId, mode, open, scopeOptions, scopeType, sop, userMembershipId]);

  useEffect(() => autoSize(titleRef), [title, open]);

  async function submit() {
    if (!activeCompanyId || saving || !contentLoaded) return;
    const trimmedTitle = title.trim();
    const trimmedContent = content.trim();
    if (!trimmedTitle) { setError("Title is required."); return; }
    if (scopeType === "branch" && !branchId) { setError("Select a branch for this SOP."); return; }
    if (scopeType === "department" && !departmentId) { setError("Select a department for this SOP."); return; }
    if (scopeType === "user" && !userMembershipId) { setError("Select a user for this SOP."); return; }
    setSaving(true);
    setError(null);
    try {
      if (mode === "create") {
        const id = await create({
          companyId: activeCompanyId,
          title: trimmedTitle,
          content: trimmedContent,
          scopeType,
          branchIds: scopeType === "branch" ? [branchId as Id<"branches">] : [],
          departmentIds: scopeType === "department" ? [departmentId as Id<"departments">] : [],
          userMembershipIds: scopeType === "user" ? [userMembershipId as Id<"companyMemberships">] : [],
        });
        if (scopeType === "company" || (scopeType === "user" && userMembershipId === active?.membership._id)) onCreated?.(id as unknown as string);
      } else {
        const titleChanged = trimmedTitle !== titleBaseline.current.trim();
        const contentChanged = trimmedContent !== contentBaseline.current.trim();
        const prevBranchId = sop?.branchIds?.[0] ?? "";
        const prevDepartmentId = sop?.departmentIds?.[0] ?? "";
        const prevUserMembershipId = sop?.userMembershipIds?.[0] ?? "";
        const scopeChanged = scopeType !== sop?.scopeType ||
          (scopeType === "branch" && branchId !== prevBranchId) ||
          (scopeType === "department" && departmentId !== prevDepartmentId) ||
          (scopeType === "user" && userMembershipId !== prevUserMembershipId);

        if (titleChanged || contentChanged || scopeChanged) {
          await update({
            companyId: activeCompanyId,
            sopId: sop._id as Id<"sops">,
            ...(titleChanged ? { title: trimmedTitle } : {}),
            ...(contentChanged ? { content: trimmedContent } : {}),
            ...(scopeChanged ? {
              scopeType,
              branchIds: scopeType === "branch" ? [branchId as Id<"branches">] : [],
              departmentIds: scopeType === "department" ? [departmentId as Id<"departments">] : [],
              userMembershipIds: scopeType === "user" ? [userMembershipId as Id<"companyMemberships">] : [],
            } : {}),
          });
        }
      }
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the SOP.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="motion-dialog-backdrop fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px]" />
        <Dialog.Content
          onPointerDownOutside={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
          className="motion-dialog-panel fixed left-1/2 top-1/2 z-50 flex max-h-[min(820px,94dvh)] w-[min(560px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] shadow-[var(--shadow-elevated)]"
        >
          <div className="flex shrink-0 items-center justify-between border-b border-[var(--hairline)] px-6 py-4">
            <Dialog.Title className="text-[15px] font-semibold tracking-[-0.01em] text-[var(--ink)]">{mode === "create" ? "New SOP" : "Edit SOP"}</Dialog.Title>
            <Dialog.Close asChild><button type="button" className="task-icon-btn" aria-label="Close"><X className="h-4 w-4" /></button></Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">{mode === "create" ? "Create a standard operating procedure." : "Edit this standard operating procedure."}</Dialog.Description>

          <form className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
              {mode === "create" && <label htmlFor={titleId} className="mb-1 block text-[13px] text-[var(--ink-muted)]">Title<RequiredIndicator /></label>}
              <textarea
                ref={titleRef}
                id={titleId}
                aria-label="SOP title"
                aria-required={mode === "create" || undefined}
                className="w-full resize-none overflow-hidden border-none bg-transparent text-lg font-semibold tracking-[-0.01em] text-[var(--ink)] outline-none placeholder:text-[var(--ink-faint)]"
                rows={1}
                value={title}
                onChange={(event) => { setTitle(event.target.value); setError(null); }}
                onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }}
                placeholder="Untitled procedure"
                autoFocus
              />

              <div className="mt-4 divide-y divide-[var(--hairline)] border-y border-[var(--hairline)]">
                <div className="grid grid-cols-[120px_1fr] items-center gap-3 py-2">
                  <span className="text-[13px] text-[var(--ink-muted)]">Type{mode === "create" && <RequiredIndicator />}</span>
                  {availableScopes.includes(scopeType) ? (
                    <div className="min-w-0">
                      <DialogSelectPicker
                        ariaLabel="SOP type"
                        required={mode === "create"}
                        value={scopeType}
                        options={availableScopes.map((scope) => ({ value: scope, label: scopeLabels[scope] }))}
                        onChange={(value) => {
                          setScopeType(value);
                          setError(null);
                          if (scopeOptions) {
                            if (value === "branch" && !scopeOptions.branches.some((b) => b._id === branchId)) {
                              setBranchId(scopeOptions.branches[0]?._id ?? "");
                            } else if (value === "department" && !scopeOptions.departments.some((d) => d._id === departmentId)) {
                              setDepartmentId(scopeOptions.departments[0]?._id ?? "");
                            } else if (value === "user" && !scopeOptions.users.some((u) => u.membership._id === userMembershipId)) {
                              setUserMembershipId(scopeOptions.users[0]?.membership._id ?? "");
                            }
                          }
                        }}
                        disabled={availableScopes.length <= 1}
                      />
                    </div>
                  ) : (
                    <div className="min-w-0"><ScopePill scopeType={sop?.scopeType ?? "company"} /></div>
                  )}
                </div>
                {scopeType !== "company" && (
                  <div className="grid grid-cols-[120px_1fr] items-center gap-3 py-2">
                    <span className="text-[13px] text-[var(--ink-muted)]">Assigned to{mode === "create" && <RequiredIndicator />}</span>
                    <div className="min-w-0">
                      {scopeType === "branch" ? (
                        <DialogSelectPicker
                          ariaLabel="Assign SOP to branch"
                          required={mode === "create"}
                          value={branchId}
                          options={branchPickerOptions}
                          onChange={(value) => { setBranchId(value); setError(null); }}
                          placeholder={scopeOptions ? "No branches available" : "Loading branches..."}
                          disabled={!branchPickerOptions.length}
                        />
                      ) : scopeType === "department" ? (
                        <DialogSelectPicker
                          ariaLabel="Assign SOP to department"
                          required={mode === "create"}
                          value={departmentId}
                          options={departmentPickerOptions}
                          onChange={(value) => { setDepartmentId(value); setError(null); }}
                          placeholder={scopeOptions ? "No departments available" : "Loading departments..."}
                          disabled={!departmentPickerOptions.length}
                        />
                      ) : (
                        <DialogSelectPicker
                          ariaLabel="Assign SOP to user"
                          required={mode === "create"}
                          value={userMembershipId}
                          options={userPickerOptions}
                          onChange={(value) => { setUserMembershipId(value); setError(null); }}
                          placeholder={scopeOptions ? "No users available" : "Loading users..."}
                          disabled={!userPickerOptions.length}
                        />
                      )}
                    </div>
                  </div>
                )}
                <div className="grid grid-cols-[120px_1fr] items-start gap-3 py-2">
                  <span className="pt-2 text-[13px] text-[var(--ink-muted)]">Body</span>
                  <div className="min-w-0">
                    {contentLoaded ? (
                      <SopRichTextEditor
                        value={content}
                        placeholder="Write the procedure steps..."
                        ariaLabel="SOP body"
                        className="min-h-[176px] px-2 py-2 text-[13px] leading-6"
                        onChange={(value) => { setContent(value); setError(null); }}
                      />
                    ) : (
                      <div className="min-h-[176px] px-2 py-2 text-[13px] leading-6 text-[var(--ink-muted)]">
                        {fullSopResult.status === "error" ? "Could not load the SOP body. Close the dialog and try again." : "Loading procedure…"}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {error && <p className="alert-error mt-4 rounded-md px-3 py-2 text-[13px]" role="alert">{error}</p>}
            </div>

            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--hairline)] px-6 py-4">
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" size="lg" variant="primary" disabled={saving || !contentLoaded || !title.trim() || !scopeTargetValid}>{saving ? "Saving..." : mode === "create" ? "Create SOP" : "Save changes"}</Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function InlineTitleCell({ value, ariaLabel, pending, onSave }: { value: string; ariaLabel: string; pending?: boolean; onSave: (value: string) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const savingRef = useRef(false);
  const didFocusRef = useRef(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { if (!editing) setDraft(value); }, [editing, value]);
  useEffect(() => { if (!editing) didFocusRef.current = false; }, [editing]);
  useLayoutEffect(() => { if (editing) autoSize(ref); }, [draft, editing]);

  async function commit() {
    if (savingRef.current) return;
    const next = draft.trim();
    if (!next) { setDraft(value); setEditing(false); return; }
    if (next === value.trim()) { setEditing(false); return; }
    savingRef.current = true;
    const ok = await onSave(next);
    savingRef.current = false;
    if (ok) setEditing(false);
    else setDraft(value);
  }

  if (editing) {
    return (
      <span className="task-cell-editor" data-interactive="true">
        <span aria-hidden="true" className="task-cell-control task-cell-editor-sizer">
          <span className="min-w-0 truncate">{value || ariaLabel}</span>
        </span>
        <textarea
          ref={ref}
          aria-label={ariaLabel}
          autoFocus
          data-interactive="true"
          disabled={pending}
          rows={1}
          value={draft}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onFocus={(event) => {
            if (didFocusRef.current) return;
            const position = event.currentTarget.value.length;
            event.currentTarget.setSelectionRange(position, position);
            didFocusRef.current = true;
          }}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => void commit()}
          onKeyDown={(event) => {
            if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
            if (event.key === "Escape") { setDraft(value); setEditing(false); }
          }}
          className="task-cell-input sop-title-cell-input"
        />
      </span>
    );
  }

  return (
    <button
      type="button"
      data-interactive="true"
      disabled={pending}
      className={cn("task-cell-control", pending && "opacity-60")}
      onClick={(event) => { event.stopPropagation(); setEditing(true); }}
    >
      <span className={cn("min-w-0 truncate", !value && "text-[var(--ink-faint)]")}>{value || ariaLabel}</span>
    </button>
  );
}

function InlineScopeCell({ value, options, pending, onSave }: { value: EditableScopeType; options: EditableScopeType[]; pending?: boolean; onSave: (value: EditableScopeType) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const header = <span className="min-w-0 flex-1 truncate"><ScopePill scopeType={value} /></span>;
  return (
    <TaskCellPopover open={open} onOpenChange={setOpen} disabled={pending || options.length === 0} pending={pending} ariaLabel="Change SOP type" header={header}>
      {options.map((option) => (
        <button key={option} type="button" onClick={() => { setOpen(false); if (option !== value) void onSave(option); }} className="task-cell-popover-item">
          <ScopePill scopeType={option} />
          <span className="flex-1" />
          {option === value && <Check className="h-3.5 w-3.5 text-[var(--ink-faint)]" />}
        </button>
      ))}
    </TaskCellPopover>
  );
}

function InlineSopTargetCell({ scopeType, targetName, targetUser, scopeOptions, branchIds, departmentIds, userMembershipIds, pending, onSave }: { scopeType: ScopeType; targetName: string; targetUser?: SopTargetUser; scopeOptions?: SopScopeOptions; branchIds: string[]; departmentIds: string[]; userMembershipIds: string[]; pending?: boolean; onSave: (patch: { branchId?: Id<"branches">; departmentId?: Id<"departments">; userMembershipId?: Id<"companyMemberships"> }) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const selectedBranchId = branchIds[0];
  const selectedDepartmentId = departmentIds[0];
  const selectedUserMembershipId = userMembershipIds[0];
  const header = <span className="min-w-0 flex-1 truncate"><SopTargetValue scopeType={scopeType} targetName={targetName} user={targetUser} /></span>;

  let body: React.ReactNode;
  if (scopeType === "company") {
    body = <div className="px-2.5 py-2 text-[13px] text-[var(--ink-muted)]">Applies to the entire company.</div>;
  } else if (scopeType === "branch") {
    body = !scopeOptions ? <div className="px-2.5 py-2 text-[13px] text-[var(--ink-muted)]">Loading branches...</div> : scopeOptions.branches.length === 0 ? <div className="px-2.5 py-2 text-[13px] text-[var(--ink-muted)]">No branches available.</div> : scopeOptions.branches.map((branch) => (
      <button key={branch._id} type="button" onClick={() => { setOpen(false); if (branch._id !== selectedBranchId) void onSave({ branchId: branch._id }); }} className="task-cell-popover-item">
        <span className="min-w-0 flex-1 truncate">{branch.name}</span>
        {branch._id === selectedBranchId && <Check className="h-3.5 w-3.5 text-[var(--ink-faint)]" />}
      </button>
    ));
  } else if (scopeType === "department") {
    body = !scopeOptions ? <div className="px-2.5 py-2 text-[13px] text-[var(--ink-muted)]">Loading departments...</div> : scopeOptions.departments.length === 0 ? <div className="px-2.5 py-2 text-[13px] text-[var(--ink-muted)]">No departments available.</div> : scopeOptions.departments.map((department) => (
      <button key={department._id} type="button" onClick={() => { setOpen(false); if (department._id !== selectedDepartmentId) void onSave({ departmentId: department._id }); }} className="task-cell-popover-item">
        <span className="min-w-0 flex-1"><span className="block truncate font-medium text-[var(--ink)]">{department.name}</span>{department.branchName && <span className="block truncate text-[11.5px] text-[var(--ink-muted)]">{department.branchName}</span>}</span>
        {department._id === selectedDepartmentId && <Check className="h-3.5 w-3.5 text-[var(--ink-faint)]" />}
      </button>
    ));
  } else {
    body = !scopeOptions ? <div className="px-2.5 py-2 text-[13px] text-[var(--ink-muted)]">Loading users...</div> : scopeOptions.users.length === 0 ? <div className="px-2.5 py-2 text-[13px] text-[var(--ink-muted)]">No users available.</div> : scopeOptions.users.map((user) => {
      const id = user.membership._id;
      return (
        <button key={id} type="button" onClick={() => { setOpen(false); if (id !== selectedUserMembershipId) void onSave({ userMembershipId: id }); }} className="task-cell-popover-item">
          <span className="min-w-0 flex-1"><span className="block truncate font-medium text-[var(--ink)]">{user.user.name}</span><span className="block truncate text-[11.5px] text-[var(--ink-muted)]">{user.membership.role}</span></span>
          {id === selectedUserMembershipId && <Check className="h-3.5 w-3.5 text-[var(--ink-faint)]" />}
        </button>
      );
    });
  }

  return <TaskCellPopover open={open} onOpenChange={setOpen} disabled={pending} pending={pending} ariaLabel="Change SOP assignment" header={header} panelClassName="task-cell-popover-scroll">{body}</TaskCellPopover>;
}

export function SopList({ selectedId }: { selectedId?: string }) {
  const { activeCompanyId, active } = useCompany();
  return <SopListContent key={`${activeCompanyId}:${active?.membership._id}`} selectedId={selectedId} />;
}

function SortableSopRow({
  sop,
  index,
  scope,
  dragDisabled,
  checked,
  selected,
  rowCanEdit,
  drag,
  onOpenDetails,
  onPrefetchDetails,
  children,
}: {
  sop: SopRow;
  index: number;
  scope: string;
  dragDisabled: boolean;
  checked: boolean;
  selected: boolean;
  rowCanEdit: boolean;
  drag: ListDrag;
  onOpenDetails: () => void;
  onPrefetchDetails: () => void;
  children: ReactNode;
}) {
  const coarse = useIsCoarsePointer();
  const tapOpens = !rowCanEdit || coarse;
  return (
    <ListSortableRow
      id={sop._id}
      index={index}
      scope={scope}
      disabled={dragDisabled}
      drag={drag}
      data-row="sop"
      data-clickable={tapOpens ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      data-checked={checked ? "true" : undefined}
      tabIndex={tapOpens ? 0 : undefined}
      onMouseEnter={onPrefetchDetails}
      onFocus={onPrefetchDetails}
      onClick={(event) => {
        if (!tapOpens) return;
        if ((event.target as HTMLElement).closest("[data-interactive='true']")) return;
        onOpenDetails();
      }}
      onKeyDown={(event) => {
        if (!tapOpens || (event.target as HTMLElement).closest("[data-interactive='true']")) return;
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpenDetails(); }
      }}
    >
      {children}
    </ListSortableRow>
  );
}

function SopListContent({ selectedId }: { selectedId?: string }) {
  const router = useRouter();
  const { activeCompanyId, active } = useCompany();
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const [sopView, setSopView] = useState<SopView>("all");
  const [scopeFilter, setScopeFilter] = useState<SopScopeFilter>("all");
  const [branchFilter, setBranchFilter] = useState("all");
  const [personFilter, setPersonFilter] = useState("all");
  const [createOpen, setCreateOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editingSop, setEditingSop] = useState<any | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [pendingCell, setPendingCell] = useState<string | null>(null);
  const [optimisticRows, setOptimisticRows] = useState<Record<string, Record<string, unknown>>>({});
  const [renderedCount, setRenderedCount] = useState(SOP_PAGE_SIZE);
  const debouncedSearch = useDebouncedValue(search);
  const canUseAllSops = Boolean(active?.capabilities.some((c) => c === "sops:view:company" || c === "sops:view:managed"));
  const effectiveSopView: SopView = canUseAllSops ? sopView : "my";
  const queryArgs = useMemo(
    () => (activeCompanyId ? { companyId: activeCompanyId } : "skip" as const),
    [activeCompanyId],
  );
  const {
    status: sopPageStatus,
    results: sopPageResults,
    loadMore: loadMoreSopPage,
  } = usePaginatedQuery(api.sops.listOrderingRows, queryArgs, { initialNumItems: SOP_PAGE_SIZE });
  const allSops = useMemo<SopRow[]>(
    () => (sopPageStatus === "LoadingFirstPage" ? [] : sopPageResults),
    [sopPageResults, sopPageStatus],
  );
  const contentSearchResult = useQuery(
    api.sops.contentSearchIds,
    activeCompanyId && debouncedSearch.trim() ? { companyId: activeCompanyId, query: debouncedSearch } : "skip",
  );
  const contentMatchIds = useMemo(() => {
    if (!debouncedSearch.trim() || search !== debouncedSearch) return null;
    return new Set(contentSearchResult?.ids?.map(String) ?? []);
  }, [contentSearchResult, debouncedSearch, search]);
  const preferenceResult = useQuery(api.sops.getListPreference, activeCompanyId ? { companyId: activeCompanyId } : "skip");
  const subscribedPreference = useMemo<ListPreference<SopListSort> | undefined>(() => {
    if (!preferenceResult) return undefined;
    return {
      sort: preferenceResult.sort as SopListSort,
      customOrder: preferenceResult.customOrder?.map(String) ?? null,
      orderFormat: "vector",
      revision: preferenceResult.revision,
    };
  }, [preferenceResult]);
  const filterOptions = useQuery(api.sops.filterOptions, activeCompanyId && canUseAllSops ? { companyId: activeCompanyId } : "skip") as SopScopeOptions | undefined;
  const update = useMutation(api.sops.update);
  const remove = useMutation(api.sops.remove).withOptimisticUpdate((localStore, args) => {
    removeFromListPages(localStore, api.sops.listOrderingRows, new Set([args.sopId]));
  });
  const removeBulk = useMutation(api.sops.removeBulk).withOptimisticUpdate((localStore, args) => {
    removeFromListPages(localStore, api.sops.listOrderingRows, new Set(args.sopIds));
  });
  const setListSort = useMutation(api.sops.setListSort);
  const saveListOrder = useMutation(api.sops.saveListOrder);
  const [preferenceController] = useState(() => new ListPreferenceController<SopListSort>(async (command) => {
    if (!activeCompanyId) throw new Error("No active company.");
    const args = { companyId: activeCompanyId, expectedRevision: command.expectedRevision };
    const saved = command.orderedIds !== undefined
      ? await saveListOrder({ ...args, orderedIds: command.orderedIds as Id<"sops">[] })
      : await setListSort({ ...args, sort: command.sort });
    return {
      sort: saved.sort as SopListSort,
      customOrder: saved.customOrder?.map(String) ?? null,
      orderFormat: "vector",
      revision: saved.revision,
    };
  }, sopListPreferenceMessages));
  const preferenceState = useSyncExternalStore(preferenceController.subscribe, preferenceController.getSnapshot, preferenceController.getSnapshot);
  const preferencePending = preferenceState.pending;
  useLayoutEffect(() => {
    preferenceController.attach();
    return () => preferenceController.detach();
  }, [preferenceController]);
  useLayoutEffect(() => {
    if (subscribedPreference) preferenceController.receive(subscribedPreference);
  }, [preferenceController, subscribedPreference]);
  useEffect(() => {
    if (!preferencePending) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [preferencePending]);
  useEffect(() => {
    if (preferenceState.error) setInlineError(preferenceState.error);
  }, [preferenceState.error]);
  const serverRows = allSops;
  const rows = useMemo<SopRow[]>(
    () => serverRows.map((sop) => ({ ...sop, ...optimisticRows[sop._id] })),
    [optimisticRows, serverRows],
  );
  const canCreate = canCreateSops(active);
  const preferenceScope = `${activeCompanyId ?? "none"}:${active?.membership._id ?? "none"}:sop`;
  const activePreference = preferenceState.preference ?? subscribedPreference;
  const activeSort = useMemo<SopListSort>(
    () => activePreference?.sort ?? defaultSopListSort(),
    [activePreference?.sort],
  );
  const sortOptions = useMemo(() => ({ companyName: active?.company.name }), [active?.company.name]);
  const dataReady = Boolean(activeCompanyId && subscribedPreference && sopPageStatus === "Exhausted");
  const customOrderingEnabled = dataReady && rows.length <= sopListOrderLimit;
  const orderedRows = useMemo(() => {
    if (activeSort.mode === "custom") {
      return restoreSopListCustomOrder(rows, activePreference?.customOrder, sortOptions);
    }
    return sortSopListRows(rows, activeSort, sortOptions);
  }, [activePreference?.customOrder, activeSort, rows, sortOptions]);
  const filteredRows = useMemo(
    () => filterSopListRows(orderedRows, {
      search,
      view: effectiveSopView,
      scope: scopeFilter,
      branchId: branchFilter === "all" ? null : branchFilter,
      userMembershipId: personFilter === "all" ? null : personFilter,
      contentMatchIds,
    }),
    [branchFilter, contentMatchIds, effectiveSopView, orderedRows, personFilter, scopeFilter, search],
  );
  const renderedRows = filteredRows.slice(0, renderedCount);
  const renderedIds = renderedRows.map((sop) => sop._id);
  const filterCount = [scopeFilter !== "all", branchFilter !== "all", effectiveSopView === "all" && personFilter !== "all"].filter(Boolean).length;
  const hasActiveFilters = filterCount > 0 || search.trim() !== "";
  const selectedVisibleCount = renderedIds.reduce((count, id) => count + (selectedIds.has(id) ? 1 : 0), 0);
  const allVisibleSelected = renderedIds.length > 0 && selectedVisibleCount === renderedIds.length;
  const someVisibleSelected = selectedVisibleCount > 0 && !allVisibleSelected;
  const selectionCount = selectedIds.size;
  const canDeleteSelection = selectionCount > 0 && !deleting && Array.from(selectedIds).every((id) => rows.find((s) => s._id === id)?.canDelete !== false);
  const selectedSopId = selectionCount === 1 ? Array.from(selectedIds)[0] : null;
  const selectedSop = selectedSopId ? rows.find((sop) => sop._id === selectedSopId) ?? null : null;
  const canEditSelectedSop = Boolean(selectedSop && (selectedSop.canUpdate ?? canManageSop(active, selectedSop.scopeType as ScopeType)));
  const hasMoreRenderedRows = renderedRows.length < filteredRows.length;
  const dragDisabled = !customOrderingEnabled || preferenceState.sorting;
  const dragDisabledReason = customOrderingEnabled ? undefined
    : !dataReady ? "Loading all SOPs…"
    : `Manual ordering supports up to ${sopListOrderLimit} SOPs.`;
  const dragWrapperRef = useRef<HTMLDivElement>(null);
  const dragBodyRef = useRef<HTMLTableSectionElement>(null);
  const dragSessionKey = useMemo(
    () => JSON.stringify([
      preferenceScope, preferenceState.dragVersion, search, debouncedSearch, effectiveSopView,
      scopeFilter, branchFilter, personFilter,
      filteredRows.map((sop) => sop._id), orderedRows.map((sop) => sop._id), renderedRows.map((sop) => sop._id),
    ]),
    [preferenceScope, preferenceState.dragVersion, search, debouncedSearch, effectiveSopView, scopeFilter, branchFilter, personFilter, filteredRows, orderedRows, renderedRows],
  );
  const drag = useListDrag({
    ids: renderedIds,
    sessionKey: dragSessionKey,
    disabled: dragDisabled,
    wrapperRef: dragWrapperRef,
    bodyRef: dragBodyRef,
    onDrop(sourceId, insertion) {
      const visible = filteredRows.map((sop) => sop._id);
      const nextVisible = insertListItem(visible, sourceId, insertion);
      if (sameListOrder(visible, nextVisible)) return;
      const baseline = restoreSopListCustomOrder(rows, activePreference?.customOrder, sortOptions).map((sop) => sop._id);
      preferenceController.saveOrder(mergeFilteredListOrder(baseline, visible, nextVisible));
    },
  });

  useEffect(() => { if (searchOpen) searchInputRef.current?.focus(); }, [searchOpen]);

  useEffect(() => {
    setOptimisticRows((current) => {
      let changed = false;
      const next = { ...current };
      for (const [id, patch] of Object.entries(current)) {
        const row = serverRows.find((candidate) => candidate._id === id);
        if (!row || patchMatches(row, patch)) { delete next[id]; changed = true; }
      }
      return changed ? next : current;
    });
  }, [serverRows]);

  useEffect(() => {
    if (!activeCompanyId) return;
    setSopView(canUseAllSops ? "all" : "my");
    setScopeFilter("all");
    setBranchFilter("all");
    setPersonFilter("all");
  }, [activeCompanyId, canUseAllSops]);

  useEffect(() => {
    if (effectiveSopView === "my" && personFilter !== "all") setPersonFilter("all");
  }, [effectiveSopView, personFilter]);

  useEffect(() => {
    if (sopPageStatus === "CanLoadMore") loadMoreSopPage(SOP_PAGE_SIZE);
  }, [loadMoreSopPage, sopPageStatus]);

  useEffect(() => {
    const node = loadMoreRef.current;
    if (!node || !hasMoreRenderedRows || drag.active) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setRenderedCount((current) => Math.min(current + SOP_PAGE_SIZE, filteredRows.length));
        }
      },
      { rootMargin: "400px 0px" }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [drag.active, filteredRows.length, hasMoreRenderedRows]);

  useEffect(() => {
    if (rows.length && selectedIds.size > 0) {
      const known = new Set(rows.map((sop) => sop._id as string));
      const valid = new Set<string>();
      for (const id of selectedIds) if (known.has(id)) valid.add(id);
      if (valid.size !== selectedIds.size) setSelectedIds(valid);
    } else if (!rows.length && selectedIds.size > 0) {
      setSelectedIds(new Set());
    }
  }, [rows, selectedIds]);

  useEffect(() => {
    if (!createOpen || selectionCount === 0) return;
    setSelectedIds(new Set());
    setDeleteError(null);
  }, [createOpen, selectionCount]);

  function toggleOne(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setDeleteError(null);
  }

  function toggleAllVisible() {
    setSelectedIds((current) => {
      if (allVisibleSelected) {
        const next = new Set(current);
        for (const id of renderedIds) next.delete(id);
        return next;
      }
      const next = new Set(current);
      for (const id of renderedIds) next.add(id);
      return next;
    });
    setDeleteError(null);
  }

  function clearSelection() {
    setSelectedIds(new Set());
    setDeleteError(null);
  }

  function selectSopSortField(field: SopListSortField) {
    const direction = sopSortDirectionForField(activeSort, field);
    const nextSort: SopListSort = {
      mode: "field",
      field,
      direction: direction === null
        ? initialSopListSortDirection(field)
        : direction === "asc" ? "desc" : "asc",
    };
    if (dataReady) preferenceController.saveSort(nextSort);
  }

  function handleEditSelection() {
    if (!selectedSop || !canEditSelectedSop) return;
    setEditingSop(selectedSop);
    setEditOpen(true);
  }

  function handleEditOpenChange(open: boolean) {
    setEditOpen(open);
    if (!open) {
      setEditingSop(null);
    }
  }

  async function handleDeleteSelection() {
    if (!activeCompanyId || deleting || selectionCount === 0) return;
    setDeleting(true);
    setDeleteError(null);
    const ids = Array.from(selectedIds);
    try {
      if (ids.length === 1) await remove({ companyId: activeCompanyId, sopId: ids[0] as Id<"sops"> });
      else await removeBulk({ companyId: activeCompanyId, sopIds: ids as Id<"sops">[] });
      setSelectedIds(new Set());
    } catch (err) {
      setSelectedIds((current) => new Set([...current, ...ids]));
      setDeleteError(err instanceof Error ? err.message : "Could not delete the selected SOPs.");
    } finally {
      setDeleting(false);
    }
  }

  async function saveTitle(sop: any, title: string) {
    if (!activeCompanyId) return false;
    const key = `${sop._id}:title`;
    setOptimisticRows((current) => ({ ...current, [sop._id]: { ...current[sop._id], title } }));
    setPendingCell(key);
    setInlineError(null);
    try {
      await update({ companyId: activeCompanyId, sopId: sop._id as Id<"sops">, title });
      return true;
    } catch (err) {
      setOptimisticRows((current) => { const next = { ...current }; delete next[sop._id]; return next; });
      setInlineError(err instanceof Error ? err.message : "Could not update the SOP.");
      return false;
    } finally {
      setPendingCell((current) => (current === key ? null : current));
    }
  }

  return (
    <div>
      <PageHeader title="SOPs" description="Searchable operating procedures with company, branch, department, and user visibility." />

      <SopDialog mode="create" open={createOpen} onOpenChange={setCreateOpen} onCreated={(id) => router.push(`/sops/${id}`)} />
      {editingSop && (
        <SopDialog
          key={editingSop._id}
          mode="edit"
          open={editOpen}
          onOpenChange={handleEditOpenChange}
          sop={editingSop}
        />
      )}

      <div className="mb-3 flex flex-col items-stretch gap-2 md:flex-row md:flex-nowrap md:items-center">
        <div className="task-view-toggle min-w-0 flex-1" aria-label="SOP view">
          {canUseAllSops && (
            <button type="button" className="task-view-button" data-active={effectiveSopView === "all"} onClick={() => setSopView("all")}>
              <StarIcon className="h-4 w-4" />All SOPs
            </button>
          )}
          <button type="button" className="task-view-button" data-active={effectiveSopView === "my"} disabled={!canUseAllSops} onClick={() => setSopView("my")}>
            <User className="h-4 w-4" />My SOPs
          </button>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 shrink-0 md:flex-nowrap md:ml-auto">
          <div className="task-search-control" data-open={searchOpen || search.trim() !== ""}>
            <Input ref={searchInputRef} value={search} onChange={(event) => setSearch(event.target.value)} className="task-search-input border-none focus:border-none bg-transparent" placeholder="Search SOPs or code" aria-label="Search SOPs by code, title, or body" tabIndex={searchOpen || search.trim() !== "" ? 0 : -1} />
            <button type="button" className="task-search-button" aria-label={search ? "Clear search" : "Search SOPs"} onClick={() => { if (search) setSearch(""); else setSearchOpen((open) => !open); }}>
              {search ? <X className="h-4 w-4" /> : <Search className="h-4 w-4" />}
            </button>
          </div>
          {canUseAllSops && (
            <SopFilterMenu
              scopeFilter={scopeFilter}
              branchFilter={branchFilter}
              personFilter={personFilter}
              branches={filterOptions?.branches ?? []}
              users={filterOptions?.users ?? []}
              activeCount={filterCount}
              showPersonFilter={effectiveSopView === "all"}
              onScopeChange={setScopeFilter}
              onBranchChange={setBranchFilter}
              onPersonChange={setPersonFilter}
            />
          )}
          {canCreate && <Button variant="primary" size="sm" className="whitespace-nowrap" onClick={() => setCreateOpen(true)}><Plus className="h-4 w-4" />New SOP</Button>}
        </div>
      </div>

      {inlineError && (
        <div className="alert-error mb-3 flex items-center justify-between gap-3 rounded-lg px-3 py-2 text-[13px]" role="alert">
          <span>{inlineError}</span>
          <button type="button" className="task-icon-btn h-6 w-6" onClick={() => setInlineError(null)} aria-label="Dismiss error"><X className="h-3.5 w-3.5" /></button>
        </div>
      )}

      <div className="relative">
        {selectionCount > 0 && (
          <div className="task-selection-layer">
            <div className="task-selection-pill" role="status" aria-live="polite">
              <span className="task-selection-pill-count">{selectionCount} selected</span>
              <span className="task-selection-pill-divider" aria-hidden="true" />
              <button type="button" className="task-selection-pill-btn" onClick={clearSelection} disabled={deleting} aria-label="Cancel selection" data-tooltip="Cancel selection">
                <X className="h-4 w-4" />
              </button>
              {selectionCount === 1 && canEditSelectedSop && (
                <>
                  <span className="task-selection-pill-divider" aria-hidden="true" />
                  <button
                    type="button"
                    className="task-selection-pill-btn"
                    onClick={handleEditSelection}
                    disabled={deleting}
                    aria-label="Edit selected SOP"
                    data-tooltip="Edit selected"
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                </>
              )}
              <span className="task-selection-pill-divider" aria-hidden="true" />
              <button type="button" className="task-selection-pill-btn" data-danger="true" onClick={handleDeleteSelection} disabled={!canDeleteSelection || deleting} aria-label={selectionCount === 1 ? "Delete selected SOP" : `Delete ${selectionCount} selected SOPs`} data-tooltip="Delete selected">
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
            {deleteError && <p className="alert-error task-selection-error" role="alert">{deleteError}</p>}
          </div>
        )}

        <div ref={dragWrapperRef} className="list-rail-gutter relative">
        <DragDropProvider
          onBeforeDragStart={drag.onBeforeDragStart}
          onDragMove={drag.onDragMove}
          onDragOver={drag.onDragOver}
          onDragEnd={drag.onDragEnd}
        >
        <div className="task-table-wrap task-list-table-wrap">
        <table className="task-table">
          <thead>
            <tr>
              <ListSortHeader {...sopSortDirections(activeSort, "code")} label="CODE" icon={<Hash className="h-3.5 w-3.5" />} disabled={!dataReady || preferencePending} onSelect={() => selectSopSortField("code")} className="w-[96px] whitespace-nowrap" />
              <ListSortHeader {...sopSortDirections(activeSort, "title")} label="TITLE" icon={<FileText className="h-3.5 w-3.5" />} disabled={!dataReady || preferencePending} onSelect={() => selectSopSortField("title")} className="min-w-[200px] max-w-[360px]" />
              <ListSortHeader {...sopSortDirections(activeSort, "assignedTo")} label="ASSIGNED TO" icon={<Users className="h-3.5 w-3.5" />} disabled={!dataReady || preferencePending} onSelect={() => selectSopSortField("assignedTo")} className="min-w-[150px] max-w-[240px]" />
              <ListSortHeader {...sopSortDirections(activeSort, "createdAt")} label="CREATED AT" icon={<CalendarDays className="h-3.5 w-3.5" />} disabled={!dataReady || preferencePending} onSelect={() => selectSopSortField("createdAt")} />
              <ListSortHeader {...sopSortDirections(activeSort, "updatedAt")} label="UPDATED" icon={<History className="h-3.5 w-3.5" />} disabled={!dataReady || preferencePending} onSelect={() => selectSopSortField("updatedAt")} />
            </tr>
          </thead>
          <tbody ref={dragBodyRef}>
            {sopPageStatus === "LoadingFirstPage" || !subscribedPreference ? (
              Array.from({ length: 6 }).map((_, index) => (
                <tr key={`skel-${index}`}>
                  <td colSpan={5} className="pl-4">
                    <div className="flex items-center gap-3">
                      <div className="h-3 w-3 shrink-0 animate-pulse rounded-full bg-[var(--surface-muted)]" />
                      <div className="h-3 w-2/5 animate-pulse rounded bg-[var(--surface-muted)]" />
                    </div>
                  </td>
                </tr>
              ))
            ) : renderedRows.length === 0 ? (
              <tr>
                <td colSpan={5} className="!h-auto py-2">
                  {!dataReady ? (
                    <div className="py-4 text-center text-[13px] text-[var(--ink-muted)]">Loading SOPs…</div>
                  ) : (
                  <div className="task-empty">
                    <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--surface-muted)] text-[var(--ink-faint)]"><Inbox className="h-5 w-5" /></span>
                    <div className="mt-3 text-[14px] font-semibold text-[var(--ink)]">{hasActiveFilters ? "No matching SOPs" : "No SOPs yet"}</div>
                    <p className="mt-1 max-w-[300px] text-[13px] text-[var(--ink-muted)]">{hasActiveFilters ? "Try adjusting your search or filters." : canCreate ? "Create your first procedure to get started." : "No procedures have been added yet."}</p>
                    {canCreate && !hasActiveFilters && (
                      <Button className="mt-4" size="sm" variant="primary" onClick={() => setCreateOpen(true)}><Plus className="h-3.5 w-3.5" />New SOP</Button>
                    )}
                    {hasActiveFilters && (
                      <Button className="mt-4" size="sm" variant="ghost" onClick={() => { setSearch(""); setSearchOpen(false); setScopeFilter("all"); setBranchFilter("all"); setPersonFilter("all"); }}>Clear filters</Button>
                    )}
                  </div>
                  )}
                </td>
              </tr>
            ) : (
              <>
                {renderedRows.map((sop, index) => {
                  const isChecked = selectedIds.has(sop._id);
                  const sopScope = sop.scopeType as ScopeType;
                  const rowCanEdit = Boolean(sop.canUpdate ?? canManageSop(active, sopScope));
                  const targetName = sopTargetName(sop, active?.company.name);
                  const pending = (field: string) => pendingCell === `${sop._id}:${field}`;
                  const detailsHref = `/sops/${sop._id}`;
                  const prefetchDetails = () => router.prefetch(detailsHref);
                  const openDetails = () => {
                    seedDetailPreview(`sop:${activeCompanyId}:${active?.membership._id}`, sop._id, sop);
                    router.push(detailsHref);
                  };
                  return (
                    <SortableSopRow
                      key={sop._id}
                      sop={sop}
                      index={index}
                      scope={preferenceScope}
                      dragDisabled={dragDisabled}
                      checked={isChecked}
                      selected={sop._id === selectedId}
                      rowCanEdit={rowCanEdit}
                      drag={drag}
                      onOpenDetails={openDetails}
                      onPrefetchDetails={prefetchDetails}
                    >
                      <td className="w-[96px] whitespace-nowrap font-mono text-[12px] text-[var(--ink-muted)]">{sop.reference}</td>
                      <td className="col-task max-w-[360px]">
                        <div className="task-title-cell">
                          {rowCanEdit ? (
                            <InlineTitleCell value={sop.title ?? ""} ariaLabel="SOP title" pending={pending("title")} onSave={(title) => saveTitle(sop, title)} />
                          ) : (
                            <div className="flex min-w-0 items-center gap-2.5"><span className="min-w-0 flex-1 truncate">{sop.title}</span></div>
                          )}
                          {rowCanEdit && (
                            <button
                              type="button"
                              data-interactive="true"
                              data-tooltip="Open in side peek"
                              className="task-title-open"
                              onPointerDown={(event) => event.stopPropagation()}
                              onMouseEnter={prefetchDetails}
                              onFocus={prefetchDetails}
                              onClick={(event) => { event.stopPropagation(); openDetails(); }}
                              aria-label={`Open details for ${sop.title}`}
                            >
                              <PanelRight className="h-3.5 w-3.5" />
                              <span>OPEN</span>
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="min-w-[150px] max-w-[240px] text-[13px] text-[var(--ink-secondary)]">
                        <SopTargetValue scopeType={sopScope} targetName={targetName} user={sop.scopeTargetUser} showFullName />
                      </td>
                      <td className="task-col-meta" title={`Created ${formatDate(sop.createdAt)}`}>{relativeTime(sop.createdAt)}</td>
                      <td className="task-col-meta" title={`Updated ${formatDate(sop.updatedAt)}`}>{relativeTime(sop.updatedAt)}</td>
                    </SortableSopRow>
                  );
                })}
                {canCreate && (
                  <tr className="task-add-row">
                    <td colSpan={5}>
                      <button type="button" className="task-add-label inline-flex items-center gap-1.5" onClick={() => setCreateOpen(true)}>
                        <Plus className="h-3.5 w-3.5" />New SOP
                      </button>
                    </td>
                  </tr>
                )}
              </>
            )}
          </tbody>
        </table>
        </div>
        {renderedRows.length > 0 && (
          <div className="task-checkbox-rail pointer-events-none absolute left-0 top-0 z-10 w-14 pr-2">
            <div className="task-list-rail-row pointer-events-auto flex h-9 items-center justify-end" data-active={selectionCount > 0 ? "true" : undefined}>
              <Checkbox
                checked={allVisibleSelected}
                indeterminate={someVisibleSelected}
                onCheckedChange={toggleAllVisible}
                aria-label={allVisibleSelected ? "Unselect all rendered SOPs" : "Select all rendered SOPs"}
                className="task-list-rail-control"
              />
            </div>
            {renderedRows.map((sop) => {
              const isChecked = selectedIds.has(sop._id);
              return (
                <ListDragRailRow
                  key={`rail-${sop._id}`}
                  id={sop._id}
                  label={`Reorder ${sop.reference}: ${sop.title}`}
                  disabled={dragDisabled}
                  disabledReason={dragDisabledReason}
                  checked={isChecked}
                  drag={drag}
                >
                  <Checkbox
                    className="task-list-rail-control"
                    checked={isChecked}
                    onCheckedChange={() => toggleOne(sop._id)}
                    aria-label={isChecked ? `Unselect ${sop.title}` : `Select ${sop.title}`}
                  />
                </ListDragRailRow>
              );
            })}
          </div>
        )}
        <ListDragOverlay table={drag.overlay} dropAnimation={drag.dropAnimation} />
        </DragDropProvider>
        </div>
        <div ref={loadMoreRef} className="flex min-h-10 items-center justify-center py-2" aria-live="polite">
          {!dataReady && <span className="text-[12px] text-[var(--ink-muted)]">Loading all SOPs…</span>}
          {hasMoreRenderedRows && (
            <Button size="sm" variant="ghost" onClick={() => setRenderedCount((current) => Math.min(current + SOP_PAGE_SIZE, filteredRows.length))}>Load more SOPs</Button>
          )}
          {contentSearchResult?.truncated && debouncedSearch.trim() && (
            <span className="text-[12px] text-[var(--ink-muted)]">More SOPs may match — try a more specific search.</span>
          )}
        </div>
      </div>

    </div>
  );
}

function PropertyRow({ icon, label, children, muted = false }: { icon: React.ReactNode; label: string; children: React.ReactNode; muted?: boolean }) {
  return (
    <div className="flex min-w-[74px] flex-col items-start gap-1">
      <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold leading-4 text-[var(--ink-muted)]">
        <span className="grid h-4 w-4 place-items-center text-[var(--ink-faint)] [&_svg]:shrink-0">{icon}</span>
        {label}
      </span>
      <div className={cn("sop-detail-prop-value flex min-h-[22px] min-w-0 items-center text-[13px] leading-5 text-[var(--ink)]", muted && "text-[var(--ink-faint)]")}>{children}</div>
    </div>
  );
}

function EditableSopField({ value, placeholder, variant, ariaLabel, canEdit, onSave }: { value: string; placeholder: string; variant: "title" | "body"; ariaLabel: string; canEdit: boolean; onSave: (value: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { if (!focused && state !== "saving") setDraft(value); }, [focused, state, value]);
  useLayoutEffect(() => { if (variant === "title") autoSize(ref); }, [draft, canEdit, variant]);

  async function commit() {
    const next = draft.trim();
    if (next === value.trim()) return;
    if (variant === "title" && !next) { setDraft(value); setState("error"); setError("Title is required."); return; }
    setState("saving");
    setError(null);
    const ok = await onSave(next);
    if (ok) {
      setState("saved");
      window.setTimeout(() => setState((current) => (current === "saved" ? "idle" : current)), 1200);
    } else {
      setState("error");
      setError("Could not save.");
      setDraft(value);
    }
  }

  if (!canEdit) {
    if (variant === "title") return <h1 className="text-[26px] font-bold leading-tight tracking-[-0.025em] text-[var(--ink)]">{value}</h1>;
    return <SopRichTextViewer value={value} placeholder={placeholder} />;
  }

  if (variant === "body") {
    return (
      <div className="task-detail-editable-wrap">
        <SopRichTextEditor
          value={draft}
          placeholder={placeholder}
          ariaLabel={ariaLabel}
          onFocus={() => setFocused(true)}
          onBlur={() => { setFocused(false); void commit(); }}
          onEscape={() => { setDraft(value); setError(null); setState("idle"); }}
          onChange={(next) => { setDraft(next); if (state === "error") setState("idle"); }}
        />
        {(state === "saving" || state === "saved" || error) && (
          <div className="task-detail-save-state" data-error={error ? "true" : undefined} aria-live="polite">{error ?? (state === "saving" ? "Saving..." : "Saved")}</div>
        )}
      </div>
    );
  }

  return (
    <div className="task-detail-editable-wrap">
      <textarea
        ref={ref}
        rows={1}
        value={draft}
        aria-label={ariaLabel}
        placeholder={placeholder}
        className="task-detail-editable task-detail-editable-title"
        onFocus={() => setFocused(true)}
        onBlur={() => { setFocused(false); void commit(); }}
        onChange={(event) => { setDraft(event.target.value); if (state === "error") setState("idle"); }}
        onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
          if (event.key === "Escape") { setDraft(value); setError(null); setState("idle"); event.currentTarget.blur(); }
        }}
      />
      {(state === "saving" || state === "saved" || error) && (
        <div className="task-detail-save-state" data-error={error ? "true" : undefined} aria-live="polite">{error ?? (state === "saving" ? "Saving..." : "Saved")}</div>
      )}
    </div>
  );
}

function SopDetailSkeleton() {
  return (
    <div className="animate-pulse">
      <div className="peek-bar"><div className="h-7 w-10 rounded bg-[var(--surface-muted)]" /></div>
      <div className="h-7 w-2/3 rounded bg-[var(--surface-muted)]" />
      <div className="mt-5 h-6 w-24 rounded bg-[var(--surface-muted)]" />
      <div className="mt-7 space-y-1.5">
        {Array.from({ length: 3 }).map((_, index) => (
          <div key={index} className="flex justify-between rounded-md py-2.5">
            <div className="h-3 w-24 rounded bg-[var(--surface-muted)]" />
            <div className="h-3 w-28 rounded bg-[var(--surface-muted)]" />
          </div>
        ))}
      </div>
    </div>
  );
}

function SopDetailNotFound({ onBack }: { onBack: () => void }) {
  return (
    <div className="task-empty">
      <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--surface-muted)] text-[var(--ink-faint)]"><FileText className="h-5 w-5" /></span>
      <div className="mt-3 text-[14px] font-semibold text-[var(--ink)]">Procedure not found</div>
      <p className="mt-1 max-w-[300px] text-[13px] text-[var(--ink-muted)]">This procedure may have been removed, or you no longer have access to it.</p>
      <Button className="mt-4" size="sm" variant="ghost" onClick={onBack}>Back to procedures</Button>
    </div>
  );
}

export function SopDetail({ id }: { id: string }) {
  const router = useRouter();
  const { activeCompanyId, active } = useCompany();
  const canShowScopeProperties = Boolean(canCreateSops(active) || canLoadSopScopeOptions(active));
  const serverSopResult = useQuery_experimental({ query: api.sops.get, args: activeCompanyId ? { companyId: activeCompanyId, sopId: id as Id<"sops"> } : "skip" });
  const serverSop = serverSopResult.status === "success" ? (serverSopResult.data as any) : undefined;
  const scopeOptions = useQuery(api.sops.scopeOptions, activeCompanyId && canShowScopeProperties && canLoadSopScopeOptions(active) ? { companyId: activeCompanyId } : "skip") as SopScopeOptions | undefined;
  const update = useMutation(api.sops.update);
  const updateScope = useMutation(api.sops.updateScope);
  const editableScopes = useMemo(() => editableScopeTypes.filter((scope) => canManageSop(active, scope)), [active]);
  const [editOpen, setEditOpen] = useState(false);
  const [pendingProperty, setPendingProperty] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [optimisticSop, setOptimisticSop] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    if (serverSop && optimisticSop && patchMatches(serverSop, optimisticSop)) setOptimisticSop(null);
  }, [optimisticSop, serverSop]);

  if (serverSopResult.status === "error") return <SopDetailNotFound onBack={() => router.push("/sops")} />;
  const previewSop = serverSop ? undefined : getDetailPreview<SopRow>(`sop:${activeCompanyId}:${active?.membership._id}`, id);
  if (!serverSop && !previewSop) return <SopDetailSkeleton />;
  const baseSop = serverSop ?? previewSop;
  const sop = optimisticSop && serverSop ? { ...serverSop, ...optimisticSop } : baseSop;
  const sopScope = sop.scopeType as ScopeType;
  const editableScope = editableScopeTypes.includes(sopScope as EditableScopeType) ? sopScope as EditableScopeType : null;
  const canEdit = Boolean(serverSop ? (serverSop.canUpdate ?? canManageSop(active, sopScope)) : false);
  const targetName = sopTargetName(sop, active?.company.name);

  async function saveText(patch: { title?: string; body?: string }) {
    if (!activeCompanyId) return false;
    const optimisticPatch = { ...(patch.title !== undefined ? { title: patch.title } : {}), ...(patch.body !== undefined ? { content: patch.body } : {}) };
    setOptimisticSop((current) => ({ ...(current ?? {}), ...optimisticPatch }));
    setFieldError(null);
    try {
      await update({ companyId: activeCompanyId, sopId: id as Id<"sops">, title: patch.title ?? sop.title, content: patch.body ?? sop.content });
      return true;
    } catch (err) {
      setOptimisticSop(null);
      setFieldError(err instanceof Error ? err.message : "Could not update the SOP.");
      return false;
    }
  }

  async function saveScope(patch: { scopeType?: EditableScopeType; branchId?: Id<"branches">; departmentId?: Id<"departments">; userMembershipId?: Id<"companyMemberships"> }, label: string) {
    if (!activeCompanyId) return false;
    const nextScopeType = patch.scopeType ?? (sop.scopeType as EditableScopeType);
    let branchIds: Id<"branches">[] = [];
    let departmentIds: Id<"departments">[] = [];
    let userMembershipIds: Id<"companyMemberships">[] = [];
    if (nextScopeType === "branch") {
      const branchId = patch.branchId ?? (sop.scopeType === "branch" ? sop.branchIds?.[0] : undefined) ?? scopeOptions?.branches[0]?._id;
      if (!branchId) { setFieldError(scopeOptions ? "No branches are available." : "Scope options are still loading."); return false; }
      branchIds = [branchId as Id<"branches">];
    } else if (nextScopeType === "department") {
      const departmentId = patch.departmentId ?? (sop.scopeType === "department" ? sop.departmentIds?.[0] : undefined) ?? scopeOptions?.departments[0]?._id;
      if (!departmentId) { setFieldError(scopeOptions ? "No departments are available." : "Scope options are still loading."); return false; }
      departmentIds = [departmentId as Id<"departments">];
    } else if (nextScopeType === "user") {
      const userMembershipId = patch.userMembershipId ?? (sop.scopeType === "user" ? sop.userMembershipIds?.[0] : undefined) ?? scopeOptions?.users[0]?.membership._id;
      if (!userMembershipId) { setFieldError(scopeOptions ? "No users are available." : "Scope options are still loading."); return false; }
      userMembershipIds = [userMembershipId as Id<"companyMemberships">];
    }
    if (nextScopeType === sop.scopeType && (nextScopeType !== "branch" || branchIds[0] === sop.branchIds?.[0]) && (nextScopeType !== "department" || departmentIds[0] === sop.departmentIds?.[0]) && (nextScopeType !== "user" || userMembershipIds[0] === sop.userMembershipIds?.[0])) return true;
    const scopeTargetUser = nextScopeType === "user" ? scopeOptions?.users.find((user) => user.membership._id === userMembershipIds[0])?.user ?? sop.scopeTargetUser : null;
    const scopeTargetName = nextScopeType === "company" ? active?.company.name ?? "Company" : nextScopeType === "branch" ? scopeOptions?.branches.find((branch) => branch._id === branchIds[0])?.name ?? sop.scopeTargetName : nextScopeType === "department" ? scopeOptions?.departments.find((department) => department._id === departmentIds[0])?.name ?? sop.scopeTargetName : scopeTargetUser?.name ?? sop.scopeTargetName;
    const optimisticPatch = { scopeType: nextScopeType, branchIds, departmentIds, userMembershipIds, scopeTargetName, scopeTargetUser };
    setOptimisticSop((current) => ({ ...(current ?? {}), ...optimisticPatch }));
    setPendingProperty(label);
    setFieldError(null);
    try {
      await updateScope({ companyId: activeCompanyId, sopId: id as Id<"sops">, scopeType: nextScopeType, branchIds, departmentIds, userMembershipIds });
      return true;
    } catch (err) {
      setOptimisticSop(null);
      setFieldError(err instanceof Error ? err.message : "Could not update the SOP scope.");
      return false;
    } finally {
      setPendingProperty((current) => (current === label ? null : current));
    }
  }

  return (
    <div>
      <div className="peek-bar -mt-7 -mx-6 px-2 md:-mt-8 md:-mx-9 md:px-3">
        <div className="flex items-center gap-1">
          <button type="button" className="task-icon-btn" aria-label="Close details" onClick={() => { if (!requestDetailDrawerClose("/sops")) router.push("/sops"); }}>
            <ChevronsRight className="h-5 w-5" />
          </button>
        </div>
        {canEdit && (
          <div className="flex items-center gap-1">
            <button type="button" className="task-icon-btn" aria-label="Edit SOP" onClick={() => setEditOpen(true)}>
              <Pencil className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>

      <SopDialog mode="edit" open={editOpen} onOpenChange={setEditOpen} sop={sop} />

      {fieldError && <p className="alert-error mt-4 rounded-md p-2 text-[13px]" role="alert">{fieldError}</p>}

      <div className="pt-6">
        <EditableSopField value={sop.title ?? ""} placeholder="Untitled procedure" ariaLabel="Edit SOP title" canEdit={canEdit} variant="title" onSave={(title) => saveText({ title })} />
      </div>

      <div className="task-section !mt-6">
        <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
          {canShowScopeProperties && (
            <>
              <PropertyRow icon={<Layers className="h-3.5 w-3.5" />} label="Type">
                {canEdit && editableScope ? (
                  <InlineScopeCell value={editableScope} options={editableScopes} pending={pendingProperty === "scope"} onSave={(scopeType) => saveScope({ scopeType }, "scope")} />
                ) : (
                  <ScopePill scopeType={sopScope} />
                )}
              </PropertyRow>
              <PropertyRow icon={<Users className="h-3.5 w-3.5" />} label="Assigned To">
                {canEdit && editableScope ? (
                  <InlineSopTargetCell scopeType={editableScope} targetName={targetName} targetUser={sop.scopeTargetUser} scopeOptions={scopeOptions} branchIds={sop.branchIds ?? []} departmentIds={sop.departmentIds ?? []} userMembershipIds={sop.userMembershipIds ?? []} pending={pendingProperty === "assigned"} onSave={(patch) => saveScope(patch, "assigned")} />
                ) : (
                  <SopTargetValue scopeType={sopScope} targetName={targetName} user={sop.scopeTargetUser} />
                )}
              </PropertyRow>
            </>
          )}
          <PropertyRow icon={<Plus className="h-3.5 w-3.5" />} label="Created at" muted={!sop.createdAt}>{relativeTime(sop.createdAt) || "—"}</PropertyRow>
          <PropertyRow icon={<History className="h-3.5 w-3.5" />} label="Updated" muted={!sop.updatedAt}>{relativeTime(sop.updatedAt) || "—"}</PropertyRow>
        </div>
      </div>

      <section className="task-section">
        <h2 className="task-section-title">Procedure</h2>
        {serverSop ? (
          <EditableSopField value={sop.content ?? ""} placeholder={canEdit ? "Write the procedure steps..." : "No content."} ariaLabel="Edit SOP body" canEdit={canEdit} variant="body" onSave={(body) => saveText({ body })} />
        ) : (
          <div className="space-y-2">
            <div className="h-3.5 w-4/5 animate-pulse rounded bg-[var(--surface-muted)]" />
            <div className="h-3.5 w-3/5 animate-pulse rounded bg-[var(--surface-muted)]" />
            <div className="h-3.5 w-2/3 animate-pulse rounded bg-[var(--surface-muted)]" />
          </div>
        )}
      </section>
    </div>
  );
}
