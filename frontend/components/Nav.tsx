"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Crosshair, History, ListTree, Package, ShieldHalf } from "lucide-react";
import { cx } from "./ui";

const LINKS = [
  { href: "/", label: "Scan Builder", icon: Crosshair },
  { href: "/scans", label: "Projects & Results", icon: History },
  { href: "/tools", label: "Tool Manager", icon: Package },
  { href: "/wordlists", label: "Wordlists", icon: ListTree },
];

export function Nav() {
  const path = usePathname();
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-bg/90 backdrop-blur">
      <div className="mx-auto flex max-w-[1600px] items-center gap-6 px-4 py-2.5">
        <Link href="/" className="flex items-center gap-2">
          <ShieldHalf className="h-5 w-5 text-accent" />
          <span className="font-mono text-base font-bold tracking-tight">
            Recon<span className="text-accent">Forge</span>
          </span>
          <span className="hidden rounded border border-line px-1.5 font-mono text-[10px] text-muted sm:inline">127.0.0.1</span>
        </Link>
        <nav className="flex flex-1 gap-1 overflow-x-auto">
          {LINKS.map(({ href, label, icon: I }) => {
            const active = href === "/" ? path === "/" : path.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                className={cx(
                  "flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-sm transition",
                  active ? "bg-panel2 text-fg ring-1 ring-line" : "text-muted hover:text-fg",
                )}
              >
                <I className={cx("h-4 w-4", active && "text-accent")} />
                {label}
              </Link>
            );
          })}
        </nav>
      </div>
    </header>
  );
}
