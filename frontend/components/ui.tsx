"use client";

import {
  AlertTriangle,
  Bug,
  Cloud,
  EyeOff,
  Fingerprint,
  FolderSearch,
  Globe,
  Info,
  Loader2,
  Lock,
  Network,
  Radar,
  ScanLine,
  Search,
  Server,
  ShieldAlert,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { STATE_META } from "@/lib/recon";

export const ICONS: Record<string, LucideIcon> = {
  Network, Globe, Radar, ScanLine, Fingerprint, FolderSearch, Bug, Lock, Cloud, ShieldAlert, Search, Server, EyeOff, Wrench,
};

export function DynIcon({ name, className }: { name: string; className?: string }) {
  const I = ICONS[name] || Wrench;
  return <I className={className} />;
}

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

type BtnVariant = "primary" | "ghost" | "outline" | "danger" | "subtle";
export function Button({
  variant = "outline", size = "md", loading, className, children, ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; size?: "sm" | "md"; loading?: boolean }) {
  const v: Record<BtnVariant, string> = {
    primary: "bg-accent text-white hover:bg-accent/90 shadow-glow border border-accent",
    danger: "bg-red-950/60 text-red-300 border border-red-800 hover:bg-red-900/60",
    outline: "border border-line bg-panel2 text-fg hover:border-zinc-500",
    ghost: "text-muted hover:text-fg hover:bg-panel2 border border-transparent",
    subtle: "bg-panel2 text-fg border border-transparent hover:border-line",
  };
  return (
    <button
      {...rest}
      disabled={rest.disabled || loading}
      className={cx(
        "inline-flex items-center justify-center gap-1.5 rounded-md font-medium transition disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap",
        size === "sm" ? "px-2 py-1 text-xs" : "px-3 py-1.5 text-sm",
        v[variant],
        className,
      )}
    >
      {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
      {children}
    </button>
  );
}

export function Badge({ children, className, title }: { children: ReactNode; className?: string; title?: string }) {
  return (
    <span title={title} className={cx("inline-flex items-center gap-1 rounded border px-1.5 py-px text-[10px] font-mono uppercase tracking-wide", className || "border-line text-muted")}>
      {children}
    </span>
  );
}

export function StatusDot({ state, className }: { state: string; className?: string }) {
  const m = STATE_META[state] || STATE_META.unknown;
  return <span title={m.label} className={cx("inline-block h-2 w-2 shrink-0 rounded-full", m.dot, className)} />;
}

export function Panel({ title, icon, actions, children, className, bodyClass }: {
  title?: ReactNode; icon?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClass?: string;
}) {
  return (
    <section className={cx("rounded-lg border border-line bg-panel", className)}>
      {(title || actions) && (
        <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
          <h2 className="flex items-center gap-2 text-sm font-semibold tracking-wide text-fg">{icon}{title}</h2>
          <div className="flex items-center gap-2">{actions}</div>
        </header>
      )}
      <div className={cx("p-4", bodyClass)}>{children}</div>
    </section>
  );
}

export function Modal({ open, onClose, title, children, footer, wide }: {
  open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean;
}) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-4 pt-[6vh] backdrop-blur-sm" onMouseDown={onClose}>
      <div onMouseDown={(e) => e.stopPropagation()} className={cx("w-full rounded-lg border border-line bg-panel shadow-2xl", wide ? "max-w-4xl" : "max-w-xl")}>
        <header className="flex items-center justify-between border-b border-line px-4 py-3">
          <h3 className="text-sm font-semibold">{title}</h3>
          <button onClick={onClose} className="text-muted hover:text-fg" aria-label="Close"><X className="h-4 w-4" /></button>
        </header>
        <div className="max-h-[70vh] overflow-y-auto p-4">{children}</div>
        {footer && <footer className="flex flex-wrap justify-end gap-2 border-t border-line px-4 py-3">{footer}</footer>}
      </div>
    </div>
  );
}

export function Banner({ level, children, className }: { level: "info" | "warning" | "error"; children: ReactNode; className?: string }) {
  const s = {
    info: "border-info/40 bg-info/10 text-sky-200",
    warning: "border-warn/40 bg-warn/10 text-amber-200",
    error: "border-accent/50 bg-accent/10 text-red-200",
  }[level];
  const I = level === "info" ? Info : AlertTriangle;
  return (
    <div className={cx("flex items-start gap-2 rounded-md border px-3 py-2 text-xs", s, className)}>
      <I className="mt-px h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-muted">{hint}</span>}
    </label>
  );
}

export const inputCls =
  "w-full rounded-md border border-line bg-bg px-2.5 py-1.5 text-sm text-fg placeholder:text-zinc-600 focus:border-accent/60 focus:outline-none focus:ring-1 focus:ring-accent/30";

export function Progress({ value, className }: { value: number; className?: string }) {
  return (
    <div className={cx("h-1.5 w-full overflow-hidden rounded bg-bg", className)}>
      <div className="h-full bg-gradient-to-r from-accent to-accent2 transition-all" style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-md border border-dashed border-line px-4 py-10 text-center text-sm text-muted">{children}</div>;
}

export function Tabs<T extends string>({ tabs, value, onChange }: {
  tabs: { id: T; label: ReactNode; count?: number }[]; value: T; onChange: (v: T) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1 border-b border-line">
      {tabs.map((t) => (
        <button
          key={t.id}
          onClick={() => onChange(t.id)}
          className={cx(
            "-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition",
            value === t.id ? "border-accent text-fg" : "border-transparent text-muted hover:text-fg",
          )}
        >
          {t.label}
          {t.count !== undefined && <span className="rounded bg-panel2 px-1.5 font-mono text-[10px] text-muted">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}
