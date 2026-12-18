import { describe, expect, it } from "vite-plus/test";

import {
  type FiberLike,
  type NodeLike,
  compactHtml,
  componentChain,
  cssSelector,
  describeElement,
  elementLabel,
  slotChain,
} from "./feedback-context";

/** A tiny DOM: el("div", { slot }, ...children). */
function el(
  tagName: string,
  attrs: Record<string, string> = {},
  children: NodeLike[] = [],
  text = "",
): NodeLike {
  const node: NodeLike = {
    tagName: tagName.toUpperCase(),
    id: attrs.id,
    parentElement: null,
    children,
    getAttribute: (name) => attrs[name] ?? null,
    textContent: text || children.map((c) => c.textContent).join(" "),
    outerHTML: `<${tagName} class="px-2 text-xs">${text}</${tagName}>`,
  };
  for (const c of children) c.parentElement = node;
  return node;
}

describe("feedback element description", () => {
  const button = el("button", { "data-slot": "button", "aria-label": "Add Restaurant" }, [], "Add");
  const other = el("button", { "data-slot": "button" }, [], "Open");
  const footer = el("div", { "data-slot": "card-footer" }, [other, button]);
  const card = el("div", { "data-slot": "card" }, [footer]);
  const main = el("main", { id: "content" }, [card]);
  el("body", {}, [main]);

  it("lists slots from the outside in", () => {
    expect(slotChain(button)).toEqual(["card", "card-footer", "button"]);
  });

  it("builds a selector from the nearest id, with nth-of-type for siblings", () => {
    expect(cssSelector(button)).toBe("#content > div > div > button:nth-of-type(2)");
  });

  it("describes the element with its label, text and class-free HTML", () => {
    const d = describeElement(button);
    expect(d).toMatchObject({ tag: "button", text: "Add", ariaLabel: "Add Restaurant" });
    expect(d.html).toBe("<button>Add</button>");
    expect(elementLabel(d)).toBe('button "Add Restaurant"');
  });

  it("drops icon paths from the HTML", () => {
    expect(
      compactHtml('<button><svg width="24"><path d="M5 12h14"></path></svg> Add</button>'),
    ).toBe("<button><svg/> Add</button>");
  });

  it("shortens long HTML", () => {
    expect(compactHtml(`<p class="x">${"a".repeat(1000)}</p>`, 50)).toHaveLength(50);
  });
});

describe("component chain", () => {
  const fiber = (type: FiberLike["type"], parent: FiberLike | null = null): FiberLike => ({
    type,
    return: parent,
  });
  function TypeLibrary() {}
  function TemplateCard() {}
  function Button() {}
  function e() {} // what a minifier leaves

  it("names components from the outside in, skipping hosts, plumbing and minified names", () => {
    const layout = fiber(function AuthLayout() {});
    const root = fiber(function MatchInnerImpl() {}, layout);
    const page = fiber(TypeLibrary, fiber({ displayName: "Lazy" }, root));
    const card = fiber(TemplateCard, fiber("div", page));
    const minified = fiber(e, card);
    const button = fiber(Button, minified);
    const host = fiber("button", button);
    expect(componentChain(host)).toEqual(["TypeLibrary", "TemplateCard", "Button"]);
  });

  it("unwraps forwardRef and memo, and prefers displayName", () => {
    const memo = fiber({ type: { displayName: "Row" } });
    const forward = fiber({ render: function Cell() {} }, memo);
    expect(componentChain(forward)).toEqual(["Row", "Cell"]);
  });

  it("caps the chain at the nearest components", () => {
    let f: FiberLike | null = null;
    for (let i = 0; i < 20; i++) f = fiber({ displayName: `Comp${i}` }, f);
    expect(componentChain(f, 3)).toEqual(["Comp17", "Comp18", "Comp19"]);
  });
});
