import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export interface ExtensionManifestAudit {
  valid: boolean;
  manifestPath: string;
  extensionDir: string;
  name?: string;
  version?: string;
  manifestVersion?: number;
  popupPath?: string;
  backgroundPath?: string;
  contentScriptMatches: string[];
  permissions: string[];
  hostPermissions: string[];
  missingFiles: string[];
  permissionWarnings: string[];
  errors: string[];
}

const HIGH_PRIV_PERMISSIONS = new Set([
  "debugger",
  "webRequestBlocking",
  "cookies",
  "history",
  "management",
  "proxy",
  "privacy",
  "nativeMessaging",
]);

export function auditExtensionManifest(
  rawExtPath: string
): ExtensionManifestAudit {
  const extensionDir = resolve(rawExtPath);
  const manifestPath = join(extensionDir, "manifest.json");
  const missingFiles: string[] = [];
  const permissionWarnings: string[] = [];
  const errors: string[] = [];

  if (!existsSync(manifestPath)) {
    return {
      valid: false,
      manifestPath,
      extensionDir,
      contentScriptMatches: [],
      permissions: [],
      hostPermissions: [],
      missingFiles: ["manifest.json"],
      permissionWarnings: [],
      errors: [`manifest.json not found in ${extensionDir}`],
    };
  }

  let manifest: Record<string, any>;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<
      string,
      any
    >;
  } catch (err) {
    return {
      valid: false,
      manifestPath,
      extensionDir,
      contentScriptMatches: [],
      permissions: [],
      hostPermissions: [],
      missingFiles: [],
      permissionWarnings: [],
      errors: [
        `Invalid manifest.json: ${err instanceof Error ? err.message : String(err)}`,
      ],
    };
  }

  const name = typeof manifest.name === "string" ? manifest.name : undefined;
  const version =
    typeof manifest.version === "string" ? manifest.version : undefined;
  const manifestVersion =
    typeof manifest.manifest_version === "number"
      ? manifest.manifest_version
      : undefined;

  if (!name) errors.push('Missing required field "name".');
  if (!version) errors.push('Missing required field "version".');
  if (manifestVersion !== 2 && manifestVersion !== 3) {
    errors.push(
      `Unsupported or missing manifest_version (${String(manifestVersion)}). Expected 2 or 3.`
    );
  }

  const popupPath: string | undefined =
    manifestVersion === 3
      ? manifest.action?.default_popup
      : manifest.browser_action?.default_popup;

  if (popupPath && !existsSync(join(extensionDir, popupPath))) {
    missingFiles.push(popupPath);
    errors.push(`Popup file missing on disk: ${popupPath}`);
  }

  let backgroundPath: string | undefined;
  if (manifestVersion === 3) {
    backgroundPath = manifest.background?.service_worker;
    if (backgroundPath && !existsSync(join(extensionDir, backgroundPath))) {
      missingFiles.push(backgroundPath);
      errors.push(`Service worker missing on disk: ${backgroundPath}`);
    }
  } else if (manifestVersion === 2) {
    const scripts = Array.isArray(manifest.background?.scripts)
      ? (manifest.background.scripts as string[])
      : [];
    backgroundPath = scripts[0];
    for (const s of scripts) {
      if (!existsSync(join(extensionDir, s))) {
        missingFiles.push(s);
        errors.push(`Background script missing on disk: ${s}`);
      }
    }
  }

  const contentScriptMatches: string[] = [];
  if (Array.isArray(manifest.content_scripts)) {
    for (const cs of manifest.content_scripts) {
      if (Array.isArray(cs?.matches)) {
        contentScriptMatches.push(...cs.matches.map(String));
      }
      if (Array.isArray(cs?.js)) {
        for (const f of cs.js) {
          if (!existsSync(join(extensionDir, String(f)))) {
            missingFiles.push(String(f));
            errors.push(`Content script missing on disk: ${f}`);
          }
        }
      }
      if (Array.isArray(cs?.css)) {
        for (const f of cs.css) {
          if (!existsSync(join(extensionDir, String(f)))) {
            missingFiles.push(String(f));
            errors.push(`Content CSS missing on disk: ${f}`);
          }
        }
      }
    }
  }

  const permissions = Array.isArray(manifest.permissions)
    ? manifest.permissions.map(String)
    : [];
  const hostPermissions = Array.isArray(manifest.host_permissions)
    ? manifest.host_permissions.map(String)
    : [];

  for (const perm of permissions) {
    if (HIGH_PRIV_PERMISSIONS.has(perm)) {
      permissionWarnings.push(`High-privilege permission requested: "${perm}"`);
    }
    if (perm === "<all_urls>") {
      permissionWarnings.push('Broad host access requested: "<all_urls>"');
    }
  }
  for (const hp of hostPermissions) {
    if (hp === "<all_urls>" || hp === "*://*/*") {
      permissionWarnings.push(`Broad host_permission requested: "${hp}"`);
    }
  }
  if (
    permissions.includes("tabs") &&
    hostPermissions.some((h) => h.includes("*"))
  ) {
    permissionWarnings.push(
      'Combination of "tabs" permission with wildcard host_permissions grants broad URL visibility.'
    );
  }

  return {
    valid: errors.length === 0,
    manifestPath,
    extensionDir,
    name,
    version,
    manifestVersion,
    popupPath,
    backgroundPath,
    contentScriptMatches,
    permissions,
    hostPermissions,
    missingFiles,
    permissionWarnings,
    errors,
  };
}
