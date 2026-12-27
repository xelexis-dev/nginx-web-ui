import { beforeEach, expect, it, vi } from "vitest";
import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
const mocks = vi.hoisted(() => ({ read: vi.fn(), session: vi.fn() }));
// A page drawn as text stands still: `waiting` is the place of the form that waits for its answer. The effects that
// tell the group of forms about it run only in a browser, so they are kept here, and what the group then knows.
const drawn = vi.hoisted(() => ({ form: 0, waiting: -1, effects: [] as (() => unknown)[], ids: undefined as unknown }));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useActionState: (_action: unknown, initial: unknown) => [initial, () => undefined, drawn.form++ === drawn.waiting],
    useEffect: (effect: () => unknown) => { drawn.effects.push(effect); },
    useState: (initial: unknown) => {
      const [value, set] = react.useState(initial);
      if (!(value instanceof Set)) return [value, set];
      return [drawn.ids ??= value, (next: (ids: unknown) => unknown) => { drawn.ids = next(drawn.ids); }];
    },
  };
});
vi.mock("@/lib/use-api-action", () => ({ useApiAction: () => vi.fn() }));
vi.mock("@/lib/api-page", () => ({ readPageApi: mocks.read }));
vi.mock("@/lib/admin-api", () => ({ readAdminSession: mocks.session }));
import UsersPage from "./users/page";
import UserDetail from "./users/[id]/page";
import UserEdit from "./users/[id]/edit/page";
import PendingPage from "./pending/page";
import ProvidersPage from "./oauth/page";
import NewProviderPage from "./oauth/new/page";
import SecurityPage from "./security/page";
import { ApiFormGroup } from "@/components/api-form";

function propsOf(
  node: ReactNode,
  component: string,
): Record<string, unknown>[] {
  if (Array.isArray(node)) return node.flatMap((n) => propsOf(n, component));
  if (!isValidElement<{ children?: ReactNode; actions?: ReactNode }>(node)) return [];
  const name = typeof node.type === "function" ? node.type.name : node.type;
  // Resolve only the moved server presentation; action/client components remain unexecuted.
  if (
    typeof node.type === "function" &&
    ["UserDetailView", "PendingListView"].includes(String(name))
  ) {
    return propsOf(
      (node.type as (props: unknown) => ReactNode)(node.props),
      component,
    );
  }
  return [
    ...(name === component ? [node.props as Record<string, unknown>] : []),
    ...propsOf(node.props.children, component),
    ...propsOf(node.props.actions, component),
    ...propsOf((node.props as { result?: ReactNode }).result, component),
  ];
}
const user = {
  id: "u1",
  email: "user@example.test",
  displayName: null,
  role: "editor",
  enabled: true,
  approved: true,
  hasPassword: false,
  totpEnabled: false,
  lastSeenAt: null,
  createdAt: "2026-09-22T01:00:00Z",
};
beforeEach(() => {
  vi.clearAllMocks();
  drawn.waiting = -1;
  drawn.ids = undefined;
  mocks.session.mockResolvedValue({ user: { id: "admin1", role: "admin" } });
});
it("renders safe user metadata and passes the API hasPassword flag to edit", async () => {
  mocks.read.mockResolvedValueOnce([
    { ...user, displayName: "사용자", providers: ["OIDC"] },
  ]);
  expect(await UsersPage()).toBeTruthy();
  expect(mocks.read).toHaveBeenLastCalledWith("/api/ui/v1/admin/users");
  mocks.read.mockResolvedValueOnce(user).mockResolvedValueOnce({ passkeys: [], availability: { available: true, reason: null }, currentOrigin: "https://admin.example.test", hasPassword: false, canRemove: true });
  expect(
    propsOf(
      await UserDetail({ params: Promise.resolve({ id: "u1" }) }),
      "UserDetailActions",
    )[0],
  ).toMatchObject({ id: "u1", isSelf: false, enabled: true });
  mocks.read.mockResolvedValueOnce(user);
  const edit = await UserEdit({ params: Promise.resolve({ id: "u1" }) });
  expect(propsOf(edit, "EditUserForms")[0]).toMatchObject({ hasPassword: false, currentRole: "editor" });
  // B-23: the edit page names its target in the PageHeader description.
  expect(propsOf(edit, "PageHeader")[0]).toMatchObject({ description: "user@example.test" });
});
it("uses the display name in the title and a disambiguated target in all detail actions", async () => {
  const named = { ...user, displayName: "김하늘" };
  mocks.read.mockResolvedValueOnce(named).mockResolvedValueOnce({
    passkeys: [],
    availability: { available: true, reason: null },
    currentOrigin: "https://admin.example.test",
    hasPassword: false,
    canRemove: true,
  });
  const params = Promise.resolve({ id: "u1" });
  const detail = await UserDetail({ params });
  expect(propsOf(detail, "PageHeader")[0]).toMatchObject({ title: "김하늘" });
  expect(propsOf(detail, "UserDetailActions")[0]).toMatchObject({ targetName: "김하늘 (user@example.test)" });
  expect(propsOf(detail, "AdminPasskeys")[0]).toMatchObject({ email: "김하늘 (user@example.test)" });

  mocks.read.mockResolvedValueOnce({ ...named, email: null });
  const edit = await UserEdit({ params });
  expect(propsOf(edit, "PageHeader")[0]).toMatchObject({ description: "김하늘 (u1)" });
});

