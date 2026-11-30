"use client";

import { useEffect, useMemo, useState } from "react";
import { ClipboardCopy, Download, PackageCheck, RefreshCw, Search, Square, Trash2, Wrench } from "lucide-react";
import { api, copyText, subscribe } from "@/lib/api";
import { STATE_META } from "@/lib/recon";
import type { Tool } from "@/lib/types";
import { useApp } from "@/components/AppProvider";
import { Terminal, type TermLine } from "@/components/Terminal";
import { Badge, Banner, Button, Modal, Panel, Progress, StatusDot, cx, inputCls } from "@/components/ui";

interface InstallProgress {
  running: boolean;
  done: number;
  total: number;
  current?: string;
  results: Record<string, string>;
}

export default function ToolManager() {
  const { registry, refreshRegistry, toast } = useApp();
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<number | "all">("all");
  const [stateF, setStateF] = useState<string>("all");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [rescanning, setRescanning] = useState(false);
  const [lines, setLines] = useState<TermLine[]>([]);
  const [prog, setProg] = useState<InstallProgress>({ running: false, done: 0, total: 0, results: {} });
  const [script, setScript] = useState<string | null>(null);
  const [confirmPlan, setConfirmPlan] = useState<any[] | null>(null);

  useEffect(() => {
    api<{ install: any }>("/api/tools/status").then((r) => {
      if (r.install?.running) setProg((p) => ({ ...p, ...r.install }));
    }).catch(() => {});
    return subscribe("/ws/install", (ev) => {
      if (ev.type === "log") setLines((l) => [...l.slice(-3000), { text: ev.line }]);
      else if (ev.type === "start") { setProg({ running: true, done: 0, total: ev.total, results: {} }); }
      else if (ev.type === "step") { setProg((p) => ({ ...p, current: ev.name })); setLines((l) => [...l, { text: `===== [${ev.index + 1}] ${ev.name} =====` }]); }
      else if (ev.type === "progress") setProg((p) => ({ ...p, done: ev.done, total: ev.total }));
      else if (ev.type === "finished") {
        setProg((p) => ({ ...p, running: false, results: ev.results || {}, current: undefined }));
        refreshRegistry();
      }
    });
  }, [refreshRegistry]);

  const tools = registry?.tools || [];
  const counts = useMemo(() => {
    const c = { ready: 0, needs_setup: 0, missing: 0 };
    tools.forEach((t) => { const s = t.status?.state as keyof typeof c; if (s in c) c[s]++; });
    return c;
  }, [tools]);

  const filtered = useMemo(() => {
    const s = q.toLowerCase();
    return tools.filter((t) =>
      (cat === "all" || t.category === cat) &&
      (stateF === "all" || t.status?.state === stateF) &&
      (!s || t.name.toLowerCase().includes(s) || t.id.includes(s)));
  }, [tools, q, cat, stateF]);

  const missingIds = (ids: string[]) => ids.filter((id) => tools.find((t) => t.id === id)?.status?.state === "missing");

  const rescan = async () => {
    setRescanning(true);
    try { await api("/api/tools/rescan", { method: "POST", json: {} }); await refreshRegistry(); toast("Environment re-scanned", "ok"); }
    catch (e: any) { toast(e.message, "error"); }
    finally { setRescanning(false); }
  };

  const askInstall = async (ids: string[]) => {
    const target = ids.filter((id) => !tools.find((t) => t.id === id)?.custom);
    if (!target.length) return toast("Nothing to install", "info");
    try {
      const r = await api<{ plan: any[] }>("/api/tools/install/plan", { method: "POST", json: { tool_ids: target } });
      if (!r.plan.length) return toast("No install commands defined for the selection", "info");
      setConfirmPlan(r.plan);
    } catch (e: any) { toast(e.message, "error"); }
  };

  const doInstall = async () => {
    if (!confirmPlan) return;
    const ids = confirmPlan.map((p) => p.tool_id);
    setConfirmPlan(null);
    setLines([]);
    try { await api("/api/tools/install", { method: "POST", json: { tool_ids: ids } }); }
    catch (e: any) { toast(e.message, "error"); }
  };

  const showScript = async (ids: string[]) => {
    if (!ids.length) return toast("Select tools first (or use 'all missing')", "info");
    try { setScript(await api<string>("/api/tools/install-script", { method: "POST", json: { tool_ids: ids } })); }
    catch (e: any) { toast(e.message, "error"); }
  };

  const runSetup = async (t: Tool) => {
    if (t.status.setup_action?.startsWith("wordlist_pack")) { window.location.href = "/wordlists"; return; }
    try { setLines([]); await api(`/api/tools/${t.id}/setup`, { method: "POST" }); }
    catch (e: any) { toast(e.message, "error"); }
  };

  const delCustom = async (t: Tool) => {
    if (!confirm(`Delete custom tool "${t.name}"?`)) return;
    await api(`/api/custom-tools/${t.id}`, { method: "DELETE" }).catch((e) => toast(e.message, "error"));
    refreshRegistry();
  };

  const toggle = (id: string) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allMissing = tools.filter((t) => t.status?.state === "missing" && !t.custom).map((t) => t.id);

  if (!registry) return <div className="py-20 text-center text-sm text-muted">Loading…</div>;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">Tool Manager</h1>
          <p className="text-sm text-muted">Binary detection across <code>$PATH</code> + <code>~/go/bin</code>, <code>~/.local/bin</code>, <code>/usr/local/bin</code>, <code>/usr/sbin</code>. Install commands come only from <code>tools.yaml</code>.</p>
        </div>
        <div className="flex gap-3 font-mono text-sm">
          {(["ready", "needs_setup", "missing"] as const).map((s) => (
            <button key={s} onClick={() => setStateF(stateF === s ? "all" : s)} className={cx("flex items-center gap-2 rounded-md border px-3 py-1.5", stateF === s ? "border-accent/60" : "border-line")}>
              <StatusDot state={s} /> <span className={STATE_META[s].text}>{counts[s]}</span> <span className="text-xs text-muted">{STATE_META[s].label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-5 xl:grid-cols-[1fr_460px]">
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1">
              <Search className="absolute left-2.5 top-2 h-4 w-4 text-muted" />
              <input className={inputCls + " pl-8"} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search tools…" />
            </div>
            <select className={inputCls.replace("w-full", "w-auto")} value={cat} onChange={(e) => setCat(e.target.value === "all" ? "all" : Number(e.target.value))}>
              <option value="all">All categories</option>
              {registry.categories.map((c) => <option key={c.id} value={c.id}>{c.id}. {c.name}</option>)}
            </select>
            <Button onClick={rescan} loading={rescanning}><RefreshCw className="h-3.5 w-3.5" />Re-scan</Button>
          </div>

          <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-panel px-3 py-2 text-xs">
            <span className="text-muted">{sel.size} selected</span>
            <Button size="sm" variant="primary" disabled={!sel.size || prog.running} onClick={() => askInstall(Array.from(sel))}><Download className="h-3 w-3" />Install selected</Button>
            <select
              className="rounded border border-line bg-bg px-2 py-1 text-xs"
              value=""
              onChange={(e) => { const p = registry.packs.find((x) => x.id === e.target.value); if (p) setSel(new Set(missingIds(p.tools))); }}
            >
              <option value="">Select pack…</option>
              {registry.packs.map((p) => <option key={p.id} value={p.id}>{p.name} ({missingIds(p.tools).length} missing)</option>)}
            </select>
            <Button size="sm" disabled={!allMissing.length || prog.running} onClick={() => askInstall(allMissing)}><PackageCheck className="h-3 w-3" />Install all missing ({allMissing.length})</Button>
            <Button size="sm" onClick={() => showScript(sel.size ? Array.from(sel) : allMissing)}><ClipboardCopy className="h-3 w-3" />Copy Install Script</Button>
            {sel.size > 0 && <Button size="sm" variant="ghost" onClick={() => setSel(new Set())}>Clear</Button>}
          </div>

          <div className="overflow-x-auto rounded-lg border border-line bg-panel">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-line text-[10px] uppercase tracking-wider text-muted">
                <tr>
                  <th className="w-8 px-3 py-2"><input type="checkbox" checked={filtered.length > 0 && filtered.every((t) => sel.has(t.id))} onChange={(e) => setSel(e.target.checked ? new Set(filtered.filter((t) => !t.custom).map((t) => t.id)) : new Set())} /></th>
                  <th className="px-2 py-2">Tool</th>
                  <th className="px-2 py-2">Cat</th>
                  <th className="px-2 py-2">Status</th>
                  <th className="px-2 py-2">Binary / Version</th>
                  <th className="px-2 py-2">Install</th>
                  <th className="px-2 py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filtered.map((t) => {
                  const st = t.status?.state || "unknown";
                  const res = prog.results[t.id];
                  return (
                    <tr key={t.id} className={cx("hover:bg-panel2/60", sel.has(t.id) && "bg-accent/[0.05]")}>
                      <td className="px-3 py-2"><input type="checkbox" disabled={t.custom} checked={sel.has(t.id)} onChange={() => toggle(t.id)} /></td>
                      <td className="px-2 py-2">
                        <div className="font-medium">{t.name} {t.custom && <Badge className="border-info/40 text-info">custom</Badge>}</div>
                        <div className="font-mono text-[10px] text-muted">{t.id}</div>
                      </td>
                      <td className="px-2 py-2 font-mono text-muted">{t.category}</td>
                      <td className="px-2 py-2">
                        <span className={cx("flex items-center gap-1.5", STATE_META[st]?.text)}><StatusDot state={st} />{STATE_META[st]?.label}</span>
                        {(t.status?.issues || []).map((i, k) => <div key={k} className="mt-0.5 max-w-[260px] text-[10px] text-amber-300/80">{i}</div>)}
                        {res && <div className={cx("text-[10px]", res === "ok" ? "text-ok" : "text-accent")}>last install: {res}</div>}
                      </td>
                      <td className="max-w-[220px] px-2 py-2 font-mono text-[10px] text-muted">
                        <div className="truncate" title={t.status?.path || ""}>{t.status?.path || (t.install?.method ? "—" : "")}</div>
                        {t.status?.version && <div className="truncate text-zinc-500" title={t.status.version}>{t.status.version}</div>}
                      </td>
                      <td className="px-2 py-2">
                        {t.install?.method && (
                          <div className="flex items-center gap-1">
                            <Badge>{t.install.method}</Badge>
                            {t.install.requires_sudo && <Badge className="border-red-900 text-red-300">sudo</Badge>}
                            <span className="font-mono text-[10px] text-muted">~{t.install.estimated_size_mb}MB</span>
                          </div>
                        )}
                      </td>
                      <td className="px-2 py-2 text-right">
                        {st === "missing" && !t.custom && <Button size="sm" disabled={prog.running} onClick={() => askInstall([t.id])}><Download className="h-3 w-3" />Install</Button>}
                        {st === "needs_setup" && (
                          <Button size="sm" className="border-warn/50 text-warn" disabled={prog.running} onClick={() => runSetup(t)} title={t.status.setup_action || ""}>
                            <Wrench className="h-3 w-3" />{t.status.setup_action?.startsWith("wordlist_pack") ? "Get wordlists" : t.status.setup_action?.includes("<") || t.status.setup_action?.startsWith("export") ? "Configure API Key" : "Update / Setup"}
                          </Button>
                        )}
                        {t.custom && <Button size="sm" variant="ghost" onClick={() => delCustom(t)}><Trash2 className="h-3 w-3" /></Button>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="xl:sticky xl:top-[64px] xl:self-start">
          <Panel
            title="Installation Console"
            icon={<PackageCheck className="h-4 w-4 text-accent" />}
            actions={prog.running && <Button size="sm" variant="danger" onClick={() => api("/api/tools/install/cancel", { method: "POST" })}><Square className="h-3 w-3" />Cancel</Button>}
          >
            <div className="mb-3 space-y-1.5">
              <div className="flex justify-between text-xs">
                <span className="text-muted">{prog.running ? `Installing ${prog.current || "…"}` : prog.total ? "Finished" : "Idle"}</span>
                <span className="font-mono">{prog.done}/{prog.total}</span>
              </div>
              <Progress value={prog.total ? (prog.done / prog.total) * 100 : 0} />
            </div>
            <Terminal lines={lines} height="h-[55vh]" emptyText="Install output streams here over WebSocket." />
            <p className="mt-2 text-[11px] text-muted">
              Steps needing <code>sudo</code> run with <code>sudo -n</code> (non-interactive). If sudo asks for a password they are skipped — use <b>Copy Install Script</b> and run it in a terminal instead.
            </p>
          </Panel>
        </div>
      </div>

      <Modal open={!!confirmPlan} onClose={() => setConfirmPlan(null)} wide title="Confirm installation" footer={<><Button onClick={() => setConfirmPlan(null)}>Cancel</Button><Button variant="primary" onClick={doInstall}>Install {confirmPlan?.length} item(s)</Button></>}>
        <div className="space-y-2">
          {confirmPlan?.some((p) => p.requires_sudo) && <Banner level="warning">Some steps require sudo. They run with <code>sudo -n</code> and are skipped if a password would be required.</Banner>}
          <ul className="divide-y divide-line text-xs">
            {confirmPlan?.map((p) => (
              <li key={p.tool_id} className="py-1.5">
                <div className="flex items-center gap-2"><span className="font-semibold">{p.name}</span><Badge>{p.method}</Badge>{p.requires_sudo && <Badge className="border-red-900 text-red-300">sudo</Badge>}<span className="ml-auto font-mono text-muted">~{p.estimated_size_mb}MB</span></div>
                <code className="term block break-all text-zinc-400">{p.command}</code>
              </li>
            ))}
          </ul>
          <p className="text-right font-mono text-xs text-muted">Total ≈ {confirmPlan?.reduce((a, p) => a + (p.estimated_size_mb || 0), 0)} MB</p>
        </div>
      </Modal>

      <Modal open={script !== null} onClose={() => setScript(null)} wide title="Install script" footer={<><Button onClick={() => setScript(null)}>Close</Button><Button variant="primary" onClick={async () => { if (script && (await copyText(script))) toast("Script copied to clipboard", "ok"); }}><ClipboardCopy className="h-3.5 w-3.5" />Copy</Button></>}>
        <p className="mb-2 text-xs text-muted">Save as <code>install.sh</code> and run <code>bash install.sh</code> in your terminal.</p>
        <pre className="term max-h-[55vh] overflow-auto rounded-md border border-line bg-black/70 p-3 text-zinc-300">{script}</pre>
      </Modal>
    </div>
  );
}
