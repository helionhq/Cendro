import type { OptimisticLocalStore } from "convex/browser";

export function removeFromListPages(localStore: OptimisticLocalStore, queryFn: any, ids: Set<string>) {
  for (const entry of localStore.getAllQueries(queryFn)) {
    const value = entry.value as { page?: { _id: string }[] } | undefined;
    if (!value?.page) continue;
    const page = value.page.filter((row) => !ids.has(row._id));
    if (page.length !== value.page.length) localStore.setQuery(queryFn, entry.args, { ...value, page });
  }
}

export function prependToListFirstPage(localStore: OptimisticLocalStore, queryFn: any, row: any) {
  for (const entry of localStore.getAllQueries(queryFn)) {
    const value = entry.value as { page?: { _id: string }[] } | undefined;
    if (!value?.page) continue;
    const cursor = (entry.args as { paginationOpts?: { cursor?: string | null } } | undefined)?.paginationOpts?.cursor ?? null;
    if (cursor !== null) continue;
    localStore.setQuery(queryFn, entry.args, { ...value, page: [row, ...value.page] });
  }
}

export function updateInListPages(localStore: OptimisticLocalStore, queryFn: any, id: string, update: (row: any) => any) {
  for (const entry of localStore.getAllQueries(queryFn)) {
    const value = entry.value as { page?: { _id: string }[] } | undefined;
    if (!value?.page) continue;
    const index = value.page.findIndex((row) => row._id === id);
    if (index < 0) continue;
    const page = value.page.slice();
    page[index] = update(page[index]);
    localStore.setQuery(queryFn, entry.args, { ...value, page });
  }
}

export function updateInDetailQueries(localStore: OptimisticLocalStore, queryFn: any, id: string, update: (task: any) => any) {
  for (const entry of localStore.getAllQueries(queryFn)) {
    const value = entry.value as { task?: { _id: string } } | undefined;
    if (value?.task?._id !== id) continue;
    localStore.setQuery(queryFn, entry.args, { ...value, task: update(value.task) });
  }
}
