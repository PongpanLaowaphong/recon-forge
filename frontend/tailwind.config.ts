import type { Config } from "tailwindcss";

export default {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./lib/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        bg: "#07090b",
        panel: "#0e1316",
        panel2: "#131a1e",
        line: "#1f2a31",
        muted: "#7b8b94",
        fg: "#d6e1e7",
        accent: "#ff3b4f",
        accent2: "#ff6b3d",
        ok: "#22d36b",
        warn: "#f5b014",
        info: "#38a9ff",
      },
      fontFamily: {
        mono: ['"JetBrains Mono"', '"Fira Code"', "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
        sans: ["Inter", "ui-sans-serif", "system-ui", "-apple-system", "Segoe UI", "sans-serif"],
      },
      boxShadow: { glow: "0 0 0 1px rgba(255,59,79,.35), 0 0 18px rgba(255,59,79,.15)" },
    },
  },
  plugins: [],
} satisfies Config;
