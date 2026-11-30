"""Wordlist discovery, pack downloads and custom uploads."""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import tarfile
import time
import urllib.request
from pathlib import Path
from typing import Any

from db.database import DATA_DIR
from .hub import hub
from .registry import registry

WL_DIR = DATA_DIR / "wordlists"
CACHE_FILE = DATA_DIR / "wordlist_cache.json"
EXTS = {".txt", ".kite", ".lst", ".list", ".dic", ""}
MAX_FILE_MB = 600


def _expand(p: str) -> str:
    return os.path.expanduser(p.replace("{{data}}", str(DATA_DIR)))


def speed_rating(lines: int) -> str:
    if lines < 10_000:
        return "Fast"
    if lines <= 100_000:
        return "Medium"
    return "Heavy"


def count_lines(path: Path) -> int:
    if path.suffix == ".kite":
        return 0
    n = 0
    with open(path, "rb") as f:
        while chunk := f.read(1 << 20):
            n += chunk.count(b"\n")
    return n


def wl_id(path: str) -> str:
    return hashlib.sha1(path.encode()).hexdigest()[:12]


class WordlistManager:
    def __init__(self):
        self.items: dict[str, dict] = {}
        self._cache: dict[str, Any] = {}
        self.scanning = False
        self.download_state: dict[str, Any] = {"running": False}
        self._proc: asyncio.subprocess.Process | None = None
        if CACHE_FILE.exists():
            try:
                self._cache = json.loads(CACHE_FILE.read_text())
            except Exception:  # noqa: BLE001
                self._cache = {}

    @property
    def cfg(self) -> dict:
        return registry.wordlists

    def classify_type(self, path: str) -> str:
        for rule in self.cfg.get("type_rules", []):
            if re.search(rule["match"], path):
                return rule["type"]
        return "web_dir"

    def _scan_sync(self) -> dict[str, dict]:
        items: dict[str, dict] = {}
        for root in self.cfg.get("scan_roots", []):
            rootp = Path(_expand(root))
            if not rootp.exists():
                continue
            for dirpath, dirnames, filenames in os.walk(rootp, followlinks=False):
                dirnames[:] = [d for d in dirnames if not d.startswith(".")]
                for fn in filenames:
                    p = Path(dirpath) / fn
                    if p.suffix.lower() not in EXTS or fn.startswith("."):
                        continue
                    if fn.endswith((".gz", ".zip", ".tar", ".md", ".py", ".sh")):
                        continue
                    try:
                        st = p.stat()
                    except OSError:
                        continue
                    if st.st_size == 0 or st.st_size > MAX_FILE_MB * 1024 * 1024:
                        continue
                    key = str(p)
                    cached = self._cache.get(key)
                    if cached and cached.get("mtime") == st.st_mtime:
                        lines = cached["lines"]
                    else:
                        try:
                            lines = count_lines(p)
                        except OSError:
                            continue
                        self._cache[key] = {"mtime": st.st_mtime, "lines": lines}
                    fmt = "kite" if p.suffix == ".kite" else "txt"
                    source = "custom" if "custom" in key and str(WL_DIR) in key else (
                        "app" if str(WL_DIR) in key else "system")
                    items[wl_id(key)] = {
                        "id": wl_id(key), "name": fn, "path": key, "lines": lines,
                        "size_kb": round(st.st_size / 1024, 1), "format": fmt,
                        "type": "api_routes" if fmt == "kite" else self.classify_type(key),
                        "speed": "Fast" if fmt == "kite" else speed_rating(lines),
                        "source": source,
                    }
        try:
            CACHE_FILE.write_text(json.dumps(self._cache))
        except OSError:
            pass
        return items

    async def scan(self) -> dict[str, dict]:
        if self.scanning:
            return self.items
        self.scanning = True
        try:
            self.items = await asyncio.to_thread(self._scan_sync)
        finally:
            self.scanning = False
        return self.items

    def list(self, wl_type: str | None = None, fmt: str | None = None) -> list[dict]:
        out = list(self.items.values())
        if wl_type:
            out = [w for w in out if w["type"] == wl_type]
        if fmt:
            out = [w for w in out if w["format"] == fmt]
        return sorted(out, key=lambda w: (w["source"] != "app", w["source"] != "custom", w["lines"]))

    def get_path(self, wid: str) -> str | None:
        w = self.items.get(wid)
        return w["path"] if w else None

    def resolve_app_default(self, default_id: str | None) -> str | None:
        if not default_id:
            return None
        d = self.cfg.get("app_defaults", {}).get(default_id)
        if not d:
            return None
        for c in d.get("candidates", []):
            p = _expand(c)
            if Path(p).exists():
                return p
        if default_id == "routes_small":  # tarball may extract with different name
            for p in (WL_DIR / "kite").glob("*.kite"):
                return str(p)
        return None

    def app_default_label(self, default_id: str | None) -> str:
        d = self.cfg.get("app_defaults", {}).get(default_id or "", {})
        return d.get("label", default_id or "")

    def tech_hints(self, techs: list[str]) -> list[dict]:
        hints_cfg = self.cfg.get("tech_hints", {})
        frags: dict[str, list[str]] = {}
        for t in techs:
            tl = t.lower()
            for key, fr in hints_cfg.items():
                if key in tl:
                    frags.setdefault(key, []).extend(fr)
        out = []
        for tech, fr in frags.items():
            for w in self.items.values():
                if any(f.lower() in w["path"].lower() for f in fr):
                    out.append({"tech": tech, **w})
        seen, uniq = set(), []
        for o in sorted(out, key=lambda x: x["lines"]):
            if o["id"] not in seen:
                seen.add(o["id"])
                uniq.append(o)
        return uniq[:40]

    # ------------------------------------------------------------- downloads
    async def download_pack(self, pack_id: str, method: str = "git") -> dict:
        if self.download_state.get("running"):
            return {"error": "A download is already running"}
        pack = next((p for p in self.cfg.get("packs", []) if p["id"] == pack_id), None)
        if not pack:
            return {"error": "Unknown pack"}
        self.download_state = {"running": True, "pack": pack_id, "done": 0,
                               "total": len(pack.get("files", [])) or 1}
        asyncio.create_task(self._download_worker(pack, method))
        return {"started": True}

    async def _download_worker(self, pack: dict, method: str) -> None:
        ch = "wordlists"
        hub.publish(ch, {"type": "start", "pack": pack["id"]})
        try:
            if pack.get("files"):
                dest = Path(_expand(pack["dest"]))
                dest.mkdir(parents=True, exist_ok=True)
                for i, f in enumerate(pack["files"]):
                    target = dest / f["name"]
                    hub.publish(ch, {"type": "log", "line": f"[*] Downloading {f['name']}"})
                    try:
                        await asyncio.to_thread(_fetch, f["url"], target)
                        if f.get("extract"):
                            await asyncio.to_thread(_extract_tar, target, dest)
                            target.unlink(missing_ok=True)
                        hub.publish(ch, {"type": "log", "line": f"[+] {f['name']} OK"})
                    except Exception as e:  # noqa: BLE001
                        hub.publish(ch, {"type": "log", "line": f"[!] {f['name']} failed: {e}"})
                    self.download_state["done"] = i + 1
                    hub.publish(ch, {"type": "progress", "done": i + 1, "total": len(pack["files"])})
            else:
                cmd = pack.get("apt_command") if method == "apt" else pack.get("command")
                cmd = _expand(cmd or "")
                argv = ["sudo", "-n", "bash", "-c", cmd] if method == "apt" else ["bash", "-c", cmd]
                hub.publish(ch, {"type": "log", "line": f"$ {cmd}"})
                proc = await asyncio.create_subprocess_exec(
                    *argv, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
                    start_new_session=True)
                self._proc = proc
                assert proc.stdout
                async for raw in proc.stdout:
                    hub.publish(ch, {"type": "log", "line": raw.decode(errors="replace").rstrip()})
                rc = await proc.wait()
                hub.publish(ch, {"type": "log", "line": f"[{'+' if rc == 0 else '!'}] exit code {rc}"})
        finally:
            self.download_state["running"] = False
            await self.scan()
            hub.publish(ch, {"type": "finished", "pack": pack["id"]})

    async def save_upload(self, filename: str, data: bytes) -> dict:
        safe = re.sub(r"[^A-Za-z0-9._-]", "_", Path(filename).name)[:120] or f"upload_{int(time.time())}.txt"
        if not safe.endswith((".txt", ".kite", ".lst")):
            safe += ".txt"
        dest = WL_DIR / "custom"
        dest.mkdir(parents=True, exist_ok=True)
        path = dest / safe
        path.write_bytes(data)
        await self.scan()
        return self.items.get(wl_id(str(path)), {"path": str(path)})

    async def delete_custom(self, wid: str) -> bool:
        w = self.items.get(wid)
        if not w or w["source"] != "custom":
            return False
        Path(w["path"]).unlink(missing_ok=True)
        self.items.pop(wid, None)
        return True


def _fetch(url: str, target: Path) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": "ReconForge/1.0"})
    with urllib.request.urlopen(req, timeout=60) as r, open(target, "wb") as f:  # noqa: S310
        while chunk := r.read(1 << 16):
            f.write(chunk)


def _extract_tar(archive: Path, dest: Path) -> None:
    with tarfile.open(archive) as tf:
        for m in tf.getmembers():
            if m.isfile() and not m.name.startswith(("/", "..")) and ".." not in m.name:
                m.name = Path(m.name).name
                tf.extract(m, dest)


wordlist_manager = WordlistManager()
