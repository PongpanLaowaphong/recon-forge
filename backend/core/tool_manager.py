"""Binary detection, readiness checks and apt/go/pipx/git installer."""
from __future__ import annotations

import asyncio
import os
import re
import shutil
import signal
import time
from pathlib import Path
from typing import Any

from .hub import hub
from .registry import registry

HOME = Path.home()
EXTRA_PATHS = [HOME / "go" / "bin", HOME / ".local" / "bin", HOME / ".cargo" / "bin",
               Path("/usr/local/bin"), Path("/usr/bin"), Path("/usr/sbin"), Path("/sbin"),
               Path("/snap/bin")]


def augmented_path() -> str:
    parts = [str(p) for p in EXTRA_PATHS] + os.environ.get("PATH", "").split(os.pathsep)
    seen, out = set(), []
    for p in parts:
        if p and p not in seen:
            seen.add(p)
            out.append(p)
    return os.pathsep.join(out)


def tool_env() -> dict[str, str]:
    env = dict(os.environ)
    env["PATH"] = augmented_path()
    env.setdefault("GOPATH", str(HOME / "go"))
    env["PIPX_BIN_DIR"] = env.get("PIPX_BIN_DIR", str(HOME / ".local" / "bin"))
    env["NO_COLOR"] = "1"
    return env


def which(name: str) -> str | None:
    return shutil.which(name, path=augmented_path())


async def _run_capture(argv: list[str], timeout: float = 8.0) -> str:
    try:
        proc = await asyncio.create_subprocess_exec(
            *argv, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
            stdin=asyncio.subprocess.DEVNULL, env=tool_env(), start_new_session=True)
        try:
            out, _ = await asyncio.wait_for(proc.communicate(), timeout=timeout)
        except asyncio.TimeoutError:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            return ""
        return out.decode(errors="replace")
    except (FileNotFoundError, PermissionError):
        return ""


