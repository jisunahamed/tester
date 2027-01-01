export const AGENT_COLOR_PALETTE = [
  "#38BDF8", // Auth
  "#FB923C", // Fuzzer
  "#A78BFA", // RLS
  "#34D399", // Flow
  "#F43F5E", // UI
  "#FACC15", // Edge
  "#2DD4BF", // API
  "#E879F9", // Security
  "#60A5FA", // Req
  "#4ADE80", // Smoke
] as const;

export function pickAgentColor(index: number): string {
  return AGENT_COLOR_PALETTE[Math.abs(index) % AGENT_COLOR_PALETTE.length];
}

export interface OverlayConfig {
  agentName: string;
  color: string;
}

/**
 * Generates an injectable initScript that creates an isolated, pointer-events: none
 * overlay root tagged with data-torve-overlay="true" so buildDomTree.js ignores it.
 */
export function buildCursorOverlayInitScript(config: OverlayConfig): string {
  const safeName = JSON.stringify(config.agentName);
  const safeColor = JSON.stringify(config.color);

  return `(() => {
    const AGENT_NAME = ${safeName};
    const AGENT_COLOR = ${safeColor};
    const ROOT_ID = "__torve_overlay_root__";

    function ensureOverlay() {
      if (!document.documentElement) return null;
      let root = document.getElementById(ROOT_ID);
      if (root) return root;

      root = document.createElement("div");
      root.id = ROOT_ID;
      root.setAttribute("data-torve-overlay", "true");
      root.style.cssText = [
        "position: fixed",
        "inset: 0",
        "pointer-events: none",
        "z-index: 2147483647",
        "overflow: hidden",
        "font-family: system-ui, -apple-system, sans-serif",
      ].join(";");

      const cursor = document.createElement("div");
      cursor.id = "__torve_cursor__";
      cursor.setAttribute("data-torve-overlay", "true");
      cursor.style.cssText = [
        "position: fixed",
        "left: 0",
        "top: 0",
        "transform: translate3d(24px, 24px, 0)",
        "pointer-events: none",
        "will-change: transform",
      ].join(";");

      cursor.innerHTML = \`
        <svg width="20" height="20" viewBox="0 0 24 24" style="filter: drop-shadow(0 1px 3px rgba(0,0,0,0.6)); display: block;">
          <path d="M3 2L20 11L12.5 13.5L9.5 21L3 2Z" fill="\${AGENT_COLOR}" stroke="#090b0f" stroke-width="1.6" stroke-linejoin="round"/>
        </svg>
        <div style="
          margin-left: 14px;
          margin-top: -6px;
          display: inline-flex;
          align-items: center;
          gap: 5px;
          background: #0b0e14;
          border: 1px solid \${AGENT_COLOR};
          color: #f8fafc;
          font-size: 10px;
          font-weight: 600;
          line-height: 1;
          padding: 3px 6px;
          border-radius: 999px;
          white-space: nowrap;
          box-shadow: 0 2px 8px rgba(0,0,0,0.45);
        ">
          <span style="width: 5px; height: 5px; border-radius: 50%; background: \${AGENT_COLOR}; display: inline-block;"></span>
          <span>\${AGENT_NAME}</span>
          <span id="__torve_cursor_label__" style="color: #94a3b8; font-weight: 400; display: none;"></span>
        </div>
      \`;

      const highlight = document.createElement("div");
      highlight.id = "__torve_highlight__";
      highlight.setAttribute("data-torve-overlay", "true");
      highlight.style.cssText = [
        "position: fixed",
        "pointer-events: none",
        "border: 2px solid " + AGENT_COLOR,
        "border-radius: 4px",
        "background: " + AGENT_COLOR + "18",
        "box-shadow: 0 0 12px " + AGENT_COLOR + "66",
        "opacity: 0",
        "transition: opacity 150ms ease",
      ].join(";");

      const status = document.createElement("div");
      status.id = "__torve_status__";
      status.setAttribute("data-torve-overlay", "true");
      status.style.cssText = [
        "position: fixed",
        "left: 10px",
        "bottom: 10px",
        "background: rgba(11, 14, 20, 0.85)",
        "border: 1px solid " + AGENT_COLOR + "80",
        "color: #e2e8f0",
        "font-size: 10px",
        "font-family: ui-monospace, monospace",
        "padding: 3px 7px",
        "border-radius: 4px",
        "display: none",
      ].join(";");

      root.appendChild(highlight);
      root.appendChild(cursor);
      root.appendChild(status);
      document.documentElement.appendChild(root);
      return root;
    }

    const state = {
      x: 24,
      y: 24,
      rafId: 0,
      highlightTimer: 0,
    };

    function setLabel(text) {
      const el = document.getElementById("__torve_cursor_label__");
      if (!el) return;
      if (text) {
        el.textContent = "· " + text;
        el.style.display = "inline";
      } else {
        el.textContent = "";
        el.style.display = "none";
      }
    }

    function applyPos(x, y) {
      const cursor = document.getElementById("__torve_cursor__");
      if (!cursor) return;
      state.x = x;
      state.y = y;
      cursor.style.transform = \`translate3d(\${Math.round(x)}px, \${Math.round(y)}px, 0)\`;
      cursor.setAttribute("data-x", String(Math.round(x)));
      cursor.setAttribute("data-y", String(Math.round(y)));
    }

    function spawnRipple(x, y) {
      const root = ensureOverlay();
      if (!root) return;
      const ring = document.createElement("div");
      ring.setAttribute("data-torve-overlay", "true");
      ring.style.cssText = [
        "position: fixed",
        \`left: \${x - 14}px\`,
        \`top: \${y - 14}px\`,
        "width: 28px",
        "height: 28px",
        "border-radius: 50%",
        "border: 2px solid " + AGENT_COLOR,
        "opacity: 0.9",
        "transform: scale(0.4)",
        "transition: transform 320ms ease-out, opacity 320ms ease-out",
        "pointer-events: none",
      ].join(";");
      root.appendChild(ring);
      requestAnimationFrame(() => {
        ring.style.transform = "scale(1.6)";
        ring.style.opacity = "0";
      });
      setTimeout(() => ring.remove(), 360);
    }

    function highlightRect(rect, label, durationMs = 500) {
      ensureOverlay();
      const box = document.getElementById("__torve_highlight__");
      if (!box || !rect) return;
      box.style.left = rect.x + "px";
      box.style.top = rect.y + "px";
      box.style.width = rect.width + "px";
      box.style.height = rect.height + "px";
      box.style.opacity = "1";
      if (label) setLabel(label);
      if (state.highlightTimer) clearTimeout(state.highlightTimer);
      state.highlightTimer = setTimeout(() => {
        box.style.opacity = "0";
      }, durationMs);
    }

    function moveTo(targetX, targetY, opts = {}) {
      ensureOverlay();
      const durationMs = typeof opts.durationMs === "number" ? opts.durationMs : 160;
      if (opts.label !== undefined) setLabel(opts.label);
      if (state.rafId) cancelAnimationFrame(state.rafId);

      const startX = state.x;
      const startY = state.y;
      const dx = targetX - startX;
      const dy = targetY - startY;
      const cx1 = startX + dx * 0.25 + (dy * 0.12);
      const cy1 = startY + dy * 0.1 - (dx * 0.08);
      const cx2 = startX + dx * 0.75 - (dy * 0.08);
      const cy2 = startY + dy * 0.85 + (dx * 0.06);

      if (durationMs <= 0) {
        applyPos(targetX, targetY);
        return Promise.resolve({ x: targetX, y: targetY });
      }

      const startTime = performance.now();
      return new Promise((resolve) => {
        function frame(now) {
          const t = Math.min(1, (now - startTime) / durationMs);
          const u = 1 - t;
          const x =
            u * u * u * startX +
            3 * u * u * t * cx1 +
            3 * u * t * t * cx2 +
            t * t * t * targetX;
          const y =
            u * u * u * startY +
            3 * u * u * t * cy1 +
            3 * u * t * t * cy2 +
            t * t * t * targetY;
          applyPos(x, y);
          if (t < 1) {
            state.rafId = requestAnimationFrame(frame);
          } else {
            state.rafId = 0;
            resolve({ x: targetX, y: targetY });
          }
        }
        state.rafId = requestAnimationFrame(frame);
      });
    }

    async function clickAt(x, y, rect, label) {
      await moveTo(x, y, { durationMs: 140, label: label || "click" });
      if (rect) highlightRect(rect, label || "click", 420);
      spawnRipple(x, y);
      return { x, y };
    }

    function setStatus(text) {
      ensureOverlay();
      const el = document.getElementById("__torve_status__");
      if (!el) return;
      if (text) {
        el.textContent = text;
        el.style.display = "block";
      } else {
        el.style.display = "none";
      }
    }

    window.__torveCursor = {
      ensureOverlay,
      moveTo,
      clickAt,
      highlightRect,
      setStatus,
      getPosition: () => ({ x: state.x, y: state.y }),
    };

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", ensureOverlay, { once: true });
    } else {
      ensureOverlay();
    }
  })();`;
}
