"""SQLite schema definitions."""

SCHEMA = """
CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS scans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT DEFAULT '',
    targets TEXT NOT NULL,          -- JSON list
    scope TEXT DEFAULT '[]',        -- JSON list
    options TEXT DEFAULT '{}',      -- JSON object (speed, concurrency, proxy, headers...)
    status TEXT DEFAULT 'pending',  -- pending|running|paused|completed|stopped|failed
    created_at TEXT DEFAULT (datetime('now')),
    finished_at TEXT
);

CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scan_id INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
    tool_id TEXT NOT NULL,
    phase INTEGER NOT NULL,
    command TEXT NOT NULL,
    parser TEXT DEFAULT 'raw_text',
    status TEXT DEFAULT 'queued',   -- queued|running|completed|failed|killed|skipped
    exit_code INTEGER,
    output_file TEXT,
    log_file TEXT,
    started_at TEXT,
    finished_at TEXT
);

CREATE TABLE IF NOT EXISTS findings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scan_id INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
    job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
    tool_id TEXT,
    kind TEXT NOT NULL,             -- subdomain|ip|port|url|tech|directory|param|screenshot|vuln|tls|info
    value TEXT NOT NULL,
    host TEXT DEFAULT '',
    severity TEXT DEFAULT 'info',
    data TEXT DEFAULT '{}',
    created_at TEXT DEFAULT (datetime('now')),
    UNIQUE(scan_id, kind, value)
);

CREATE TABLE IF NOT EXISTS custom_tools (
    id TEXT PRIMARY KEY,
    definition TEXT NOT NULL,       -- JSON tool definition (same schema as tools.yaml)
    created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS custom_profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tool_id TEXT NOT NULL,
    name TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'extra',  -- extra|custom
    extra_flags TEXT DEFAULT '',
    command TEXT DEFAULT '',
    shell INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    UNIQUE(tool_id, name)
);

CREATE INDEX IF NOT EXISTS idx_findings_scan ON findings(scan_id, kind);
CREATE INDEX IF NOT EXISTS idx_jobs_scan ON jobs(scan_id);
"""
