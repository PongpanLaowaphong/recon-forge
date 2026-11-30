"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowDownToLine } from "lucide-react";
import { cx } from "./ui";

export interface TermLine {
  text: string;
  job?: number | null;
  tag?: string;
}

function lineColor(t: string) {
  if (t.startsWith("$ ")) return "text-sky-300";
  if (t.startsWith("=====")) return "text-accent font-semibold";
  if (t.startsWith("[!]")) return "text-amber-300";
  if (t.startsWith("[+]")) return "text-emerald-300";
  if (t.startsWith("[-]")) return "text-zinc-500";
  return "text-zinc-300";
}

export function Terminal({ lines, height = "h-80", className, emptyText = "Waiting for output…" }: {
  lines: TermLine[]; height?: string; className?: string; emptyText?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);

  useEffect(() => {
    if (follow && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [lines, follow]);

  return (
    <div className={cx("relative rounded-md border border-line bg-black/80", className)}>
      <div
        ref={ref}
        onScroll={(e) => {
          const el = e.currentTarget;
          setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
        }}
        className={cx("term overflow-auto p-3", height)}
      >
        {lines.length === 0 ? (
          <span className="text-zinc-600">{emptyText}</span>
        ) : (
          lines.map((l, i) => (
            <div key={i} className={cx("whitespace-pre-wrap break-all", lineColor(l.text))}>
              {l.tag && <span className="mr-2 text-zinc-600">[{l.tag}]</span>}
              {l.text}
            </div>
          ))
        )}
      </div>
      {!follow && (
        <button
          onClick={() => setFollow(true)}
          className="absolute bottom-2 right-3 flex items-center gap-1 rounded border border-line bg-panel px-2 py-1 text-[11px] text-muted hover:text-fg"
        >
          <ArrowDownToLine className="h-3 w-3" /> Follow
        </button>
      )}
    </div>
  );
}
