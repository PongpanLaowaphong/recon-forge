"""Async SQLite helpers."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import aiosqlite

from .models import SCHEMA

ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT / "data"
DB_PATH = DATA_DIR / "recon.db"


async def init_db() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute("PRAGMA journal_mode=WAL")
        await db.executescript(SCHEMA)
        await db.commit()


def _connect():
    return aiosqlite.connect(DB_PATH)


async def fetch_all(sql: str, params: tuple | list = ()) -> list[dict[str, Any]]:
    async with _connect() as db:
        db.row_factory = aiosqlite.Row
        async with db.execute(sql, params) as cur:
            return [dict(r) for r in await cur.fetchall()]


async def fetch_one(sql: str, params: tuple | list = ()) -> dict[str, Any] | None:
    rows = await fetch_all(sql, params)
    return rows[0] if rows else None


async def execute(sql: str, params: tuple | list = ()) -> int:
    """Execute a statement and return lastrowid."""
    async with _connect() as db:
        await db.execute("PRAGMA foreign_keys=ON")
        cur = await db.execute(sql, params)
        await db.commit()
        return cur.lastrowid or 0


async def execute_many(sql: str, rows: list[tuple]) -> None:
    if not rows:
        return
    async with _connect() as db:
        await db.executemany(sql, rows)
        await db.commit()


async def add_findings(scan_id: int, job_id: int | None, tool_id: str, items: list[dict]) -> int:
    """Insert deduplicated findings. Returns count of items submitted."""
    rows = []
    for it in items:
        rows.append((
            scan_id, job_id, tool_id, it["kind"], str(it["value"])[:4000],
            it.get("host", ""), it.get("severity", "info"),
            json.dumps(it.get("data", {}), default=str)[:20000],
        ))
    await execute_many(
        "INSERT OR IGNORE INTO findings (scan_id, job_id, tool_id, kind, value, host, severity, data) "
        "VALUES (?,?,?,?,?,?,?,?)",
        rows,
    )
    return len(rows)