class ToolManager:
    def __init__(self):
        self.status: dict[str, dict[str, Any]] = {}
        self.last_scan: float = 0
        self._scan_lock = asyncio.Lock()
        self.install_task: asyncio.Task | None = None
        self.install_proc: asyncio.subprocess.Process | None = None
        self.install_state: dict[str, Any] = {"running": False}
        self._cancel = False

    # ------------------------------------------------------------------ detect
    async def check_tool(self, tool: dict) -> dict[str, Any]:
        chk = tool.get("check") or {}
        result = {"id": tool["id"], "state": "missing", "binary": None, "path": None,
                  "version": "", "issues": [], "setup_action": chk.get("setup_action")}
        for cand in chk.get("binary_candidates") or []:
            path = which(cand)
            if not path:
                continue
            verify = chk.get("verify_cmd")
            if verify:
                argv = verify.replace("{{bin}}", path).split()
                out = await _run_capture(argv)
                pat = chk.get("expected_match")
                if pat and not re.search(pat, out):
                    result["issues"].append(f"'{cand}' found at {path} but failed verification "
                                            f"(wrong package?)")
                    continue
                result["version"] = out.strip().splitlines()[-1][:120] if out.strip() else ""
            result.update(binary=cand, path=path, state="ready")
            break
        if result["state"] != "ready":
            return result
        post = chk.get("post_check_path")
        if post and not Path(os.path.expanduser(post)).exists():
            alt = HOME / ".local" / "nuclei-templates" if "nuclei" in post else None
            if not (alt and alt.exists()):
                result["state"] = "needs_setup"
                result["issues"].append(f"Missing required data: {post}")
        key = chk.get("requires_api_key")
        if key and not os.environ.get(key):
            result["state"] = "needs_setup"
            result["issues"].append(f"Environment variable {key} not set (API key)")
            result["setup_action"] = result["setup_action"] or f"export {key}=..."
        wl = tool.get("wordlist")
        if wl and not wl.get("has_native_default") and wl.get("app_default_id"):
            from .wordlist_manager import wordlist_manager
            if not wordlist_manager.resolve_app_default(wl["app_default_id"]):
                result["state"] = "needs_setup"
                result["issues"].append("Default wordlist missing - download the Essential Lite Pack")
                result["setup_action"] = result["setup_action"] or "wordlist_pack:lite"
        return result

    async def scan(self, tool_ids: list[str] | None = None) -> dict[str, dict]:
        async with self._scan_lock:
            tools = registry.tools
            ids = tool_ids or list(tools)
            sem = asyncio.Semaphore(16)

            async def one(tid):
                async with sem:
                    t = tools.get(tid)
                    if t:
                        self.status[tid] = await self.check_tool(t)
            await asyncio.gather(*(one(t) for t in ids))
            self.last_scan = time.time()
            return self.status

    def get_status(self, tool_id: str) -> dict:
        return self.status.get(tool_id, {"state": "unknown"})

    # ----------------------------------------------------------------- install
    def install_plan(self, tool_ids: list[str]) -> list[dict]:
        """Install commands come ONLY from the registry - never from the client."""
        plan, seen_cmds = [], set()
        for tid in tool_ids:
            tool = registry.builtin.get(tid)  # custom tools cannot define install cmds
            if not tool:
                continue
            inst = tool.get("install") or {}
            cmd = (inst.get("command") or "").strip()
            if not cmd or cmd in seen_cmds:
                continue
            seen_cmds.add(cmd)
            plan.append({"tool_id": tid, "name": tool["name"], "method": inst.get("method"),
                         "requires_sudo": bool(inst.get("requires_sudo")), "command": cmd,
                         "estimated_size_mb": inst.get("estimated_size_mb", 0)})
        return plan

    def install_script(self, tool_ids: list[str]) -> str:
        plan = self.install_plan(tool_ids)
        apt_pkgs: list[str] = []
        other: list[dict] = []
        for p in plan:
            m = re.fullmatch(r"apt-get install -y ([\w.+\- ]+)", p["command"])
            if p["method"] == "apt" and m:
                apt_pkgs.extend(m.group(1).split())
            else:
                other.append(p)
        lines = [
            "#!/usr/bin/env bash",
            "# ReconForge - generated install script",
            "set -u",
            'export PATH="$HOME/go/bin:$HOME/.local/bin:$PATH"',
            "mkdir -p \"$HOME/tools\" \"$HOME/.local/bin\"",
            "",
        ]
        if apt_pkgs:
            lines += ["echo '[*] apt packages'", "sudo apt-get update",
                      f"sudo apt-get install -y {' '.join(sorted(set(apt_pkgs)))}", ""]
        needs = {p["method"] for p in other}
        if "go" in needs:
            lines += ["command -v go >/dev/null || sudo apt-get install -y golang-go"]
        if "pipx" in needs or any("pipx" in p["command"] for p in other):
            lines += ["command -v pipx >/dev/null || sudo apt-get install -y pipx", "pipx ensurepath"]
        for p in other:
            prefix = "sudo " if p["requires_sudo"] else ""
            lines += [f"echo '[*] {p['name']} ({p['method']})'", f"{prefix}bash -c {_sq(p['command'])} || echo '[!] {p['name']} failed'"]
        lines += ["", "echo '[+] Done. Restart ReconForge or click Re-scan in Tool Manager.'"]
        return "\n".join(lines) + "\n"

    async def start_install(self, tool_ids: list[str]) -> dict:
        if self.install_state.get("running"):
            return {"error": "An installation is already running"}
        plan = self.install_plan(tool_ids)
        if not plan:
            return {"error": "Nothing to install"}
        self._cancel = False
        self.install_state = {"running": True, "total": len(plan), "done": 0, "current": None,
                              "results": {}}
        self.install_task = asyncio.create_task(self._install_worker(plan))
        return {"started": True, "plan": plan}

    async def _install_worker(self, plan: list[dict]) -> None:
        ch = "install"
        hub.publish(ch, {"type": "start", "total": len(plan)})
        sudo_ok = await self._sudo_noninteractive()
        apt_updated = False
        for i, step in enumerate(plan):
            if self._cancel:
                break
            self.install_state["current"] = step["tool_id"]
            hub.publish(ch, {"type": "step", "index": i, "tool_id": step["tool_id"], "name": step["name"]})
            if step["requires_sudo"] and not sudo_ok:
                msg = ("sudo requires a password - skipping. Use 'Copy Install Script' and run it "
                       "in a terminal, or configure passwordless sudo for apt.")
                hub.publish(ch, {"type": "log", "line": f"[!] {step['name']}: {msg}"})
                self.install_state["results"][step["tool_id"]] = "skipped_sudo"
                self.install_state["done"] = i + 1
                hub.publish(ch, {"type": "progress", "done": i + 1, "total": len(plan)})
                continue
            if step["method"] == "apt" and not apt_updated:
                await self._stream(["sudo", "-n", "apt-get", "update", "-qq"], ch)
                apt_updated = True
            argv = ["bash", "-c", step["command"]]
            if step["requires_sudo"]:
                argv = ["sudo", "-n", "env", "DEBIAN_FRONTEND=noninteractive"] + argv
            hub.publish(ch, {"type": "log", "line": f"$ {step['command']}"})
            rc = await self._stream(argv, ch)
            self.install_state["results"][step["tool_id"]] = "ok" if rc == 0 else f"failed({rc})"
            self.install_state["done"] = i + 1
            hub.publish(ch, {"type": "progress", "done": i + 1, "total": len(plan),
                             "tool_id": step["tool_id"], "rc": rc})
        await self.scan([p["tool_id"] for p in plan])
        self.install_state["running"] = False
        hub.publish(ch, {"type": "finished", "cancelled": self._cancel,
                         "results": self.install_state["results"]})

    async def _sudo_noninteractive(self) -> bool:
        if os.geteuid() == 0:
            return True
        if not which("sudo"):
            return False
        proc = await asyncio.create_subprocess_exec("sudo", "-n", "true",
                                                    stdout=asyncio.subprocess.DEVNULL,
                                                    stderr=asyncio.subprocess.DEVNULL)
        return (await proc.wait()) == 0

    async def _stream(self, argv: list[str], ch: str) -> int:
        if os.geteuid() == 0 and argv and argv[0] == "sudo":
            argv = argv[2:]  # drop 'sudo -n'
        try:
            proc = await asyncio.create_subprocess_exec(
                *argv, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
                stdin=asyncio.subprocess.DEVNULL, env=tool_env(), start_new_session=True)
        except FileNotFoundError as e:
            hub.publish(ch, {"type": "log", "line": f"[!] {e}"})
            return 127
        self.install_proc = proc
        assert proc.stdout
        async for raw in proc.stdout:
            hub.publish(ch, {"type": "log", "line": raw.decode(errors="replace").rstrip()})
        rc = await proc.wait()
        self.install_proc = None
        return rc

    async def cancel_install(self) -> None:
        self._cancel = True
        if self.install_proc and self.install_proc.returncode is None:
            try:
                os.killpg(self.install_proc.pid, signal.SIGTERM)
            except (ProcessLookupError, PermissionError):
                pass

    async def run_setup_action(self, tool_id: str) -> dict:
        """Run a registry-defined setup action (e.g. nuclei -update-templates)."""
        tool = registry.builtin.get(tool_id)
        if not tool:
            return {"error": "unknown tool"}
        action = (tool.get("check") or {}).get("setup_action")
        if not action or "<" in action:
            return {"error": "This setup step must be done manually", "hint": action}
        if self.install_state.get("running"):
            return {"error": "Installer busy"}
        self.install_state = {"running": True, "total": 1, "done": 0, "current": tool_id, "results": {}}

        async def go():
            hub.publish("install", {"type": "start", "total": 1})
            hub.publish("install", {"type": "log", "line": f"$ {action}"})
            rc = await self._stream(["bash", "-c", action], "install")
            self.install_state.update(running=False, done=1)
            await self.scan([tool_id])
            hub.publish("install", {"type": "finished", "results": {tool_id: "ok" if rc == 0 else f"failed({rc})"}})
        self.install_task = asyncio.create_task(go())
        return {"started": True}


def _sq(s: str) -> str:
    return "'" + s.replace("'", "'\"'\"'") + "'"


tool_manager = ToolManager()
