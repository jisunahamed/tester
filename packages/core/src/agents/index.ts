import { ApiFuzzerAgent } from "./api-fuzzer";
import { CliRunnerAgent } from "./cli-runner";
import { DbRlsAgent } from "./db-rls";
import { ExtensionRunnerAgent } from "./extension-runner";
import { FunctionalBrowserAgent } from "./functional-browser";
import { OsDesktopAgent } from "./os-desktop";
import { SubAgentRegistry } from "./registry";
import { RequirementsAuditorAgent } from "./requirements-auditor";
import { SecurityHygieneAgent } from "./security-hygiene";
import { UIInspectorAgent } from "./ui-inspector";

export * from "./types";
export * from "./registry";
export * from "./requirements-auditor";
export * from "./functional-browser";
export * from "./ui-inspector";
export * from "./api-fuzzer";
export * from "./db-rls";
export * from "./security-hygiene";
export * from "./extension-runner";
export * from "./cli-runner";
export * from "./os-desktop";

export function createDefaultAgentRegistry(): SubAgentRegistry {
  const registry = new SubAgentRegistry();
  registry.register(new RequirementsAuditorAgent());
  registry.register(new FunctionalBrowserAgent());
  registry.register(new UIInspectorAgent());
  registry.register(new ApiFuzzerAgent());
  registry.register(new DbRlsAgent());
  registry.register(new SecurityHygieneAgent());
  registry.register(new ExtensionRunnerAgent());
  registry.register(new CliRunnerAgent());
  registry.register(new OsDesktopAgent());
  return registry;
}
