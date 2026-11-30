"""DAG pipeline engine: phased execution, asset chaining, worker pool,
pause/resume (SIGSTOP/SIGCONT) and process-group termination (os.killpg)."""
from __future__ import annotations

import asyncio
import ipaddress
import json
import os
import re
import signal
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from db import database
from db.database import DATA_DIR
from . import parsers
from .classifier import Scope, classify, root_domain
from .hub import hub
from .registry import registry
from .security import has_shell_meta, preview, render_shell, render_template
from .tool_manager import tool_env, tool_manager
from .wordlist_manager import wordlist_manager

SCANS_DIR = DATA_DIR / "scans"
WEB_PORTS = {80, 443, 8000, 8008, 8080, 8081, 8443, 8888, 3000, 5000, 9000, 9443}
SPEED_DEFAULTS = {"stealth": {"threads": 5, "rate": 10}, "normal": {"threads": 25, "rate": 150},
                  "aggressive": {"threads": 80, "rate": 1000}}
PHASE_NAMES = {1: "Discovery", 2: "Probing & Port Scan", 3: "Web / Dir / Crawl / TLS / Internal",
               4: "Cloud / Vuln / OSINT"}


@dataclass
class Assets:
    root_domains: set[str] = field(default_factory=set)
    subdomains: set[str] = field(default_factory=set)
    ips: set[str] = field(default_factory=set)
    cidrs: set[str] = field(default_factory=set)
    urls: set[str] = field(default_factory=set)
    target_urls: set[str] = field(default_factory=set)
    hostports: dict[str, set[int]] = field(default_factory=dict)
    endpoints: set[str] = field(default_factory=set)
    orgs: set[str] = field(default_factory=set)
    techs: set[str] = field(default_factory=set)

    def summary(self) -> dict:
        return {"root_domains": len(self.root_domains), "subdomains": len(self.subdomains),
                "ips": len(self.ips), "live_urls": len(self.urls),
                "open_ports": sum(len(v) for v in self.hostports.values()),
                "endpoints": len(self.endpoints)}


