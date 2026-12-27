import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Icon, NamedIconButton } from "@repo/ui";

it("renders one named button without a duplicate visible or accessible description", () => {
  const html = renderToStaticMarkup(
    <NamedIconButton label="김하늘 승인" shownName="승인">
      <Icon name="check" />
    </NamedIconButton>,
  );
  expect(html.match(/<button\b/g)).toHaveLength(1);
  expect(html).toContain('aria-label="김하늘 승인"');
  expect(html).not.toContain(">승인<");
  expect(html).not.toContain("data-floating-open");
  expect(html).not.toContain("aria-describedby");
});

it("keeps the decision buttons 16 pixels apart", () => {
  const css = readFileSync(new URL("../app/admin/pending/pending.module.css", import.meta.url), "utf8");
  expect(css).toMatch(/\.decision\s*\{[^}]*gap:\s*var\(--sp-4\);/);
});
