"""ReconForge - FastAPI entry point.

Security model (localhost-only):
  * bound to 127.0.0.1 only
  * random session token generated on every launch, required as X-Auth-Token
    on REST calls and as ?token= on WebSocket / file URLs
  * Host / Origin headers must be localhost / 127.0.0.1
"""
from __future__ import annotations

import asyncio
import json
import os
import re
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import psutil
import uvicorn
from fastapi import FastAPI, File, HTTPException, Query, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, PlainTextResponse, Response
from pydantic import BaseModel, Field

sys.path.insert(0, str(Path(__file__).resolve().parent))

from core import exporter, parsers, security  # noqa: E402
from core.classifier import classify  # noqa: E402
from core.hub import hub  # noqa: E402
from core.orchestrator import SCANS_DIR, orchestrator  # noqa: E402
from core.registry import public_categories, registry  # noqa: E402
from core.tool_manager import tool_manager, which  # noqa: E402
from core.wordlist_manager import wordlist_manager  # noqa: E402
from db import database  # noqa: E402
from db.database import DATA_DIR  # noqa: E402

HOST = "127.0.0.1"
PORT = int(os.environ.get("RF_PORT", "8000"))
security.FRONTEND_PORT = int(os.environ.get("RF_FRONTEND_PORT", "3000"))
TOKEN_FILE = DATA_DIR / ".session_token"
ALLOWED_CONSUMES = {"domain", "host_names", "host", "web_hosts", "ip", "cidr", "cidr_or_ip",
                    "ip_or_domain", "host_ports", "url", "endpoints", "tls_hosts", "keyword",
                    "org", "none"}
VALID_PHASES = {1, 2, 3, 4, "internal"}


# --------------------------------------------------------------------------
# Lifespan
# --------------------------------------------------------------------------
@asynccontextmanager
async def lifespan(app: FastAPI):
    await database.init_db()
    # scans that were running when the app died can never resume
    await database.execute("UPDATE scans SET status='interrupted' WHERE status IN ('running','paused','pending')")
    await database.execute("UPDATE jobs SET status='killed' WHERE status IN ('running','queued')")
    await registry.load_custom()
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    TOKEN_FILE.write_text(security.SESSION_TOKEN)
    os.chmod(TOKEN_FILE, 0o600)
    fe = security.FRONTEND_PORT
    bar = "=" * 72
    print(f"\n{bar}\n  ReconForge backend listening on http://{HOST}:{PORT}\n"
          f"  Open the UI:  http://127.0.0.1:{fe}/?token={security.SESSION_TOKEN}\n{bar}\n", flush=True)

    async def warmup():
        await wordlist_manager.scan()
        await tool_manager.scan()
    asyncio.create_task(warmup())
    yield
    await orchestrator.shutdown()
    TOKEN_FILE.unlink(missing_ok=True)


