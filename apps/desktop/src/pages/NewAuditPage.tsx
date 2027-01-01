import { useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Database,
  Globe,
  KeyRound,
  Monitor,
  Plus,
  Puzzle,
  Server,
  Terminal,
  Trash2,
  Zap,
} from "lucide-react";
import type {
  AuditConfig,
  DesktopSandboxKind,
  DiscoveryResult,
  ExecutionMode,
  ModelPreset,
  TargetType,
  TestCredential,
  TraceRecordingMode,
} from "@torve-qa/shared";
import { generateRunPlan, runProjectDiscovery } from "../lib/core";
import { Badge, Button, Input, Select, Textarea, TorveLogo } from "../components/ui";

interface NewAuditPageProps {
  coreOnline: boolean;
  onPlanCreated: (runId: string) => void;
  onWatchDemo: () => void;
}

const TARGET_PILLS: Array<{
  type: TargetType;
  label: string;
  icon: typeof Globe;
}> = [
  { type: "web", label: "Web / SaaS", icon: Globe },
  { type: "api", label: "API", icon: Server },
  { type: "extension", label: "Extension", icon: Puzzle },
  { type: "cli", label: "CLI", icon: Terminal },
  { type: "desktop", label: "Desktop", icon: Monitor },
];

type DisclosureKey = "credentials" | "db_sandbox" | "cache_trace" | null;

function deriveProjectName(
  targetType: TargetType,
  targetUrl: string,
  repoPath: string,
  extensionPath: string,
  cliCommand: string,
  installerPath: string
): string {
  const fromPath = (p: string) => {
    const clean = p.replace(/\\/g, "/").replace(/\/+$/, "");
    const parts = clean.split("/").filter(Boolean);
    return parts[parts.length - 1] ?? "";
  };
  if (targetType === "extension" && extensionPath.trim()) {
    return fromPath(extensionPath.trim()) || "Extension Audit";
  }
  if (targetType === "cli" && cliCommand.trim()) {
    return cliCommand.trim().split(/\s+/)[0].slice(0, 32) || "CLI Audit";
  }
  if (targetType === "desktop" && installerPath.trim()) {
    return fromPath(installerPath.trim()).replace(/\.(exe|msi)$/i, "") || "Desktop Audit";
  }
  if (repoPath.trim()) {
    const name = fromPath(repoPath.trim());
    if (name) return name;
  }
  if (targetUrl.trim()) {
    try {
      const u = new URL(targetUrl.trim());
      return u.hostname === "localhost" || u.hostname === "127.0.0.1"
        ? `Local App (${u.port || "80"})`
        : u.hostname;
    } catch {
      return targetUrl.trim().slice(0, 32);
    }
  }
  return "New QA Audit";
}

