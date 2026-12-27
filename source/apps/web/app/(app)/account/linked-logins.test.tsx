import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  error: "마지막 로그인 방법입니다." as string | undefined,
}));
const effects = vi.hoisted(() => [] as (() => void | (() => void))[]);
vi.mock("@/lib/use-api-action", () => ({
  useApiAction: () => async () => ({ ok: false }),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useActionState: () => [state, () => {}, false],
  // The static render runs no effects; the tests of the address run them by hand.
  useEffect: (run: () => void | (() => void)) => { effects.push(run); },
}));
const read = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api-page", () => ({ readPageApi: read }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
import { LinkedLogins } from "./linked-logins";
import LinkedLoginsPage from "./linked-logins/page";
import { markEnded, rememberScreen, takeReturnScreen } from "@/lib/return-screen";
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
it("keeps a 409 refusal under its own row and preserves unlink payload", () => {
  const html = renderToStaticMarkup(
    <LinkedLogins
      hasPassword
      rows={[
        {
          providerId: "oidc",
          name: "회사",
          linkedAt: new Date("2026-11-01T00:00:00Z"),
        },
      ]}
    />,
  );
  expect(html).toContain('name="providerId" value="oidc"');
  expect(html).toMatch(
    /<li[^>]*>[\s\S]*<form[\s\S]*<\/form>[\s\S]*마지막 로그인 방법입니다\.[\s\S]*<\/li>/,
  );
});
it("shows no providers and a last-method explanation without an unlink form", () => {
  // B-07: the centred EmptyState, not a paragraph; B-14: inside the untitled Surface.
  expect(
    renderToStaticMarkup(<LinkedLogins hasPassword rows={[]} />),
  ).toMatch(/^<section class="[^"]*surface[^"]*"><div class="[^"]*surfaceBody[^"]*"><div class="[^"]*empty[^"]*"[^>]*><p[^>]*>관리자가 설정한 외부 로그인이 없습니다\.<\/p><\/div><\/div><\/section>$/);
  state.error = undefined;
  const html = renderToStaticMarkup(
    <LinkedLogins
      hasPassword={false}
      rows={[
        {
          providerId: "oidc",
          name: "회사",
          linkedAt: new Date("2026-11-01T00:00:00Z"),
        },
      ]}
    />,
  );
  expect(html).toContain("마지막 남은 로그인 방법은 해제할 수 없습니다.");
  expect(html).not.toContain("<form");
});

it("puts the rows in an untitled Surface (B-14)", () => {
  const html = renderToStaticMarkup(
    <LinkedLogins hasPassword rows={[{ providerId: "oidc", name: "회사", linkedAt: null }]} />,
  );
  expect(html).toMatch(/^<section class="[^"]*surface[^"]*"><div class="[^"]*surfaceBody[^"]*"><ul/);
  expect(html).not.toMatch(/<h2/);
});

it("links an unlinked provider to the form with its provider id encoded", () => {
  const html = renderToStaticMarkup(
    <LinkedLogins hasPassword rows={[{ providerId: "sso/a+b", name: "회사", linkedAt: null }]} />,
  );
  expect(html).toMatch(/href="\/account\/linked-logins\/new\?provider=sso%2Fa%2Bb"[^>]*>연결하기<\/a>/);
  expect(html).not.toContain("<form");
});

const UNLINKED = "연결을 해제했습니다. 이 계정의 다른 세션은 모두 로그아웃했습니다.";
/** The page with GitHub and 회사: what stands above the rows, then one part for each row. */
async function parts(query: { linked?: string; unlinked?: string; provider?: string; error?: string }, linkedAt: string | null = null) {
  state.error = undefined;
  read.mockResolvedValueOnce({
    hasPassword: true,
    logins: [{ providerId: "gh", name: "GitHub", linkedAt: null }, { providerId: "oidc", name: "회사", linkedAt }],
  });
  const html = renderToStaticMarkup(await LinkedLoginsPage({ searchParams: Promise.resolve(query) }));
  const [top, ...rows] = html.split(/<li[ >]/);
  expect(rows).toHaveLength(2);
  return { html, top, rows };
}

