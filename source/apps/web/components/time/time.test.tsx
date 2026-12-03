import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Time, TimeZoneProvider, ZoneLabel } from "./time";

const AT = "2026-12-02T02:04:23.000Z";
const html = (zone: string, node: React.ReactNode) => renderToStaticMarkup(<TimeZoneProvider zone={zone}>{node}</TimeZoneProvider>);

describe("<Time>", () => {
  it("writes the installation zone, the offset label, the ISO value and the hover detail", () => {
    const out = html("Asia/Seoul", <Time value={AT} />);
    expect(out).toMatch(/^<time dateTime="2026-12-02T02:04:23.000Z" title="2026-12-02 11:04:23 UTC\+9">2026-12-02 11:04:23<span class="[^"]+"> UTC\+9<\/span><\/time>$/);
  });

  // Server and browser render the same text because both take the zone from the provider, never from their own clock
  // (vitest runs in Asia/Seoul; the provider says UTC).
  it("follows the provider, not the runtime's local zone, so hydration sees the same text", () => {
    const out = html("UTC", <Time value={AT} precision="minutes" />);
    expect(out).toContain(">2026-12-02 02:04<");
    expect(out).toContain("> UTC</span>");
    expect(out).toBe(html("UTC", <Time value={AT} precision="minutes" />));
  });

  it("drops the label for date-only values and for label=none, keeping the hover detail", () => {
    expect(html("Asia/Seoul", <Time value={AT} precision="date" />)).not.toContain("UTC+9</span>");
    const named = html("Asia/Seoul", <Time value={AT} label="none" />);
    expect(named).not.toContain("</span>");
    expect(named).toContain('title="2026-12-02 11:04:23 UTC+9"');
  });

  it("shows the fallback for an unreadable value instead of Invalid Date", () => {
    expect(html("UTC", <Time value="어제" />)).toBe("—");
    expect(html("UTC", <Time value="어제">기록 없음</Time>)).toBe("기록 없음");
  });

  it("keeps relative text as children with the exact time on hover", () => {
    const out = html("Asia/Seoul", <Time value={AT} label="none">3분 전</Time>);
    expect(out).toContain(">3분 전</time>");
    expect(out).toContain('title="2026-12-02 11:04:23 UTC+9"');
  });
});

describe("column label", () => {
  const winter = "2026-01-15T10:00:00Z";
  const summer = "2026-07-15T10:00:00Z";

  it("one offset: the head carries it, each value only at narrow widths", () => {
    const column = [winter, null, "2026-02-01T00:00:00Z"];
    expect(html("Asia/Seoul", <ZoneLabel values={column} />)).toContain("> UTC+9</span>");
    expect(html("Asia/Seoul", <Time value={winter} column={column} />)).toContain("data-narrow");
  });

  it("two offsets (daylight saving): no head label, each value carries its own at every width", () => {
    const column = [winter, summer];
    expect(html("Europe/Berlin", <ZoneLabel values={column} />)).toBe("");
    const cell = html("Europe/Berlin", <Time value={summer} column={column} />);
    expect(cell).toContain("> UTC+2</span>");
    expect(cell).not.toContain("data-narrow");
    expect(html("Europe/Berlin", <Time value={winter} column={column} />)).toContain("> UTC+1</span>");
  });
});

// Every displayed time goes through @repo/presentation/time. Comments are stripped first so prose cannot hide or fake a hit.
it("no screen formats a time by itself", () => {
  const web = resolve(import.meta.dirname, "../..");
  const roots = [web, resolve(web, "../../packages/ui/src")];
  const forbidden = /toLocaleDateString\(|toLocaleTimeString\(|Intl\.DateTimeFormat|toISOString\(\)\.(?:slice|substring|replace)|\.replace\(\s*["']T["']\s*,\s*["'] ["']\s*\)/g;
  // The backup schedule converts the installation's 03:00 into the browser's clock: the one place that must read the browser zone.
  const allowed: Record<string, number> = { "app/admin/backups/settings/settings-form.tsx": 3 };
  const hits: Record<string, number> = {};
  const visit = (dir: string) => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (item.name.startsWith(".") || item.name === "node_modules") continue;
      const path = join(dir, item.name);
      if (item.isDirectory()) visit(path);
      else if (/\.tsx?$/.test(item.name) && !/\.(test|stories)\./.test(item.name) && !item.name.endsWith(".d.ts")) {
        const text = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
        const count = text.match(forbidden)?.length ?? 0;
        if (count) hits[relative(web, path)] = count;
      }
    }
  };
  roots.forEach(visit);
  expect(hits).toEqual(allowed);
});
