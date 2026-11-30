"use client";

import { Download, Link2, Settings2, ShieldAlert, Star, TerminalSquare } from "lucide-react";
import type { Compat } from "@/lib/recon";
import { PHASE_LABEL, STATE_META, fmtNum } from "@/lib/recon";
import type { Tool, ToolCfg, Wordlist } from "@/lib/types";
import { Badge, StatusDot, cx } from "../ui";

export function wordlistOptions(tool: Tool, wordlists: Wordlist[]) {
  const spec = tool.wordlist;
  if (!spec) return [];
  return wordlists.filter((w) =>
    spec.format === "kite" ? w.format === "kite" : w.format === "txt" && spec.supported_types.includes(w.type),
  );
}

export function defaultWordlistLabel(tool: Tool) {
  const spec = tool.wordlist;
  if (!spec) return "";
  if (spec.has_native_default) return "Default (Native Built-in)";
  const label = spec.app_default_label || spec.app_default_id || "app default";
  return `Default (App Default: ${label})${spec.app_default_path ? "" : " — not downloaded"}`;
}

export function ToolCard({
  tool, cfg, compat, overlap, wordlists, hintIds, onToggle, onCfg, onCustomize, onInstall, onSetup,
}: {
  tool: Tool;
  cfg?: ToolCfg;
  compat: Compat;
  overlap?: "info" | "warning";
  wordlists: Wordlist[];
  hintIds: Set<string>;
  onToggle: (on: boolean) => void;
  onCfg: (patch: Partial<ToolCfg>) => void;
  onCustomize: () => void;
  onInstall: () => void;
  onSetup: () => void;
}) {
  const state = tool.status?.state || "unknown";
  const missing = state === "missing";
  const selected = !!cfg;
  const disabled = missing && !tool.custom;
  const incompatible = compat === "incompatible";
  const wlOpts = wordlistOptions(tool, wordlists);
  const hinted = wlOpts.filter((w) => hintIds.has(w.id));

  return (
    <div
      className={cx(
        "group relative flex flex-col rounded-md border bg-panel2/60 p-2.5 transition",
        selected ? "border-accent/60 bg-accent/[0.06]" : "border-line hover:border-zinc-600",
        (disabled || incompatible) && !selected && "opacity-55",
      )}
    >
      <div className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-0.5 h-3.5 w-3.5 shrink-0 cursor-pointer disabled:cursor-not-allowed"
          checked={selected}
          disabled={disabled && !selected}
          onChange={(e) => onToggle(e.target.checked)}
          aria-label={`Select ${tool.name}`}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <StatusDot state={state} />
            <span className="truncate text-[13px] font-medium" title={tool.name}>{tool.name}</span>
            {tool.custom && <Badge className="border-info/40 text-info">custom</Badge>}
            {overlap && (
              <span
                className={cx("h-1.5 w-1.5 rounded-full", overlap === "warning" ? "bg-warn" : "bg-info")}
                title={overlap === "warning" ? "Redundant with another selected tool" : "Complementary overlap"}
              />
            )}
          </div>
          {tool.description && <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-muted">{tool.description}</p>}
        </div>
        <button
          onClick={onCustomize}
          className={cx("shrink-0 rounded p-1 text-muted hover:bg-panel hover:text-fg", cfg && cfg.mode !== "default" && "text-accent")}
          title="Custom command / extra flags"
        >
          {cfg?.mode === "custom" ? <TerminalSquare className="h-3.5 w-3.5" /> : <Settings2 className="h-3.5 w-3.5" />}
        </button>
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-1 pl-5">
        <Badge>{PHASE_LABEL[String(tool.phase)] || tool.phase}</Badge>
        {tool.passive ? <Badge className="border-emerald-700/50 text-emerald-400">passive</Badge> : tool.noise === "high" ? <Badge className="border-orange-700/60 text-orange-300">noisy</Badge> : null}
        {tool.requires_root && <Badge className="border-red-800/60 text-red-300" title="Runs via sudo -n"><ShieldAlert className="h-2.5 w-2.5" />root</Badge>}
        {compat === "chained" && <Badge className="border-line text-zinc-400" title="Input will come from upstream discovery tools"><Link2 className="h-2.5 w-2.5" />chained</Badge>}
        {incompatible && <Badge className="border-warn/40 text-warn" title={`Accepts: ${tool.input_types.join(", ")}`}>incompatible input</Badge>}
        {cfg?.mode === "extra" && cfg.extra_flags && <Badge className="border-accent/40 text-accent">+flags</Badge>}
        {cfg?.mode === "custom" && <Badge className="border-accent/40 text-accent">{cfg.shell ? "custom · shell" : "custom"}</Badge>}
      </div>

      {missing && !tool.custom && (
        <button onClick={onInstall} className="mt-2 ml-5 inline-flex w-fit items-center gap-1 rounded border border-line px-2 py-0.5 text-[11px] text-muted hover:border-accent/60 hover:text-fg">
          <Download className="h-3 w-3" /> Install ({tool.install?.method})
        </button>
      )}
      {state === "needs_setup" && (
        <button
          onClick={onSetup}
          title={(tool.status.issues || []).join("\n")}
          className="mt-2 ml-5 inline-flex w-fit items-center gap-1 rounded border border-warn/40 px-2 py-0.5 text-[11px] text-warn hover:bg-warn/10"
        >
          {STATE_META.needs_setup.label}: {tool.status.setup_action?.startsWith("wordlist_pack") ? "Download wordlists" : tool.status.setup_action ? "Run setup" : "see details"}
        </button>
      )}

      {tool.wordlist && selected && (
        <div className="mt-2 pl-5">
          <select
            value={cfg?.wordlist_id || "default"}
            onChange={(e) => onCfg({ wordlist_id: e.target.value })}
            className="w-full rounded border border-line bg-bg px-1.5 py-1 font-mono text-[11px] text-fg focus:border-accent/60 focus:outline-none"
          >
            <option value="default">{defaultWordlistLabel(tool)}</option>
            {hinted.length > 0 && (
              <optgroup label="★ Recommended for detected tech">
                {hinted.map((w) => (
                  <option key={"h" + w.id} value={w.id}>★ {w.name} · {w.format === "kite" ? "kite" : fmtNum(w.lines)} · {w.speed}</option>
                ))}
              </optgroup>
            )}
            <optgroup label={tool.wordlist.format === "kite" ? ".kite route files" : tool.wordlist.supported_types.join(" / ")}>
              {wlOpts.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} · {w.format === "kite" ? "kite" : `${fmtNum(w.lines)} lines`} · {w.speed} · {w.source}
                </option>
              ))}
            </optgroup>
          </select>
          {hinted.length > 0 && (
            <p className="mt-1 flex items-center gap-1 text-[10px] text-warn"><Star className="h-2.5 w-2.5" />{hinted.length} wordlist(s) match fingerprinted tech</p>
          )}
        </div>
      )}
    </div>
  );
}
