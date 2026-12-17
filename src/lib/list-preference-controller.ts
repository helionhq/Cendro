import { sameListOrder } from "./list-order";

export type ListSortLike = { mode: string };

export type ListPreference<TSort extends ListSortLike> = {
  sort: TSort;
  customOrder: string[] | null;
  orderFormat?: "vector";
  revision: number;
};

export type ListPreferenceControllerOptions = {
  conflict: string;
  saveFailed: string;
};

type Command<TSort extends ListSortLike> = { sort: TSort; orderedIds?: string[] };
type Write<TSort extends ListSortLike> = (
  command: Command<TSort> & { expectedRevision: number },
) => Promise<ListPreference<TSort>>;
type Flight<TSort extends ListSortLike> = {
  command: Command<TSort>;
  target: ListPreference<TSort>;
  baseOrder: readonly string[] | null;
  expectedRevision: number;
};
type Snapshot<TSort extends ListSortLike> = {
  preference: ListPreference<TSort> | undefined;
  pending: boolean;
  sorting: boolean;
  dragVersion: number;
  error: string | null;
};

function sameOrderOrPreservedFromBase(
  actual: readonly string[],
  submitted: readonly string[],
  baseOrder: readonly string[] | null,
) {
  if (sameListOrder(actual, submitted)) return true;
  if (submitted.length === 0 || !baseOrder?.length) return false;
  const submittedSet = new Set(submitted);
  const baseSet = new Set(baseOrder);
  const filtered: string[] = [];
  for (const id of actual) {
    if (submittedSet.has(id)) filtered.push(id);
    else if (!baseSet.has(id)) return false;
  }
  return sameListOrder(filtered, submitted);
}

function matchesCommand<TSort extends ListSortLike>(
  actual: ListPreference<TSort>,
  target: ListPreference<TSort>,
  command: Command<TSort>,
  baseOrder: readonly string[] | null,
) {
  if (JSON.stringify(actual.sort) !== JSON.stringify(target.sort) || actual.orderFormat !== target.orderFormat) {
    return false;
  }
  if (command.orderedIds !== undefined) {
    return actual.customOrder !== null && sameOrderOrPreservedFromBase(actual.customOrder, command.orderedIds, baseOrder);
  }
  return actual.customOrder === null || target.customOrder === null
    ? actual.customOrder === target.customOrder
    : sameListOrder(actual.customOrder, target.customOrder);
}

function customSort<TSort extends ListSortLike>() {
  return { mode: "custom" } as TSort;
}

const activeByScope = new Map<string, ListPreferenceController<ListSortLike>>();
const pendingControllers = new Set<ListPreferenceController<ListSortLike>>();

function preventUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = "";
}

function setUnloadPending(controller: ListPreferenceController<ListSortLike>, pending: boolean) {
  if (pending) {
    const wasEmpty = pendingControllers.size === 0;
    pendingControllers.add(controller);
    if (wasEmpty && typeof window !== "undefined") {
      window.addEventListener("beforeunload", preventUnload);
    }
  } else if (pendingControllers.delete(controller) && pendingControllers.size === 0 && typeof window !== "undefined") {
    window.removeEventListener("beforeunload", preventUnload);
  }
}

export function acquireListPreferenceController<TSort extends ListSortLike>(
  scope: string | undefined,
  write: Write<TSort>,
  messages: ListPreferenceControllerOptions,
): ListPreferenceController<TSort> {
  const existing = scope ? (activeByScope.get(scope) as ListPreferenceController<TSort> | undefined) : undefined;
  if (existing) {
    existing.configure(write, messages);
    return existing;
  }
  const controller = new ListPreferenceController(write, messages, scope);
  if (scope) activeByScope.set(scope, controller as unknown as ListPreferenceController<ListSortLike>);
  return controller;
}

export class ListPreferenceController<TSort extends ListSortLike> {
  private server: ListPreference<TSort> | undefined;
  private flight: Flight<TSort> | null = null;
  private queued: Command<TSort> | null = null;
  private attachments = 0;
  private detached = false;
  private listeners = new Set<() => void>();
  private snapshot: Snapshot<TSort> = {
    preference: undefined, pending: false, sorting: false, dragVersion: 0, error: null,
  };

  constructor(
    private write: Write<TSort>,
    private messages: ListPreferenceControllerOptions,
    private scope?: string,
  ) {}

