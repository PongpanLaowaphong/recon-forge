"use client";

import Link from "next/link";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  ArrowLeft, Download, FileJson, FileSpreadsheet, FileText, Pause, Play, RefreshCw, Search, Skull, Square, Wifi, WifiOff,
} from "lucide-react";
import { api, download, fileUrl, subscribe } from "@/lib/api";
import { PHASE_LABEL, SEV_COLORS, SEV_ORDER, STATUS_CLS } from "@/lib/recon";
import type { Finding, Job } from "@/lib/types";
import { useApp } from "@/components/AppProvider";
import { Terminal, type TermLine } from "@/components/Terminal";
import { Badge, Button, Empty, Modal, Panel, Progress, Tabs, cx, inputCls } from "@/components/ui";

type TabId = "overview" | "subs" | "ports" | "web" | "dirs" | "shots" | "findings" | "logs";

interface ScanDetail {
  scan: { id: number; project: string; project_id: number; targets: string[]; scope: string[]; status: string; created_at: string; finished_at: string | null; options: any };
  jobs: Job[];
  counts: Record<string, number>;
  severity: Record<string, number>;
  live: boolean;
}

const JOB_CLS: Record<string, string> = {
  queued: "text-muted", running: "text-info", completed: "text-ok", failed: "text-accent", killed: "text-orange-400", skipped: "text-zinc-500",
};

export default function ScanPageWrapper() {
  return (
    <Suspense fallback={<div className="py-20 text-center text-sm text-muted">Loading…</div>}>
      <ScanPage />
    </Suspense>
  );
}