class ScanRun:
    def __init__(self, scan_id: int, req: dict):
        self.id = scan_id
        self.req = req
        self.channel = f"scan:{scan_id}"
        self.dir = SCANS_DIR / str(scan_id)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.targets = [classify(t) for t in req["targets"]]
        self.scope = Scope(req.get("scope") or [], [t["input"] for t in self.targets])
        opts = req.get("options", {})
        self.speed = opts.get("speed", "normal")
        self.concurrency = max(1, min(int(opts.get("concurrency", 2)), 8))
        self.proxy = (opts.get("proxy") or "").strip()
        self.headers = [h.strip() for h in opts.get("headers", []) if h.strip()]
        self.max_inputs = int(opts.get("max_inputs_per_tool", 50))
        self.job_timeout = int(opts.get("job_timeout", 3600))
        self.direct_root = bool(opts.get("direct_root", False))
        self.sem = asyncio.Semaphore(self.concurrency)
        self.resume_event = asyncio.Event()
        self.resume_event.set()
        self.stopped = False
        self.status = "pending"
        self.procs: dict[int, asyncio.subprocess.Process] = {}
        self.jobs: dict[int, dict] = {}
        self.assets = Assets()
        self._seed_assets()
        self.task: asyncio.Task | None = None

    # ------------------------------------------------------------------ utils
    def emit(self, ev: dict) -> None:
        hub.publish(self.channel, ev)

    def log(self, line: str, job_id: int | None = None) -> None:
        self.emit({"type": "log", "job_id": job_id, "line": line[:4000], "ts": time.time()})

    def _seed_assets(self) -> None:
        a = self.assets
        for t in self.targets:
            ty = t["type"]
            if ty == "domain":
                a.root_domains.add(t["host"])
                a.subdomains.add(t["host"])
            elif ty == "url":
                a.target_urls.add(t["input"].rstrip("/"))
                if t.get("root_domain"):
                    a.root_domains.add(t["host"])
                    a.subdomains.add(t["host"])
                else:
                    a.ips.add(t["host"])
            elif ty == "ip":
                a.ips.add(t["host"])
            elif ty == "cidr":
                a.cidrs.add(t["host"])
            elif ty == "org_keyword":
                a.orgs.add(t["host"])

    # ------------------------------------------------------- input resolution
    def _hosts(self) -> list[str]:
        return sorted(self.assets.subdomains | self.assets.ips)

    def _urls(self) -> list[str]:
        a = self.assets
        urls = set(a.urls) | set(a.target_urls)
        if not urls:  # no probing results -> derive directly from targets
            for h in sorted(a.subdomains | a.ips):
                ports = a.hostports.get(h, set())
                web = sorted(p for p in ports if p in WEB_PORTS)
                if web:
                    for p in web:
                        scheme = "https" if p in (443, 8443, 9443) else "http"
                        urls.add(f"{scheme}://{h}" + ("" if p in (80, 443) else f":{p}"))
                else:
                    urls.add(f"https://{h}")
        return sorted(urls)

    def _tls_hosts(self) -> list[tuple[str, int]]:
        out = set()
        for u in self._urls():
            p = urlparse(u)
            if p.scheme == "https" and p.hostname:
                out.add((p.hostname, p.port or 443))
        for h, ports in self.assets.hostports.items():
            for port in ports:
                if port in (443, 8443, 9443, 993, 995, 465, 636):
                    out.add((h, port))
        return sorted(out)

    def resolve_inputs(self, tool: dict) -> list[dict]:
        """Return a list of variable dicts (one per job) for the tool."""
        a = self.assets
        consumes = tool.get("consumes", "host")
        items: list[dict] = []

        def single(values):
            return [{"target": v, "host": _host_of(v)} for v in values]

        if consumes == "domain":
            items = single(sorted(a.root_domains))
        elif consumes == "host_names":
            items = single(sorted(a.subdomains))
        elif consumes == "host":
            items = single(self._hosts())
        elif consumes == "web_hosts":
            vals = set(a.target_urls) | a.subdomains | a.ips | a.cidrs
            for h, ports in a.hostports.items():
                vals |= {f"{h}:{p}" for p in ports if p not in (22, 25, 53, 445, 139, 3389)}
            items = single(sorted(vals))
        elif consumes == "ip":
            items = single(sorted(a.ips))
        elif consumes == "cidr":
            items = single(sorted(a.cidrs))
        elif consumes == "cidr_or_ip":
            items = single(sorted(a.cidrs) + sorted(i for i in a.ips if not any(
                _ip_in(i, c) for c in a.cidrs)))
        elif consumes == "ip_or_domain":
            items = single(sorted(a.ips) + sorted(a.root_domains))
        elif consumes == "host_ports":
            hosts = sorted(a.hostports) or self._hosts() or sorted(a.cidrs)
            for h in hosts:
                ports = sorted(a.hostports.get(h, []))
                items.append({"target": h, "host": h, "ports": ",".join(map(str, ports)),
                              "ports_args": ["-p", ",".join(map(str, ports))] if ports
                              else (tool.get("default_ports_args") or "").split()})
        elif consumes == "url":
            items = single(self._urls())
        elif consumes == "endpoints":
            eps = sorted(e for e in a.endpoints if "?" in e) or self._urls()
            items = single(eps)
        elif consumes in ("tls_hosts", "tls_hosts_split"):
            pairs = self._tls_hosts() or [(h, 443) for h in sorted(a.subdomains | a.ips)]
            items = [{"target": f"{h}:{p}", "host": h, "port": str(p)} for h, p in pairs]
        elif consumes == "keyword":
            kws = set(a.orgs) | {d.split(".")[0] for d in a.root_domains}
            items = single(sorted(kws))
        elif consumes == "org":
            items = single(sorted(a.orgs) or sorted(a.root_domains))
        elif consumes == "none":
            first = self.targets[0]["input"] if self.targets else ""
            items = [{"target": first, "host": _host_of(first)}]

        if tool.get("input_mode") == "list":
            values = [i["target"] for i in items]
            if not values:
                return []
            return [{"target": values[0], "host": items[0].get("host", ""), "_list": values}]
        if len(items) > self.max_inputs:
            self.log(f"[!] {tool['id']}: {len(items)} inputs, capped at {self.max_inputs} "
                     f"(raise 'max inputs per tool' to scan more)")
            items = items[: self.max_inputs]
        return items

    # ---------------------------------------------------------- job building
    def build_job(self, tool: dict, cfg: dict, inp: dict, idx: int) -> dict:
        tid = tool["id"]
        status = tool_manager.get_status(tid)
        out_dir = self.dir
        output_file = out_dir / f"{tid}_{idx}.out"
        variables: dict[str, Any] = {
            "target": inp.get("target", ""), "host": inp.get("host", ""),
            "port": inp.get("port", ""), "ports": inp.get("ports", ""),
            "ports_args": inp.get("ports_args", (tool.get("default_ports_args") or "").split()),
            "output_file": str(output_file), "output_dir": str(out_dir),
            "proxy": self.proxy, "bin": status.get("path") or ((tool.get("check") or {}).get(
                "binary_candidates") or [tid])[0],
            "root_domain": root_domain(inp.get("host", "")) if inp.get("host") and not _is_ip(inp.get("host", "")) else inp.get("host", ""),
            "threads": str(SPEED_DEFAULTS[self.speed]["threads"]),
            "rate": str(SPEED_DEFAULTS[self.speed]["rate"]),
            "input_file": "",
        }
        if "_list" in inp:
            lf = out_dir / f"{tid}_{idx}.input.txt"
            lf.write_text("\n".join(inp["_list"]) + "\n")
            variables["input_file"] = str(lf)
            variables["target"] = str(lf)

        # wordlist
        wl = tool.get("wordlist")
        wl_path = None
        if wl:
            sel = cfg.get("wordlist_id") or "default"
            if sel != "default":
                wl_path = wordlist_manager.get_path(sel)
            elif not wl.get("has_native_default"):
                wl_path = wordlist_manager.resolve_app_default(wl.get("app_default_id"))
            variables["wordlist"] = wl_path or ""
            variables["wordlist_args"] = (render_template(wl["flag_template"], {"wordlist": wl_path})
                                          if wl_path else [])
        auto_args: list[str] = []
        speed = (tool.get("speed") or {}).get(self.speed, "")
        variables["speed_args"] = speed.split()
        variables["proxy_args"] = render_template(tool["proxy_args"], {"proxy": self.proxy}) \
            if self.proxy and tool.get("proxy_args") else []
        hdr: list[str] = []
        if tool.get("header_args"):
            for h in self.headers:
                hdr += render_template(tool["header_args"], {"header": h})
        variables["header_args"] = hdr

        mode = cfg.get("mode", "default")
        parser = tool.get("parser", "raw_text")
        warning = None
        shell = False
        template = tool["command_template"]
        if mode == "custom" and cfg.get("command"):
            template = cfg["command"]
            parser, warning = parsers.effective_parser(parser, template)
            shell = bool(cfg.get("shell"))
        else:
            auto_args = variables["speed_args"] + variables["proxy_args"] + variables["header_args"]

        extra = cfg.get("extra_flags", "") if mode in ("extra", "default") else ""
        if shell:
            cmd_str = render_shell(template, variables)
            argv = ["bash", "-c", cmd_str]
            display = cmd_str
        else:
            if mode == "custom" and has_shell_meta(template) and not template.lstrip().startswith("bash -c"):
                warning = (warning or "") + " Shell metacharacters detected but 'Enable Shell / Pipes' " \
                                            "is off - they will be passed literally."
            argv = render_template(template, variables) + auto_args
            if extra.strip():
                import shlex
                argv += shlex.split(extra)
            display = preview(argv)
        if tool.get("requires_root") and os.geteuid() != 0:
            argv = ["sudo", "-n"] + argv
            display = "sudo -n " + display
        return {"tool_id": tid, "argv": argv, "display": display, "parser": parser,
                "warning": warning, "output_file": str(output_file),
                "ctx": {"target": inp.get("target", ""), "output_dir": str(out_dir)},
                "wordlist_missing": bool(wl and not wl.get("has_native_default") and not wl_path)}

    # ------------------------------------------------------------- pipeline
    async def run(self) -> None:
        self.status = "running"
        await database.execute("UPDATE scans SET status='running' WHERE id=?", (self.id,))
        self.emit({"type": "scan", "status": "running"})
        tool_cfgs = {c["id"]: c for c in self.req["tools"]}
        tools = [registry.get(tid) for tid in tool_cfgs]
        tools = [t for t in tools if t]
        phases = sorted({t["phase_order"] for t in tools})
        try:
            for ph in phases:
                if self.stopped:
                    break
                self.emit({"type": "phase", "phase": ph, "name": PHASE_NAMES.get(ph, str(ph))})
                self.log(f"===== Phase {ph}: {PHASE_NAMES.get(ph, '')} =====")
                # within a phase, tools that feed others in the same phase run first
                # (e.g. naabu -> nmap, dnsx -> httpx): split into sub-stages
                stage_tools = [t for t in tools if t["phase_order"] == ph]
                for stage in _substages(stage_tools):
                    if self.stopped:
                        break
                    jobs = []
                    for t in stage:
                        jobs.extend(await self._prepare_tool_jobs(t, tool_cfgs[t["id"]]))
                    await asyncio.gather(*(self._run_job(j) for j in jobs))
            final = "stopped" if self.stopped else "completed"
        except Exception as e:  # noqa: BLE001
            self.log(f"[!] Orchestrator error: {e!r}")
            final = "failed"
        self.status = final
        await database.execute("UPDATE scans SET status=?, finished_at=datetime('now') WHERE id=?",
                               (final, self.id))
        self.emit({"type": "scan", "status": final, "assets": self.assets.summary()})

    async def _prepare_tool_jobs(self, tool: dict, cfg: dict) -> list[dict]:
        st = tool_manager.get_status(tool["id"])
        if st.get("state") not in ("ready", "needs_setup") and not tool.get("custom"):
            self.log(f"[-] Skipping {tool['name']}: not installed")
            return []
        inputs = self.resolve_inputs(tool)
        if not inputs:
            self.log(f"[-] Skipping {tool['name']}: no compatible inputs ({tool.get('consumes')})")
            return []
        jobs = []
        for i, inp in enumerate(inputs):
            j = self.build_job(tool, cfg, inp, i)
            j["phase"] = tool["phase_order"]
            j["id"] = await database.execute(
                "INSERT INTO jobs (scan_id, tool_id, phase, command, parser, status, output_file, log_file) "
                "VALUES (?,?,?,?,?, 'queued', ?, ?)",
                (self.id, tool["id"], j["phase"], j["display"], j["parser"], j["output_file"],
                 j["output_file"] + ".log"))
            self.emit({"type": "job", "job": _pub(j, "queued")})
            if j["warning"]:
                self.log(f"[!] {tool['name']}: {j['warning']}", j["id"])
            if j["wordlist_missing"]:
                self.log(f"[!] {tool['name']}: default wordlist not found; download the Essential Lite Pack", j["id"])
            jobs.append(j)
        return jobs

    async def _run_job(self, job: dict) -> None:
        async with self.sem:
            await self.resume_event.wait()
            if self.stopped:
                await self._finish_job(job, "skipped", None)
                return
            await database.execute("UPDATE jobs SET status='running', started_at=datetime('now') WHERE id=?",
                                   (job["id"],))
            self.emit({"type": "job", "job": _pub(job, "running")})
            self.log(f"$ {job['display']}", job["id"])
            log_path = Path(job["output_file"] + ".log")
            stdout_buf: list[str] = []
            rc = None
            try:
                proc = await asyncio.create_subprocess_exec(
                    *job["argv"], stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
                    stdin=asyncio.subprocess.DEVNULL, env=tool_env(), cwd=str(self.dir),
                    start_new_session=True)  # own process group -> killpg-safe
            except FileNotFoundError as e:
                self.log(f"[!] {e}", job["id"])
                await self._finish_job(job, "failed", 127)
                return
            self.procs[job["id"]] = proc
            self.jobs[job["id"]] = job
            try:
                with open(log_path, "w", encoding="utf-8") as lf:
                    async def pump():
                        assert proc.stdout
                        async for raw in proc.stdout:
                            line = raw.decode(errors="replace").rstrip("\n")
                            lf.write(line + "\n")
                            if len(stdout_buf) < 200_000:
                                stdout_buf.append(line)
                            self.log(line, job["id"])
                    await asyncio.wait_for(pump(), timeout=self.job_timeout)
                rc = await proc.wait()
            except asyncio.TimeoutError:
                self.log(f"[!] Timeout after {self.job_timeout}s - killing process group", job["id"])
                _killpg(proc, signal.SIGKILL)
                rc = await proc.wait()
            finally:
                self.procs.pop(job["id"], None)
            killed = job.get("killed") or self.stopped
            status = "killed" if killed else ("completed" if rc == 0 else "failed")
            # parse even on non-zero exit (many tools exit 1 with partial results)
            out_path = Path(job["output_file"])
            findings = parsers.parse(job["parser"], out_path if out_path.exists() else None,
                                     "\n".join(stdout_buf), job["ctx"])
            n = await self._ingest(job, findings)
            self.log(f"[+] {job['tool_id']} finished (rc={rc}) - {n} structured results", job["id"])
            await self._finish_job(job, status, rc)

    async def _finish_job(self, job: dict, status: str, rc: int | None) -> None:
        await database.execute("UPDATE jobs SET status=?, exit_code=?, finished_at=datetime('now') WHERE id=?",
                               (status, rc, job["id"]))
        self.emit({"type": "job", "job": _pub(job, status, rc)})
        self.emit({"type": "assets", "assets": self.assets.summary()})

    async def _ingest(self, job: dict, findings: list[dict]) -> int:
        a = self.assets
        for f in findings:
            k, v, host = f["kind"], f["value"], f.get("host", "")
            in_scope = True
            if k in ("subdomain", "url", "endpoint", "directory", "port", "screenshot"):
                in_scope = self.scope.host_in_scope(host) or host in a.ips
            elif k == "ip":
                in_scope = self.scope.host_in_scope(v) or self.scope.host_in_scope(
                    f["data"].get("from_host", ""))
            if not in_scope:
                f["data"]["out_of_scope"] = True
                continue_chain = False
            else:
                continue_chain = True
            if not continue_chain:
                continue
            if k == "subdomain":
                a.subdomains.add(v)
            elif k == "ip":
                a.ips.add(v)
            elif k == "port":
                a.hostports.setdefault(host, set()).add(int(f["data"].get("port", 0)))
            elif k == "url":
                a.urls.add(v.rstrip("/"))
            elif k == "endpoint":
                a.endpoints.add(v)
            elif k == "tech":
                a.techs.add(str(f["data"].get("tech", "")))
        await database.add_findings(self.id, job["id"], job["tool_id"], findings)
        return len(findings)

    # ------------------------------------------------------------ controls
    def pause(self) -> None:
        if self.status != "running":
            return
        self.resume_event.clear()
        for p in self.procs.values():
            _killpg(p, signal.SIGSTOP)
        self.status = "paused"
        self.emit({"type": "scan", "status": "paused"})

    def resume(self) -> None:
        if self.status != "paused":
            return
        for p in self.procs.values():
            _killpg(p, signal.SIGCONT)
        self.resume_event.set()
        self.status = "running"
        self.emit({"type": "scan", "status": "running"})

    async def stop(self) -> None:
        self.stopped = True
        self.resume_event.set()
        procs = list(self.procs.values())
        for p in procs:
            _killpg(p, signal.SIGCONT)
            _killpg(p, signal.SIGTERM)
        await asyncio.sleep(3)
        for p in procs:
            if p.returncode is None:
                _killpg(p, signal.SIGKILL)
        self.log("[!] Scan stopped by user - all process groups terminated")

    def kill_job(self, job_id: int) -> bool:
        p = self.procs.get(job_id)
        if not p:
            return False
        if job_id in self.jobs:
            self.jobs[job_id]["killed"] = True
        self.log(f"[!] Job {job_id} killed by user (process group SIGKILL)", job_id)
        _killpg(p, signal.SIGCONT)
        _killpg(p, signal.SIGKILL)
        return True


