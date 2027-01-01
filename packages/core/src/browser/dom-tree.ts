import type { Page } from "patchright";

export interface InteractiveElementRect {
  x: number;
  y: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
}

export interface InteractiveElement {
  index: number;
  tag: string;
  type?: string;
  role?: string;
  text: string;
  placeholder?: string;
  name?: string;
  selectorHint: string;
  rect: InteractiveElementRect;
}

export interface PageSnapshot {
  url: string;
  title: string;
  interactiveElements: InteractiveElement[];
  compactDomText: string;
  ariaText: string;
  recentConsoleErrors: string[];
  recentNetworkErrors: string[];
}

const BUILD_DOM_TREE_SCRIPT = `(() => {
  const INTERACTIVE_TAGS = new Set(["a", "button", "input", "textarea", "select"]);
  const INTERACTIVE_ROLES = new Set([
    "button", "link", "textbox", "checkbox", "radio", "menuitem", "tab", "combobox"
  ]);

  function isTorveOverlay(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.getAttribute && el.getAttribute("data-torve-overlay") === "true") return true;
    return Boolean(el.closest && el.closest('[data-torve-overlay="true"]'));
  }

  function isInteractive(el) {
    const tag = (el.tagName || "").toLowerCase();
    if (INTERACTIVE_TAGS.has(tag)) {
      if (tag === "input" && (el.type || "").toLowerCase() === "hidden") return false;
      return true;
    }
    const role = (el.getAttribute("role") || "").toLowerCase();
    if (INTERACTIVE_ROLES.has(role)) return true;
    if (el.getAttribute("contenteditable") === "true") return true;
    if (el.hasAttribute("onclick")) return true;
    const tabindex = el.getAttribute("tabindex");
    if (tabindex !== null && Number(tabindex) >= 0) return true;
    return false;
  }

  function isVisible(el) {
    const style = window.getComputedStyle(el);
    if (!style) return false;
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    if (rect.bottom < 0 || rect.right < 0 || rect.top > window.innerHeight || rect.left > window.innerWidth) {
      return false;
    }
    return true;
  }

  function buildSelectorHint(el) {
    const tag = (el.tagName || "").toLowerCase();
    if (el.id) return "#" + CSS.escape(el.id);
    const dataTestId = el.getAttribute("data-testid");
    if (dataTestId) return \`[data-testid="\${dataTestId}"]\`;
    const name = el.getAttribute("name");
    if (name) return \`\${tag}[name="\${name}"]\`;
    const placeholder = el.getAttribute("placeholder");
    if (placeholder) return \`\${tag}[placeholder="\${placeholder}"]\`;
    const aria = el.getAttribute("aria-label");
    if (aria) return \`\${tag}[aria-label="\${aria}"]\`;
    const type = el.getAttribute("type");
    if (tag === "input" && type) return \`input[type="\${type}"]\`;
    return tag;
  }

  function getLabelText(el) {
    const direct =
      el.getAttribute("aria-label") ||
      (el.tagName.toLowerCase() === "input" || el.tagName.toLowerCase() === "textarea"
        ? el.value || ""
        : el.innerText || el.textContent || "");
    return String(direct).replace(/\\s+/g, " ").trim().slice(0, 80);
  }

  const collected = [];
  function walk(root) {
    if (!root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = walker.currentNode;
    while (node) {
      if (node.nodeType === 1) {
        if (isTorveOverlay(node)) {
          node = walker.nextNode();
          continue;
        }
        if (isInteractive(node) && isVisible(node)) {
          const rect = node.getBoundingClientRect();
          const tag = node.tagName.toLowerCase();
          collected.push({
            index: collected.length + 1,
            tag,
            type: node.getAttribute("type") || undefined,
            role: node.getAttribute("role") || undefined,
            text: getLabelText(node),
            placeholder: node.getAttribute("placeholder") || undefined,
            name: node.getAttribute("name") || undefined,
            selectorHint: buildSelectorHint(node),
            rect: {
              x: Math.round(rect.x),
              y: Math.round(rect.y),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
              cx: Math.round(rect.x + rect.width / 2),
              cy: Math.round(rect.y + rect.height / 2),
            },
          });
        }
        if (node.shadowRoot) {
          walk(node.shadowRoot);
        }
      }
      node = walker.nextNode();
    }
  }

  walk(document.body || document.documentElement);
  return collected;
})()`;

export function formatCompactDomText(elements: InteractiveElement[]): string {
  return elements
    .map((el) => {
      const attrs: string[] = [];
      if (el.type) attrs.push(`type="${el.type}"`);
      if (el.role) attrs.push(`role="${el.role}"`);
      if (el.placeholder) attrs.push(`placeholder="${el.placeholder}"`);
      if (el.name) attrs.push(`name="${el.name}"`);
      const attrStr = attrs.length > 0 ? ` ${attrs.join(" ")}` : "";
      const textStr = el.text ? ` "${el.text}"` : "";
      return `[${el.index}] <${el.tag}${attrStr}>${textStr} (${el.rect.cx}, ${el.rect.cy})`;
    })
    .join("\n");
}

export async function extractDomTree(page: Page): Promise<InteractiveElement[]> {
  return (await page.evaluate(BUILD_DOM_TREE_SCRIPT)) as InteractiveElement[];
}

export async function extractPageSnapshot(
  page: Page,
  recentConsoleErrors: string[],
  recentNetworkErrors: string[],
  maxAriaChars = 3000
): Promise<PageSnapshot> {
  const [url, title, interactiveElements, rawAria] = await Promise.all([
    Promise.resolve(page.url()),
    page.title().catch(() => ""),
    extractDomTree(page).catch(() => [] as InteractiveElement[]),
    page
      .locator("body")
      .ariaSnapshot()
      .catch(() => ""),
  ]);

  const ariaText =
    rawAria.length > maxAriaChars
      ? `${rawAria.slice(0, maxAriaChars)}\n... (aria snapshot truncated)`
      : rawAria;

  return {
    url,
    title,
    interactiveElements,
    compactDomText: formatCompactDomText(interactiveElements),
    ariaText,
    recentConsoleErrors: recentConsoleErrors.slice(-10),
    recentNetworkErrors: recentNetworkErrors.slice(-10),
  };
}
