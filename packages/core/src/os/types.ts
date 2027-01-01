import type {
  OsDesktopSnapshot,
  OsHealth,
  OsUiElement,
  OsWindowInfo,
} from "@torve-qa/shared";

export interface CaptureScreenOptions {
  windowTitle?: string;
  maxWidth?: number;
  quality?: number;
}

export interface CaptureScreenResult {
  width: number;
  height: number;
  mimeType: "image/jpeg";
  dataBase64: string;
}

export interface OsDesktopDriver {
  readonly kind: "rust_native" | "windows_powershell" | "mock";
  health(): Promise<OsHealth>;
  listWindows(): Promise<OsWindowInfo[]>;
  captureScreen(opts?: CaptureScreenOptions): Promise<CaptureScreenResult>;
  getUiTree(opts?: {
    windowTitle?: string;
    maxElements?: number;
  }): Promise<OsDesktopSnapshot>;
  clickAt(
    x: number,
    y: number,
    opts?: { button?: "left" | "right"; doubleClick?: boolean }
  ): Promise<{ ok: boolean; error?: string }>;
  typeText(text: string): Promise<{ ok: boolean; error?: string }>;
  pressKey(key: string): Promise<{ ok: boolean; error?: string }>;
  scroll(
    x: number,
    y: number,
    deltaY: number
  ): Promise<{ ok: boolean; error?: string }>;
}

export function formatCompactOsUiText(elements: OsUiElement[]): string {
  return elements
    .map((el) => {
      const idHint = el.automationId ? ` id="${el.automationId}"` : "";
      const nameStr = el.name ? ` "${el.name}"` : "";
      return `[${el.index}] ${el.controlType}${idHint}${nameStr} (${el.cx}, ${el.cy})`;
    })
    .join("\n");
}
