"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api, captureTokenFromUrl, getToken, onAuthFailure, setToken } from "@/lib/api";
import type { Registry } from "@/lib/types";
import { Button, inputCls } from "./ui";
import { KeyRound, ShieldCheck } from "lucide-react";

interface Toast {
  id: number;
  kind: "ok" | "error" | "info";
  msg: string;
}

interface Ctx {
  registry: Registry | null;
  refreshRegistry: () => Promise<void>;
  toast: (msg: string, kind?: Toast["kind"]) => void;
}

const AppCtx = createContext<Ctx>({ registry: null, refreshRegistry: async () => {}, toast: () => {} });
export const useApp = () => useContext(AppCtx);

export function AppProvider({ children }: { children: ReactNode }) {
  const [authed, setAuthed] = useState<"checking" | "ok" | "no" | "down">("checking");
  const [registry, setRegistry] = useState<Registry | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);

  const toast = useCallback((msg: string, kind: Toast["kind"] = "info") => {
    const id = nextId.current++;
    setToasts((t) => [...t, { id, kind, msg }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 7000 : 3500);
  }, []);

  const refreshRegistry = useCallback(async () => {
    try {
      setRegistry(await api<Registry>("/api/registry"));
    } catch (e: any) {
      toast(e.message, "error");
    }
  }, [toast]);

  const check = useCallback(async () => {
    if (!getToken()) return setAuthed("no");
    try {
      await api("/api/auth/check");
      setAuthed("ok");
    } catch (e: any) {
      setAuthed(e.status === 0 ? "down" : "no");
    }
  }, []);

  useEffect(() => {
    captureTokenFromUrl();
    check();
    return onAuthFailure(() => setAuthed("no"));
  }, [check]);

  useEffect(() => {
    if (authed !== "ok") return;
    refreshRegistry();
    // tool detection runs asynchronously on backend startup; refresh once it settles
    const t = setTimeout(refreshRegistry, 4000);
    return () => clearTimeout(t);
  }, [authed, refreshRegistry]);

  if (authed !== "ok") return <TokenGate state={authed} onSubmit={(t) => { setToken(t); check(); }} retry={check} />;

  return (
    <AppCtx.Provider value={{ registry, refreshRegistry, toast }}>
      {children}
      <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-80 flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={
              "pointer-events-auto rounded-md border px-3 py-2 text-xs shadow-xl backdrop-blur " +
              (t.kind === "error" ? "border-accent/60 bg-red-950/90 text-red-100" : t.kind === "ok" ? "border-ok/50 bg-emerald-950/90 text-emerald-100" : "border-line bg-panel/95 text-fg")
            }
          >
            {t.msg}
          </div>
        ))}
      </div>
    </AppCtx.Provider>
  );
}

function TokenGate({ state, onSubmit, retry }: { state: string; onSubmit: (t: string) => void; retry: () => void }) {
  const [val, setVal] = useState("");
  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-md rounded-lg border border-line bg-panel p-6 shadow-glow">
        <div className="mb-4 flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-accent" />
          <h1 className="font-mono text-lg font-bold tracking-tight">
            Recon<span className="text-accent">Forge</span>
          </h1>
        </div>
        {state === "checking" && <p className="text-sm text-muted">Connecting to local backend…</p>}
        {state === "down" && (
          <div className="space-y-3 text-sm">
            <p className="text-red-300">Backend unreachable on 127.0.0.1.</p>
            <p className="text-muted">Start it with <code className="text-fg">./start.sh</code> (or <code className="text-fg">python backend/main.py</code>) and retry.</p>
            <Button onClick={retry}>Retry</Button>
          </div>
        )}
        {state === "no" && (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (val.trim()) onSubmit(val); }}>
            <p className="text-sm text-muted">
              A session token is required. Open the URL printed by the backend
              (<code className="text-fg">http://127.0.0.1:3000/?token=…</code>) or paste the token below.
              It is also stored in <code className="text-fg">data/.session_token</code>.
            </p>
            <div className="relative">
              <KeyRound className="absolute left-2.5 top-2 h-4 w-4 text-muted" />
              <input autoFocus className={inputCls + " pl-8 font-mono"} value={val} onChange={(e) => setVal(e.target.value)} placeholder="session token" />
            </div>
            <Button variant="primary" type="submit" className="w-full">Unlock</Button>
          </form>
        )}
      </div>
    </div>
  );
}
