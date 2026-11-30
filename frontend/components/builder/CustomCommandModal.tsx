"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { RotateCcw, Save, Trash2, Upload } from "lucide-react";
import { api } from "@/lib/api";
import type { Profile, ScanOptions, Tool, ToolCfg } from "@/lib/types";
import { useApp } from "../AppProvider";
import { Badge, Banner, Button, Field, Modal, cx, inputCls } from "../ui";

const VARS = ["{{target}}", "{{host}}", "{{port}}", "{{ports}}", "{{wordlist}}", "{{output_file}}", "{{output_dir}}", "{{input_file}}", "{{proxy}}", "{{threads}}", "{{rate}}"];

interface PreviewRes {
  command: string;
  parser: string;
  default_parser?: string;
  warning: string | null;
  inputs?: number;
  error?: string;
}

export function CustomCommandModal({
  tool, cfg, targets, options, onClose, onApply,
}: {
  tool: Tool | null;
  cfg: ToolCfg | undefined;
  targets: string[];
  options: ScanOptions;
  onClose: () => void;
  onApply: (cfg: ToolCfg) => void;
}) {
  const { toast } = useApp();
  const blank = useCallback(
    (t: Tool): ToolCfg => ({ id: t.id, mode: "default", extra_flags: "", command: t.command_template, shell: false, wordlist_id: "default" }),
    [],
  );
  const [draft, setDraft] = useState<ToolCfg | null>(null);
  const [preview, setPreview] = useState<PreviewRes | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [profileName, setProfileName] = useState("");
  const taRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!tool) return;
    const base = cfg ? { ...cfg, command: cfg.command || tool.command_template } : blank(tool);
    setDraft(base);
    setProfileName("");
    api<{ profiles: Profile[] }>(`/api/profiles?tool_id=${encodeURIComponent(tool.id)}`).then((r) => setProfiles(r.profiles)).catch(() => {});
  }, [tool, cfg, blank]);

  // live resolved preview (debounced)
  useEffect(() => {
    if (!tool || !draft) return;
    const h = setTimeout(async () => {
      try {
        const sendMode = draft.mode === "default" && draft.extra_flags ? "extra" : draft.mode;
        const r = await api<PreviewRes>("/api/scans/preview-tool", {
          method: "POST",
          json: { targets: targets.length ? targets : ["example.com"], options, tool: { ...draft, mode: sendMode } },
        });
        setPreview(r);
      } catch (e: any) {
        setPreview({ command: "", parser: "", warning: null, error: e.message });
      }
    }, 300);
    return () => clearTimeout(h);
  }, [tool, draft, targets, options]);

  if (!tool || !draft) return null;
  const set = (p: Partial<ToolCfg>) => setDraft((d) => (d ? { ...d, ...p } : d));

  const insertVar = (v: string) => {
    const ta = taRef.current;
    if (!ta) return set({ command: draft.command + " " + v });
    const s = ta.selectionStart, e = ta.selectionEnd;
    const next = draft.command.slice(0, s) + v + draft.command.slice(e);
    set({ command: next });
    requestAnimationFrame(() => { ta.focus(); ta.selectionStart = ta.selectionEnd = s + v.length; });
  };

  const saveProfile = async () => {
    if (!profileName.trim()) return toast("Enter a profile name", "error");
    try {
      await api("/api/profiles", {
        method: "POST",
        json: { tool_id: tool.id, name: profileName, mode: draft.mode === "custom" ? "custom" : "extra", extra_flags: draft.extra_flags, command: draft.mode === "custom" ? draft.command : "", shell: draft.shell },
      });
      const r = await api<{ profiles: Profile[] }>(`/api/profiles?tool_id=${encodeURIComponent(tool.id)}`);
      setProfiles(r.profiles);
      toast(`Profile "${profileName}" saved`, "ok");
    } catch (e: any) {
      toast(e.message, "error");
    }
  };

  const loadProfile = (p: Profile) =>
    set({ mode: p.mode, extra_flags: p.extra_flags, command: p.mode === "custom" ? p.command : tool.command_template, shell: !!p.shell });

  const delProfile = async (p: Profile) => {
    await api(`/api/profiles/${p.id}`, { method: "DELETE" }).catch(() => {});
    setProfiles((ps) => ps.filter((x) => x.id !== p.id));
  };

  const apply = () => {
    let out = { ...draft };
    if (out.mode === "default" && out.extra_flags.trim()) out.mode = "extra";
    if (out.mode === "extra" && !out.extra_flags.trim()) out.mode = "default";
    if (out.mode === "custom" && out.command.trim() === tool.command_template.trim() && !out.shell) out = { ...out, mode: "default" };
    onApply(out);
    onClose();
  };

  const isCustom = draft.mode === "custom";

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={<span className="flex items-center gap-2">Command Editor · <span className="font-mono text-accent">{tool.name}</span></span>}
      footer={
        <>
          <Button variant="ghost" onClick={() => setDraft(blank(tool))}><RotateCcw className="h-3.5 w-3.5" />Reset to Default</Button>
          <div className="flex-1" />
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={apply}>Apply & Select</Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="inline-flex rounded-md border border-line p-0.5">
          {(["extra", "custom"] as const).map((m) => (
            <button
              key={m}
              onClick={() => set({ mode: m === "extra" ? (draft.extra_flags ? "extra" : "default") : "custom" })}
              className={cx("rounded px-3 py-1 text-xs font-medium", (m === "custom") === isCustom ? "bg-accent text-white" : "text-muted hover:text-fg")}
            >
              {m === "extra" ? "Extra Flags (safe)" : "Full Custom"}
            </button>
          ))}
        </div>

        {!isCustom ? (
          <div className="space-y-3">
            <Field label="Base command (preserved, includes structured output flags)">
              <pre className="term overflow-x-auto whitespace-pre-wrap break-all rounded-md border border-line bg-bg p-2.5 text-zinc-400">{tool.command_template}</pre>
            </Field>
            <Field label="Extra flags (appended)" hint={<>e.g. <code>-H &quot;Authorization: Bearer …&quot; -fc 403 -rate 20</code> — parsed with shlex, never through a shell.</>}>
              <input className={inputCls + " font-mono"} value={draft.extra_flags} onChange={(e) => set({ extra_flags: e.target.value, mode: e.target.value ? "extra" : "default" })} placeholder="--flag value" />
            </Field>
          </div>
        ) : (
          <div className="space-y-3">
            <Field label="Full command template">
              <textarea ref={taRef} rows={4} spellCheck={false} className={inputCls + " term"} value={draft.command} onChange={(e) => set({ command: e.target.value })} />
            </Field>
            <div className="flex flex-wrap gap-1">
              {VARS.map((v) => (
                <button key={v} onClick={() => insertVar(v)} className="rounded border border-line bg-bg px-1.5 py-0.5 font-mono text-[10px] text-muted hover:border-accent/50 hover:text-fg">{v}</button>
              ))}
            </div>
            {tool.input_mode === "list" && (
              <p className="text-[11px] text-muted">This tool runs once over a list file: <code className="text-fg">{"{{target}}"}</code> and <code className="text-fg">{"{{input_file}}"}</code> both resolve to the input list path.</p>
            )}
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" checked={draft.shell} onChange={(e) => set({ shell: e.target.checked })} />
              Enable Shell / Pipes <span className="text-xs text-muted">(runs via <code>bash -c</code>; variables are shell-quoted)</span>
            </label>
            {draft.shell && <Banner level="warning">Shell mode executes through bash. Only use pipes/redirects you understand — target values are quoted, but your template is executed as written.</Banner>}
          </div>
        )}

        <Field label="Live resolved preview">
          <div className="rounded-md border border-line bg-black/60 p-2.5">
            {preview?.error ? (
              <span className="term text-red-300">{preview.error}</span>
            ) : (
              <pre className="term whitespace-pre-wrap break-all text-emerald-300">$ {preview?.command || "…"}</pre>
            )}
            {preview && !preview.error && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted">
                parser: <Badge className={preview.parser === "raw_text" && preview.default_parser !== "raw_text" ? "border-warn/50 text-warn" : "border-ok/40 text-ok"}>{preview.parser}</Badge>
                {preview.inputs !== undefined && <span>· {preview.inputs} job(s) for current targets</span>}
              </div>
            )}
          </div>
        </Field>
        {preview?.warning && <Banner level="warning">{preview.warning}</Banner>}

        <div className="rounded-md border border-line p-3">
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted">Custom Profiles</div>
          <div className="flex gap-2">
            <input className={inputCls} value={profileName} onChange={(e) => setProfileName(e.target.value)} placeholder="profile name, e.g. authenticated-api" />
            <Button onClick={saveProfile}><Save className="h-3.5 w-3.5" />Save as Custom Profile</Button>
          </div>
          {profiles.length > 0 && (
            <ul className="mt-2 divide-y divide-line">
              {profiles.map((p) => (
                <li key={p.id} className="flex items-center gap-2 py-1.5 text-xs">
                  <Badge>{p.mode}</Badge>
                  <span className="font-medium">{p.name}</span>
                  <span className="flex-1 truncate font-mono text-muted">{p.mode === "custom" ? p.command : p.extra_flags}</span>
                  <Button size="sm" variant="ghost" onClick={() => loadProfile(p)}><Upload className="h-3 w-3" />Load</Button>
                  <Button size="sm" variant="ghost" onClick={() => delProfile(p)}><Trash2 className="h-3 w-3" /></Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Modal>
  );
}