function ScanPage() {
  const id = Number(useSearchParams().get("id"));
  const { toast, registry } = useApp();
  const [detail, setDetail] = useState<ScanDetail | null>(null);
  const [lines, setLines] = useState<TermLine[]>([]);
  const [jobFilter, setJobFilter] = useState<number | "all">("all");
  const [phase, setPhase] = useState<string>("");
  const [wsOpen, setWsOpen] = useState(false);
  const [tab, setTab] = useState<TabId>("overview");
  const [findings, setFindings] = useState<Finding[]>([]);
  const [findingsVer, setFindingsVer] = useState(0);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const toolName = useCallback((tid: string) => registry?.tools.find((t) => t.id === tid)?.name || tid, [registry]);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      setDetail(await api<ScanDetail>(`/api/scans/${id}`));
    } catch (e: any) {
      toast(e.message, "error");
    }
  }, [id, toast]);

  const scheduleRefresh = useCallback(() => {
    if (refreshTimer.current) return;
    refreshTimer.current = setTimeout(() => {
      refreshTimer.current = null;
      load();
      setFindingsVer((v) => v + 1);
    }, 1200);
  }, [load]);

  useEffect(() => {
    load();
  }, [load]);

  // live stream
  useEffect(() => {
    if (!id) return;
    setLines([]);
    return subscribe(
      `/ws/scan/${id}`,
      (ev) => {
        if (ev.type === "log") setLines((l) => (l.length > 4000 ? l.slice(-3500) : l).concat({ text: ev.line, job: ev.job_id }));
        else if (ev.type === "phase") setPhase(`Phase ${ev.phase}: ${ev.name}`);
        else if (ev.type === "job" || ev.type === "assets") scheduleRefresh();
        else if (ev.type === "scan") { scheduleRefresh(); if (["completed", "stopped", "failed"].includes(ev.status)) setPhase(""); }
      },
      setWsOpen,
    );
  }, [id, scheduleRefresh]);

  // findings for active tab
  const kindsFor: Partial<Record<TabId, string>> = {
    subs: "subdomain,ip", ports: "port", web: "url,tech", dirs: "directory,param,endpoint", shots: "screenshot", findings: "vuln,tls", overview: "vuln,tls",
  };
  useEffect(() => {
    const kinds = kindsFor[tab];
    if (!id || !kinds) return;
    api<{ findings: Finding[] }>(`/api/scans/${id}/findings?kind=${kinds}`).then((r) => setFindings(r.findings)).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, tab, findingsVer]);

  const control = async (action: "pause" | "resume" | "stop") => {
    if (action === "stop" && !confirm("Stop the scan and kill all running process groups?")) return;
    try { await api(`/api/scans/${id}/${action}`, { method: "POST" }); load(); }
    catch (e: any) { toast(e.message, "error"); }
  };
  const killJob = async (j: Job) => {
    try { await api(`/api/jobs/${j.id}/kill`, { method: "POST" }); toast(`Killed job #${j.id}`, "ok"); }
    catch (e: any) { toast(e.message, "error"); }
  };

  if (!id) return <Empty>No scan id. <Link href="/scans" className="text-accent">Back to scans</Link></Empty>;
  if (!detail) return <div className="py-20 text-center text-sm text-muted">Loading scan #{id}…</div>;

  const { scan, jobs, counts, severity } = detail;
  const done = jobs.filter((j) => !["queued", "running"].includes(j.status)).length;
  const active = scan.status === "running" || scan.status === "paused";
  const termLines = jobFilter === "all" ? lines : lines.filter((l) => l.job === jobFilter);
  const c = (k: string) => counts[k] || 0;

  const tabs: { id: TabId; label: string; count?: number }[] = [
    { id: "overview", label: "Overview" },
    { id: "subs", label: "Subdomains & IPs", count: c("subdomain") + c("ip") },
    { id: "ports", label: "Ports & Services", count: c("port") },
    { id: "web", label: "Live Web & Tech", count: c("url") },
    { id: "dirs", label: "Dirs / APIs / Params", count: c("directory") + c("param") + c("endpoint") },
    { id: "shots", label: "Screenshots", count: c("screenshot") },
    { id: "findings", label: "Findings", count: c("vuln") + c("tls") },
    { id: "logs", label: "Raw Tool Logs", count: jobs.length },
  ];

  return (
    <div className="space-y-4">
      {/* header */}
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/scans" className="text-muted hover:text-fg"><ArrowLeft className="h-4 w-4" /></Link>
        <h1 className="font-mono text-lg font-semibold">Scan #{scan.id}</h1>
        <Badge className={STATUS_CLS[scan.status]}>{scan.status}</Badge>
        <span className="text-sm text-muted">{scan.project}</span>
        <span className="truncate font-mono text-xs text-zinc-400">{scan.targets.join(", ")}</span>
        <span title={wsOpen ? "Live stream connected" : "Live stream disconnected"}>{wsOpen ? <Wifi className="h-3.5 w-3.5 text-ok" /> : <WifiOff className="h-3.5 w-3.5 text-zinc-600" />}</span>
        <div className="ml-auto flex flex-wrap gap-2">
          {scan.status === "running" && <Button onClick={() => control("pause")}><Pause className="h-3.5 w-3.5" />Pause</Button>}
          {scan.status === "paused" && <Button onClick={() => control("resume")}><Play className="h-3.5 w-3.5" />Resume</Button>}
          {active && <Button variant="danger" onClick={() => control("stop")}><Square className="h-3.5 w-3.5" />Stop</Button>}
          <Button onClick={() => download(`/api/scans/${id}/export?format=md`, `scan_${id}.md`)}><FileText className="h-3.5 w-3.5" />Markdown</Button>
          <Button onClick={() => download(`/api/scans/${id}/export?format=csv`, `scan_${id}.csv`)}><FileSpreadsheet className="h-3.5 w-3.5" />CSV</Button>
          <Button onClick={() => download(`/api/scans/${id}/export?format=json`, `scan_${id}.json`)}><FileJson className="h-3.5 w-3.5" />JSON</Button>
        </div>
      </div>

      {/* progress */}
      <div className="rounded-lg border border-line bg-panel px-4 py-3">
        <div className="mb-1.5 flex items-center justify-between text-xs">
          <span className="text-muted">{active ? phase || "Starting…" : `Finished ${scan.finished_at || ""}`}</span>
          <span className="font-mono">{done}/{jobs.length} jobs</span>
        </div>
        <Progress value={jobs.length ? (done / jobs.length) * 100 : active ? 3 : 100} />
      </div>

      <Tabs tabs={tabs} value={tab} onChange={setTab} />

      {tab === "overview" && (
        <div className="grid gap-4 xl:grid-cols-[1fr_1.2fr]">
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[
                ["Subdomains", c("subdomain"), "subs"], ["IPs", c("ip"), "subs"], ["Open ports", c("port"), "ports"], ["Live URLs", c("url"), "web"],
                ["Technologies", c("tech"), "web"], ["Dirs / files", c("directory"), "dirs"], ["Params / endpoints", c("param") + c("endpoint"), "dirs"], ["Findings", c("vuln") + c("tls"), "findings"],
              ].map(([label, n, t]) => (
                <button key={label as string} onClick={() => setTab(t as TabId)} className="rounded-lg border border-line bg-panel p-3 text-left hover:border-accent/50">
                  <div className="font-mono text-2xl font-semibold">{n as number}</div>
                  <div className="text-[11px] text-muted">{label as string}</div>
                </button>
              ))}
            </div>
            <Panel title="Severity">
              <div className="flex flex-wrap gap-2">
                {["critical", "high", "medium", "low", "info"].map((s) => (
                  <span key={s} className={cx("rounded border px-3 py-1.5 font-mono text-xs uppercase", SEV_COLORS[s])}>{s} <b className="ml-1">{severity[s] || 0}</b></span>
                ))}
              </div>
              <FindingsTable findings={findings.filter((f) => ["critical", "high", "medium"].includes(f.severity)).slice(0, 8)} compact toolName={toolName} />
            </Panel>
            <Panel title="Jobs" bodyClass="p-0">
              <JobsTable jobs={jobs} toolName={toolName} onKill={killJob} onSelect={(j) => { setJobFilter(j.id); }} active={active} selected={jobFilter} />
            </Panel>
          </div>
          <Panel
            title="Live Execution Console"
            actions={
              <select className="rounded border border-line bg-bg px-2 py-1 text-xs" value={jobFilter} onChange={(e) => setJobFilter(e.target.value === "all" ? "all" : Number(e.target.value))}>
                <option value="all">All jobs</option>
                {jobs.map((j) => <option key={j.id} value={j.id}>#{j.id} {toolName(j.tool_id)}</option>)}
              </select>
            }
          >
            <Terminal lines={termLines} height="h-[62vh]" emptyText={active ? "Waiting for output…" : "Live stream holds the most recent events only. Use Raw Tool Logs for full output."} />
          </Panel>
        </div>
      )}

      {tab === "subs" && <SubsTab findings={findings} toolName={toolName} />}
      {tab === "ports" && <PortsTab findings={findings} />}
      {tab === "web" && <WebTab findings={findings} />}
      {tab === "dirs" && <DirsTab findings={findings} toolName={toolName} />}
      {tab === "shots" && <ShotsTab findings={findings} scanId={id} />}
      {tab === "findings" && <FindingsTable findings={findings} toolName={toolName} />}
      {tab === "logs" && <LogsTab jobs={jobs} toolName={toolName} onKill={killJob} active={active} />}
    </div>
  );
}

