import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AddPlan } from "../src/web/AddRepo.tsx";

const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");

describe("what adding a repository will do", () => {
  it("names the clone folder, the labels, the files and that nothing starts", () => {
    const t = text(renderToStaticMarkup(h(AddPlan, { slug: "acme/widgets", clone: true, path: "~/code/widgets" })));
    expect(t).toContain("clone acme/widgets into ~/code/widgets");
    for (const l of ["ready", "shogun:working", "shogun:review", "shogun:hold", "shogun:plan"]) expect(t).toContain(l);
    expect(t).toContain("write shogun.config.json and a .shogun/ folder in ~/code/widgets, uncommitted");
    expect(t).toContain("nothing starts until you press start on its setup page");
  });

  it("does not clone a repository already on this machine", () => {
    const t = text(renderToStaticMarkup(h(AddPlan, { slug: "acme/widgets", clone: false, path: "~/src/widgets" })));
    expect(t).not.toContain("clone acme/widgets");
    expect(t).toContain("in ~/src/widgets");
  });
});