def _substages(tools: list[dict]) -> list[list[dict]]:
    """Order tools inside a phase so that producers run before consumers."""
    feeders = {"port": ["host_ports", "web_hosts", "url", "tls_hosts", "tls_hosts_split"],
               "subdomain": ["host_names", "host", "web_hosts", "host_ports", "url", "ip"],
               "ip": ["ip", "host", "web_hosts", "host_ports", "cidr_or_ip"],
               "url": ["url", "endpoints", "tls_hosts", "tls_hosts_split"],
               "endpoint": ["endpoints"]}
    remaining = list(tools)
    stages: list[list[dict]] = []
    while remaining:
        stage = []
        for t in remaining:
            blockers = [o for o in remaining if o is not t and any(
                t.get("consumes") in feeders.get(p, []) for p in o.get("produces", []))
                and not any(o.get("consumes") in feeders.get(p, []) for p in t.get("produces", []))]
            if not blockers:
                stage.append(t)
        if not stage:  # cycle -> run the rest together
            stage = remaining
        stages.append(stage)
        remaining = [t for t in remaining if t not in stage]
    return stages


def _killpg(proc: asyncio.subprocess.Process, sig: int) -> None:
    if proc.returncode is not None:
        return
    try:
        os.killpg(os.getpgid(proc.pid), sig)
    except (ProcessLookupError, PermissionError):
        pass


