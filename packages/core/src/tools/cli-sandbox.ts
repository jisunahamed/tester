const ANSI_REGEX =
  // eslint-disable-next-line no-control-regex
  /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;

const SECRET_ENV_PATTERN =
  /(TOKEN|SECRET|KEY|PASSWORD|PASS|CREDENTIAL|AUTH|DATABASE_URL|TORVE_API)/i;

const SAFE_WINDOWS_ENV_KEYS = new Set([
  "PATH",
  "Path",
  "SYSTEMROOT",
  "SystemRoot",
  "TEMP",
  "TMP",
  "PATHEXT",
  "COMSPEC",
  "ComSpec",
  "USERPROFILE",
  "HOME",
  "APPDATA",
  "LOCALAPPDATA",
  "NODE_ENV",
  "WINDIR",
  "windir",
]);

export function stripAnsi(text: string): string {
  return text.replace(ANSI_REGEX, "");
}

/**
 * Safely tokenizes a CLI base command string honoring single and double quotes
 * (supports Windows paths with spaces like `"C:\Program Files\...\tool.exe"`).
 */
export function parseBaseCommand(cliCommand: string): string[] {
  const tokens: string[] = [];
  const input = cliCommand.trim();
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

export function buildSanitizedEnv(
  extraEnv?: Record<string, string>
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (SECRET_ENV_PATTERN.test(key)) continue;
    if (SAFE_WINDOWS_ENV_KEYS.has(key)) {
      env[key] = value;
    }
  }
  if (extraEnv) {
    for (const [k, v] of Object.entries(extraEnv)) {
      if (!SECRET_ENV_PATTERN.test(k)) {
        env[k] = v;
      }
    }
  }
  return env;
}

export function redactEnvSecrets(text: string): string {
  let out = text;
  for (const [key, val] of Object.entries(process.env)) {
    if (SECRET_ENV_PATTERN.test(key) && val && val.length >= 8) {
      out = out.split(val).join("[REDACTED]");
    }
  }
  return out;
}

export interface CliExecResult {
  command: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

export async function execCliCommand(options: {
  commandTokens: string[];
  args?: string[];
  cwd: string;
  stdin?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  extraEnv?: Record<string, string>;
  signal?: AbortSignal;
}): Promise<CliExecResult> {
  const fullCmd = [...options.commandTokens, ...(options.args ?? [])];
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxOutputBytes = options.maxOutputBytes ?? 65_536;
  const start = Date.now();
  let timedOut = false;

  const proc = Bun.spawn(fullCmd, {
    cwd: options.cwd,
    env: buildSanitizedEnv(options.extraEnv),
    stdin: options.stdin !== undefined ? "pipe" : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

  if (options.stdin !== undefined && proc.stdin) {
    try {
      proc.stdin.write(options.stdin);
      proc.stdin.end();
    } catch {
      // ignore closed pipe
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }, timeoutMs);

  const onAbort = () => {
    try {
      proc.kill();
    } catch {
      // ignore
    }
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const [rawOut, rawErr, exitCode] = await Promise.all([
      proc.stdout ? new Response(proc.stdout).text().catch(() => "") : Promise.resolve(""),
      proc.stderr ? new Response(proc.stderr).text().catch(() => "") : Promise.resolve(""),
      proc.exited.catch(() => null),
    ]);

    const truncate = (s: string) =>
      s.length > maxOutputBytes
        ? `${s.slice(0, maxOutputBytes)}\n... [truncated at ${maxOutputBytes} bytes]`
        : s;

    return {
      command: fullCmd.join(" "),
      exitCode: timedOut ? null : exitCode,
      stdout: redactEnvSecrets(truncate(stripAnsi(rawOut))),
      stderr: redactEnvSecrets(truncate(stripAnsi(rawErr))),
      timedOut,
      durationMs: Date.now() - start,
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}
