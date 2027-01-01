import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

export interface SecretRule {
  id: string;
  description: string;
  severity: "critical" | "high" | "medium";
  pattern: RegExp;
}

export interface SecretFinding {
  ruleId: string;
  description: string;
  severity: "critical" | "high" | "medium";
  source: string;
  line: number;
  redactedMatch: string;
}

// Curated TypeScript port of high-signal gitleaks.toml rules (20 rules)
export const GITLEAKS_RULES: SecretRule[] = [
  {
    id: "aws-access-key-id",
    description: "AWS Access Key ID",
    severity: "critical",
    pattern: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    id: "github-pat",
    description: "GitHub Personal Access Token",
    severity: "critical",
    pattern: /\bghp_[A-Za-z0-9]{36}\b/g,
  },
  {
    id: "github-fine-grained-pat",
    description: "GitHub Fine-Grained Token",
    severity: "critical",
    pattern: /\bgithub_pat_[A-Za-z0-9_]{40,}\b/g,
  },
  {
    id: "stripe-live-secret",
    description: "Stripe Live Secret Key",
    severity: "critical",
    pattern: /\bsk_live_[0-9a-zA-Z]{20,}\b/g,
  },
  {
    id: "stripe-test-secret",
    description: "Stripe Test Secret Key",
    severity: "medium",
    pattern: /\bsk_test_[0-9a-zA-Z]{24,}\b/g,
  },
  {
    id: "openai-api-key",
    description: "OpenAI API Key",
    severity: "critical",
    pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/g,
  },
  {
    id: "anthropic-api-key",
    description: "Anthropic API Key",
    severity: "critical",
    pattern: /\bsk-ant-[A-Za-z0-9_-]{24,}\b/g,
  },
  {
    id: "google-api-key",
    description: "Google API Key",
    severity: "high",
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g,
  },
  {
    id: "supabase-service-role-key",
    description: "Supabase Service Role Assignment",
    severity: "critical",
    pattern: /SUPABASE_SERVICE_ROLE_KEY\s*[:=]\s*["']?eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
  },
  {
    id: "postgres-uri-with-password",
    description: "PostgreSQL URI with embedded password",
    severity: "critical",
    pattern: /postgres(?:ql)?:\/\/[^:\s"'`]+:[^@\s"'`]{4,}@[^\s"'`]+/g,
  },
  {
    id: "mongodb-uri-with-password",
    description: "MongoDB URI with embedded password",
    severity: "critical",
    pattern: /mongodb(?:\+srv)?:\/\/[^:\s"'`]+:[^@\s"'`]{4,}@[^\s"'`]+/g,
  },
  {
    id: "private-key-pem",
    description: "PEM Private Key Block",
    severity: "critical",
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
  },
  {
    id: "slack-token",
    description: "Slack API Token",
    severity: "high",
    pattern: /\bxox[baprs]-[0-9]{10,}-[0-9A-Za-z-]{10,}\b/g,
  },
  {
    id: "slack-webhook",
    description: "Slack Incoming Webhook URL",
    severity: "high",
    pattern: /https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]+/g,
  },
  {
    id: "discord-webhook",
    description: "Discord Webhook URL",
    severity: "high",
    pattern: /https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/[0-9]+\/[A-Za-z0-9_-]+/g,
  },
  {
    id: "twilio-api-key",
    description: "Twilio Account SID / Auth Token",
    severity: "high",
    pattern: /\bSK[0-9a-fA-F]{32}\b/g,
  },
  {
    id: "sendgrid-api-key",
    description: "SendGrid API Key",
    severity: "critical",
    pattern: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g,
  },
  {
    id: "generic-secret-assignment",
    description: "Hardcoded SECRET_KEY assignment",
    severity: "high",
    pattern: /\b(?:SECRET_KEY|JWT_SECRET|PRIVATE_SECRET)\s*[:=]\s*["'][A-Za-z0-9/+_=.-]{16,}["']/g,
  },
  {
    id: "generic-api-key-assignment",
    description: "Hardcoded API_KEY assignment",
    severity: "high",
    pattern: /\b(?:API_KEY|ACCESS_TOKEN)\s*[:=]\s*["'][A-Za-z0-9/+_=.-]{20,}["']/g,
  },
  {
    id: "huggingface-token",
    description: "HuggingFace Access Token",
    severity: "high",
    pattern: /\bhf_[A-Za-z0-9]{30,}\b/g,
  },
];

const IGNORE_FILE_PATTERNS = [
  /(^|\/)node_modules(\/|$)/i,
  /(^|\/)\.git(\/|$)/i,
  /(^|\/)dist(\/|$)/i,
  /(^|\/)build(\/|$)/i,
  /(^|\/)\.next(\/|$)/i,
  /(^|\/)target(\/|$)/i,
  /(^|\/)coverage(\/|$)/i,
  /\.env\.example$/i,
  /\.env\.sample$/i,
  /\.env\.template$/i,
  /package-lock\.json$/i,
  /bun\.lock$/i,
  /yarn\.lock$/i,
];

const FALSE_POSITIVE_MARKERS = /EXAMPLE|DUMMY|PLACEHOLDER|YOUR[_-]?KEY|CHANGE[_-]?ME|XXXXXX|00000000/i;

export function redactSecret(secret: string): string {
  const clean = secret.trim();
  if (clean.length <= 10) return "****";
  return `${clean.slice(0, 8)}****${clean.slice(-4)}`;
}

export function scanTextForSecrets(
  content: string,
  source: string
): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const lines = content.split(/\r?\n/);

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    if (!line || line.length > 50_000) continue;

    for (const rule of GITLEAKS_RULES) {
      rule.pattern.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = rule.pattern.exec(line)) !== null) {
        const match = m[0];
        if (FALSE_POSITIVE_MARKERS.test(match)) {
          continue;
        }
        findings.push({
          ruleId: rule.id,
          description: rule.description,
          severity: rule.severity,
          source,
          line: lineIdx + 1,
          redactedMatch: redactSecret(match),
        });
        if (findings.length >= 100) return findings;
      }
    }
  }

  return findings;
}

export function shouldSkipSecretScanFile(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, "/");
  return IGNORE_FILE_PATTERNS.some((re) => re.test(normalized));
}

export function scanRepositoryForSecrets(
  repoPath: string,
  maxFiles = 500
): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const stack: string[] = [repoPath];
  let scanned = 0;

  while (stack.length > 0 && scanned < maxFiles && findings.length < 100) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (scanned >= maxFiles || findings.length >= 100) break;
      const abs = join(dir, entry.name);
      const rel = relative(repoPath, abs).replace(/\\/g, "/");
      if (shouldSkipSecretScanFile(rel)) continue;

      if (entry.isDirectory()) {
        stack.push(abs);
      } else if (entry.isFile()) {
        if (!/\.(ts|tsx|js|jsx|mjs|cjs|json|env|yml|yaml|toml|py|sql|md|html|rs)$/i.test(entry.name)) {
          continue;
        }
        scanned += 1;
        try {
          const content = readFileSync(abs, "utf8");
          if (content.length > 500_000) continue;
          findings.push(...scanTextForSecrets(content, rel));
        } catch {
          // ignore unreadable files
        }
      }
    }
  }

  return findings.slice(0, 100);
}
