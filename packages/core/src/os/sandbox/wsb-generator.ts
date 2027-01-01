export function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export interface WsbXmlOptions {
  hostStagingDir: string;
  guestStagingDir?: string;
  installerHostDir?: string;
  installerGuestDir?: string;
  networking?: boolean;
  vGpu?: boolean;
  memoryMb?: number;
  logonCommand: string;
}

export function generateWsbXml(opts: WsbXmlOptions): string {
  const guestStaging =
    opts.guestStagingDir ??
    "C:\\Users\\WDAGUtilityAccount\\Desktop\\torve-sandbox";
  const networking = opts.networking === false ? "Disable" : "Enable";
  const vGpu = opts.vGpu === false ? "Disable" : "Enable";
  const memoryMb = Math.max(2048, Math.min(opts.memoryMb ?? 4096, 16384));

  const mappedFolders: string[] = [
    `    <MappedFolder>
      <HostFolder>${escapeXml(opts.hostStagingDir)}</HostFolder>
      <SandboxFolder>${escapeXml(guestStaging)}</SandboxFolder>
      <ReadOnly>false</ReadOnly>
    </MappedFolder>`,
  ];

  if (opts.installerHostDir) {
    const instGuest =
      opts.installerGuestDir ??
      "C:\\Users\\WDAGUtilityAccount\\Desktop\\torve-installer";
    mappedFolders.push(`    <MappedFolder>
      <HostFolder>${escapeXml(opts.installerHostDir)}</HostFolder>
      <SandboxFolder>${escapeXml(instGuest)}</SandboxFolder>
      <ReadOnly>true</ReadOnly>
    </MappedFolder>`);
  }

  return `<?xml version="1.0" encoding="utf-8"?>
<Configuration>
  <VGpu>${vGpu}</VGpu>
  <Networking>${networking}</Networking>
  <MemoryInMB>${memoryMb}</MemoryInMB>
  <MappedFolders>
${mappedFolders.join("\n")}
  </MappedFolders>
  <LogonCommand>
    <Command>${escapeXml(opts.logonCommand)}</Command>
  </LogonCommand>
</Configuration>`;
}

export function buildGuestAgentScript(guestStagingDir: string): string {
  return `$ErrorActionPreference = 'Continue'
$ipc = Join-Path '${guestStagingDir}' 'ipc'
New-Item -ItemType Directory -Force -Path $ipc | Out-Null
@{ ready = $true; timestamp = (Get-Date).ToString('o') } | ConvertTo-Json | Set-Content (Join-Path $ipc 'ready.json')

while ($true) {
  $reqs = Get-ChildItem -Path $ipc -Filter 'req-*.json' -ErrorAction SilentlyContinue
  foreach ($rf in $reqs) {
    try {
      $req = Get-Content $rf.FullName -Raw | ConvertFrom-Json
      Remove-Item $rf.FullName -Force -ErrorAction SilentlyContinue
      $res = @{ id = $req.id; ok = $true }
      if ($req.op -eq 'exec') {
        $out = Invoke-Expression $req.command 2>&1 | Out-String
        $res.exitCode = if ($LASTEXITCODE -ne $null) { [int]$LASTEXITCODE } else { 0 }
        $res.stdout = $out
        $res.stderr = ''
      } elseif ($req.op -eq 'pathExists') {
        $res.exists = Test-Path $req.path
      } elseif ($req.op -eq 'installedApps') {
        $apps = @()
        $paths = @(
          'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
          'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
          'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
        )
        foreach ($p in $paths) {
          Get-ItemProperty $p -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName } | ForEach-Object {
            $apps += @{
              name = [string]$_.DisplayName
              version = [string]$_.DisplayVersion
              uninstallString = [string]$_.UninstallString
              installLocation = [string]$_.InstallLocation
            }
          }
        }
        $res.apps = $apps
      }
      $res | ConvertTo-Json -Depth 6 | Set-Content (Join-Path $ipc ("res-$($req.id).json"))
    } catch {
      @{ id = 'err'; ok = $false; error = $_.Exception.Message } | ConvertTo-Json | Set-Content (Join-Path $ipc ("res-$($rf.BaseName).json"))
    }
  }
  Start-Sleep -Milliseconds 300
}
`;
}
