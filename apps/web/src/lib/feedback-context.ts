/**
 * Describes a picked element for in-app feedback (ADR 0031): enough for an agent to find the
 * code (text, aria-label, shadcn slots, React component names) without source maps.
 * Works on any DOM-like node so it can be tested without a browser.
 */
import type { FeedbackElement } from "@scrapbook/contract";

/** The DOM surface we read; `Element` satisfies it. */
export type NodeLike = {
  tagName: string;
  id?: string;
  parentElement: NodeLike | null;
  children?: ArrayLike<NodeLike>;
  getAttribute(name: string): string | null;
  textContent: string | null;
  outerHTML?: string;
};

type ComponentObject = {
  displayName?: string;
  name?: string;
  render?: FiberType;
  type?: FiberType;
};
type FiberType =
  | string
  | null
  | undefined
  | ComponentObject
  | (((...args: never[]) => unknown) & { displayName?: string });
export type FiberLike = { type?: FiberType; return?: FiberLike | null };

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** React's internal fiber for a DOM node (the `__reactFiber$…` key), if React rendered it. */
export function fiberOf(node: object): FiberLike | null {
  for (const key of Object.keys(node)) {
    if (key.startsWith("__reactFiber$")) return (node as Record<string, FiberLike>)[key] ?? null;
  }
  return null;
}

function componentName(type: FiberType): string | null {
  if (!type || typeof type === "string") return null; // host elements (div, button)
  const named = type.displayName || type.name;
  if (named) return named;
  // forwardRef wraps `render`; memo wraps `type`.
  const wrapper = type as ComponentObject;
  return componentName(wrapper.render) ?? componentName(wrapper.type);
}

/** Where TanStack Router renders a route's component: the chain stops there. */
const ROUTE_BOUNDARY = new Set(["MatchInner", "MatchInnerImpl", "Match", "MatchImpl", "Outlet"]);
/** React plumbing that says nothing about where the element lives. */
const NOISE = new Set(["Fragment", "Suspense", "Lazy", "ErrorBoundary", "CatchBoundary"]);

/**
 * Component names from the route's component down to the element, nearest last. Skips
 * plumbing and minified names (one or two letters, which don't help find code).
 */
export function componentChain(fiber: FiberLike | null, max = 8): string[] {
  const names: string[] = [];
  for (let f = fiber; f && names.length < max; f = f.return ?? null) {
    const name = componentName(f.type);
    if (name && ROUTE_BOUNDARY.has(name)) break;
    if (!name || name.length <= 2 || NOISE.has(name) || names.at(-1) === name) continue;
    names.push(name);
  }
  return names.reverse();
}

/** shadcn `data-slot` names from the outside in, e.g. `card › card-footer › button`. */
export function slotChain(node: NodeLike, max = 8): string[] {
  const slots: string[] = [];
  for (let n: NodeLike | null = node; n && slots.length < max; n = n.parentElement) {
    const slot = n.getAttribute("data-slot");
    if (slot) slots.push(slot);
  }
  return slots.reverse();
}

/** A CSS selector from the nearest id (or the document root), using `:nth-of-type`. */
export function cssSelector(node: NodeLike, maxDepth = 12): string {
  const parts: string[] = [];
  let n: NodeLike | null = node;
  for (let depth = 0; n && depth < maxDepth; depth++) {
    const tag = n.tagName.toLowerCase();
    if (tag === "body" || tag === "html") break;
    if (n.id && /^[A-Za-z][\w-]*$/.test(n.id)) {
      parts.push(`#${n.id}`);
      return parts.reverse().join(" > ");
    }
    const parent: NodeLike | null = n.parentElement;
    const same = parent?.children
      ? Array.from(parent.children).filter((c) => c.tagName === n!.tagName)
      : [];
    parts.push(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(n) + 1})` : tag);
    n = parent;
  }
  return parts.reverse().join(" > ");
}

/** The element's HTML without Tailwind classes or icon paths, which are long and rarely help. */
export function compactHtml(html: string, max = 600): string {
  const plain = html
    .replace(/\s(class|style)="[^"]*"/g, "")
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/g, "<svg/>");
  return clip(squash(plain), max);
}

export function describeElement(node: NodeLike): FeedbackElement {
  const text = squash(node.textContent ?? "");
  const ariaLabel = node.getAttribute("aria-label")?.trim();
  return {
    selector: clip(cssSelector(node), 500),
    tag: node.tagName.toLowerCase(),
    text: text ? clip(text, 120) : undefined,
    ariaLabel: ariaLabel ? clip(ariaLabel, 200) : undefined,
    slots: slotChain(node),
    components: componentChain(fiberOf(node)),
    html: node.outerHTML ? compactHtml(node.outerHTML) : undefined,
  };
}

/** How a picked element reads in the widget: `button "Add another copy"`. */
export function elementLabel(el: FeedbackElement): string {
  const label = el.ariaLabel ?? el.text;
  return label ? `${el.tag} "${clip(label, 40)}"` : el.tag;
}