  configure(write: Write<TSort>, messages: ListPreferenceControllerOptions) {
    this.write = write;
    this.messages = messages;
  }

  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private releaseScope() {
    if (this.scope && activeByScope.get(this.scope) === (this as unknown as ListPreferenceController<ListSortLike>)) {
      activeByScope.delete(this.scope);
    }
  }

  private publish(patch: Partial<Snapshot<TSort>>) {
    const wasPending = this.snapshot.pending;
    this.snapshot = { ...this.snapshot, ...patch };
    if (this.snapshot.pending !== wasPending) {
      setUnloadPending(this as unknown as ListPreferenceController<ListSortLike>, this.snapshot.pending);
    }
    if (!this.snapshot.pending && this.detached) {
      this.releaseScope();
    }
    if (!this.detached) this.listeners.forEach((listener) => listener());
  }

  receive(preference: ListPreference<TSort>) {
    if (this.detached) return;
    if (this.server && preference.revision <= this.server.revision) return;
    const flight = this.flight;
    this.server = preference;
    if (flight) {
      if (preference.revision === flight.expectedRevision + 1 && matchesCommand(preference, flight.target, flight.command, flight.baseOrder)) return;
      this.fail(this.messages.conflict);
    } else {
      this.publish({ preference, dragVersion: this.snapshot.dragVersion + 1 });
    }
  }

  saveOrder(orderedIds: string[]) {
    if (this.detached || !this.server || this.snapshot.sorting) return;
    this.enqueue({ sort: customSort<TSort>(), orderedIds: [...orderedIds] });
  }

  saveSort(sort: TSort) {
    if (this.detached || !this.server || this.flight || JSON.stringify(sort) === JSON.stringify(this.snapshot.preference?.sort)) return;
    this.enqueue({ sort });
  }

  private target(command: Command<TSort>): ListPreference<TSort> {
    return {
      ...this.server!,
      sort: command.sort,
      ...(command.orderedIds ? { customOrder: command.orderedIds, orderFormat: "vector" as const } : {}),
      revision: this.server!.revision + 1,
    };
  }

  private enqueue(command: Command<TSort>) {
    this.queued = command;
    this.publish({
      preference: this.target(command), pending: true, sorting: !command.orderedIds, error: null,
    });
    if (!this.flight) void this.flush();
  }

  private async flush() {
    if (!this.queued || !this.server) return;
    const command = this.queued;
    this.queued = null;
    const flight: Flight<TSort> = {
      command,
      target: this.target(command),
      baseOrder: this.server.customOrder,
      expectedRevision: this.server.revision,
    };
    this.flight = flight;
    try {
      const saved = await this.write({ ...command, expectedRevision: flight.expectedRevision });
      if (this.flight !== flight) return;
      if (this.server.revision > saved.revision) {
        this.fail(this.messages.conflict);
        return;
      }
      this.server = saved;
      this.flight = null;
      if (this.queued && !matchesCommand(saved, this.target(this.queued), this.queued, saved.customOrder)) {
        void this.flush();
      } else {
        this.queued = null;
        this.publish({ preference: saved, pending: false, sorting: false });
      }
    } catch (error) {
      if (this.flight !== flight) return;
      if (this.server.revision === flight.expectedRevision + 1 && matchesCommand(this.server, flight.target, flight.command, flight.baseOrder)) {
        this.flight = null;
        if (this.queued && !matchesCommand(this.server, this.target(this.queued), this.queued, this.server.customOrder)) {
          void this.flush();
        } else {
          this.queued = null;
          this.publish({ preference: this.server, pending: false, sorting: false });
        }
      } else {
        this.fail(error instanceof Error ? error.message : this.messages.saveFailed);
      }
    }
  }

  private fail(error: string) {
    this.flight = null;
    this.queued = null;
    this.publish({
      preference: this.server, pending: false, sorting: false,
      dragVersion: this.snapshot.dragVersion + 1, error,
    });
  }

  attach() {
    this.attachments += 1;
    this.detached = false;
    if (this.scope) {
      activeByScope.set(this.scope, this as unknown as ListPreferenceController<ListSortLike>);
    }
  }

  detach() {
    if (this.attachments > 0) this.attachments -= 1;
    if (this.attachments === 0) {
      this.detached = true;
      if (!this.snapshot.pending) this.releaseScope();
    }
  }
}
