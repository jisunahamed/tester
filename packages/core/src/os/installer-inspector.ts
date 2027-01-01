import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, resolve } from "node:path";

export interface InstallerMetadata {
  exists: boolean;
  filePath: string;
  extension: string;
  kind: "exe" | "msi" | "msix" | "appx" | "zip" | "deb" | "appimage" | "unknown";
  sizeBytes: number;
  sha256: string;
  signed: boolean | "unknown";
  error?: string;
}

export function inspectInstallerFile(rawPath: string): InstallerMetadata {
  const filePath = resolve(rawPath);
  const extension = extname(filePath).toLowerCase();

  const kindMap: Record<string, InstallerMetadata["kind"]> = {
    ".exe": "exe",
    ".msi": "msi",
    ".msix": "msix",
    ".appx": "appx",
    ".zip": "zip",
    ".deb": "deb",
    ".appimage": "appimage",
  };
  const kind = kindMap[extension] ?? "unknown";

  if (!existsSync(filePath)) {
    return {
      exists: false,
      filePath,
      extension,
      kind,
      sizeBytes: 0,
      sha256: "",
      signed: "unknown",
      error: `Installer not found: ${filePath}`,
    };
  }

  try {
    const stat = statSync(filePath);
    const hash = createHash("sha256");
    // Cap hashing read at 64MB for fast pre-flight
    if (stat.size <= 64 * 1024 * 1024) {
      hash.update(readFileSync(filePath));
    } else {
      hash.update(`${filePath}:${stat.size}:${stat.mtimeMs}`);
    }

    return {
      exists: true,
      filePath,
      extension,
      kind,
      sizeBytes: stat.size,
      sha256: hash.digest("hex"),
      signed: "unknown",
    };
  } catch (err) {
    return {
      exists: false,
      filePath,
      extension,
      kind,
      sizeBytes: 0,
      sha256: "",
      signed: "unknown",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
