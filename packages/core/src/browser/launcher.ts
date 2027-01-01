import { existsSync } from "node:fs";
import { chromium } from "patchright";

export interface BrowserExecutableInfo {
  executablePath?: string;
  source: "patchright-chromium" | "system-chrome" | "system-edge" | "missing";
  ready: boolean;
}

const WINDOWS_FALLBACK_CANDIDATES: Array<{
  path: string;
  source: "system-chrome" | "system-edge";
}> = [
  {
    path: `${process.env.ProgramFiles ?? "C:\\Program Files"}\\Google\\Chrome\\Application\\chrome.exe`,
    source: "system-chrome",
  },
  {
    path: `${process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)"}\\Google\\Chrome\\Application\\chrome.exe`,
    source: "system-chrome",
  },
  {
    path: `${process.env.ProgramFiles ?? "C:\\Program Files"}\\Microsoft\\Edge\\Application\\msedge.exe`,
    source: "system-edge",
  },
  {
    path: `${process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)"}\\Microsoft\\Edge\\Application\\msedge.exe`,
    source: "system-edge",
  },
];

export function resolveBrowserExecutable(): BrowserExecutableInfo {
  try {
    const bundled = chromium.executablePath();
    if (bundled && existsSync(bundled)) {
      return {
        executablePath: bundled,
        source: "patchright-chromium",
        ready: true,
      };
    }
  } catch {
    // Fall through to system Chrome / Edge
  }

  for (const candidate of WINDOWS_FALLBACK_CANDIDATES) {
    if (candidate.path && existsSync(candidate.path)) {
      return {
        executablePath: candidate.path,
        source: candidate.source,
        ready: true,
      };
    }
  }

  return {
    executablePath: undefined,
    source: "missing",
    ready: false,
  };
}

export function checkBrowserHealth(): {
  ready: boolean;
  engine: "patchright";
  executableSource: string;
} {
  const info = resolveBrowserExecutable();
  return {
    ready: info.ready,
    engine: "patchright",
    executableSource: info.source,
  };
}
