"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { FolderOpen, Plus, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import type { Project, ScanSummary } from "@/lib/types";
import { STATUS_CLS } from "@/lib/recon";
import { useApp } from "@/components/AppProvider";
import { Badge, Button, Empty, Panel, cx, inputCls } from "@/components/ui";


export default function Scans() {
  const { toast } = useApp();
  const [projects, setProjects] = useState<Project[]>([]);
  const [scans, setScans] = useState<ScanSummary[]>([]);
  const [proj, setProj] = useState<number | null>(null);
  const [newName, setNewName] = useState("");

  const load = useCallback(async () => {
    try {
      const [p, s] = await Promise.all([
        api<{ projects: Project[] }>("/api/projects"),
        api<{ scans: ScanSummary[] }>(`/api/scans${proj ? `?project_id=${proj}` : ""}`),
      ]);
      setProjects(p.projects);
      setScans(s.scans);
    } catch (e: any) { toast(e.message, "error"); }
  }, [proj, toast]);

  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  const create = async () => {
    if (!newName.trim()) return;
    await api("/api/projects", { method: "POST", json: { name: newName } }).catch((e) => toast(e.message, "error"));
    setNewName("");
    load();
  };

  const delProject = async (p: Project) => {
    if (!confirm(`Delete project "${p.name}" and all ${p.scan_count} scan(s)? This removes results from disk.`)) return;
    try { await api(`/api/projects/${p.id}`, { method: "DELETE" }); if (proj === p.id) setProj(null); load(); }
    catch (e: any) { toast(e.message, "error"); }
  };

  const delScan = async (s: ScanSummary) => {
    if (!confirm(`Delete scan #${s.id}?`)) return;
    try { await api(`/api/scans/${s.id}`, { method: "DELETE" }); load(); }
    catch (e: any) { toast(e.message, "error"); }
  };

  return (
    <div className="grid gap-5 lg:grid-cols-[300px_1fr]">
      <Panel title="Projects" icon={<FolderOpen className="h-4 w-4 text-accent" />} bodyClass="p-2">
        <div className="mb-2 flex gap-2 p-1">
          <input className={inputCls} value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && create()} placeholder="New project…" />
          <Button onClick={create}><Plus className="h-3.5 w-3.5" /></Button>
        </div>
        <button onClick={() => setProj(null)} className={cx("w-full rounded px-3 py-2 text-left text-sm", proj === null ? "bg-panel2 text-fg" : "text-muted hover:text-fg")}>All scans</button>
        {projects.map((p) => (
          <div key={p.id} className={cx("group flex items-center rounded", proj === p.id ? "bg-panel2" : "hover:bg-panel2/50")}>
            <button onClick={() => setProj(p.id)} className="min-w-0 flex-1 px-3 py-2 text-left">
              <div className="truncate text-sm">{p.name}</div>
              <div className="font-mono text-[10px] text-muted">{p.scan_count} scan(s){p.last_scan ? ` · ${p.last_scan}` : ""}</div>
            </button>
            <button onClick={() => delProject(p)} className="mr-2 hidden text-muted hover:text-accent group-hover:block" title="Delete project"><Trash2 className="h-3.5 w-3.5" /></button>
          </div>
        ))}
      </Panel>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold">{proj ? projects.find((p) => p.id === proj)?.name : "All scans"}</h1>
          <Link href="/"><Button variant="primary"><Plus className="h-3.5 w-3.5" />New scan</Button></Link>
        </div>
        {scans.length === 0 ? (
          <Empty>No scans yet. Build one in the Scan Builder.</Empty>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-line bg-panel">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line text-[10px] uppercase tracking-wider text-muted">
                <tr><th className="px-3 py-2">#</th><th className="px-2 py-2">Project</th><th className="px-2 py-2">Targets</th><th className="px-2 py-2">Status</th><th className="px-2 py-2 text-right">Findings</th><th className="px-2 py-2">Started</th><th /></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {scans.map((s) => (
                  <tr key={s.id} className="hover:bg-panel2/60">
                    <td className="px-3 py-2 font-mono text-muted"><Link className="hover:text-accent" href={`/scan?id=${s.id}`}>#{s.id}</Link></td>
                    <td className="px-2 py-2">{s.project}</td>
                    <td className="max-w-[360px] truncate px-2 py-2 font-mono text-xs"><Link className="hover:text-accent" href={`/scan?id=${s.id}`}>{s.targets.join(", ")}</Link></td>
                    <td className="px-2 py-2"><Badge className={STATUS_CLS[s.status]}>{s.status}</Badge></td>
                    <td className="px-2 py-2 text-right font-mono">{s.finding_count}</td>
                    <td className="px-2 py-2 font-mono text-xs text-muted">{s.created_at}</td>
                    <td className="px-2 py-2 text-right">
                      <Button size="sm" variant="ghost" onClick={() => delScan(s)} disabled={s.status === "running" || s.status === "paused"}><Trash2 className="h-3 w-3" /></Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
