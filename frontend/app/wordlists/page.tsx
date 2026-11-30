"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, CloudDownload, FileUp, RefreshCw, Search, Trash2, XCircle } from "lucide-react";
import { api, apiBase, getToken, subscribe } from "@/lib/api";
import { fmtNum } from "@/lib/recon";
import type { Wordlist, WordlistPack } from "@/lib/types";
import { useApp } from "@/components/AppProvider";
import { Terminal, type TermLine } from "@/components/Terminal";
import { Badge, Button, Empty, Panel, Progress, cx, inputCls } from "@/components/ui";

const TYPES = ["all", "web_dir", "api_routes", "params", "vhost", "dns", "usernames"];
const SPEED_CLS: Record<string, string> = { Fast: "border-ok/40 text-ok", Medium: "border-warn/40 text-warn", Heavy: "border-accent/50 text-accent" };

interface WlResp {
  wordlists: Wordlist[];
  packs: WordlistPack[];
  app_defaults: Record<string, { label: string; type: string; path: string | null }>;
  download: { running: boolean; pack?: string; done?: number; total?: number };
  scanning: boolean;
}

export default function WordlistManager() {
  const { toast, refreshRegistry } = useApp();
  const [data, setData] = useState<WlResp | null>(null);
  const [type, setType] = useState("all");
  const [source, setSource] = useState("all");
  const [q, setQ] = useState("");
  const [lines, setLines] = useState<TermLine[]>([]);
  const [dl, setDl] = useState<{ running: boolean; pack?: string; done: number; total: number }>({ running: false, done: 0, total: 0 });
  const [uploading, setUploading] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<WlResp>("/api/wordlists");
      setData(r);
      if (r.download?.running) setDl((d) => ({ ...d, running: true, pack: r.download.pack }));
    } catch (e: any) { toast(e.message, "error"); }
  }, [toast]);

  useEffect(() => {
    load();
    return subscribe("/ws/wordlists", (ev) => {
      if (ev.type === "start") { setDl({ running: true, pack: ev.pack, done: 0, total: 0 }); }
      else if (ev.type === "log") setLines((l) => [...l.slice(-2000), { text: ev.line }]);
      else if (ev.type === "progress") setDl((d) => ({ ...d, done: ev.done, total: ev.total }));
      else if (ev.type === "finished") { setDl((d) => ({ ...d, running: false })); load(); refreshRegistry(); }
    });
  }, [load, refreshRegistry]);

  const download = async (pack: WordlistPack, method = "git") => {
    setLines([]);
    try { await api("/api/wordlists/download", { method: "POST", json: { pack_id: pack.id, method } }); }
    catch (e: any) { toast(e.message, "error"); }
  };

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      for (const f of Array.from(files)) {
        const fd = new FormData();
        fd.append("file", f);
        const res = await fetch(`${apiBase()}/api/wordlists/upload`, { method: "POST", headers: { "X-Auth-Token": getToken() }, body: fd });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || res.statusText);
      }
      toast(`Uploaded ${files.length} wordlist(s)`, "ok");
      load();
    } catch (e: any) { toast(e.message, "error"); }
    finally { setUploading(false); if (fileRef.current) fileRef.current.value = ""; }
  };

  const del = async (w: Wordlist) => {
    if (!confirm(`Delete ${w.name}?`)) return;
    await api(`/api/wordlists/${w.id}`, { method: "DELETE" }).catch((e) => toast(e.message, "error"));
    load();
  };

  const rescan = async () => {
    setRescanning(true);
    await api("/api/wordlists/rescan", { method: "POST" }).catch((e) => toast(e.message, "error"));
    await load();
    setRescanning(false);
  };

  const list = useMemo(() => {
    const s = q.toLowerCase();
    return (data?.wordlists || []).filter((w) =>
      (type === "all" || w.type === type) && (source === "all" || w.source === source) &&
      (!s || w.path.toLowerCase().includes(s)));
  }, [data, type, source, q]);

  const typeCounts = useMemo(() => {
    const c: Record<string, number> = {};
    (data?.wordlists || []).forEach((w) => (c[w.type] = (c[w.type] || 0) + 1));
    return c;
  }, [data]);

  if (!data) return <div className="py-20 text-center text-sm text-muted">Scanning wordlists…</div>;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Wordlist Manager</h1>
          <p className="text-sm text-muted">Auto-discovers <code>/usr/share/wordlists</code>, <code>/usr/share/seclists</code> and <code>data/wordlists</code>. Speed: Fast &lt; 10k · Medium 10k–100k · Heavy &gt; 100k lines.</p>
        </div>
        <div className="flex gap-2">
          <input ref={fileRef} type="file" multiple accept=".txt,.lst,.kite,text/plain" className="hidden" onChange={(e) => upload(e.target.files)} />
          <Button onClick={() => fileRef.current?.click()} loading={uploading}><FileUp className="h-3.5 w-3.5" />Upload custom .txt</Button>
          <Button onClick={rescan} loading={rescanning}><RefreshCw className="h-3.5 w-3.5" />Re-scan</Button>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {data.packs.map((p) => (
          <div key={p.id} className="flex flex-col rounded-lg border border-line bg-panel p-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold">{p.name}</span>
              <Badge>~{p.size_mb} MB</Badge>
            </div>
            <p className="mt-1 flex-1 text-[11px] text-muted">{p.description}</p>
            {p.files && <p className="mt-1 truncate font-mono text-[10px] text-zinc-500" title={p.files.map((f) => f.name).join(", ")}>{p.files.map((f) => f.name).join(" · ")}</p>}
            <div className="mt-2 flex gap-2">
              {p.files ? (
                <Button size="sm" variant="primary" disabled={dl.running} onClick={() => download(p)}><CloudDownload className="h-3 w-3" />Download</Button>
              ) : (
                <>
                  <Button size="sm" variant="primary" disabled={dl.running} onClick={() => download(p, "apt")} title={p.apt_command}>apt (sudo)</Button>
                  <Button size="sm" disabled={dl.running} onClick={() => download(p, "git")} title={p.command}>git clone --depth 1</Button>
                </>
              )}
            </div>
          </div>
        ))}
        <div className="rounded-lg border border-line bg-panel p-3">
          <div className="text-sm font-semibold">App defaults</div>
          <ul className="mt-2 space-y-1 text-[11px]">
            {Object.entries(data.app_defaults).map(([k, v]) => (
              <li key={k} className="flex items-center gap-1.5" title={v.path || "not found"}>
                {v.path ? <CheckCircle2 className="h-3 w-3 text-ok" /> : <XCircle className="h-3 w-3 text-zinc-600" />}
                <span className="font-mono text-muted">{k}</span>
                <span className="truncate">{v.label}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {(dl.running || lines.length > 0) && (
        <Panel title={dl.running ? `Downloading ${dl.pack}…` : "Download log"} icon={<CloudDownload className="h-4 w-4 text-accent" />}>
          {dl.total > 0 && <Progress value={(dl.done / dl.total) * 100} className="mb-3" />}
          <Terminal lines={lines} height="h-40" />
        </Panel>
      )}

      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap gap-1 rounded-md border border-line p-0.5">
            {TYPES.map((t) => (
              <button key={t} onClick={() => setType(t)} className={cx("rounded px-2.5 py-1 text-xs", type === t ? "bg-accent text-white" : "text-muted hover:text-fg")}>
                {t}{t !== "all" && typeCounts[t] ? <span className="ml-1 opacity-70">{typeCounts[t]}</span> : null}
              </button>
            ))}
          </div>
          <select className={inputCls.replace("w-full", "w-auto")} value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="all">All sources</option><option value="system">System</option><option value="app">App packs</option><option value="custom">Custom uploads</option>
          </select>
          <div className="relative min-w-[200px] flex-1">
            <Search className="absolute left-2.5 top-2 h-4 w-4 text-muted" />
            <input className={inputCls + " pl-8"} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by path…" />
          </div>
          <span className="font-mono text-xs text-muted">{list.length} / {data.wordlists.length}</span>
        </div>

        {list.length === 0 ? (
          <Empty>No wordlists found. Install <code>seclists</code> or download the Essential Lite Pack above.</Empty>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-line bg-panel">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-line text-[10px] uppercase tracking-wider text-muted">
                <tr><th className="px-3 py-2">Name</th><th className="px-2 py-2">Type</th><th className="px-2 py-2 text-right">Lines</th><th className="px-2 py-2">Speed</th><th className="px-2 py-2 text-right">Size</th><th className="px-2 py-2">Source</th><th className="px-2 py-2" /></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {list.slice(0, 1500).map((w) => (
                  <tr key={w.id} className="hover:bg-panel2/60">
                    <td className="max-w-[520px] px-3 py-1.5">
                      <div className="font-medium">{w.name}</div>
                      <div className="truncate font-mono text-[10px] text-muted" title={w.path}>{w.path}</div>
                    </td>
                    <td className="px-2 py-1.5"><Badge>{w.type}</Badge></td>
                    <td className="px-2 py-1.5 text-right font-mono">{w.format === "kite" ? "kite" : fmtNum(w.lines)}</td>
                    <td className="px-2 py-1.5"><Badge className={SPEED_CLS[w.speed]}>{w.speed}</Badge></td>
                    <td className="px-2 py-1.5 text-right font-mono text-muted">{w.size_kb >= 1024 ? `${(w.size_kb / 1024).toFixed(1)} MB` : `${w.size_kb} KB`}</td>
                    <td className="px-2 py-1.5 text-muted">{w.source}</td>
                    <td className="px-2 py-1.5 text-right">{w.source === "custom" && <Button size="sm" variant="ghost" onClick={() => del(w)}><Trash2 className="h-3 w-3" /></Button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {list.length > 1500 && <p className="p-2 text-center text-[11px] text-muted">Showing first 1500 — refine the filter.</p>}
          </div>
        )}
      </div>
    </div>
  );
}
