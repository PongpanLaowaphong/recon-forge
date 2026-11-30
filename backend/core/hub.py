"""Tiny in-process pub/sub used to fan out events to WebSocket clients."""
from __future__ import annotations

import asyncio
from collections import defaultdict, deque
from typing import Any


class Hub:
    def __init__(self, backlog: int = 500):
        self._subs: dict[str, set[asyncio.Queue]] = defaultdict(set)
        self._backlog: dict[str, deque] = defaultdict(lambda: deque(maxlen=backlog))

    def subscribe(self, channel: str, replay: bool = True) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=5000)
        if replay:
            for ev in self._backlog[channel]:
                q.put_nowait(ev)
        self._subs[channel].add(q)
        return q

    def unsubscribe(self, channel: str, q: asyncio.Queue) -> None:
        self._subs[channel].discard(q)

    def publish(self, channel: str, event: dict[str, Any]) -> None:
        self._backlog[channel].append(event)
        for q in list(self._subs[channel]):
            try:
                q.put_nowait(event)
            except asyncio.QueueFull:
                pass


hub = Hub()