it("puts the result of an unlink into the row of that login only", async () => {
  // An older error in the address does not stand beside it.
  const { html, rows } = await parts({ unlinked: "1", provider: "oidc", error: "last-method" });
  expect(rows[1]).toContain(UNLINKED);
  expect(html.split(UNLINKED)).toHaveLength(2);
  expect(html).not.toContain("마지막 남은 로그인 방법은 해제할 수 없습니다.");
});

it("keeps the result of linking under the title", async () => {
  const { html, top } = await parts({ linked: "1", unlinked: "1", provider: "oidc" });
  expect(top).toContain("외부 로그인을 연결했습니다.");
  expect(html).not.toContain(UNLINKED);
});

it.each([
  ["no provider is named", { unlinked: "1" }, null],
  ["the provider is not in the list", { unlinked: "1", provider: "gone" }, null],
  ["the login is linked now", { unlinked: "1", provider: "oidc" }, "2026-12-01T00:00:00Z"],
  ["nothing was unlinked", { provider: "oidc" }, null],
])("claims no unlink when %s", async (_, query, linkedAt) => {
  const { html } = await parts(query, linkedAt);
  expect(html).not.toContain("연결을 해제했습니다");
  expect(html).not.toContain("로그아웃했습니다");
});

/** The browser at an address of this page, with the screen the shell stored when the page opened. */
function open(search: string) {
  vi.useFakeTimers();
  const location = {
    pathname: "/account/linked-logins", search,
    get href() { return `https://ui.invalid${this.pathname}${this.search}`; },
  };
  const values = new Map<string, string>();
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    location,
    history: {
      replaceState: (_data: unknown, _unused: string, url: string) => {
        const next = new URL(url, location.href);
        Object.assign(location, { pathname: next.pathname, search: next.search });
      },
    },
    sessionStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms),
    clearTimeout: (timer: number) => clearTimeout(timer),
  }));
  rememberScreen();
  return location;
}
/** Only the effect of the list itself: its rows are not rendered here. */
function mount(unlinkedId?: string) {
  effects.length = 0;
  LinkedLogins({ hasPassword: true, rows: [{ providerId: "oidc", name: "회사", linkedAt: null }], unlinkedId });
  expect(effects).toHaveLength(1);
  return effects[0]!();
}

it("says the result of an unlink once: not after a reload, not after the next sign-in", async () => {
  const address = open("?unlinked=1&provider=oidc");
  mount("oidc");
  // Not within the effects: on a new document the router takes part in replaceState only after them.
  expect(address.search).toBe("?unlinked=1&provider=oidc");
  vi.runAllTimers();
  expect(address.href).toBe("https://ui.invalid/account/linked-logins");

  // The session ends without another action on this page.
  markEnded();
  const screen = takeReturnScreen();
  expect(screen).toBe("/account/linked-logins");
  vi.unstubAllGlobals();
  const query = new URL(screen!, "https://ui.invalid").searchParams;
  const { html } = await parts({ unlinked: query.get("unlinked") ?? undefined, provider: query.get("provider") ?? undefined });
  expect(html).not.toContain(UNLINKED);
});

it("leaves the address alone when the page was left first or it carries no unlink", () => {
  const address = open("?unlinked=1&provider=oidc");
  const leave = mount("oidc");
  Object.assign(address, { pathname: "/audit", search: "?q=a" });
  (leave as () => void)();
  vi.runAllTimers();
  expect(address.href).toBe("https://ui.invalid/audit?q=a");

  const linked = open("?linked=1");
  mount();
  vi.runAllTimers();
  expect(linked.search).toBe("?linked=1");

  // A story shows the result at an address of its own.
  const story = open("?id=linked-removed");
  mount("oidc");
  vi.runAllTimers();
  expect(story.search).toBe("?id=linked-removed");
});
