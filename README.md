# ReconForge

ReconForge is a localhost-only web workbench for running automated recon on **Kali Linux**. It covers 12 recon categories with 128 built-in tools. Its main features:

- a declarative YAML tool registry
- phased pipeline execution that passes results from one tool to the next
- 2-tier detection of overlapping tools
- a built-in tool installer
- a wordlist manager
- a safe custom command engine

> **For authorized testing only.** Run it only against targets you have written permission to test.

```
Scan Builder ──▶ FastAPI orchestrator ──▶ asyncio subprocess pool (own process group per job)
     ▲                    │                         │
     └── WebSocket logs ◀─┴── SQLite (data/recon.db) ◀── structured parsers (JSONL / XML / JSON / raw)
```

---

## Quick start (Kali Linux)

```bash
# 1. prerequisites (Kali rolling ships Python 3.11+ and Node 20+)
sudo apt update
sudo apt install -y python3 python3-venv nodejs npm git

# 2. optional but recommended: Go + pipx for many recon tools
sudo apt install -y golang-go pipx && pipx ensurepath

# 3. launch
git clone <this repo> recon-forge && cd recon-forge
./start.sh            # production mode, builds the UI on first run
# ./start.sh --dev    # hot-reload UI for development
```

`start.sh` creates `backend/.venv`, installs the Python and Node dependencies, and starts both services on **127.0.0.1**. It then prints a one-time URL:

```
http://127.0.0.1:3000/?token=<random-session-token>
```

Open that URL. The token is regenerated on every launch. It is also written to `data/.session_token` (mode 600) in case you need to paste it manually.

| Variable           | Default | Purpose          |
|--------------------|---------|------------------|
| `RF_PORT`          | `8000`  | Backend port     |
| `RF_FRONTEND_PORT` | `3000`  | UI port          |
| `RF_LOG_LEVEL`     | `warning` | uvicorn log level |

### Manual start (two terminals)

```bash
cd backend && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt && .venv/bin/python main.py
cd frontend && npm install && npm run build && npm start
```

---

## First steps in the UI

1. **Tool Manager**: see what is already installed:
   - green = Ready
   - yellow = Needs Setup
   - gray = Not Installed

   You can install single tools, a pack (Core Web, Network & AD, Full Arsenal) or everything that is missing. Alternatively, click **Copy Install Script** and run it in a terminal (see *sudo & installation* below).
2. **Wordlists**: click **Essential Lite Pack** (~8 MB) so that `ffuf`, `gobuster`, `feroxbuster`, `x8` and similar tools have their default lists. You can also install full SecLists (via apt or a shallow git clone) and upload your own `.txt` lists.
3. **Scan Builder**:
   - Enter targets. Domains, URLs, IPs, CIDRs and organisation keywords are detected automatically.
   - Pick a preset or tick tools.
   - Set the speed profile, concurrency, a proxy (for example Burp at `http://127.0.0.1:8080`) and auth headers.
   - Click **Launch Scan**.
4. **Scan page**: shows the live console, pause/resume/stop and per-job **Kill**, plus these result tabs:
   - Subdomains & IPs
   - Ports & Services
   - Live Web & Tech
   - Dirs / APIs / Params
   - Screenshots
   - Findings
   - Raw Tool Logs

   You can export the results as **Markdown, CSV or JSON**.

---

## Features

### Smart input classifier and scan builder
- Each target is classified as an IP, CIDR, root domain, subdomain, URL or organisation keyword.
- Tools are marked by how well they fit your targets:
  - **direct**: the tool accepts the target type
  - **chained**: the tool gets its input from earlier phases
  - **incompatible**: the tool can't use these targets; categories where every tool is incompatible are flagged
- There are 4 one-click presets: *Web App Grey-box*, *External Domain Recon*, *Quick Stealth* and *Internal / AD Pentest*.
- The **Noise & Resource Meter** estimates WAF/IPS risk and local CPU/RAM load from the selected tools, speed profile and concurrency. It also shows live CPU, RAM and running-job counts.
- **Dependency auto-tick**: say you select later-phase tools (such as `nuclei` or `gowitness`) against a root domain without any discovery tools. ReconForge then offers to add `subfinder` + `httpx`, or to run against the root domain directly.