def _pub(job: dict, status: str, rc: int | None = None) -> dict:
    return {"id": job["id"], "tool_id": job["tool_id"], "phase": job["phase"],
            "command": job["display"], "parser": job["parser"], "status": status,
            "exit_code": rc, "warning": job.get("warning")}


def _host_of(v: str) -> str:
    if "://" in v:
        return urlparse(v).hostname or ""
    if re.match(r"^[\w.\-]+:\d+$", v):
        return v.rsplit(":", 1)[0]
    return v


def _is_ip(v: str) -> bool:
    try:
        ipaddress.ip_address(v)
        return True
    except ValueError:
        return False


def _ip_in(ip: str, cidr: str) -> bool:
    try:
        return ipaddress.ip_address(ip) in ipaddress.ip_network(cidr, strict=False)
    except ValueError:
        return False


class Orchestrator:
    def __init__(self):
        self.runs: dict[int, ScanRun] = {}

    async def start(self, req: dict) -> int:
        project_id = req["project_id"]
        scan_id = await database.execute(
            "INSERT INTO scans (project_id, name, targets, scope, options, status) VALUES (?,?,?,?,?, 'pending')",
            (project_id, req.get("name", ""), json.dumps(req["targets"]), json.dumps(req.get("scope", [])),
             json.dumps({**req.get("options", {}), "tools": req["tools"]})))
        run = ScanRun(scan_id, req)
        self.runs[scan_id] = run
        run.task = asyncio.create_task(run.run())
        return scan_id

    def get(self, scan_id: int) -> ScanRun | None:
        return self.runs.get(scan_id)

    def preview(self, req: dict) -> list[dict]:
        """Dry-run: resolve commands for the current request without executing."""
        run = ScanRun.__new__(ScanRun)
        ScanRun.__init__(run, 0, req)
        out = []
        for c in req["tools"]:
            tool = registry.get(c["id"])
            if not tool:
                continue
            inputs = run.resolve_inputs(tool) or [{"target": "<from upstream>", "host": "<host>",
                                                    "_list": ["<from upstream>"]}
                                                   if tool.get("input_mode") == "list" else
                                                   {"target": "<from upstream>", "host": "<host>"}]
            j = run.build_job(tool, c, inputs[0], 0)
            out.append({"tool_id": tool["id"], "command": j["display"], "parser": j["parser"],
                        "warning": j["warning"], "inputs": len(inputs)})
        return out

    async def shutdown(self) -> None:
        for r in self.runs.values():
            if r.status in ("running", "paused"):
                await r.stop()


orchestrator = Orchestrator()
