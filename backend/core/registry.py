"""Loads tools.yaml / presets.yaml / wordlists.yaml and merges custom tools."""
from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

import yaml

from db import database

CONFIG_DIR = Path(__file__).resolve().parents[1] / "config"

PHASE_ORDER = {1: 1, 2: 2, 3: 3, "internal": 3, 4: 4}


def _load(name: str) -> dict:
    with open(CONFIG_DIR / name, encoding="utf-8") as f:
        return yaml.safe_load(f) or {}


def _deep_merge(base: dict, over: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in (over or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = v
    return out


class Registry:
    def __init__(self):
        self.reload()
        self.custom: dict[str, dict] = {}

    def reload(self) -> None:
        raw = _load("tools.yaml")
        self.categories = {int(k): v for k, v in raw.get("categories", {}).items()}
        self.defaults = raw.get("defaults", {})
        self.builtin: dict[str, dict] = {}
        for t in raw.get("tools", []):
            tool = self.normalize(t)
            tool["builtin"] = True
            self.builtin[tool["id"]] = tool
        self.presets = _load("presets.yaml")
        self.wordlists = _load("wordlists.yaml")

    def normalize(self, t: dict) -> dict:
        tool = _deep_merge(self.defaults, t)
        tool.setdefault("description", "")
        tool.setdefault("subgroup", None)
        tool.setdefault("consumes", "host")
        tool.setdefault("input_types", ["domain"])
        tool["phase_order"] = PHASE_ORDER.get(tool.get("phase"), 3)
        return tool

    async def load_custom(self) -> None:
        rows = await database.fetch_all("SELECT id, definition FROM custom_tools")
        self.custom = {}
        for r in rows:
            try:
                tool = self.normalize(json.loads(r["definition"]))
                tool["builtin"] = False
                tool["custom"] = True
                self.custom[r["id"]] = tool
            except Exception:  # noqa: BLE001
                continue

    @property
    def tools(self) -> dict[str, dict]:
        return {**self.builtin, **self.custom}

    def get(self, tool_id: str) -> dict | None:
        return self.tools.get(tool_id)


registry = Registry()


def public_categories() -> list[dict[str, Any]]:
    return [{"id": k, **v} for k, v in sorted(registry.categories.items())]
