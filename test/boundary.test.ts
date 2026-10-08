// @vitest-environment happy-dom
import { act, createElement as h, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageBoundary } from "../src/web/PageBoundary.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// An answer of the shape an older build expected: the page reads a list that is not there.
function Team({ data }: { data: { roles?: string[] } }) {
  return h("p", null, `${data.roles!.length} roles`);
}

function Home() {
  return h("p", null, "home page");
}

/** The board in small: a rail that moves between pages, and the page in a boundary next to it. */
function Board({ outdated }: { outdated: boolean }) {
  const [page, setPage] = useState("team");
  return h(
    "div",
    null,
    h("nav", null, h("button", { id: "home", onClick: () => setPage("home") }, "Home"), h("button", { id: "team", onClick: () => setPage("team") }, "Team")),
    h("main", null, h(PageBoundary, { page, outdated }, page === "team" ? h(Team, { data: {} }) : h(Home))),
  );
}

let root: ReturnType<typeof createRoot> | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function mount(outdated: boolean) {
  const el = document.createElement("div");
  document.body.append(el);
  root = createRoot(el);
  act(() => root!.render(h(Board, { outdated })));
  return el;
}

describe("a page that breaks", () => {
  it("shows what broke and reload in its place, logs it, and the rail still moves to another page", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const el = mount(false);
    const line = el.querySelector("main [role=alert]");
    expect(line?.textContent).toContain("this page broke: ");
    expect(line?.textContent).toContain("length");
    expect(line?.querySelector("button")?.textContent).toBe("reload");
    expect(el.querySelector("nav")).not.toBeNull();
    expect(logged).toHaveBeenCalled();

    act(() => el.querySelector<HTMLButtonElement>("#home")!.click());
    expect(el.querySelector("[role=alert]")).toBeNull();
    expect(el.querySelector("main")?.textContent).toBe("home page");

    act(() => el.querySelector<HTMLButtonElement>("#team")!.click());
    expect(el.querySelector("[role=alert]")?.textContent).toContain("this page broke");
  });

  it("says a new version of the board is ready when the build changed since the page loaded", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const el = mount(true);
    const line = el.querySelector("main [role=alert]");
    expect(line?.textContent).toContain("a new version of the board is ready");
    expect(line?.textContent).not.toContain("this page broke");
    expect(line?.querySelector("button")?.textContent).toBe("reload");
  });
});
