import type { DesktopSandboxKind } from "@torve-qa/shared";
import type { OsDesktopDriver } from "../types";

export type ConcreteSandboxKind = Exclude<DesktopSandboxKind, "auto">;

export interface InstalledAppEntry {
  name: string;
  version?: string;
  uninstallString?: string;
  installLocation?: string;
}

export interface GuestExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface DesktopSandboxSession {
  id: string;
  kind: ConcreteSandboxKind;
  driver: OsDesktopDriver;
  execGuestCommand(
    command: string,
    opts?: { timeoutMs?: number }
  ): Promise<GuestExecResult>;
  listInstalledApps(): Promise<InstalledAppEntry[]>;
  pathExists(guestPath: string): Promise<boolean>;
  destroy(): Promise<void>;
}

export interface SandboxProvisionOptions {
  runId: string;
  testCaseId: string;
  installerPath?: string;
  dataDir: string;
  timeoutSec?: number;
  networking?: boolean;
  memoryMb?: number;
}

export interface DesktopSandboxProvider {
  readonly kind: ConcreteSandboxKind;
  isAvailable(): Promise<boolean>;
  provision(opts: SandboxProvisionOptions): Promise<DesktopSandboxSession>;
}
