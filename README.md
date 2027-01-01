# Torve QA — Agentic Testing Harness

High-speed Windows desktop Agentic QA Testing Harness built with **100% custom TypeScript** (`Bun` + `bun:sqlite` + `Patchright` + `React 19` + `Tailwind CSS v4` + `Tauri v2`). No Python, no LangGraph, no LiteLLM, no native C++ Node addons.

## Quick Start

### 1. Single-Command Production Launch (Browser UI + Core Engine)
```powershell
bun run start
```
Builds the UI if missing, starts the Bun Core Server on `http://127.0.0.1:43110` (API + WebSocket + built React SPA), runs the System Doctor summary, and opens Mission Control in your browser. Pass `--no-open` to skip opening the browser.

### 2. Development Mode
```powershell
# Terminal 1 — Bun Core Server
bun run dev:core

# Terminal 2 — Vite React UI
bun run dev:ui

# Optional (requires Rust/Cargo) — Native Tauri v2 Desktop Shell
bun run dev:desktop
```

### 3. Tests & Typecheck
```powershell
$env:NO_PROXY="127.0.0.1,localhost"; $env:HTTP_PROXY=""; $env:HTTPS_PROXY=""
bun test packages/core
bun run typecheck
bun run build:ui
```

### 4. Windows Installer Packaging Prep
```powershell
bun run package:windows -- --dry-run
# Full native NSIS/MSI build (requires Rust from https://rustup.rs):
bun run package:windows
```

## Architecture (3 Phases · 15 Steps)
- **Phase 1 (Core & Web QA)**: Monorepo, `bun:sqlite` WAL migrations v1–v5, `TorveModelRouter` (800+ models + `ContextCompactor` + custom `runAgentLoop`), Zero-LLM project discovery, `Patchright` shared-Chromium pool with Bezier cursor overlay & adaptive CDP screencast, Live Mission Control, 6 core sub-agents (`requirements_auditor`, `browser_functional`, `ui_inspector`, `api_fuzzer`, `db_rls`, `security_hygiene`), deterministic 100-mark scorer & Critical Blocker Release Gate, Visual Timeline Replay, and offline HTML/JSON/MD exporters.
- **Phase 2 (Extensions, CLI & Windows OS)**: MV2/MV3 Chrome Extension runner (`extension_runner`), isolated CLI sandbox (`cli_runner`), Windows native OS control module (`uiautomation` + `xcap` + `enigo` in Rust + PowerShell fallback driver), and disposable Desktop Sandboxes (`.wsb`, Cloud HTTP, Docker GUI, `host_readonly`) powering `os_desktop`.
- **Phase 3 (Velocity, Regression & Handoff)**: Stagehand-style self-healing Action Cache (0-token replay), Patchright native `.zip` trace waterfall inspector, Git-Diff Smart Retest Engine & Run-to-Run Regression Diff (`74 → 92`), One-Click Coding Agent Fix Handoff Pack (strictly secret-redacted), System Doctor, Toast notifications, and `Ctrl+K` Command Palette.
