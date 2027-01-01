import { RustBridgeOsDriver } from "./rust-bridge-driver";
import type { OsDesktopDriver } from "./types";
import { WindowsPowerShellOsDriver } from "./windows-powershell-driver";

export async function resolveOsDesktopDriver(options?: {
  allowInput?: boolean;
  rustBridgeUrl?: string;
}): Promise<OsDesktopDriver> {
  const rust = new RustBridgeOsDriver({
    baseUrl: options?.rustBridgeUrl,
    allowInput: options?.allowInput,
  });
  if (await rust.isReachable()) {
    return rust;
  }
  return new WindowsPowerShellOsDriver({ allowInput: options?.allowInput });
}
