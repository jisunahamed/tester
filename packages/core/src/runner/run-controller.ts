import type { RunControlState } from "@torve-qa/shared";
import type { WsHub } from "../ws/hub";

export interface RunControllerSnapshot {
  activeRunId: string | null;
  controlState: RunControlState;
  paused: boolean;
}

export class RunController {
  private activeRunId: string | null = null;
  private controlState: RunControlState = "idle";
  private abortController: AbortController | null = null;
  private paused = false;
  private resumeResolvers: Array<() => void> = [];

  constructor(private readonly hub?: WsHub) {}

  start(runId: string): AbortSignal {
    if (this.abortController) {
      this.abortController.abort(new Error("Superseded by new run"));
    }
    this.activeRunId = runId;
    this.controlState = "running";
    this.paused = false;
    this.resumeResolvers = [];
    this.abortController = new AbortController();

    this.hub?.broadcast({
      type: "run:status",
      timestamp: new Date().toISOString(),
      payload: {
        runId,
        status: "running",
        message: "Run started.",
      },
    });

    return this.abortController.signal;
  }

  getSignal(): AbortSignal | undefined {
    return this.abortController?.signal;
  }

  getState(): RunControllerSnapshot {
    return {
      activeRunId: this.activeRunId,
      controlState: this.controlState,
      paused: this.paused,
    };
  }

  isPaused(): boolean {
    return this.paused;
  }

  pause(runId?: string): boolean {
    if (!this.activeRunId || (runId && runId !== this.activeRunId)) {
      return false;
    }
    if (this.controlState !== "running") return false;
    this.paused = true;
    this.controlState = "paused";
    this.hub?.broadcast({
      type: "run:status",
      timestamp: new Date().toISOString(),
      payload: {
        runId: this.activeRunId,
        status: "running",
        message: "Run paused by operator.",
      },
    });
    return true;
  }

  resume(runId?: string): boolean {
    if (!this.activeRunId || (runId && runId !== this.activeRunId)) {
      return false;
    }
    if (!this.paused) return false;
    this.paused = false;
    this.controlState = "running";
    const resolvers = this.resumeResolvers.splice(0);
    for (const r of resolvers) r();
    this.hub?.broadcast({
      type: "run:status",
      timestamp: new Date().toISOString(),
      payload: {
        runId: this.activeRunId,
        status: "running",
        message: "Run resumed.",
      },
    });
    return true;
  }

  abort(runId?: string): boolean {
    if (!this.activeRunId || (runId && runId !== this.activeRunId)) {
      return false;
    }
    const id = this.activeRunId;
    this.paused = false;
    this.controlState = "aborted";
    const resolvers = this.resumeResolvers.splice(0);
    for (const r of resolvers) r();
    this.abortController?.abort(new Error("Run aborted by operator"));
    this.hub?.broadcast({
      type: "run:status",
      timestamp: new Date().toISOString(),
      payload: {
        runId: id,
        status: "aborted",
        message: "Run aborted by operator.",
      },
    });
    return true;
  }

  complete(runId?: string, status: "completed" | "aborted" | "failed" = "completed"): void {
    if (runId && this.activeRunId && runId !== this.activeRunId) return;
    const id = this.activeRunId ?? runId;
    this.paused = false;
    this.controlState = status === "aborted" ? "aborted" : "idle";
    const resolvers = this.resumeResolvers.splice(0);
    for (const r of resolvers) r();
    if (id) {
      this.hub?.broadcast({
        type: "run:status",
        timestamp: new Date().toISOString(),
        payload: {
          runId: id,
          status,
          message: `Run ${status}.`,
        },
      });
    }
    this.activeRunId = null;
    this.abortController = null;
  }

  async waitIfPaused(signal?: AbortSignal): Promise<void> {
    while (this.paused) {
      if (signal?.aborted) {
        return;
      }
      await new Promise<void>((resolve) => {
        const onResume = () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        const onAbort = () => {
          const idx = this.resumeResolvers.indexOf(onResume);
          if (idx >= 0) this.resumeResolvers.splice(idx, 1);
          resolve();
        };
        this.resumeResolvers.push(onResume);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
  }
}