export function NewAuditPage({
  coreOnline,
  onPlanCreated,
  onWatchDemo,
}: NewAuditPageProps) {
  const [projectName, setProjectName] = useState("");
  const [targetType, setTargetType] = useState<TargetType>("web");
  const [targetUrl, setTargetUrl] = useState("");
  const [repoPath, setRepoPath] = useState("");
  const [extensionPath, setExtensionPath] = useState("");
  const [cliCommand, setCliCommand] = useState("");
  const [installerPath, setInstallerPath] = useState("");
  const [sandboxKind, setSandboxKind] = useState<DesktopSandboxKind>("auto");
  const [silentInstallArgs, setSilentInstallArgs] = useState("");
  const [uninstallCommand, setUninstallCommand] = useState("");
  const [expectedWindowTitle, setExpectedWindowTitle] = useState("");
  const [prdText, setPrdText] = useState("");
  const [dbUrl, setDbUrl] = useState("");
  const [credentials, setCredentials] = useState<TestCredential[]>([
    { role: "user_a", email: "", password: "" },
  ]);

  const [executionMode, setExecutionMode] =
    useState<ExecutionMode>("prod_safe");
  const [allowLiveFullTest, setAllowLiveFullTest] = useState(false);
  const [modelPreset, setModelPreset] = useState<ModelPreset>("balanced");
  const [maxParallelAgents, setMaxParallelAgents] = useState(6);
  const [enableActionCache, setEnableActionCache] = useState(true);
  const [traceRecordingMode, setTraceRecordingMode] =
    useState<TraceRecordingMode>("always");

  const [openDisclosure, setOpenDisclosure] = useState<DisclosureKey>(null);
  const [scanning, setScanning] = useState(false);
  const [discovery, setDiscovery] = useState<DiscoveryResult | null>(null);
  const [planning, setPlanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showTemplateHint, setShowTemplateHint] = useState(false);

  const toggleDisclosure = (key: Exclude<DisclosureKey, null>) => {
    setOpenDisclosure((prev) => (prev === key ? null : key));
  };

  function addCredential() {
    setCredentials((prev) => [
      ...prev,
      { role: `user_${prev.length + 1}`, email: "", password: "" },
    ]);
  }

  function updateCredential(
    idx: number,
    field: keyof TestCredential,
    value: string
  ) {
    setCredentials((prev) =>
      prev.map((c, i) => (i === idx ? { ...c, [field]: value } : c))
    );
  }

  function removeCredential(idx: number) {
    setCredentials((prev) => prev.filter((_, i) => i !== idx));
  }

  async function handleDiscover() {
    setScanning(true);
    setError(null);
    try {
      const res = await runProjectDiscovery({
        repoPath: repoPath.trim() || undefined,
        targetUrl: targetUrl.trim() || undefined,
        dbUrl: dbUrl.trim() || undefined,
        prdText: prdText.trim() || undefined,
        targetType,
      });
      setDiscovery(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Scan failed.");
    } finally {
      setScanning(false);
    }
  }

  async function handleGeneratePlan(dryRunTemplate = false) {
    setPlanning(true);
    setError(null);
    setShowTemplateHint(false);
    try {
      const resolvedName =
        projectName.trim() ||
        deriveProjectName(
          targetType,
          targetUrl,
          repoPath,
          extensionPath,
          cliCommand,
          installerPath
        );
      const config: AuditConfig = {
        projectName: resolvedName,
        targetType,
        targetUrl: targetUrl.trim() || undefined,
        repoPath: repoPath.trim() || undefined,
        extensionPath: extensionPath.trim() || undefined,
        cliCommand: cliCommand.trim() || undefined,
        installerPath: installerPath.trim() || undefined,
        sandboxKind: targetType === "desktop" ? sandboxKind : undefined,
        silentInstallArgs: silentInstallArgs.trim() || undefined,
        uninstallCommand: uninstallCommand.trim() || undefined,
        expectedWindowTitle: expectedWindowTitle.trim() || undefined,
        prdText: prdText.trim() || undefined,
        dbUrl: dbUrl.trim() || undefined,
        executionMode,
        allowLiveFullTest: allowLiveFullTest || undefined,
        modelPreset,
        maxParallelAgents,
        enableActionCache,
        traceRecordingMode,
        credentials: credentials.filter((c) => c.role.trim()),
      };
      const result = await generateRunPlan({
        config,
        discovery: discovery ?? undefined,
        dryRunTemplate,
      });
      onPlanCreated(result.run.id);
    } catch (err) {
      const e = err as Error & { needsApiKey?: boolean };
      setError(e.message || "Could not create test plan.");
      if (e.needsApiKey) setShowTemplateHint(true);
    } finally {
      setPlanning(false);
    }
  }

  const needsProdConfirm =
    Boolean(discovery?.prodRisk.isLikelyProd) &&
    (executionMode === "full" || executionMode === "override");

  const filledCredCount = credentials.filter(
    (c) => c.email?.trim() || c.token?.trim() || c.password?.trim()
  ).length;

  return (
    <div className="animate-fade-in flex min-h-full flex-col items-center justify-center px-6 py-10">
      <div className="flex w-full max-w-2xl flex-col items-center gap-5">
        {/* Calm Hero */}
        <div className="flex flex-col items-center text-center">
          <div className="relative mb-4 flex items-center justify-center">
            <div className="absolute h-20 w-20 rounded-full bg-[#22C55E]/12 blur-2xl" />
            <TorveLogo size={32} className="relative" />
          </div>
          <h1 className="text-[24px] font-semibold tracking-tight text-[#E7F2EB]">
            What are we testing today?
          </h1>
          <p className="mt-1.5 max-w-lg text-[14px] leading-relaxed text-[#93AB9D]">
            Drop a URL, local repo, or desktop app — autonomous QA agents test,
            break, and score it live.
          </p>
        </div>

        {/* Target Selector Pills */}
        <div className="flex flex-wrap items-center justify-center gap-1.5">
          {TARGET_PILLS.map(({ type, label, icon: Icon }) => {
            const active = targetType === type;
            return (
              <button
                key={type}
                type="button"
                onClick={() => setTargetType(type)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition ${
                  active
                    ? "border-[#22C55E]/35 bg-[#0F2418] text-[#34D399]"
                    : "border-[rgba(134,239,172,0.08)] bg-transparent text-[#93AB9D] hover:bg-[#0E1812] hover:text-[#E7F2EB]"
                }`}
              >
                <Icon className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        {error && (
          <div className="flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-3.5 py-2.5 text-xs text-[#FECACA]">
            <span>{error}</span>
            {showTemplateHint && (
              <Button
                variant="secondary"
                size="xs"
                onClick={() => void handleGeneratePlan(true)}
              >
                Use Starter Template
              </Button>
            )}
          </div>
        )}

        {/* Single Unified Composer Card */}
        <div className="w-full overflow-hidden rounded-2xl border border-[rgba(134,239,172,0.14)] bg-[#0C1510] shadow-2xl">
          <div className="space-y-3 p-4">
            {/* Contextual Primary Inputs */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {(targetType === "web" || targetType === "api") && (
                <>
                  <Input
                    mono
                    value={targetUrl}
                    onChange={(e) => setTargetUrl(e.target.value)}
                    placeholder="Target URL (e.g. https://staging.app.com)"
                  />
                  <Input
                    mono
                    value={repoPath}
                    onChange={(e) => setRepoPath(e.target.value)}
                    placeholder="Local repo path (optional)"
                  />
                </>
              )}

              {targetType === "extension" && (
                <>
                  <Input
                    mono
                    value={extensionPath}
                    onChange={(e) => setExtensionPath(e.target.value)}
                    placeholder="Extension folder path (manifest.json)"
                  />
                  <Input
                    mono
                    value={targetUrl}
                    onChange={(e) => setTargetUrl(e.target.value)}
                    placeholder="Target URL (optional)"
                  />
                </>
              )}

              {targetType === "cli" && (
                <>
                  <Input
                    mono
                    value={cliCommand}
                    onChange={(e) => setCliCommand(e.target.value)}
                    placeholder="CLI command (e.g. bun run ./cli.ts)"
                  />
                  <Input
                    mono
                    value={repoPath}
                    onChange={(e) => setRepoPath(e.target.value)}
                    placeholder="Repo path (optional)"
                  />
                </>
              )}

              {targetType === "desktop" && (
                <>
                  <Input
                    mono
                    value={installerPath}
                    onChange={(e) => setInstallerPath(e.target.value)}
                    placeholder="Installer or app path (.exe / .msi)"
                  />
                  <Input
                    value={expectedWindowTitle}
                    onChange={(e) => setExpectedWindowTitle(e.target.value)}
                    placeholder="Window title (optional)"
                  />
                </>
              )}
            </div>

            {/* Clean PRD / Test Goals Textarea */}
            <Textarea
              rows={3}
              value={prdText}
              onChange={(e) => setPrdText(e.target.value)}
              placeholder="Describe what should work, user flows, or paste PRD..."
              className="resize-none border-transparent bg-transparent px-1 py-1 text-[13px] placeholder-[#5A7365] focus:border-transparent"
            />
          </div>

          {/* Single-Row Composer Bottom Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[rgba(134,239,172,0.08)] bg-[#09100C] px-3 py-2">
            <div className="flex flex-wrap items-center gap-1">
              <input
                type="text"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder="Project name"
                className="w-28 rounded-lg border border-transparent bg-transparent px-2 py-1 text-[11px] text-[#E7F2EB] placeholder-[#5A7365] transition hover:bg-[#14231B] focus:border-[rgba(74,222,128,0.3)] focus:bg-[#080E0B] focus:outline-none"
              />
              <Select
                value={executionMode}
                onChange={(e) => setExecutionMode(e.target.value as ExecutionMode)}
                className="h-7 border-transparent bg-transparent py-0 text-[11px] text-[#93AB9D] hover:bg-[#14231B]"
              >
                <option value="prod_safe">Prod-Safe</option>
                <option value="full">Full</option>
                <option value="override">Override</option>
              </Select>
              <Select
                value={modelPreset}
                onChange={(e) => setModelPreset(e.target.value as ModelPreset)}
                className="h-7 border-transparent bg-transparent py-0 text-[11px] text-[#93AB9D] hover:bg-[#14231B]"
              >
                <option value="eco">Eco</option>
                <option value="balanced">Balanced</option>
                <option value="deep">Deep</option>
              </Select>
              <Select
                mono
                value={String(maxParallelAgents)}
                onChange={(e) => setMaxParallelAgents(Number(e.target.value))}
                className="h-7 border-transparent bg-transparent py-0 text-[11px] text-[#93AB9D] hover:bg-[#14231B]"
              >
                {[2, 4, 6, 8, 10].map((n) => (
                  <option key={n} value={n}>
                    {n} agents
                  </option>
                ))}
              </Select>
            </div>

            <div className="flex items-center gap-1.5">
              <Button
                variant="ghost"
                size="xs"
                loading={scanning}
                disabled={!coreOnline}
                onClick={() => void handleDiscover()}
              >
                Scan
              </Button>
              <Button
                variant="primary"
                size="xs"
                loading={planning}
                disabled={!coreOnline}
                onClick={() => void handleGeneratePlan(false)}
              >
                <span>Create Plan</span>
                {!planning && <ArrowRight className="h-3.5 w-3.5" />}
              </Button>
            </div>
          </div>
        </div>

        {/* Production Risk Callout */}
        {needsProdConfirm && (
          <div className="flex w-full flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FBBF24]/35 bg-[#FBBF24]/10 px-4 py-2.5 text-xs text-[#FDE68A]">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-[#FBBF24]" />
              <span>{discovery?.prodRisk.reasons.join(" · ")}</span>
            </div>
            <label className="flex items-center gap-1.5 font-mono text-[11px] text-[#E7F2EB]">
              <input
                type="checkbox"
                checked={allowLiveFullTest}
                onChange={(e) => setAllowLiveFullTest(e.target.checked)}
                className="accent-[#22C55E]"
              />
              Confirm live full test
            </label>
          </div>
        )}

        {/* Quiet Advanced Chips Row */}
        <div className="w-full space-y-2.5">
          <div className="flex flex-wrap items-center justify-center gap-2">
            {[
              {
                key: "credentials" as const,
                icon: KeyRound,
                label: `+ Credentials${filledCredCount > 0 ? ` (${filledCredCount})` : ""}`,
              },
              {
                key: "db_sandbox" as const,
                icon: Database,
                label: "+ Database / Sandbox",
              },
              {
                key: "cache_trace" as const,
                icon: Zap,
                label: "+ Cache & Trace",
              },
            ].map(({ key, icon: Icon, label }) => {
              const open = openDisclosure === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => toggleDisclosure(key)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition ${
                    open
                      ? "border-[rgba(74,222,128,0.28)] bg-[#14231B] text-[#E7F2EB]"
                      : "border-transparent text-[#5A7365] hover:bg-[#0E1812] hover:text-[#93AB9D]"
                  }`}
                >
                  <Icon className="h-3 w-3" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          {openDisclosure === "credentials" && (
            <div className="animate-fade-in space-y-2 rounded-xl border border-[rgba(134,239,172,0.1)] bg-[#0C1510] p-3.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-[#93AB9D]">
                  Test accounts (always masked in logs &amp; reports)
                </span>
                <Button variant="ghost" size="xs" onClick={addCredential}>
                  <Plus className="h-3 w-3" /> Add
                </Button>
              </div>
              {credentials.map((cred, idx) => (
                <div key={idx} className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                  <Input
                    mono
                    className="sm:col-span-2"
                    value={cred.role}
                    onChange={(e) => updateCredential(idx, "role", e.target.value)}
                    placeholder="role"
                  />
                  <Input
                    className="sm:col-span-4"
                    value={cred.email ?? ""}
                    onChange={(e) => updateCredential(idx, "email", e.target.value)}
                    placeholder="email"
                  />
                  <Input
                    type="password"
                    className="sm:col-span-3"
                    value={cred.password ?? ""}
                    onChange={(e) => updateCredential(idx, "password", e.target.value)}
                    placeholder="password"
                  />
                  <Input
                    mono
                    className="sm:col-span-2"
                    value={cred.token ?? ""}
                    onChange={(e) => updateCredential(idx, "token", e.target.value)}
                    placeholder="token"
                  />
                  <div className="flex items-center justify-end sm:col-span-1">
                    <Button variant="ghost" size="xs" onClick={() => removeCredential(idx)}>
                      <Trash2 className="h-3.5 w-3.5 text-[#5A7365] hover:text-[#F87171]" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {openDisclosure === "db_sandbox" && (
            <div className="animate-fade-in grid grid-cols-1 gap-2.5 rounded-xl border border-[rgba(134,239,172,0.1)] bg-[#0C1510] p-3.5 sm:grid-cols-2">
              <Input
                mono
                type="password"
                className="sm:col-span-2"
                value={dbUrl}
                onChange={(e) => setDbUrl(e.target.value)}
                placeholder="Database URL (optional — PostgreSQL / Supabase URI)"
              />
              <Select
                value={sandboxKind}
                onChange={(e) => setSandboxKind(e.target.value as DesktopSandboxKind)}
              >
                <option value="auto">Sandbox: Auto</option>
                <option value="windows_sandbox">Windows Sandbox (.wsb)</option>
                <option value="cloud_desktop">Cloud Desktop</option>
                <option value="docker_gui">Docker GUI</option>
                <option value="host_readonly">Host Read-Only</option>
              </Select>
              <Input
                mono
                value={silentInstallArgs}
                onChange={(e) => setSilentInstallArgs(e.target.value)}
                placeholder="Silent install args (optional)"
              />
              <Input
                mono
                className="sm:col-span-2"
                value={uninstallCommand}
                onChange={(e) => setUninstallCommand(e.target.value)}
                placeholder="Uninstall command (optional)"
              />
            </div>
          )}

          {openDisclosure === "cache_trace" && (
            <div className="animate-fade-in flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[rgba(134,239,172,0.1)] bg-[#0C1510] px-4 py-3 text-xs">
              <label className="flex items-center gap-2 text-[#E7F2EB]">
                <input
                  type="checkbox"
                  checked={enableActionCache}
                  onChange={(e) => setEnableActionCache(e.target.checked)}
                  className="accent-[#22C55E]"
                />
                Reuse verified actions on repeat runs
              </label>
              <div className="flex items-center gap-2 text-[#93AB9D]">
                <span>Trace</span>
                <Select
                  mono
                  value={traceRecordingMode}
                  onChange={(e) =>
                    setTraceRecordingMode(e.target.value as TraceRecordingMode)
                  }
                >
                  <option value="always">Always</option>
                  <option value="on_failure">On Failure</option>
                  <option value="off">Off</option>
                </Select>
              </div>
            </div>
          )}
        </div>

        {/* Compact Discovery Snapshot */}
        {discovery && (
          <div className="animate-fade-in w-full space-y-3 rounded-2xl border border-[#22C55E]/25 bg-[#0C1510] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-[#E7F2EB]">
                {discovery.summary}
              </span>
              <Badge tone={discovery.prodRisk.isLikelyProd ? "amber" : "emerald"}>
                {discovery.prodRisk.isLikelyProd ? "prod detected" : "ready"}
              </Badge>
            </div>
            <div className="flex flex-wrap gap-3 font-mono text-[11px] text-[#93AB9D]">
              <span>Routes <strong className="text-[#E7F2EB]">{discovery.routes.length}</strong></span>
              <span>APIs <strong className="text-[#E7F2EB]">{discovery.apiEndpoints.length}</strong></span>
              <span>Tables <strong className="text-[#E7F2EB]">{discovery.dbTables.length}</strong></span>
              <span>Reqs <strong className="text-[#E7F2EB]">{discovery.requirements.length}</strong></span>
            </div>
            {discovery.stacks.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {discovery.stacks.map((stack) => (
                  <Badge key={stack} tone="emerald">
                    {stack}
                  </Badge>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Quiet Secondary Demo Link */}
        <p className="pt-2 text-xs text-[#5A7365]">
          Just exploring?{" "}
          <button
            type="button"
            disabled={!coreOnline}
            onClick={onWatchDemo}
            className="font-medium text-[#93AB9D] underline decoration-[#5A7365]/60 underline-offset-4 transition hover:text-[#34D399] hover:decoration-[#34D399]/60 disabled:opacity-40"
          >
            Watch a 6-agent live demo →
          </button>
        </p>
      </div>
    </div>
  );
}
