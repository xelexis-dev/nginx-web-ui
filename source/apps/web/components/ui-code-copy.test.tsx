import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ButtonProps, CodePaneProps } from "@repo/ui";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

let copied = "idle";
let copy: (() => void) | undefined;
let effects: (() => unknown)[] = [];
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  return {
    ...actual,
    useState: (initial: unknown) =>
      initial === "idle"
        ? [
            copied,
            (next: string) => {
              copied = next;
            },
          ]
        : actual.useState(initial as never),
    useEffect: (effect: () => unknown) => {
      effects.push(effect);
    },
  };
});
vi.mock("../../../packages/ui/src/button", async (original) => {
  const actual =
    await original<typeof import("../../../packages/ui/src/button")>();
  return {
    ...actual,
    Button: (props: ButtonProps) => {
      copy = () => props.onClick?.({} as never);
      return actual.Button(props);
    },
  };
});
vi.mock("@/lib/use-api-action", () => ({ useApiAction: () => async () => ({ ok: false }) }));
const { CodePane } = await import("@repo/ui");
const { DnsChallengePanel } = await import("./certificates/dns-challenge-panel");
const instruction = "복사할 수 없습니다 — 위 값을 직접 선택해 복사하세요.";
function draw(node: ReactElement) {
  effects = [];
  const html = renderToStaticMarkup(node);
  for (const effect of effects) effect();
  return html;
}
const render = (variant: CodePaneProps["variant"]) =>
  draw(<CodePane title="토큰" variant={variant} code="example-secret" />);
beforeEach(() => {
  copied = "idle";
  vi.useFakeTimers();
  vi.stubGlobal("window", { setTimeout, clearTimeout });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each(["absent", "rejected"])(
  "announces %s clipboard failure only for secrets and retains it until retry",
  async (failure) => {
    for (const variant of ["secret", "code"] as const) {
      copied = "idle";
      vi.stubGlobal(
        "navigator",
        failure === "absent"
          ? {}
          : {
              clipboard: {
                writeText: () => Promise.reject(new Error("NotAllowedError")),
              },
            },
      );
      expect(render(variant)).not.toContain(instruction);
      copy!();
      await Promise.resolve();
      let html = render(variant);
      expect(html).toContain("복사할 수 없음");
      expect(html.includes(instruction)).toBe(variant === "secret");
      expect(html.includes('role="alert"')).toBe(variant === "secret");
      vi.advanceTimersByTime(2500);
      html = render(variant);
      expect(html.includes(instruction)).toBe(variant === "secret");
      if (variant === "secret") {
        let finish!: () => void;
        vi.stubGlobal("navigator", {
          clipboard: {
            writeText: () =>
              new Promise<void>((resolve) => {
                finish = resolve;
              }),
          },
        });
        copy!();
        expect(render(variant)).not.toContain(instruction);
        finish();
        await Promise.resolve();
        expect(render(variant)).toContain("복사됨");
        vi.advanceTimersByTime(2500);
        expect(render(variant)).not.toContain("복사됨");
      }
    }
  },
);

const status = (html: string) =>
  html.match(/<span class="[^"]*srOnly[^"]*" role="status">([^<]*)<\/span>/)?.[1];

it.each(["code", "secret"] as const)(
  "holds the answer of a %s copy for two seconds in a hidden status that is always there",
  async (variant) => {
    vi.stubGlobal("navigator", { clipboard: { writeText: () => Promise.resolve() } });
    expect(status(render(variant))).toBe("");
    copy!();
    await Promise.resolve();
    expect(status(render(variant))).toBe("복사됨");
    vi.advanceTimersByTime(1999);
    expect(copied).toBe("done");
    vi.advanceTimersByTime(1);
    expect(status(render(variant))).toBe("");

    vi.stubGlobal("navigator", {});
    copy!();
    // The alert under a secret already says it; two regions would read it twice.
    expect(status(render(variant))).toBe(variant === "secret" ? "" : "복사할 수 없음");
  },
);

it("has no copy status where nothing can be copied", () => {
  const panes: Partial<CodePaneProps>[] = [{ code: "listen 80;", copyLabel: false }, { code: "listen 80;", error: "실패" }, {}];
  for (const props of panes)
    expect(renderToStaticMarkup(<CodePane title="설정" {...props} />)).not.toContain('role="status"');
});

it("holds the answer of a copied TXT value in a hidden status, and leaves a failure to the line below", async () => {
  // Without write access the copy button is the only button of the panel.
  const panel = () => draw(
    <DnsChallengePanel id="c" mode="initial" canWrite={false} cancelPath="/cancel" submitAction={async () => ({ ok: false })}
      records={[{ domain: "example.test", recordName: "_acme-challenge.example.test", recordValue: "txt-value" }]} />,
  );
  const failure = (html: string) => html.match(/<p class="[^"]*dnsCopyFailed[^"]*" role="status"( hidden="")?>/)!;
  const writeText = vi.fn(() => Promise.resolve());
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const rest = panel();
  expect(status(rest)).toBe("");
  copy!();
  await Promise.resolve();
  expect(writeText).toHaveBeenCalledWith("txt-value");
  expect(status(panel())).toBe("복사됨");
  vi.advanceTimersByTime(2000);
  expect(panel()).toBe(rest);
  expect(failure(rest)[1]).toBeDefined();

  vi.stubGlobal("navigator", {});
  copy!();
  const failed = panel();
  expect(failed).toContain("복사할 수 없음</button>");
  expect(failure(failed)[1]).toBeUndefined();
  expect(status(failed)).toBe("");
});

it.each([
  "logs/logs.module.css",
  "../app/(app)/certificates/certificates.module.css",
  "../../../packages/ui/src/feedback.module.css",
])(
  "keeps the copy status out of sight and out of the layout in %s",
  (path) => {
    const rule = readFileSync(resolve(import.meta.dirname, path), "utf8").match(/^\.srOnly \{([^}]*)\}/m)?.[1];
    expect(rule).toContain("position: absolute;");
    expect(rule).toContain("clip-path: inset(50%);");
  },
);
