"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import type { Category } from "@/lib/types";
import { useApp } from "../AppProvider";
import { Banner, Button, Field, Modal, inputCls } from "../ui";

const CONSUMES: [string, string][] = [
  ["domain", "Root domain(s)"],
  ["host_names", "Discovered hostnames"],
  ["host", "All hosts (names + IPs)"],
  ["ip", "IP addresses"],
  ["cidr", "CIDR ranges"],
  ["host_ports", "Hosts with open ports ({{ports}})"],
  ["url", "Live URLs"],
  ["endpoints", "Crawled endpoints with params"],
  ["tls_hosts", "TLS host:port"],
  ["org", "Organisation keyword"],
  ["none", "Run once (first target)"],
];
const INPUT_TYPES = ["ip", "cidr", "domain", "url", "org_keyword"];
const PRODUCES = ["subdomain", "ip", "port", "url", "endpoint"];

export function AddToolModal({ open, onClose, categories, parsers }: { open: boolean; onClose: () => void; categories: Category[]; parsers: string[] }) {
  const { toast, refreshRegistry } = useApp();
  const [f, setF] = useState({
    name: "", category: 6, phase: "3", description: "", command_template: "", binary: "",
    consumes: "url", input_mode: "single", parser: "raw_text", noise: "medium", load: "medium",
    input_types: ["url"] as string[], produces: [] as string[],
  });
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const toggle = (k: "input_types" | "produces", v: string) =>
    set({ [k]: f[k].includes(v) ? f[k].filter((x) => x !== v) : [...f[k], v] } as Partial<typeof f>);

  const submit = async () => {
    setBusy(true);
    try {
      await api("/api/custom-tools", { method: "POST", json: { ...f, phase: f.phase === "internal" ? "internal" : Number(f.phase) } });
      toast(`Custom tool "${f.name}" added`, "ok");
      await refreshRegistry();
      onClose();
    } catch (e: any) {
      toast(e.message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} wide title="Add Custom Tool / Script" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={submit} disabled={!f.name || !f.command_template}>Add Tool</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name"><input className={inputCls} value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder="My JS scanner" /></Field>
        <Field label="Binary (for detection)" hint="Defaults to the first word of the command"><input className={inputCls + " font-mono"} value={f.binary} onChange={(e) => set({ binary: e.target.value })} placeholder="python3" /></Field>
        <Field label="Category">
          <select className={inputCls} value={f.category} onChange={(e) => set({ category: Number(e.target.value) })}>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.id}. {c.name}</option>)}
          </select>
        </Field>
        <Field label="Phase">
          <select className={inputCls} value={f.phase} onChange={(e) => set({ phase: e.target.value })}>
            <option value="1">1 · Discovery</option><option value="2">2 · Probing & Port Scan</option>
            <option value="3">3 · Web / Dir / Crawl / TLS</option><option value="4">4 · Cloud / Vuln / OSINT</option>
            <option value="internal">Internal</option>
          </select>
        </Field>
        <div className="sm:col-span-2">
          <Field label="Command template" hint="Variables: {{target}} {{host}} {{port}} {{ports}} {{wordlist}} {{output_file}} {{input_file}} {{proxy}} {{threads}} {{rate}}">
            <textarea rows={3} spellCheck={false} className={inputCls + " term"} value={f.command_template} onChange={(e) => set({ command_template: e.target.value })} placeholder="python3 ~/tools/myscan.py -u {{target}} -o {{output_file}}" />
          </Field>
        </div>
        <Field label="Consumes (input from pipeline)">
          <select className={inputCls} value={f.consumes} onChange={(e) => set({ consumes: e.target.value })}>
            {CONSUMES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Field>
        <Field label="Input mode">
          <select className={inputCls} value={f.input_mode} onChange={(e) => set({ input_mode: e.target.value })}>
            <option value="single">One job per input ({"{{target}}"})</option>
            <option value="list">One job over a list file ({"{{input_file}}"})</option>
          </select>
        </Field>
        <Field label="Output parser">
          <select className={inputCls} value={f.parser} onChange={(e) => set({ parser: e.target.value })}>
            {parsers.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </Field>
        <Field label="Noise / Load">
          <div className="flex gap-2">
            {(["noise", "load"] as const).map((k) => (
              <select key={k} className={inputCls} value={f[k]} onChange={(e) => set({ [k]: e.target.value } as Partial<typeof f>)}>
                {["low", "medium", "high"].map((l) => <option key={l} value={l}>{k}: {l}</option>)}
              </select>
            ))}
          </div>
        </Field>
        <Field label="Accepted target types">
          <div className="flex flex-wrap gap-3 pt-1 text-xs">
            {INPUT_TYPES.map((t) => <label key={t} className="flex items-center gap-1"><input type="checkbox" checked={f.input_types.includes(t)} onChange={() => toggle("input_types", t)} />{t}</label>)}
          </div>
        </Field>
        <Field label="Produces (for chaining)">
          <div className="flex flex-wrap gap-3 pt-1 text-xs">
            {PRODUCES.map((t) => <label key={t} className="flex items-center gap-1"><input type="checkbox" checked={f.produces.includes(t)} onChange={() => toggle("produces", t)} />{t}</label>)}
          </div>
        </Field>
        <div className="sm:col-span-2">
          <Banner level="info">Custom tools are stored in SQLite and run with argv (no shell). Enable shell/pipes per-scan via the tool&apos;s Command Editor. Custom tools never receive install commands.</Banner>
        </div>
      </div>
    </Modal>
  );
}
