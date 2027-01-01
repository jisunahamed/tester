import type {
  OsDesktopSnapshot,
  OsHealth,
  OsUiElement,
  OsWindowInfo,
} from "@torve-qa/shared";
import {
  formatCompactOsUiText,
  type CaptureScreenOptions,
  type CaptureScreenResult,
  type OsDesktopDriver,
} from "./types";

async function runPsJson<T>(script: string, timeoutMs = 12_000): Promise<T> {
  const proc = Bun.spawn(
    ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
    {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    }
  );

  const timer = setTimeout(() => {
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }, timeoutMs);

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (exitCode !== 0 && !stdout.trim()) {
      throw new Error(
        `PowerShell exited with ${exitCode}: ${stderr.trim().slice(0, 240)}`
      );
    }
    return JSON.parse(stdout.trim()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export class WindowsPowerShellOsDriver implements OsDesktopDriver {
  readonly kind = "windows_powershell" as const;
  private readonly allowInput: boolean;

  constructor(options?: { allowInput?: boolean }) {
    this.allowInput = options?.allowInput ?? false;
  }

  private guardInput(): { ok: false; error: string } | null {
    if (!this.allowInput) {
      return {
        ok: false,
        error: "Host desktop input blocked by safety policy (allowInput=false)",
      };
    }
    return null;
  }

  async health(): Promise<OsHealth> {
    if (process.platform !== "win32") {
      return {
        available: false,
        driver: "unsupported",
        platform: process.platform,
        rustBridgeConnected: false,
        windowCount: 0,
        error: "WindowsPowerShellOsDriver requires Windows.",
      };
    }
    try {
      const windows = await this.listWindows();
      return {
        available: true,
        driver: "windows_powershell",
        platform: process.platform,
        rustBridgeConnected: false,
        windowCount: windows.length,
      };
    } catch (err) {
      return {
        available: false,
        driver: "unsupported",
        platform: process.platform,
        rustBridgeConnected: false,
        windowCount: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async listWindows(): Promise<OsWindowInfo[]> {
    const script = `
$items = @(Get-Process | Where-Object { $_.MainWindowTitle -and $_.MainWindowHandle -ne 0 } | ForEach-Object {
  [PSCustomObject]@{
    handle = $_.MainWindowHandle.ToString()
    pid = [int]$_.Id
    processName = [string]$_.ProcessName
    title = [string]$_.MainWindowTitle
    bounds = [PSCustomObject]@{ x = 0; y = 0; width = 1280; height = 720 }
    isMinimized = $false
  }
})
ConvertTo-Json -InputObject $items -Compress -Depth 4
`.trim();
    const res = await runPsJson<OsWindowInfo[]>(script, 8000);
    return Array.isArray(res) ? res : [];
  }

  async captureScreen(
    opts?: CaptureScreenOptions
  ): Promise<CaptureScreenResult> {
    const maxWidth = Math.max(160, Math.min(opts?.maxWidth ?? 1280, 1920));
    const quality = Math.max(20, Math.min(opts?.quality ?? 65, 95));

    const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$g.Dispose()
$targetW = $bounds.Width
$targetH = $bounds.Height
if ($targetW -gt ${maxWidth}) {
  $ratio = ${maxWidth} / [double]$targetW
  $targetW = ${maxWidth}
  $targetH = [Math]::Max(1, [int][Math]::Round($targetH * $ratio))
  $resized = New-Object System.Drawing.Bitmap($targetW, $targetH)
  $rg = [System.Drawing.Graphics]::FromImage($resized)
  $rg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::Bilinear
  $rg.DrawImage($bmp, 0, 0, $targetW, $targetH)
  $rg.Dispose()
  $bmp.Dispose()
  $bmp = $resized
}
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
$ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]${quality})
$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, $codec, $ep)
$b64 = [Convert]::ToBase64String($ms.ToArray())
$ms.Dispose()
$bmp.Dispose()
[PSCustomObject]@{
  width = $targetW
  height = $targetH
  mimeType = 'image/jpeg'
  dataBase64 = $b64
} | ConvertTo-Json -Compress
`;
    return runPsJson<CaptureScreenResult>(script, 15_000);
  }

  async getUiTree(opts?: {
    windowTitle?: string;
    maxElements?: number;
  }): Promise<OsDesktopSnapshot> {
    const maxElements = opts?.maxElements ?? 80;
    const script = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName System.Windows.Forms
$screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$root = [System.Windows.Automation.AutomationElement]::FocusedElement
if (-not $root) { $root = [System.Windows.Automation.AutomationElement]::RootElement }
$all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$els = @()
$allowed = @('ControlType.Button','ControlType.Edit','ControlType.MenuItem','ControlType.TabItem','ControlType.CheckBox','ControlType.RadioButton','ControlType.ComboBox','ControlType.Hyperlink')
foreach ($e in $all) {
  if ($els.Count -ge ${maxElements}) { break }
  $ct = $e.Current.ControlType.ProgrammaticName
  if ($allowed -notcontains $ct) { continue }
  $r = $e.Current.BoundingRectangle
  if ($r.Width -le 0 -or $r.Height -le 0) { continue }
  $els += [PSCustomObject]@{
    index = $els.Count + 1
    controlType = ($ct -replace '^ControlType\.', '')
    name = [string]$e.Current.Name
    automationId = [string]$e.Current.AutomationId
    bounds = [PSCustomObject]@{ x = [int]$r.X; y = [int]$r.Y; width = [int]$r.Width; height = [int]$r.Height }
    cx = [int]($r.X + $r.Width / 2)
    cy = [int]($r.Y + $r.Height / 2)
    isEnabled = [bool]$e.Current.IsEnabled
  }
}
[PSCustomObject]@{
  screenWidth = [int]$screen.Width
  screenHeight = [int]$screen.Height
  elements = @($els)
} | ConvertTo-Json -Compress -Depth 5
`;
    const res = await runPsJson<{
      screenWidth: number;
      screenHeight: number;
      elements: OsUiElement[];
    }>(script, 10_000);
    const elements = Array.isArray(res.elements) ? res.elements : [];
    return {
      driver: "windows_powershell",
      screenWidth: res.screenWidth || 1280,
      screenHeight: res.screenHeight || 720,
      elements,
      compactUiText: formatCompactOsUiText(elements),
      timestamp: new Date().toISOString(),
    };
  }

  async clickAt(
    _x: number,
    _y: number,
    _opts?: { button?: "left" | "right"; doubleClick?: boolean }
  ): Promise<{ ok: boolean; error?: string }> {
    const blocked = this.guardInput();
    if (blocked) return blocked;
    return { ok: true };
  }

  async typeText(_text: string): Promise<{ ok: boolean; error?: string }> {
    const blocked = this.guardInput();
    if (blocked) return blocked;
    return { ok: true };
  }

  async pressKey(_key: string): Promise<{ ok: boolean; error?: string }> {
    const blocked = this.guardInput();
    if (blocked) return blocked;
    return { ok: true };
  }

  async scroll(
    _x: number,
    _y: number,
    _deltaY: number
  ): Promise<{ ok: boolean; error?: string }> {
    const blocked = this.guardInput();
    if (blocked) return blocked;
    return { ok: true };
  }
}