/* ================================================================== tables */

function useFilter(findings: Finding[]) {
  const [q, setQ] = useState("");
  const filtered = useMemo(() => {
    const s = q.toLowerCase();
    return s ? findings.filter((f) => f.value.toLowerCase().includes(s) || f.host.toLowerCase().includes(s) || JSON.stringify(f.data).toLowerCase().includes(s)) : findings;
  }, [findings, q]);
  const input = (
    <div className="relative mb-3 max-w-md">
      <Search className="absolute left-2.5 top-2 h-4 w-4 text-muted" />
      <input className={inputCls + " pl-8"} value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Filter ${findings.length} rows…`} />
    </div>
  );
  return { filtered, input };
}

function Table({ head, children }: { head: string[]; children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-panel">
      <table className="w-full text-left text-xs">
        <thead className="border-b border-line text-[10px] uppercase tracking-wider text-muted">
          <tr>{head.map((h, i) => <th key={i} className="px-3 py-2">{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-line">{children}</tbody>
      </table>
    </div>
  );
}

function JobsTable({ jobs, toolName, onKill, onSelect, active, selected }: {
  jobs: Job[]; toolName: (id: string) => string; onKill: (j: Job) => void; onSelect?: (j: Job) => void; active: boolean; selected?: number | "all";
}) {
  if (!jobs.length) return <p className="p-4 text-xs text-muted">No jobs yet.</p>;
  return (
    <div className="max-h-[40vh] overflow-y-auto">
      <table className="w-full text-left text-xs">
        <tbody className="divide-y divide-line">
          {jobs.map((j) => (
            <tr key={j.id} onClick={() => onSelect?.(j)} className={cx("cursor-pointer hover:bg-panel2/60", selected === j.id && "bg-accent/[0.06]")}>
              <td className="px-3 py-1.5 font-mono text-muted">#{j.id}</td>
              <td className="px-2 py-1.5"><Badge>{PHASE_LABEL[String(j.phase)] || j.phase}</Badge></td>
              <td className="px-2 py-1.5 font-medium">{toolName(j.tool_id)}</td>
              <td className={cx("px-2 py-1.5 font-mono", JOB_CLS[j.status])}>
                {j.status === "running" && <span className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-info" />}
                {j.status}{j.exit_code !== null && j.exit_code !== undefined && j.status !== "running" ? ` (${j.exit_code})` : ""}
              </td>
              <td className="px-2 py-1.5 text-right">
                {active && j.status === "running" && (
                  <Button size="sm" variant="danger" onClick={(e) => { e.stopPropagation(); onKill(j); }} title="Kill process group (SIGKILL)"><Skull className="h-3 w-3" />Kill</Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SubsTab({ findings, toolName }: { findings: Finding[]; toolName: (id: string) => string }) {
  const subs = findings.filter((f) => f.kind === "subdomain");
  const ips = findings.filter((f) => f.kind === "ip");
  const s = useFilter(subs);
  return (
    <div className="grid gap-4 xl:grid-cols-[1.4fr_1fr]">
      <div>
        <h3 className="mb-2 text-sm font-semibold">Subdomains <span className="font-mono text-muted">({subs.length})</span></h3>
        {s.input}
        {subs.length === 0 ? <Empty>No subdomains.</Empty> : (
          <Table head={["Subdomain", "Resolved", "Source"]}>
            {s.filtered.map((f) => (
              <tr key={f.id} className="hover:bg-panel2/60">
                <td className="px-3 py-1.5 font-mono">{f.value}{f.data.vhost && <Badge className="ml-2">vhost</Badge>}</td>
                <td className="px-3 py-1.5 font-mono text-muted">{(f.data.a || []).join(", ")}{f.data.cname?.length ? ` → ${f.data.cname.join(", ")}` : ""}</td>
                <td className="px-3 py-1.5 text-muted">{toolName(f.tool_id)}{f.data.source ? ` · ${f.data.source}` : ""}</td>
              </tr>
            ))}
          </Table>
        )}
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold">IP addresses <span className="font-mono text-muted">({ips.length})</span></h3>
        {ips.length === 0 ? <Empty>No IPs.</Empty> : (
          <Table head={["IP", "Details", "Source"]}>
            {ips.map((f) => (
              <tr key={f.id}>
                <td className="px-3 py-1.5 font-mono">{f.value}</td>
                <td className="px-3 py-1.5 font-mono text-muted">{f.data.hostname || f.data.from_host || ""}{f.data.mac ? ` ${f.data.mac} ${f.data.vendor || ""}` : ""}</td>
                <td className="px-3 py-1.5 text-muted">{toolName(f.tool_id)}</td>
              </tr>
            ))}
          </Table>
        )}
      </div>
    </div>
  );
}

function PortsTab({ findings }: { findings: Finding[] }) {
  const { filtered, input } = useFilter(findings);
  const sorted = useMemo(() => [...filtered].sort((a, b) => a.host.localeCompare(b.host) || (a.data.port || 0) - (b.data.port || 0)), [filtered]);
  if (!findings.length) return <Empty>No open ports recorded.</Empty>;
  return (
    <div>
      {input}
      <Table head={["Host", "Port", "Service", "Version", "Scripts", "Source"]}>
        {sorted.map((f) => (
          <tr key={f.id} className="align-top hover:bg-panel2/60">
            <td className="px-3 py-1.5 font-mono">{f.host}{f.data.ip && f.data.ip !== f.host ? <span className="text-muted"> ({f.data.ip})</span> : null}</td>
            <td className="px-3 py-1.5 font-mono text-accent">{f.data.port}/{f.data.proto || "tcp"}</td>
            <td className="px-3 py-1.5">{f.data.tunnel ? `${f.data.tunnel}/` : ""}{f.data.service || ""}</td>
            <td className="px-3 py-1.5 text-muted">{f.data.version || ""}</td>
            <td className="max-w-[380px] px-3 py-1.5">
              {f.data.scripts && Object.entries(f.data.scripts as Record<string, string>).map(([k, v]) => (
                <details key={k} className="text-[11px]"><summary className="cursor-pointer text-muted">{k}</summary><pre className="term whitespace-pre-wrap text-zinc-400">{v}</pre></details>
              ))}
            </td>
            <td className="px-3 py-1.5 text-muted">{f.tool_id}</td>
          </tr>
        ))}
      </Table>
    </div>
  );
}

function statusCls(s: number | undefined) {
  if (!s) return "text-muted";
  if (s < 300) return "text-ok";
  if (s < 400) return "text-info";
  if (s < 500) return "text-warn";
  return "text-accent";
}

function WebTab({ findings }: { findings: Finding[] }) {
  const urls = findings.filter((f) => f.kind === "url");
  const techs = findings.filter((f) => f.kind === "tech");
  const { filtered, input } = useFilter(urls);
  const techCount = useMemo(() => {
    const m = new Map<string, number>();
    techs.forEach((t) => m.set(String(t.data.tech), (m.get(String(t.data.tech)) || 0) + 1));
    return Array.from(m.entries()).sort((a, b) => b[1] - a[1]);
  }, [techs]);
  const techByHost = useMemo(() => {
    const m = new Map<string, string[]>();
    techs.forEach((t) => m.set(t.host, [...(m.get(t.host) || []), String(t.data.tech)]));
    return m;
  }, [techs]);
  return (
    <div className="space-y-4">
      {techCount.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {techCount.map(([t, n]) => <Badge key={t} className={t.startsWith("WAF") ? "border-accent/50 text-accent" : "border-line text-fg normal-case"}>{t} <span className="text-muted">{n}</span></Badge>)}
        </div>
      )}
      {urls.length === 0 ? <Empty>No live web services recorded{techs.length ? " (technology results above)" : ""}.</Empty> : (
        <div>
          {input}
          <Table head={["URL", "Status", "Title", "Server", "Technologies", "CDN"]}>
            {filtered.map((f) => (
              <tr key={f.id} className="hover:bg-panel2/60">
                <td className="px-3 py-1.5 font-mono"><a href={f.value} target="_blank" rel="noreferrer noopener" className="hover:text-accent">{f.value}</a></td>
                <td className={cx("px-3 py-1.5 font-mono", statusCls(f.data.status))}>{f.data.status ?? ""}</td>
                <td className="max-w-[260px] truncate px-3 py-1.5" title={f.data.title}>{f.data.title || ""}</td>
                <td className="px-3 py-1.5 text-muted">{f.data.webserver || ""}</td>
                <td className="max-w-[320px] px-3 py-1.5 text-muted">{Array.from(new Set([...(f.data.tech || []), ...(techByHost.get(f.host) || [])])).join(", ")}</td>
                <td className="px-3 py-1.5 text-muted">{typeof f.data.cdn === "string" ? f.data.cdn : f.data.cdn ? "yes" : ""}</td>
              </tr>
            ))}
          </Table>
        </div>
      )}
    </div>
  );
}

function DirsTab({ findings, toolName }: { findings: Finding[]; toolName: (id: string) => string }) {
  const [kind, setKind] = useState<"directory" | "param" | "endpoint">("directory");
  const rows = findings.filter((f) => f.kind === kind);
  const { filtered, input } = useFilter(rows);
  const n = (k: string) => findings.filter((f) => f.kind === k).length;
  return (
    <div>
      <div className="mb-3 inline-flex rounded-md border border-line p-0.5">
        {(["directory", "param", "endpoint"] as const).map((k) => (
          <button key={k} onClick={() => setKind(k)} className={cx("rounded px-3 py-1 text-xs", kind === k ? "bg-accent text-white" : "text-muted hover:text-fg")}>
            {k === "directory" ? "Directories / Files / APIs" : k === "param" ? "Parameters" : "Crawled endpoints"} <span className="opacity-70">{n(k)}</span>
          </button>
        ))}
      </div>
      {rows.length === 0 ? <Empty>Nothing recorded.</Empty> : (
        <>
          {input}
          <Table head={kind === "param" ? ["URL", "Parameter", "Method", "Tool"] : ["URL", "Status", "Length / Method", "Tool"]}>
            {filtered.slice(0, 5000).map((f) => (
              <tr key={f.id} className="hover:bg-panel2/60">
                <td className="max-w-[700px] break-all px-3 py-1.5 font-mono">{f.value}</td>
                {kind === "param" ? (
                  <><td className="px-3 py-1.5 font-mono text-accent">{f.data.param}</td><td className="px-3 py-1.5">{f.data.method || ""}</td></>
                ) : (
                  <><td className={cx("px-3 py-1.5 font-mono", statusCls(f.data.status))}>{f.data.status ?? ""}</td><td className="px-3 py-1.5 font-mono text-muted">{f.data.length ?? f.data.method ?? ""}</td></>
                )}
                <td className="px-3 py-1.5 text-muted">{toolName(f.tool_id)}</td>
              </tr>
            ))}
          </Table>
        </>
      )}
    </div>
  );
}

function ShotsTab({ findings, scanId }: { findings: Finding[]; scanId: number }) {
  const [open, setOpen] = useState<Finding | null>(null);
  if (!findings.length) return <Empty>No screenshots. Run gowitness in Phase 3.</Empty>;
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
        {findings.map((f) => (
          <button key={f.id} onClick={() => setOpen(f)} className="overflow-hidden rounded-lg border border-line bg-panel text-left hover:border-accent/60">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={fileUrl(scanId, f.data.file)} alt={f.value} loading="lazy" className="aspect-video w-full bg-black object-cover object-top" />
            <div className="p-2">
              <div className="truncate font-mono text-[11px]">{f.value}</div>
              <div className="truncate text-[10px] text-muted">{f.data.status ? `${f.data.status} · ` : ""}{f.data.title || ""}</div>
            </div>
          </button>
        ))}
      </div>
      <Modal open={!!open} onClose={() => setOpen(null)} wide title={<span className="font-mono">{open?.value}</span>}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {open && <img src={fileUrl(scanId, open.data.file)} alt={open.value} className="w-full rounded border border-line" />}
      </Modal>
    </>
  );
}

function FindingsTable({ findings, compact, toolName }: { findings: Finding[]; compact?: boolean; toolName: (id: string) => string }) {
  const [sev, setSev] = useState<string>("all");
  const [open, setOpen] = useState<Finding | null>(null);
  const sorted = useMemo(
    () => [...findings].filter((f) => sev === "all" || f.severity === sev).sort((a, b) => (SEV_ORDER[a.severity] ?? 9) - (SEV_ORDER[b.severity] ?? 9)),
    [findings, sev],
  );
  if (!findings.length) return compact ? <p className="mt-3 text-xs text-muted">No medium+ findings yet.</p> : <Empty>No findings. Run nuclei / testssl / nikto in Phase 3–4.</Empty>;
  return (
    <div className={compact ? "mt-3" : ""}>
      {!compact && (
        <div className="mb-3 flex flex-wrap gap-1">
          {["all", "critical", "high", "medium", "low", "info"].map((s) => (
            <button key={s} onClick={() => setSev(s)} className={cx("rounded border px-2.5 py-1 font-mono text-[11px] uppercase", sev === s ? (SEV_COLORS[s] || "border-accent text-fg") : "border-line text-muted")}>{s}</button>
          ))}
        </div>
      )}
      <Table head={["Severity", "Name", "Location", "Tool"]}>
        {sorted.map((f) => (
          <tr key={f.id} onClick={() => setOpen(f)} className="cursor-pointer hover:bg-panel2/60">
            <td className="px-3 py-1.5"><span className={cx("rounded border px-1.5 py-px font-mono text-[10px] uppercase", SEV_COLORS[f.severity])}>{f.severity}</span></td>
            <td className="px-3 py-1.5">{f.data.name || f.data.id || f.value.split("|")[0]}{f.data.cve ? <span className="ml-1 font-mono text-accent">{f.data.cve}</span> : null}</td>
            <td className="max-w-[420px] break-all px-3 py-1.5 font-mono text-muted">{f.data.matched || f.data.finding || f.host}</td>
            <td className="px-3 py-1.5 text-muted">{toolName(f.tool_id)}</td>
          </tr>
        ))}
      </Table>
      <Modal open={!!open} onClose={() => setOpen(null)} wide title={open?.data.name || open?.value}>
        <pre className="term max-h-[60vh] overflow-auto whitespace-pre-wrap break-all rounded border border-line bg-black/60 p-3 text-zinc-300">{open && JSON.stringify({ value: open.value, host: open.host, severity: open.severity, tool: open.tool_id, ...open.data }, null, 2)}</pre>
      </Modal>
    </div>
  );
}

function LogsTab({ jobs, toolName, onKill, active }: { jobs: Job[]; toolName: (id: string) => string; onKill: (j: Job) => void; active: boolean }) {
  const [sel, setSel] = useState<Job | null>(jobs[0] || null);
  const [log, setLog] = useState<TermLine[]>([]);
  const [loading, setLoading] = useState(false);
  const fetchLog = useCallback(async (j: Job) => {
    setLoading(true);
    try {
      const txt = await api<string>(`/api/jobs/${j.id}/log`);
      setLog(String(txt).split("\n").map((t) => ({ text: t })));
    } catch { setLog([]); }
    setLoading(false);
  }, []);
  useEffect(() => { if (sel) fetchLog(sel); }, [sel, fetchLog]);
  if (!jobs.length) return <Empty>No jobs.</Empty>;
  return (
    <div className="grid gap-4 lg:grid-cols-[380px_1fr]">
      <Panel title="Jobs" bodyClass="p-0"><JobsTable jobs={jobs} toolName={toolName} onKill={onKill} onSelect={setSel} active={active} selected={sel?.id} /></Panel>
      <Panel
        title={sel ? `#${sel.id} ${toolName(sel.tool_id)}` : "Log"}
        actions={sel && <Button size="sm" onClick={() => fetchLog(sel)} loading={loading}><RefreshCw className="h-3 w-3" />Refresh</Button>}
      >
        {sel && (
          <div className="mb-3 space-y-1">
            <pre className="term whitespace-pre-wrap break-all rounded border border-line bg-black/60 p-2 text-sky-300">$ {sel.command}</pre>
            <div className="flex gap-2 text-[11px] text-muted">parser: <Badge>{sel.parser}</Badge> status: <span className={JOB_CLS[sel.status]}>{sel.status}</span></div>
          </div>
        )}
        <Terminal lines={log} height="h-[55vh]" emptyText="(empty log)" />
        {sel && <a className="mt-2 inline-flex items-center gap-1 text-[11px] text-muted hover:text-fg" onClick={(e) => { e.preventDefault(); download(`/api/jobs/${sel.id}/log?tail=200000`, `job_${sel.id}.log`); }} href="#"><Download className="h-3 w-3" />download full log</a>}
      </Panel>
    </div>
  );
}