### 2-tier overlap detection
Tools that share an `overlap_group` trigger a banner. The banner never blocks the scan.
- **Blue, complementary**: e.g. `subfinder` + `amass` + `assetfinder`. All of them run and the results are deduplicated.
- **Yellow, noisy/redundant**: e.g. `ffuf` + `feroxbuster` + `gobuster`. The banner recommends keeping one primary tool.

### Pipeline engine (`core/orchestrator.py`)
- Phases run in order: **P1 Discovery → P2 Probing & Port Scan → P3 Web/Dir/Crawl/TLS (+Internal) → P4 Cloud/Vuln/OSINT**.
- Inside a phase, tools that produce data run before tools that consume it. For example, `naabu` runs before `nmap` (which gets `-p <open ports>`), and `dnsx` runs before `httpx`.
- Assets are deduplicated and checked against your scope rules before they are passed downstream. Scope lines can use `*.domain`, CIDRs and `!exclusions`.
- A bounded worker pool limits concurrency. Each job runs in its **own process group**, so:
  - pause and resume use `SIGSTOP`/`SIGCONT`
  - stop and kill use `os.killpg`, which leaves no orphaned or zombie children
  - per-job timeouts are supported
- Structured parsers cover `subfinder`, `dnsx`, `httpx`, `naabu`, `nmap` XML, `masscan`, `rustscan`, `ffuf`, `feroxbuster`, `gobuster`, `arjun`, `katana`, `gowitness`, `nuclei`, `testssl.sh`, `whatweb`, `wafw00f`, `nikto`, `arp-scan` and line-based fallbacks. Any other tool uses the `raw_text` viewer.

### Custom command engine
- **Extra Flags** (the default and the safe mode): appends arguments, such as `-H "Authorization: Bearer …" -fc 403 -rate 20`. The base command and its structured-output flags are kept.
- **Full Custom**: lets you edit the whole command. Template variables are `{{target}} {{host}} {{port}} {{ports}} {{wordlist}} {{output_file}} {{output_dir}} {{input_file}} {{proxy}} {{threads}} {{rate}}`. A live resolved preview is shown.
- If you remove the structured-output flag (e.g. `-jsonl`, `-oX`), you get a warning and the job automatically falls back to the `raw_text` parser.
- **Enable Shell / Pipes** runs the command through `bash -c`, with every substituted value shell-quoted. This mode is off by default.
- **Save as Custom Profile** and **Reset to Default** are available for every tool. **Add custom tool** registers your own script into any category. Custom tools are stored in SQLite.

### Wordlist manager
- Scans `/usr/share/wordlists`, `/usr/share/seclists` and `data/wordlists`, with line counts and a speed rating (Fast < 10k, Medium 10k–100k, Heavy > 100k lines).
- In the Scan Builder, the wordlist dropdown is filtered by sub-type (`web_dir`, `api_routes`, `params`, `vhost`, `dns`). The **Default** option says what it does:
  - `Default (Native Built-in)`: e.g. `dirsearch`, `arjun`, `dirb`. No `-w` is passed.
  - `Default (App Default: common.txt)`: e.g. `ffuf`, `gobuster`, `feroxbuster`, `wfuzz`, `x8`.
  - `kiterunner` only offers `.kite` files.
- **Tech-stack hints**: when an earlier scan in the same project fingerprinted PHP, IIS/ASP.NET, Spring Boot, WordPress and so on, matching wordlists are starred (★).

---

## Security model

ReconForge drives offensive tools, so the web app itself is locked down:

1. **Loopback only.** FastAPI and Next.js bind to `127.0.0.1`, never `0.0.0.0`.
2. **Per-launch session token.** It comes from `secrets.token_urlsafe(32)`:
   - Every REST call must send it as `X-Auth-Token`; the comparison is constant-time.
   - WebSocket and image URLs pass it as `?token=`. This is accepted only for `/ws/*` and `/api/files/*`.
