"use client";

import { useAuth } from "@clerk/nextjs";
import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { useConvexAuth, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";

type AccessResult = FunctionReturnType<typeof api.companies.accessStatus>;
export type CompanyAccess = Extract<AccessResult, { status: "ready" }>["companies"][number];
export type AccessStatus = AccessResult["status"] | "loading" | "convexUnauthenticated";
export type LoadingStage = "session" | "convex-auth" | "data";

type Ctx = {
  accessStatus: AccessStatus;
  loadingStage: LoadingStage | null;
  email: string | null;
  companies: CompanyAccess[];
  activeCompanyId: Id<"companies"> | null;
  setActiveCompanyId: (id: Id<"companies">) => void;
  active: CompanyAccess | null;
};

const Context = createContext<Ctx | null>(null);
const COMPANY_KEY = "cendro.company";

function storedCompanyId() {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(COMPANY_KEY) as Id<"companies"> | null;
  } catch {
    return null;
  }
}

export function CompanyProvider({ children }: { children: React.ReactNode }) {
  const { isLoaded, isSignedIn } = useAuth();
  const { isLoading: convexAuthLoading, isAuthenticated } = useConvexAuth();
  const access = useQuery(api.companies.accessStatus, isLoaded && isSignedIn && isAuthenticated ? {} : "skip");
  const accessStatus: AccessStatus =
    !isLoaded || (isSignedIn && convexAuthLoading) ? "loading"
    : !isSignedIn ? "signedOut"
    : !isAuthenticated ? "convexUnauthenticated"
    : access?.status ?? "loading";
  const loadingStage: LoadingStage | null =
    !isLoaded ? "session"
    : !isSignedIn ? null
    : !isAuthenticated ? (convexAuthLoading ? "convex-auth" : null)
    : access === undefined ? "data"
    : null;
  const companies = useMemo(() => (access?.status === "ready" ? access.companies : []), [access]);
  const email = (access && "email" in access ? access.email : null) ?? null;
  const [selectedCompanyId, setSelectedCompanyId] = useState(storedCompanyId);

  const active = companies.find((c) => c.company._id === selectedCompanyId) ?? companies.find((c) => c.membership.active) ?? companies[0] ?? null;
  const activeCompanyId = active?.company._id ?? null;

  const setActiveCompanyId = useCallback((id: Id<"companies">) => {
    try {
      localStorage.setItem(COMPANY_KEY, id);
    } catch {}
    setSelectedCompanyId(id);
  }, []);

  const value = useMemo(
    () => ({ accessStatus, loadingStage, email, companies, activeCompanyId, setActiveCompanyId, active }),
    [accessStatus, loadingStage, email, companies, activeCompanyId, setActiveCompanyId, active],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useCompany() {
  const ctx = useContext(Context);
  if (!ctx) throw new Error("useCompany must be used inside CompanyProvider");
  return ctx;
}
