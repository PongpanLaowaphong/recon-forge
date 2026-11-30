"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Activity, ChevronDown, ChevronRight, Cpu, Eye, Filter, Gauge, Plus, Rocket, Search, Sparkles, Target, Trash2, Volume2,
} from "lucide-react";
import { api } from "@/lib/api";
import {
  OVERLAP_MSG, PHASE_LABEL, compatibility, dependencyHint, detectOverlaps, loadMeter, noiseMeter, type Compat, type Meter,
} from "@/lib/recon";
import type { Classified, Project, ScanOptions, Tool, ToolCfg, Wordlist } from "@/lib/types";
import { useApp } from "@/components/AppProvider";
import { ToolCard } from "@/components/builder/ToolCard";
import { CustomCommandModal } from "@/components/builder/CustomCommandModal";
import { AddToolModal } from "@/components/builder/AddToolModal";
import { Badge, Banner, Button, DynIcon, Empty, Field, Modal, Panel, Progress, cx, inputCls } from "@/components/ui";

const DRAFT_KEY = "reconforge_builder_draft";
const DEFAULT_OPTS: ScanOptions = { speed: "normal", concurrency: 2, proxy: "", headers: [], max_inputs_per_tool: 50, job_timeout: 3600 };
const TYPE_COLOR: Record<string, string> = {
  domain: "border-info/50 text-info", url: "border-emerald-500/50 text-emerald-300", ip: "border-orange-500/50 text-orange-300",
  cidr: "border-fuchsia-500/50 text-fuchsia-300", org_keyword: "border-zinc-500 text-zinc-300", unknown: "border-accent/60 text-accent",
};

interface Draft {
  targets: string;
  scope: string;
  projectId: number | null;
  projectName: string;
  options: ScanOptions;
  selected: Record<string, ToolCfg>;
}

function blankCfg(id: string): ToolCfg {
  return { id, mode: "default", extra_flags: "", command: "", shell: false, wordlist_id: "default" };
}