3. **Host and Origin validation.** Requests whose `Host` or `Origin` is not `localhost` or `127.0.0.1` on the expected ports are rejected. This blocks DNS rebinding and cross-site requests.
4. **Safe subprocess execution.**
   - Templates are tokenised with `shlex` *before* variables are substituted, so a target value can never inject extra arguments.
   - Commands run through `asyncio.create_subprocess_exec` (argv, no shell).
   - `bash -c` is used only when you tick *Enable Shell / Pipes*.
5. **Install commands come only from `tools.yaml`.** The client sends only tool IDs, and custom tools can never define install commands.
6. **Served files are restricted.** Files come only from `data/scans/` (with path-traversal checks), and tool output is served as `text/plain`, never as HTML.

### sudo and installation
In-app installs that need root run as `sudo -n` (non-interactive):
- If sudo would ask for a password, the step is **skipped** and the console tells you so.
- To install those tools, click **Copy Install Script**, review the script, and run it in a terminal.
- In-app root installs only work if passwordless sudo is configured. That is effectively root for the app's user, so only enable it on a disposable VM.

Tools marked `requires_root` (e.g. `masscan`, `arp-scan`, `netdiscover`, `hping3`, `zmap`) are also run with `sudo -n`. To use them, either run ReconForge as root on a dedicated VM or grant passwordless sudo for those binaries.

---

## Project structure

```
backend/
  main.py                 FastAPI app: REST + WebSockets, auth middleware, lifespan
  config/tools.yaml       Declarative registry (12 categories, 128 tools)
  config/presets.yaml     Quick-scan presets + installer packs
  config/wordlists.yaml   App-default lists, downloadable packs, tech hints
  core/security.py        Token auth, Host/Origin checks, safe command rendering
  core/classifier.py      Target classification + scope matching
  core/tool_manager.py    Detection (augmented PATH), verification, apt/go/pipx/git installer
  core/wordlist_manager.py Local scan, pack downloads, uploads
  core/orchestrator.py    DAG pipeline, worker pool, pause/stop/killpg, asset chaining
  core/parsers/           Structured output parsers
  core/exporter.py        Markdown / CSV / JSON reports
  core/registry.py, hub.py  Registry loader, in-process pub/sub for WebSockets
  db/                     SQLite schema + async helpers
frontend/                 Next.js 15 (App Router, TypeScript, Tailwind, lucide-react)
  app/page.tsx            Scan Builder
  app/scan/               Live console + results dashboard
  app/scans/              Projects & history
  app/tools/              Tool Manager
  app/wordlists/          Wordlist Manager
data/                     Runtime only (gitignored): recon.db, scans/, wordlists/, .session_token
start.sh                  Launcher
```

## Adding or changing tools

Edit `backend/config/tools.yaml`, then restart (or call `POST /api/registry/reload`). The UI renders everything from the registry. Minimal entry:

```yaml
- id: mytool
  name: My Tool
  category: 7            # 1-12
  phase: 3               # 1-4 or internal
  overlap_group: crawler
  overlap_type: complementary   # or noisy_redundant
  input_types: [url]
  consumes: url          # which pipeline asset feeds it (see header of tools.yaml)
  input_mode: single     # or list -> {{input_file}}
  produces: [endpoint]
  noise: medium
  load: low
  check: { binary_candidates: [mytool], verify_cmd: "{{bin}} -version", expected_match: "mytool" }
  install: { method: go, requires_sudo: false, command: "go install github.com/me/mytool@latest", estimated_size_mb: 10 }
  command_template: "mytool -u {{target}} -jsonl -o {{output_file}}"
  parser: jsonl_katana
```

## Troubleshooting
- **"Backend unreachable"**: check that the backend is running on port 8000 and that nothing else is using the port.
- **401 or a token screen after a restart**: tokens rotate on every launch. Open the newly printed URL.
- **Wrong `httpx`**: Kali's Python `httpx` client can shadow ProjectDiscovery's tool. ReconForge prefers `httpx-toolkit` and checks the version output to tell them apart.
- **nuclei shows "Needs Setup"**: click *Update / Setup* in Tool Manager. This runs `nuclei -update-templates`.
- **Go tools not detected**: ReconForge searches `~/go/bin` and `~/.local/bin` automatically. Click **Re-scan** after installing.