it.each([false, true])("passes actor identity to admin passkeys (isSelf=%s)", async (isSelf) => {
  mocks.session.mockResolvedValue({ user: { id: isSelf ? "u1" : "admin1", role: "admin" } });
  mocks.read.mockResolvedValueOnce(user).mockResolvedValueOnce({ passkeys: [], availability: { available: true, reason: null }, currentOrigin: "https://admin.example.test", hasPassword: false, canRemove: true });
  const page = await UserDetail({ params: Promise.resolve({ id: "u1" }), searchParams: Promise.resolve({ passkeysRemoved: "1" }) });
  expect(propsOf(page, "AdminPasskeys")[0]).toMatchObject({ isSelf, userId: "u1" });
  expect(propsOf(page, "AdminPasskeys")[0]).not.toHaveProperty("removed");
  expect(propsOf(page, "AdminUserResultNotice")[0]?.message).toContain(isSelf ? "이 기기의 로그인은 유지됩니다." : "패스키를 삭제하고 사용자의 로그인을 종료했습니다.");
});
it("keeps approval and rejection separate browser API commands", async () => {
  mocks.read.mockResolvedValue([
    { ...user, displayName: null, provider: "OIDC" },
  ]);
  const page = await PendingPage();
  const forms = propsOf(page, "ApiForm");
  expect(forms.map((form) => form.action)).toEqual([
    { id: "admin.pending.approve", args: [] },
    { id: "admin.pending.reject", args: [] },
  ]);
  expect(forms.map((form) => form.id)).toEqual(["approve-u1", "reject-u1"]);
  expect(propsOf(page, "Select")[0]).toMatchObject({
    name: "role",
    defaultValue: "viewer",
    "aria-label": "승인할 역할",
  });
  expect(propsOf(page, "Td").map((cell) => cell.label)).toContain("역할");
  expect(propsOf(page, "Th").map((head) => head.children)).toContain("역할");
  expect(page.type).toBe(ApiFormGroup);
  expect(propsOf(page, "ApiFormIconButton").map(({ form, label, pendingLabel, shownName }) =>
    [form, label, pendingLabel, shownName])).toEqual([
    ["approve-u1", "user@example.test 승인", "user@example.test 승인 중", "승인"],
    [undefined, "user@example.test 거절", "user@example.test 거절 중", "거절"],
  ]);
});
/** The action and pending state exposed by each decision button. */
const buttons = (html: string) =>
  [...html.matchAll(/<button([^>]*aria-label="[^"]+ (승인|거절)(?: 중)?"[^>]*)>/g)].map(([, attributes = "", action]) =>
    [action, attributes.includes('aria-busy="true"') ? "at work" : attributes.includes('disabled=""') ? "locked" : "free"]);
it.each([
  ["승인", 0, ["at work", "locked"]],
  ["거절", 1, ["locked", "at work"]],
] as const)("locks both buttons of a row while 「%s」 waits for its answer, and no other row", async (_pressed, place, [approve, reject]) => {
  mocks.read.mockResolvedValue([{ ...user, provider: "OIDC" }, { ...user, id: "u2", provider: "OIDC" }]);
  const page = await PendingPage();
  const look = () => {
    drawn.form = 0;
    drawn.effects = [];
    const html = renderToStaticMarkup(page);
    for (const effect of drawn.effects) effect();
    return buttons(html);
  };
  const free = [["승인", "free"], ["거절", "free"]];
  expect(look()).toEqual([...free, ...free]);
  drawn.waiting = place;
  look();
  expect(look()).toEqual([["승인", approve], ["거절", reject], ...free]);
  drawn.waiting = -1;
  look();
  expect(look()).toEqual([...free, ...free]);
});
// A form that is gone reports nothing any more. Only the cleanup of its effect takes it out of the group.
it("does not keep a row at work that went away while its form waited", async () => {
  const row = { ...user, provider: "OIDC" };
  const other = { ...row, id: "u2" };
  let cleanups: (() => void)[] = [];
  const look = async (rows: object[]) => {
    mocks.read.mockResolvedValue(rows);
    const page = await PendingPage();
    drawn.form = 0;
    drawn.effects = [];
    const html = renderToStaticMarkup(page);
    for (const cleanup of cleanups) cleanup();
    cleanups = drawn.effects.map((effect) => effect()).filter((cleanup) => typeof cleanup === "function") as (() => void)[];
    return buttons(html);
  };
  const free = [["승인", "free"], ["거절", "free"]];
  drawn.waiting = 0;
  await look([row, other]);
  expect(await look([row, other])).toEqual([["승인", "at work"], ["거절", "locked"], ...free]);
  drawn.waiting = -1;
  expect(await look([other])).toEqual(free);
  // The same user asks again.
  expect(await look([row, other])).toEqual([...free, ...free]);
});
it("names the provider toggle by what it does, not by the other state", async () => {
  // nwui-93, 가7 and 라7. The toggle holds state of its own, so the page is drawn; a button always carries both its texts.
  const labels = async (enabled: boolean) => {
    mocks.read.mockResolvedValue([{ id: "kc", name: "Keycloak", issuer: "https://id.example.test", enabled, linkedUsers: 0 }]);
    const form = /<form[^>]*>(.*?)<\/form>/.exec(renderToStaticMarkup(await ProvidersPage()))?.[1] ?? "";
    return form.replace(/<svg.*?<\/svg>/g, "").split(/<[^>]*>/).filter(Boolean);
  };
  expect([await labels(true), await labels(false)]).toEqual([["사용 중지", "중지 중…"], ["사용 시작", "시작 중…"]]);
});
it("hands the app address to the new provider form", async () => {
  mocks.read.mockResolvedValue({ publicBaseUrl: "https://nginx.example.test", metricsRetentionDays: null, metricsExcludedHosts: null });
  const page = await NewProviderPage();
  expect(mocks.read).toHaveBeenCalledExactlyOnceWith("/api/ui/v1/admin/settings/general");
  expect(propsOf(page, "ProviderForm")[0]).toMatchObject({ mode: "create", appUrl: "https://nginx.example.test" });
});
it("renders policy and connected gateways from one authorized API response", async () => {
  const gateways = [
    {
      id: "g1",
      name: "gateway",
      role: "viewer",
      createdAt: user.createdAt,
      lastUsedAt: null,
      lastUsedIp: null,
      revokedAt: null,
    },
  ];
  mocks.read.mockResolvedValue({
    policy: {
      require2faAdmin: true,
      require2faUser: false,
      require2faOauth: true,
    },
    gateways,
  });
  const page = await SecurityPage();
  expect(propsOf(page, "Banner")).toHaveLength(0);
  expect(propsOf(page, "SecurityForm")[0]).toMatchObject({
    requireAdmin: true,
    requireUser: false,
    requireOauth: true,
  });
  expect(propsOf(page, "ConnectedGateways")[0]?.rows).toBe(gateways);
  expect(mocks.read).toHaveBeenCalledTimes(1);
});
it("passes the target factor state, actor proof capability and reset result to the user detail", async () => {
  mocks.read.mockResolvedValueOnce({ ...user, totpEnabled: true }).mockResolvedValueOnce({ passkeys: [], availability: { available: true, reason: null }, currentOrigin: "https://admin.example.test", hasPassword: false, canRemove: false });
  const page = await UserDetail({ params: Promise.resolve({ id: "u1" }), searchParams: Promise.resolve({ twoFactorReset: "1" }) });
  expect(propsOf(page, "AdminTwoFactor")[0]).toMatchObject({ user: { totpEnabled: true }, isSelf: false, canReset: false, passkeyCount: 0 });
  expect(propsOf(page, "AdminUserResultNotice")).toHaveLength(1);
});

it("combines both redirect outcomes in one page result and keeps sections quiet", async () => {
  mocks.read.mockResolvedValueOnce(user).mockResolvedValueOnce({ passkeys: [], availability: { available: true, reason: null }, currentOrigin: "https://admin.example.test", hasPassword: true, canRemove: true });
  const page = await UserDetail({ params: Promise.resolve({ id: "u1" }), searchParams: Promise.resolve({ twoFactorReset: "1", passkeysRemoved: "1" }) });
  const results = propsOf(page, "AdminUserResultNotice");
  expect(results).toHaveLength(1);
  expect(results[0]?.message).toContain("2단계 인증을 초기화했습니다.");
  expect(results[0]?.message).toContain("패스키를 삭제하고 사용자의 로그인을 종료했습니다.");
  expect(propsOf(page, "AdminPasskeys")[0]).not.toHaveProperty("removed");
});