export default function ScanBuilder() {
  const { registry, toast, refreshRegistry } = useApp();
  const router = useRouter();
  const [draft, setDraft] = useState<Draft>({ targets: "", scope: "", projectId: null, projectName: "", options: DEFAULT_OPTS, selected: {} });
  const [loaded, setLoaded] = useState(false);
  const [classified, setClassified] = useState<Classified[]>([]);
  const [wordlists, setWordlists] = useState<Wordlist[]>([]);
  const [hintIds, setHintIds] = useState<Set<string>>(new Set());
  const [hintTechs, setHintTechs] = useState<string[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [collapsed, setCollapsed] = useState<Record<number, boolean>>({});
  const [filter, setFilter] = useState("");
  const [readyOnly, setReadyOnly] = useState(false);
  const [editTool, setEditTool] = useState<Tool | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [previewCmds, setPreviewCmds] = useState<any[] | null>(null);
  const [depModal, setDepModal] = useState<ReturnType<typeof dependencyHint> | null>(null);
  const [launching, setLaunching] = useState(false);
  const [sys, setSys] = useState<{ cpu_percent: number; mem_percent: number; running_jobs: number } | null>(null);
  const [headerInput, setHeaderInput] = useState("");

  /* ------------------------------------------------------------ persistence */
  useEffect(() => {
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (raw) {
        const d = JSON.parse(raw);
        setDraft((x) => ({ ...x, ...d, options: { ...DEFAULT_OPTS, ...(d.options || {}) } }));
      }
    } catch { /* ignore */ }
    setLoaded(true);
  }, []);
  useEffect(() => {
    if (loaded) try { localStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); } catch { /* ignore */ }
  }, [draft, loaded]);

  /* ------------------------------------------------------------ data loads */
  useEffect(() => {
    api<{ wordlists: Wordlist[] }>("/api/wordlists").then((r) => setWordlists(r.wordlists)).catch(() => {});
    api<{ projects: Project[] }>("/api/projects").then((r) => setProjects(r.projects)).catch(() => {});
    const poll = () => api("/api/system").then(setSys).catch(() => {});
    poll();
    const t = setInterval(poll, 3000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!draft.projectId) { setHintIds(new Set()); setHintTechs([]); return; }
    api<{ techs: string[]; hints: Wordlist[] }>(`/api/wordlists/hints?project_id=${draft.projectId}`)
      .then((r) => { setHintIds(new Set(r.hints.map((h) => h.id))); setHintTechs(r.techs); })
      .catch(() => {});
  }, [draft.projectId]);

  const targetList = useMemo(() => draft.targets.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean), [draft.targets]);

  useEffect(() => {
    if (!targetList.length) { setClassified([]); return; }
    const h = setTimeout(() => {
      api<{ results: Classified[] }>("/api/classify", { method: "POST", json: { targets: targetList } })
        .then((r) => setClassified(r.results)).catch(() => {});
    }, 250);
    return () => clearTimeout(h);
  }, [targetList]);

  /* ------------------------------------------------------------ derived */
  const tools = registry?.tools || [];
  const toolMap = useMemo(() => Object.fromEntries(tools.map((t) => [t.id, t])), [tools]);
  const selectedTools = useMemo(() => Object.keys(draft.selected).map((id) => toolMap[id]).filter(Boolean) as Tool[], [draft.selected, toolMap]);
  const types = useMemo(() => Array.from(new Set(classified.map((c) => c.type))), [classified]);
  const overlaps = useMemo(() => detectOverlaps(selectedTools), [selectedTools]);
  const overlapOf = useMemo(() => {
    const m: Record<string, "info" | "warning"> = {};
    overlaps.forEach((o) => o.tools.forEach((t) => (m[t.id] = o.level === "warning" || m[t.id] === "warning" ? "warning" : "info")));
    return m;
  }, [overlaps]);
  const noise = noiseMeter(selectedTools, draft.options, overlaps);
  const load = loadMeter(selectedTools, draft.options);
  const compatOf = useCallback((t: Tool): Compat => compatibility(t, types), [types]);
  const unknownTargets = classified.filter((c) => c.type === "unknown");

  const byCategory = useMemo(() => {
    const q = filter.toLowerCase();
    const m = new Map<number, Tool[]>();
    for (const t of tools) {
      if (q && !(t.name.toLowerCase().includes(q) || t.id.includes(q) || (t.description || "").toLowerCase().includes(q))) continue;
      if (readyOnly && t.status?.state === "missing" && !draft.selected[t.id]) continue;
      const arr = m.get(t.category) || [];
      arr.push(t);
      m.set(t.category, arr);
    }
    return m;
  }, [tools, filter, readyOnly, draft.selected]);

  /* ------------------------------------------------------------ mutations */
  const setOpts = (p: Partial<ScanOptions>) => setDraft((d) => ({ ...d, options: { ...d.options, ...p } }));
  const toggleTool = (id: string, on: boolean) =>
    setDraft((d) => {
      const s = { ...d.selected };
      if (on) s[id] = s[id] || blankCfg(id);
      else delete s[id];
      return { ...d, selected: s };
    });
  const patchCfg = (id: string, p: Partial<ToolCfg>) =>
    setDraft((d) => ({ ...d, selected: { ...d.selected, [id]: { ...(d.selected[id] || blankCfg(id)), ...p } } }));

  const applyPreset = (presetId: string) => {
    const p = registry?.presets.find((x) => x.id === presetId);
    if (!p) return;
    const sel: Record<string, ToolCfg> = {};
    const skipped: string[] = [];
    for (const id of p.tools) {
      const t = toolMap[id];
      if (!t) continue;
      if (t.status?.state === "missing") skipped.push(t.name);
      sel[id] = blankCfg(id);
    }
    setDraft((d) => ({ ...d, selected: sel, options: { ...d.options, speed: (p.speed as ScanOptions["speed"]) || d.options.speed, concurrency: p.concurrency ?? d.options.concurrency } }));
    toast(`Preset "${p.name}" applied` + (skipped.length ? ` — not installed: ${skipped.join(", ")}` : ""), skipped.length ? "error" : "ok");
  };

  const installTool = async (t: Tool) => {
    try {
      await api("/api/tools/install", { method: "POST", json: { tool_ids: [t.id] } });
      toast(`Installing ${t.name}… live output in Tool Manager`, "info");
    } catch (e: any) {
      toast(e.message, "error");
    }
  };

  const setupTool = async (t: Tool) => {
    const action = t.status.setup_action || "";
    if (action.startsWith("wordlist_pack")) return router.push("/wordlists");
    if (!action) return toast((t.status.issues || []).join("; ") || "No automatic setup available", "info");
    try {
      await api(`/api/tools/${t.id}/setup`, { method: "POST" });
      toast(`Running setup for ${t.name}… see Tool Manager`, "info");
    } catch (e: any) {
      toast(e.message, "error");
    }
  };

  const scanBody = (sel = draft.selected) => ({
    project_id: draft.projectId,
    project_name: draft.projectName,
    targets: targetList,
    scope: draft.scope.split(/\n+/).map((s) => s.trim()).filter(Boolean),
    options: draft.options,
    tools: Object.values(sel),
  });

  const previewAll = async () => {
    try {
      const r = await api<{ commands: any[] }>("/api/scans/preview", { method: "POST", json: scanBody() });
      setPreviewCmds(r.commands);
    } catch (e: any) {
      toast(e.message, "error");
    }
  };

  const launch = async (sel = draft.selected, skipDepCheck = false) => {
    if (!targetList.length) return toast("Enter at least one target", "error");
    if (unknownTargets.length) return toast(`Unrecognised target: ${unknownTargets[0].input}`, "error");
    if (!Object.keys(sel).length) return toast("Select at least one tool", "error");
    if (!skipDepCheck) {
      const hint = dependencyHint(Object.keys(sel).map((id) => toolMap[id]).filter(Boolean), classified, tools);
      if (hint.needed) return setDepModal(hint);
    }
    setLaunching(true);
    try {
      const r = await api<{ scan_id: number; project_id: number }>("/api/scans", { method: "POST", json: scanBody(sel) });
      setDraft((d) => ({ ...d, projectId: r.project_id }));
      router.push(`/scan?id=${r.scan_id}`);
    } catch (e: any) {
      toast(e.message, "error");
      setLaunching(false);
    }
  };

  const autoTickAndLaunch = () => {
    if (!depModal) return;
    const sel = { ...draft.selected };
    depModal.suggest.forEach((id) => { if (toolMap[id]) sel[id] = sel[id] || blankCfg(id); });
    setDraft((d) => ({ ...d, selected: sel }));
    setDepModal(null);
    launch(sel, true);
  };

  /* ------------------------------------------------------------ render */
  if (!registry) return <div className="py-20 text-center text-sm text-muted">Loading tool registry…</div>;

  const phasesSelected = [1, 2, 3, 4].map((ph) => ({ ph, tools: selectedTools.filter((t) => t.phase_order === ph) }));

  return (
    <div className="grid gap-5 xl:grid-cols-[1fr_340px]">
      <div className="min-w-0 space-y-5">
        {/* presets */}
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {registry.presets.map((p) => (
            <button key={p.id} onClick={() => applyPreset(p.id)} className="group rounded-lg border border-line bg-panel p-3 text-left transition hover:border-accent/60 hover:shadow-glow">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <DynIcon name={p.icon} className="h-4 w-4 text-accent" />{p.name}
              </div>
              <p className="mt-1 text-[11px] leading-snug text-muted">{p.description}</p>
              <p className="mt-1.5 truncate font-mono text-[10px] text-zinc-500">{p.tools.join(" · ")}</p>
            </button>
          ))}
        </div>

        {/* targets & options */}
        <Panel title="Target & Scan Options" icon={<Target className="h-4 w-4 text-accent" />}>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-3">
              <Field label="Targets (one per line)" hint="Root domain, URL, IP, CIDR or organisation keyword — auto-detected">
                <textarea rows={4} spellCheck={false} className={inputCls + " term"} value={draft.targets} onChange={(e) => setDraft((d) => ({ ...d, targets: e.target.value }))} placeholder={"example.com\nhttps://app.example.com\n10.10.10.0/24"} />
              </Field>
              {classified.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {classified.map((c, i) => (
                    <Badge key={i} className={TYPE_COLOR[c.type]}>
                      {c.type === "domain" && c.is_root ? "root domain" : c.type.replace("_", " ")}
                      {c.type === "cidr" && c.size ? ` · ${c.size} hosts` : ""}
                      {c.private ? " · private" : ""}
                      <span className="normal-case text-fg/80">{c.input.length > 40 ? c.input.slice(0, 40) + "…" : c.input}</span>
                    </Badge>
                  ))}
                </div>
              )}
              {unknownTargets.length > 0 && <Banner level="error">Unrecognised target(s): {unknownTargets.map((u) => u.input).join(", ")}</Banner>}
              <Field label="Scope rules (optional)" hint={<>One per line: <code>example.com</code>, <code>*.example.com</code>, <code>10.0.0.0/8</code>; prefix <code>!</code> to exclude. Empty = derived from targets.</>}>
                <textarea rows={2} spellCheck={false} className={inputCls + " term"} value={draft.scope} onChange={(e) => setDraft((d) => ({ ...d, scope: e.target.value }))} placeholder={"!dev.example.com"} />
              </Field>
            </div>
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <Field label="Project">
                  <select className={inputCls} value={draft.projectId ?? ""} onChange={(e) => setDraft((d) => ({ ...d, projectId: e.target.value ? Number(e.target.value) : null }))}>
                    <option value="">+ New project</option>
                    {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </Field>
                {!draft.projectId ? (
                  <Field label="New project name">
                    <input className={inputCls} value={draft.projectName} onChange={(e) => setDraft((d) => ({ ...d, projectName: e.target.value }))} placeholder={targetList[0] || "acme-external"} />
                  </Field>
                ) : (
                  <Field label="Detected tech (hints)">
                    <div className="truncate pt-1.5 font-mono text-[11px] text-muted" title={hintTechs.join(", ")}>{hintTechs.length ? hintTechs.slice(0, 6).join(", ") : "none yet"}</div>
                  </Field>
                )}
              </div>
              <Field label="Scan speed profile">
                <div className="grid grid-cols-3 gap-1 rounded-md border border-line p-0.5">
                  {(["stealth", "normal", "aggressive"] as const).map((s) => (
                    <button key={s} onClick={() => setOpts({ speed: s })} className={cx("rounded py-1 text-xs font-medium capitalize", draft.options.speed === s ? (s === "aggressive" ? "bg-accent text-white" : s === "stealth" ? "bg-emerald-700 text-white" : "bg-zinc-700 text-white") : "text-muted hover:text-fg")}>{s}</button>
                  ))}
                </div>
              </Field>
              <div className="grid grid-cols-3 gap-3">
                <Field label={`Concurrency: ${draft.options.concurrency}`}>
                  <input type="range" min={1} max={8} value={draft.options.concurrency} onChange={(e) => setOpts({ concurrency: Number(e.target.value) })} className="w-full accent-[#ff3b4f]" />
                </Field>
                <Field label="Max inputs / tool">
                  <input type="number" min={1} max={5000} className={inputCls} value={draft.options.max_inputs_per_tool} onChange={(e) => setOpts({ max_inputs_per_tool: Number(e.target.value) || 1 })} />
                </Field>
                <Field label="Job timeout (s)">
                  <input type="number" min={30} className={inputCls} value={draft.options.job_timeout} onChange={(e) => setOpts({ job_timeout: Number(e.target.value) || 3600 })} />
                </Field>
              </div>
              {draft.options.concurrency > 3 && <p className="text-[11px] text-warn">More than 3 heavy workers can starve a Kali VM — watch the resource meter.</p>}
              <Field label="HTTP proxy (optional)">
                <input className={inputCls + " font-mono"} value={draft.options.proxy} onChange={(e) => setOpts({ proxy: e.target.value })} placeholder="http://127.0.0.1:8080  (Burp Suite)" />
              </Field>
              <Field label="Custom auth headers / cookies">
                <div className="flex gap-2">
                  <input className={inputCls + " font-mono"} value={headerInput} onChange={(e) => setHeaderInput(e.target.value)} placeholder="Authorization: Bearer eyJ…" onKeyDown={(e) => { if (e.key === "Enter" && headerInput.includes(":")) { setOpts({ headers: [...draft.options.headers, headerInput.trim()] }); setHeaderInput(""); } }} />
                  <Button onClick={() => { if (headerInput.includes(":")) { setOpts({ headers: [...draft.options.headers, headerInput.trim()] }); setHeaderInput(""); } }}><Plus className="h-3.5 w-3.5" /></Button>
                </div>
                {draft.options.headers.length > 0 && (
                  <ul className="mt-1.5 space-y-1">
                    {draft.options.headers.map((h, i) => (
                      <li key={i} className="flex items-center gap-2 rounded border border-line bg-bg px-2 py-1 font-mono text-[11px]">
                        <span className="flex-1 truncate">{h}</span>
                        <button onClick={() => setOpts({ headers: draft.options.headers.filter((_, j) => j !== i) })} className="text-muted hover:text-accent"><Trash2 className="h-3 w-3" /></button>
                      </li>
                    ))}
                  </ul>
                )}
              </Field>
            </div>
          </div>
        </Panel>

        {/* overlap banners */}
        {overlaps.length > 0 && (
          <div className="space-y-2">
            {overlaps.map((o) => (
              <Banner key={o.group} level={o.level}>
                <span className="mr-1 font-mono font-semibold">[{o.group}]</span>
                <span className="font-semibold">{o.tools.map((t) => t.name).join(" + ")}</span> — {OVERLAP_MSG[o.level]}
              </Banner>
            ))}
          </div>
        )}

        {/* tool categories */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search className="absolute left-2.5 top-2 h-4 w-4 text-muted" />
            <input className={inputCls + " pl-8"} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={`Filter ${tools.length} tools…`} />
          </div>
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted"><input type="checkbox" checked={readyOnly} onChange={(e) => setReadyOnly(e.target.checked)} /><Filter className="h-3 w-3" />Installed only</label>
          <Button size="sm" variant="ghost" onClick={() => setCollapsed(Object.fromEntries(registry.categories.map((c) => [c.id, true])))}>Collapse all</Button>
          <Button size="sm" variant="ghost" onClick={() => setCollapsed({})}>Expand all</Button>
          <Button size="sm" onClick={() => setAddOpen(true)}><Plus className="h-3.5 w-3.5" />Add custom tool</Button>
          {selectedTools.length > 0 && <Button size="sm" variant="ghost" onClick={() => setDraft((d) => ({ ...d, selected: {} }))}>Clear selection</Button>}
        </div>

        <div className="space-y-3">
          {registry.categories.map((cat) => {
            const list = byCategory.get(cat.id) || [];
            if (!list.length) return null;
            const nSel = list.filter((t) => draft.selected[t.id]).length;
            const nReady = list.filter((t) => t.status?.state === "ready").length;
            const allIncompat = types.length > 0 && list.every((t) => compatOf(t) === "incompatible");
            const open = !collapsed[cat.id];
            const subgroups = Array.from(new Set(list.map((t) => t.subgroup || "")));
            return (
              <section key={cat.id} className={cx("rounded-lg border bg-panel", allIncompat ? "border-line/60" : "border-line")}>
                <button onClick={() => setCollapsed((c) => ({ ...c, [cat.id]: open }))} className="flex w-full items-center gap-3 px-4 py-2.5 text-left">
                  {open ? <ChevronDown className="h-4 w-4 text-muted" /> : <ChevronRight className="h-4 w-4 text-muted" />}
                  <DynIcon name={cat.icon} className={cx("h-4 w-4", allIncompat ? "text-muted" : "text-accent")} />
                  <span className={cx("text-sm font-semibold", allIncompat && "text-muted")}>
                    <span className="mr-1.5 font-mono text-muted">{String(cat.id).padStart(2, "0")}</span>{cat.name}
                  </span>
                  {allIncompat && <Badge className="border-warn/40 text-warn">incompatible with targets</Badge>}
                  <span className="ml-auto flex items-center gap-2 font-mono text-[11px] text-muted">
                    {nSel > 0 && <span className="text-accent">{nSel} selected</span>}
                    <span>{nReady}/{list.length} ready</span>
                  </span>
                </button>
                {open && (
                  <div className="space-y-3 border-t border-line p-3">
                    {subgroups.map((sg) => (
                      <div key={sg}>
                        {sg && <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted">{sg}</div>}
                        <div className="grid gap-2 sm:grid-cols-2 2xl:grid-cols-3">
                          {list.filter((t) => (t.subgroup || "") === sg).map((t) => (
                            <ToolCard
                              key={t.id}
                              tool={t}
                              cfg={draft.selected[t.id]}
                              compat={compatOf(t)}
                              overlap={overlapOf[t.id]}
                              wordlists={wordlists}
                              hintIds={hintIds}
                              onToggle={(on) => toggleTool(t.id, on)}
                              onCfg={(p) => patchCfg(t.id, p)}
                              onCustomize={() => setEditTool(t)}
                              onInstall={() => installTool(t)}
                              onSetup={() => setupTool(t)}
                            />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            );
          })}
          {byCategory.size === 0 && <Empty>No tools match the filter.</Empty>}
        </div>
      </div>

      {/* sidebar */}
      <aside className="space-y-4 xl:sticky xl:top-[64px] xl:max-h-[calc(100vh-80px)] xl:self-start xl:overflow-y-auto">
        <Panel title="Noise & Resource Meter" icon={<Gauge className="h-4 w-4 text-accent" />}>
          <div className="space-y-3">
            <MeterRow icon={<Volume2 className="h-3.5 w-3.5" />} label="Network noise / WAF risk" m={noise} />
            <MeterRow icon={<Cpu className="h-3.5 w-3.5" />} label="Est. local CPU / RAM load" m={load} />
            {sys && (
              <div className="grid grid-cols-3 gap-2 border-t border-line pt-3 text-center font-mono text-[11px]">
                <div><div className="text-muted">CPU</div><div className={sys.cpu_percent > 85 ? "text-accent" : "text-fg"}>{sys.cpu_percent.toFixed(0)}%</div></div>
                <div><div className="text-muted">RAM</div><div className={sys.mem_percent > 85 ? "text-accent" : "text-fg"}>{sys.mem_percent.toFixed(0)}%</div></div>
                <div><div className="text-muted">Jobs</div><div>{sys.running_jobs}</div></div>
              </div>
            )}
          </div>
        </Panel>

        <Panel title={`Pipeline (${selectedTools.length})`} icon={<Activity className="h-4 w-4 text-accent" />}>
          {selectedTools.length === 0 ? (
            <p className="text-xs text-muted">Select tools or pick a preset. Tools run in phases; outputs are deduplicated and chained downstream.</p>
          ) : (
            <ol className="space-y-2.5">
              {phasesSelected.filter((p) => p.tools.length).map(({ ph, tools: ts }) => (
                <li key={ph}>
                  <div className="mb-1 font-mono text-[10px] uppercase tracking-wider text-muted">{PHASE_LABEL[String(ph)]}</div>
                  <div className="flex flex-wrap gap-1">
                    {ts.map((t) => (
                      <button key={t.id} onClick={() => toggleTool(t.id, false)} title="Click to remove" className={cx("rounded border px-1.5 py-0.5 font-mono text-[11px] hover:line-through", overlapOf[t.id] === "warning" ? "border-warn/50 text-warn" : overlapOf[t.id] === "info" ? "border-info/50 text-info" : "border-line text-fg", t.status?.state === "missing" && "opacity-50")}>
                        {t.name}{draft.selected[t.id]?.mode !== "default" ? " *" : ""}
                      </button>
                    ))}
                  </div>
                </li>
              ))}
            </ol>
          )}
          {selectedTools.some((t) => t.status?.state === "missing" && !t.custom) && (
            <p className="mt-2 text-[11px] text-warn">Not-installed tools will be skipped at runtime.</p>
          )}
        </Panel>

        <div className="space-y-2">
          <Button variant="primary" className="w-full py-2.5 text-base" loading={launching} onClick={() => launch()}>
            <Rocket className="h-4 w-4" /> Launch Scan
          </Button>
          <Button className="w-full" onClick={previewAll} disabled={!selectedTools.length || !targetList.length}><Eye className="h-3.5 w-3.5" />Preview commands</Button>
        </div>
      </aside>

      <CustomCommandModal
        tool={editTool}
        cfg={editTool ? draft.selected[editTool.id] : undefined}
        targets={targetList}
        options={draft.options}
        onClose={() => setEditTool(null)}
        onApply={(cfg) => setDraft((d) => ({ ...d, selected: { ...d.selected, [cfg.id]: { ...cfg, wordlist_id: d.selected[cfg.id]?.wordlist_id || "default" } } }))}
      />
      <AddToolModal open={addOpen} onClose={() => { setAddOpen(false); refreshRegistry(); }} categories={registry.categories} parsers={registry.parsers} />

      <Modal open={!!previewCmds} onClose={() => setPreviewCmds(null)} wide title="Resolved command preview (dry-run)">
        <div className="space-y-2">
          {(previewCmds || []).map((c, i) => (
            <div key={i} className="rounded-md border border-line bg-black/50 p-2.5">
              <div className="mb-1 flex items-center gap-2 text-xs">
                <span className="font-semibold">{toolMap[c.tool_id]?.name || c.tool_id}</span>
                <Badge>{c.parser}</Badge>
                <span className="text-muted">{c.inputs} job(s)</span>
              </div>
              <pre className="term whitespace-pre-wrap break-all text-emerald-300">$ {c.command}</pre>
              {c.warning && <p className="mt-1 text-[11px] text-warn">{c.warning}</p>}
            </div>
          ))}
          <p className="text-[11px] text-muted">Inputs shown as <code>&lt;from upstream&gt;</code> are produced by earlier phases at runtime.</p>
        </div>
      </Modal>

      <Modal
        open={!!depModal}
        onClose={() => setDepModal(null)}
        title={<span className="flex items-center gap-2"><Sparkles className="h-4 w-4 text-warn" />Missing discovery stage</span>}
        footer={
          <>
            <Button onClick={() => setDepModal(null)}>Cancel</Button>
            <Button onClick={() => { setDepModal(null); launch(draft.selected, true); }}>Run directly against root domain</Button>
            <Button variant="primary" onClick={autoTickAndLaunch}>Auto-tick {depModal?.suggest.join(" + ")} & launch</Button>
          </>
        }
      >
        <p className="text-sm">
          You selected later-phase tools (<span className="font-mono text-accent">{depModal?.late.map((t) => t.name).join(", ")}</span>) against a root domain,
          but no discovery or probing tools. Without them these tools only see the root domain itself.
        </p>
        <p className="mt-2 text-sm text-muted">Recommended: auto-select <b>{depModal?.suggest.join(" + ")}</b> so subdomains and live URLs are discovered first and chained downstream.</p>
      </Modal>
    </div>
  );
}

function MeterRow({ icon, label, m }: { icon: React.ReactNode; label: string; m: Meter }) {
  const color = m.level === "High" ? "text-accent" : m.level === "Medium" ? "text-warn" : "text-ok";
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-xs">
        <span className="flex items-center gap-1.5 text-muted">{icon}{label}</span>
        <span className={cx("font-mono font-semibold", color)}>{m.level}</span>
      </div>
      <Progress value={m.pct} />
    </div>
  );
}