app = FastAPI(title="ReconForge", version="1.0.0", lifespan=lifespan,
              docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(security.LocalSecurityMiddleware, backend_port=PORT)
# CORS is outermost so even 401/403 responses carry CORS headers the UI can read
app.add_middleware(CORSMiddleware, allow_origins=sorted(security.allowed_origins(PORT)),
                   allow_methods=["*"], allow_headers=["X-Auth-Token", "Content-Type"],
                   allow_credentials=False)


def _err(status: int, msg: str):
    raise HTTPException(status_code=status, detail=msg)


# --------------------------------------------------------------------------
# Health / system
# --------------------------------------------------------------------------
@app.get("/api/health")
async def health():
    return {"ok": True}


@app.get("/api/auth/check")
async def auth_check():
    return {"ok": True}


@app.get("/api/system")
async def system():
    vm = psutil.virtual_memory()
    running = sum(len(r.procs) for r in orchestrator.runs.values())
    return {"cpu_percent": psutil.cpu_percent(interval=None), "cpu_count": psutil.cpu_count(),
            "mem_percent": vm.percent, "mem_total_gb": round(vm.total / 1e9, 1),
            "running_jobs": running, "euid": os.geteuid(),
            "load_avg": list(os.getloadavg()) if hasattr(os, "getloadavg") else []}


# --------------------------------------------------------------------------
# Registry & tool manager
# --------------------------------------------------------------------------
def _tool_public(t: dict) -> dict:
    st = tool_manager.get_status(t["id"])
    out = {k: v for k, v in t.items() if k not in ("install",)}
    inst = t.get("install") or {}
    out["install"] = {k: inst.get(k) for k in ("method", "requires_sudo", "estimated_size_mb", "command")}
    out["status"] = st
    wl = t.get("wordlist")
    if wl:
        out["wordlist"] = {**wl, "app_default_label": wordlist_manager.app_default_label(wl.get("app_default_id")),
                           "app_default_path": wordlist_manager.resolve_app_default(wl.get("app_default_id"))}
    return out


def _pack_tools(pack: dict) -> list[str]:
    if pack.get("tools") == "*":
        return sorted(registry.builtin)
    return [t for t in pack.get("tools", []) if t in registry.builtin]


@app.get("/api/registry")
async def get_registry():
    presets = registry.presets
    return {
        "categories": public_categories(),
        "tools": [_tool_public(t) for t in registry.tools.values()],
        "presets": presets.get("presets", []),
        "packs": [{**p, "tools": _pack_tools(p)} for p in presets.get("packs", [])],
        "parsers": sorted(parsers.PARSERS),
        "last_tool_scan": tool_manager.last_scan,
    }


@app.post("/api/registry/reload")
async def reload_registry():
    registry.reload()
    await registry.load_custom()
    await tool_manager.scan()
    return {"ok": True, "tools": len(registry.tools)}


@app.get("/api/tools/status")
async def tools_status():
    return {"status": tool_manager.status, "last_scan": tool_manager.last_scan,
            "install": tool_manager.install_state}


class ToolIds(BaseModel):
    tool_ids: list[str] = Field(default_factory=list)


@app.post("/api/tools/rescan")
async def tools_rescan(body: ToolIds | None = None):
    await wordlist_manager.scan()
    await tool_manager.scan(body.tool_ids if body and body.tool_ids else None)
    return {"status": tool_manager.status, "last_scan": tool_manager.last_scan}


@app.post("/api/tools/install/plan")
async def install_plan(body: ToolIds):
    return {"plan": tool_manager.install_plan(body.tool_ids)}


@app.post("/api/tools/install")
async def install(body: ToolIds):
    res = await tool_manager.start_install(body.tool_ids)
    if res.get("error"):
        _err(409, res["error"])
    return res


@app.post("/api/tools/install/cancel")
async def install_cancel():
    await tool_manager.cancel_install()
    return {"ok": True}


@app.post("/api/tools/install-script", response_class=PlainTextResponse)
async def install_script(body: ToolIds):
    return tool_manager.install_script(body.tool_ids)


@app.post("/api/tools/{tool_id}/setup")
async def tool_setup(tool_id: str):
    res = await tool_manager.run_setup_action(tool_id)
    if res.get("error"):
        _err(400, res["error"] + (f": {res['hint']}" if res.get("hint") else ""))
    return res


# --------------------------------------------------------------------------
# Classifier
# --------------------------------------------------------------------------
class ClassifyBody(BaseModel):
    targets: list[str]


@app.post("/api/classify")
async def classify_targets(body: ClassifyBody):
    return {"results": [classify(t) for t in body.targets if t.strip()]}


# --------------------------------------------------------------------------
# Custom tools & profiles
# --------------------------------------------------------------------------
class CustomTool(BaseModel):
    name: str
    category: int
    phase: int | str = 3
    description: str = ""
    command_template: str
    binary: str = ""
    input_types: list[str] = Field(default_factory=lambda: ["domain"])
    consumes: str = "host"
    input_mode: str = "single"
    parser: str = "raw_text"
    produces: list[str] = Field(default_factory=list)
    noise: str = "medium"
    load: str = "medium"
    overlap_group: str | None = None
    overlap_type: str = "complementary"


@app.get("/api/custom-tools")
async def list_custom_tools():
    return {"tools": [_tool_public(t) for t in registry.custom.values()]}


@app.post("/api/custom-tools")
async def create_custom_tool(body: CustomTool):
    if not 1 <= body.category <= 12:
        _err(400, "category must be 1-12")
    phase: int | str = body.phase
    if isinstance(phase, str) and phase.isdigit():
        phase = int(phase)
    if phase not in VALID_PHASES:
        _err(400, "phase must be 1-4 or 'internal'")
    if body.consumes not in ALLOWED_CONSUMES:
        _err(400, f"consumes must be one of {sorted(ALLOWED_CONSUMES)}")
    if body.parser not in parsers.PARSERS:
        _err(400, "unknown parser")
    if not body.command_template.strip():
        _err(400, "command_template required")
    slug = re.sub(r"[^a-z0-9]+", "_", body.name.lower()).strip("_")[:40]
    if not slug:
        _err(400, "invalid name")
    tid = f"custom_{slug}"
    if tid in registry.builtin:
        _err(409, "id collides with a built-in tool")
    import shlex
    try:
        first = shlex.split(body.command_template)[0]
    except (ValueError, IndexError):
        _err(400, "command_template could not be parsed")
    binary = body.binary.strip() or first
    definition = {
        "id": tid, "name": body.name.strip(), "category": body.category, "phase": phase,
        "description": body.description, "command_template": body.command_template,
        "input_types": body.input_types, "consumes": body.consumes,
        "input_mode": "list" if body.input_mode == "list" else "single",
        "parser": body.parser, "produces": body.produces, "noise": body.noise, "load": body.load,
        "overlap_group": body.overlap_group or None, "overlap_type": body.overlap_type,
        "check": {"binary_candidates": [binary] if "{{" not in binary else []},
        "install": {"method": None, "command": ""},  # custom tools never get install commands
    }
    await database.execute("INSERT OR REPLACE INTO custom_tools (id, definition) VALUES (?, ?)",
                           (tid, json.dumps(definition)))
    await registry.load_custom()
    await tool_manager.scan([tid])
    return _tool_public(registry.get(tid))


@app.delete("/api/custom-tools/{tool_id}")
async def delete_custom_tool(tool_id: str):
    await database.execute("DELETE FROM custom_tools WHERE id=?", (tool_id,))
    await registry.load_custom()
    tool_manager.status.pop(tool_id, None)
    return {"ok": True}


class Profile(BaseModel):
    tool_id: str
    name: str
    mode: str = "extra"
    extra_flags: str = ""
    command: str = ""
    shell: bool = False


@app.get("/api/profiles")
async def list_profiles(tool_id: str | None = None):
    if tool_id:
        rows = await database.fetch_all("SELECT * FROM custom_profiles WHERE tool_id=? ORDER BY name", (tool_id,))
    else:
        rows = await database.fetch_all("SELECT * FROM custom_profiles ORDER BY tool_id, name")
    return {"profiles": rows}


@app.post("/api/profiles")
async def save_profile(body: Profile):
    if not registry.get(body.tool_id):
        _err(404, "unknown tool")
    if body.mode not in ("extra", "custom"):
        _err(400, "mode must be extra|custom")
    await database.execute(
        "INSERT INTO custom_profiles (tool_id, name, mode, extra_flags, command, shell) VALUES (?,?,?,?,?,?) "
        "ON CONFLICT(tool_id, name) DO UPDATE SET mode=excluded.mode, extra_flags=excluded.extra_flags, "
        "command=excluded.command, shell=excluded.shell",
        (body.tool_id, body.name.strip()[:60], body.mode, body.extra_flags, body.command, int(body.shell)))
    return {"ok": True}


@app.delete("/api/profiles/{profile_id}")
async def delete_profile(profile_id: int):
    await database.execute("DELETE FROM custom_profiles WHERE id=?", (profile_id,))
    return {"ok": True}


# --------------------------------------------------------------------------
# Wordlists
# --------------------------------------------------------------------------
@app.get("/api/wordlists")
async def list_wordlists(type: str | None = None, format: str | None = None):  # noqa: A002
    return {"wordlists": wordlist_manager.list(type, format), "scanning": wordlist_manager.scanning,
            "packs": wordlist_manager.cfg.get("packs", []),
            "app_defaults": {k: {"label": v.get("label"), "type": v.get("type"),
                                 "path": wordlist_manager.resolve_app_default(k)}
                             for k, v in wordlist_manager.cfg.get("app_defaults", {}).items()},
            "download": wordlist_manager.download_state}


@app.post("/api/wordlists/rescan")
async def rescan_wordlists():
    await wordlist_manager.scan()
    return {"count": len(wordlist_manager.items)}


class PackBody(BaseModel):
    pack_id: str
    method: str = "git"


@app.post("/api/wordlists/download")
async def download_pack(body: PackBody):
    if body.method not in ("git", "apt"):
        _err(400, "method must be git|apt")
    res = await wordlist_manager.download_pack(body.pack_id, body.method)
    if res.get("error"):
        _err(409, res["error"])
    return res


MAX_UPLOAD = 200 * 1024 * 1024


@app.post("/api/wordlists/upload")
async def upload_wordlist(file: UploadFile = File(...)):
    data = await file.read(MAX_UPLOAD + 1)
    if len(data) > MAX_UPLOAD:
        _err(413, "file too large (max 200 MB)")
    if b"\x00" in data[:8192] and not (file.filename or "").endswith(".kite"):
        _err(400, "binary file rejected - upload a plain-text wordlist")
    return await wordlist_manager.save_upload(file.filename or "upload.txt", data)


@app.delete("/api/wordlists/{wid}")
async def delete_wordlist(wid: str):
    if not await wordlist_manager.delete_custom(wid):
        _err(400, "only custom uploads can be deleted")
    return {"ok": True}


@app.get("/api/wordlists/hints")
async def wordlist_hints(project_id: int | None = None, scan_id: int | None = None):
    if scan_id:
        rows = await database.fetch_all("SELECT data FROM findings WHERE scan_id=? AND kind='tech'", (scan_id,))
    elif project_id:
        rows = await database.fetch_all(
            "SELECT f.data FROM findings f JOIN scans s ON s.id=f.scan_id WHERE s.project_id=? AND f.kind='tech'",
            (project_id,))
    else:
        rows = []
    techs = sorted({json.loads(r["data"]).get("tech", "") for r in rows} - {""})
    return {"techs": techs, "hints": wordlist_manager.tech_hints(techs)}


# --------------------------------------------------------------------------
# Projects
# --------------------------------------------------------------------------
class ProjectBody(BaseModel):
    name: str
    description: str = ""


@app.get("/api/projects")
async def list_projects():
    rows = await database.fetch_all(
        "SELECT p.*, (SELECT COUNT(*) FROM scans s WHERE s.project_id=p.id) AS scan_count, "
        "(SELECT MAX(created_at) FROM scans s WHERE s.project_id=p.id) AS last_scan "
        "FROM projects p ORDER BY p.id DESC")
    return {"projects": rows}


@app.post("/api/projects")
async def create_project(body: ProjectBody):
    name = body.name.strip()[:100]
    if not name:
        _err(400, "name required")
    existing = await database.fetch_one("SELECT * FROM projects WHERE name=?", (name,))
    if existing:
        return existing
    pid = await database.execute("INSERT INTO projects (name, description) VALUES (?,?)", (name, body.description))
    return await database.fetch_one("SELECT * FROM projects WHERE id=?", (pid,))


@app.delete("/api/projects/{project_id}")
async def delete_project(project_id: int):
    scans = await database.fetch_all("SELECT id FROM scans WHERE project_id=?", (project_id,))
    for s in scans:
        run = orchestrator.get(s["id"])
        if run and run.status in ("running", "paused"):
            _err(409, "stop running scans in this project first")
    for s in scans:
        await _delete_scan_rows(s["id"])
    await database.execute("DELETE FROM projects WHERE id=?", (project_id,))
    return {"ok": True}


# --------------------------------------------------------------------------
# Scans
# --------------------------------------------------------------------------
class ToolCfg(BaseModel):
    id: str
    mode: str = "default"          # default | extra | custom
    extra_flags: str = ""
    command: str = ""
    shell: bool = False
    wordlist_id: str = "default"


class ScanOptions(BaseModel):
    speed: str = "normal"
    concurrency: int = 2
    proxy: str = ""
    headers: list[str] = Field(default_factory=list)
    max_inputs_per_tool: int = 50
    job_timeout: int = 3600


class ScanBody(BaseModel):
    project_id: int | None = None
    project_name: str = ""
    name: str = ""
    targets: list[str]
    scope: list[str] = Field(default_factory=list)
    options: ScanOptions = Field(default_factory=ScanOptions)
    tools: list[ToolCfg]


def _validate_scan(body: ScanBody) -> dict:
    targets = [t.strip() for t in body.targets if t.strip()]
    if not targets:
        _err(400, "at least one target required")
    bad = [t for t in targets if classify(t)["type"] == "unknown"]
    if bad:
        _err(400, f"unrecognised target(s): {', '.join(bad[:5])}")
    if not body.tools:
        _err(400, "select at least one tool")
    ids = [c.id for c in body.tools]
    if len(ids) != len(set(ids)):
        _err(400, "each tool may only be selected once")
    for c in body.tools:
        if not registry.get(c.id):
            _err(400, f"unknown tool {c.id}")
        if c.mode not in ("default", "extra", "custom"):
            _err(400, "invalid tool mode")
        if c.mode == "custom" and not c.command.strip():
            _err(400, f"{c.id}: custom mode needs a command")
    if body.options.speed not in ("stealth", "normal", "aggressive"):
        _err(400, "invalid speed profile")
    if body.options.proxy and not re.fullmatch(r"(https?|socks5h?)://[\w.\-]+(:\d+)?/?", body.options.proxy.strip()):
        _err(400, "proxy must look like http://127.0.0.1:8080")
    for h in body.options.headers:
        if "\n" in h or "\r" in h:
            _err(400, "headers may not contain newlines")
    opts = body.options.model_dump()
    opts["concurrency"] = max(1, min(opts["concurrency"], 8))
    opts["max_inputs_per_tool"] = max(1, min(opts["max_inputs_per_tool"], 5000))
    opts["job_timeout"] = max(30, min(opts["job_timeout"], 86400))
    return {"targets": targets, "scope": [s.strip() for s in body.scope if s.strip()],
            "options": opts, "tools": [c.model_dump() for c in body.tools], "name": body.name.strip()}


@app.post("/api/scans/preview")
async def preview_scan(body: ScanBody):
    req = _validate_scan(body)
    try:
        return {"commands": orchestrator.preview(req)}
    except ValueError as e:  # shlex errors from malformed custom commands
        _err(400, f"command parse error: {e}")


class PreviewOne(BaseModel):
    targets: list[str]
    tool: ToolCfg
    options: ScanOptions = Field(default_factory=ScanOptions)


@app.post("/api/scans/preview-tool")
async def preview_tool(body: PreviewOne):
    targets = [t for t in body.targets if t.strip()] or ["example.com"]
    req = {"targets": targets, "scope": [], "options": body.options.model_dump(), "tools": [body.tool.model_dump()]}
    tool = registry.get(body.tool.id)
    if not tool:
        _err(404, "unknown tool")
    try:
        cmds = orchestrator.preview(req)
    except ValueError as e:
        return {"command": "", "error": f"parse error: {e}", "parser": "raw_text", "warning": None}
    c = cmds[0] if cmds else {"command": "", "parser": tool.get("parser"), "warning": None}
    return {**c, "default_parser": tool.get("parser", "raw_text")}


@app.post("/api/scans")
async def start_scan(body: ScanBody):
    req = _validate_scan(body)
    pid = body.project_id
    if not pid:
        name = body.project_name.strip() or req["targets"][0]
        proj = await create_project(ProjectBody(name=name))
        pid = proj["id"]
    elif not await database.fetch_one("SELECT id FROM projects WHERE id=?", (pid,)):
        _err(404, "project not found")
    req["project_id"] = pid
    scan_id = await orchestrator.start(req)
    return {"scan_id": scan_id, "project_id": pid}


@app.get("/api/scans")
async def list_scans(project_id: int | None = None, limit: int = 100):
    sql = ("SELECT s.id, s.project_id, s.name, s.targets, s.status, s.created_at, s.finished_at, p.name AS project, "
           "(SELECT COUNT(*) FROM findings f WHERE f.scan_id=s.id) AS finding_count "
           "FROM scans s JOIN projects p ON p.id=s.project_id")
    params: list[Any] = []
    if project_id:
        sql += " WHERE s.project_id=?"
        params.append(project_id)
    sql += " ORDER BY s.id DESC LIMIT ?"
    params.append(max(1, min(limit, 1000)))
    rows = await database.fetch_all(sql, params)
    for r in rows:
        r["targets"] = json.loads(r["targets"])
        run = orchestrator.get(r["id"])
        if run:
            r["status"] = run.status
    return {"scans": rows}


@app.get("/api/scans/{scan_id}")
async def get_scan(scan_id: int):
    s = await database.fetch_one("SELECT s.*, p.name AS project FROM scans s JOIN projects p ON p.id=s.project_id "
                                 "WHERE s.id=?", (scan_id,))
    if not s:
        _err(404, "scan not found")
    s["targets"] = json.loads(s["targets"])
    s["scope"] = json.loads(s["scope"])
    s["options"] = json.loads(s["options"])
    jobs = await database.fetch_all("SELECT * FROM jobs WHERE scan_id=? ORDER BY id", (scan_id,))
    counts = await database.fetch_all(
        "SELECT kind, COUNT(*) AS n FROM findings WHERE scan_id=? AND data NOT LIKE '%\"out_of_scope\": true%' "
        "GROUP BY kind", (scan_id,))
    sev = await database.fetch_all(
        "SELECT severity, COUNT(*) AS n FROM findings WHERE scan_id=? AND kind IN ('vuln','tls') GROUP BY severity",
        (scan_id,))
    run = orchestrator.get(scan_id)
    if run:
        s["status"] = run.status
        s["assets"] = run.assets.summary()
    return {"scan": s, "jobs": jobs, "counts": {c["kind"]: c["n"] for c in counts},
            "severity": {c["severity"]: c["n"] for c in sev}, "live": bool(run)}


@app.get("/api/scans/{scan_id}/findings")
async def scan_findings(scan_id: int, kind: str | None = None, q: str = "", limit: int = Query(5000, le=50000),
                        include_out_of_scope: bool = False):
    sql = "SELECT id, job_id, tool_id, kind, value, host, severity, data, created_at FROM findings WHERE scan_id=?"
    params: list[Any] = [scan_id]
    if kind:
        kinds = kind.split(",")
        sql += f" AND kind IN ({','.join('?' * len(kinds))})"
        params += kinds
    if q:
        sql += " AND (value LIKE ? OR host LIKE ?)"
        params += [f"%{q}%", f"%{q}%"]
    sql += " ORDER BY kind, host, value LIMIT ?"
    params.append(limit)
    rows = await database.fetch_all(sql, params)
    out = []
    for r in rows:
        r["data"] = json.loads(r["data"] or "{}")
        if r["data"].get("out_of_scope") and not include_out_of_scope:
            continue
        out.append(r)
    return {"findings": out}


@app.post("/api/scans/{scan_id}/pause")
async def pause_scan(scan_id: int):
    run = orchestrator.get(scan_id) or _err(404, "scan is not active")
    run.pause()
    return {"status": run.status}


@app.post("/api/scans/{scan_id}/resume")
async def resume_scan(scan_id: int):
    run = orchestrator.get(scan_id) or _err(404, "scan is not active")
    run.resume()
    return {"status": run.status}


@app.post("/api/scans/{scan_id}/stop")
async def stop_scan(scan_id: int):
    run = orchestrator.get(scan_id) or _err(404, "scan is not active")
    asyncio.create_task(run.stop())
    return {"status": "stopping"}


@app.post("/api/jobs/{job_id}/kill")
async def kill_job(job_id: int):
    job = await database.fetch_one("SELECT scan_id FROM jobs WHERE id=?", (job_id,))
    if not job:
        _err(404, "job not found")
    run = orchestrator.get(job["scan_id"])
    if not run:
        _err(404, "scan is not active")
    ok = run.kill_job(job_id)
    if not ok:
        _err(409, "job is not running")
    return {"ok": True}


def _safe_scan_path(rel: str) -> Path:
    p = (SCANS_DIR / rel).resolve()
    if not str(p).startswith(str(SCANS_DIR.resolve()) + os.sep) or not p.is_file():
        _err(404, "file not found")
    return p


@app.get("/api/jobs/{job_id}/log", response_class=PlainTextResponse)
async def job_log(job_id: int, tail: int = 5000):
    job = await database.fetch_one("SELECT log_file FROM jobs WHERE id=?", (job_id,))
    if not job or not job["log_file"]:
        _err(404, "job not found")
    p = Path(job["log_file"]).resolve()
    if not str(p).startswith(str(SCANS_DIR.resolve())) or not p.exists():
        return ""
    lines = p.read_text(errors="replace").splitlines()
    return "\n".join(lines[-max(1, min(tail, 200000)):])


@app.get("/api/files/{scan_id}/{rel_path:path}")
async def scan_file(scan_id: int, rel_path: str):
    p = _safe_scan_path(f"{scan_id}/{rel_path}")
    if p.suffix.lower() not in (".png", ".jpg", ".jpeg", ".webp", ".txt", ".json", ".xml", ".out", ".log", ".html"):
        _err(403, "file type not served")
    media = None
    if p.suffix.lower() in (".html", ".out", ".log", ".xml"):
        media = "text/plain"  # never render tool output as HTML in our origin
    return FileResponse(p, media_type=media)


@app.get("/api/scans/{scan_id}/export")
async def export_scan(scan_id: int, format: str = "md"):  # noqa: A002
    data = await exporter.collect(scan_id)
    if not data:
        _err(404, "scan not found")
    if format == "json":
        return Response(exporter.to_json(data), media_type="application/json",
                        headers={"Content-Disposition": f'attachment; filename="reconforge_scan_{scan_id}.json"'})
    if format == "csv":
        return Response(exporter.to_csv(data), media_type="text/csv",
                        headers={"Content-Disposition": f'attachment; filename="reconforge_scan_{scan_id}.csv"'})
    if format == "md":
        return Response(exporter.to_markdown(data), media_type="text/markdown",
                        headers={"Content-Disposition": f'attachment; filename="reconforge_scan_{scan_id}.md"'})
    _err(400, "format must be md|csv|json")


async def _delete_scan_rows(scan_id: int) -> None:
    await database.execute("DELETE FROM findings WHERE scan_id=?", (scan_id,))
    await database.execute("DELETE FROM jobs WHERE scan_id=?", (scan_id,))
    await database.execute("DELETE FROM scans WHERE id=?", (scan_id,))
    orchestrator.runs.pop(scan_id, None)
    d = SCANS_DIR / str(scan_id)
    if d.exists():
        import shutil
        await asyncio.to_thread(shutil.rmtree, d, True)


@app.delete("/api/scans/{scan_id}")
async def delete_scan(scan_id: int):
    run = orchestrator.get(scan_id)
    if run and run.status in ("running", "paused"):
        _err(409, "stop the scan first")
    await _delete_scan_rows(scan_id)
    return {"ok": True}


# --------------------------------------------------------------------------
# WebSockets
# --------------------------------------------------------------------------
async def _ws_auth(ws: WebSocket) -> bool:
    headers = {k.lower(): v for k, v in ws.headers.items()}
    ok, _ = security.host_origin_ok(headers, PORT)
    if not ok or not security.check_token(ws.query_params.get("token")):
        await ws.close(code=4401)
        return False
    return True


async def _pump(ws: WebSocket, channel: str, replay: bool = True) -> None:
    if not await _ws_auth(ws):
        return
    await ws.accept()
    q = hub.subscribe(channel, replay=replay)

    async def reader():  # detect client disconnect
        try:
            while True:
                await ws.receive_text()
        except WebSocketDisconnect:
            pass

    rtask = asyncio.create_task(reader())
    try:
        while not rtask.done():
            batch = []
            try:
                ev = await asyncio.wait_for(q.get(), timeout=15)
                batch.append(ev)
                while not q.empty() and len(batch) < 500:
                    batch.append(q.get_nowait())
            except asyncio.TimeoutError:
                await ws.send_text(json.dumps({"type": "ping"}))
                continue
            await ws.send_text(json.dumps({"type": "batch", "events": batch}, default=str))
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        rtask.cancel()
        hub.unsubscribe(channel, q)


@app.websocket("/ws/scan/{scan_id}")
async def ws_scan(ws: WebSocket, scan_id: int):
    await _pump(ws, f"scan:{scan_id}")


@app.websocket("/ws/install")
async def ws_install(ws: WebSocket):
    await _pump(ws, "install", replay=True)


@app.websocket("/ws/wordlists")
async def ws_wordlists(ws: WebSocket):
    await _pump(ws, "wordlists", replay=True)


if __name__ == "__main__":
    if not which("bash"):
        print("[!] bash not found on PATH", file=sys.stderr)
    uvicorn.run(app, host=HOST, port=PORT, log_level=os.environ.get("RF_LOG_LEVEL", "warning"),
                proxy_headers=False, server_header=False)
