import { beforeEach, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Link from "next/link";
import { Button, ConfirmDialog, buttonClassName } from "@repo/ui";
import { ServerDetailActions } from "./reverse-proxy/detail-actions";
import { UpstreamDetailActions } from "./upstreams/detail-actions";
import { StreamDetailActions } from "./streams/detail-actions";
import { DeactivateUserForm, UserDetailActions } from "@/app/admin/users/[id]/detail-actions";
import { MailRecipientDetailActions } from "@/app/admin/notifications/mail/[id]/detail-actions";
import { WebhookDetailActions } from "@/app/admin/notifications/webhooks/[id]/detail-actions";
import { UnpairButton } from "@/app/(node)/nodes/[id]/edit/unpair-button";
import { ProviderDetailActions } from "@/app/admin/oauth/provider-detail-actions";
import { SecurityForm } from "@/app/admin/security/security-form";
import { DisconnectGateway } from "@/app/admin/security/disconnect-gateway";
import { LinkedLoginRow } from "@/app/(app)/account/linked-logins";
const h = vi.hoisted(() => ({ state: null as string | null, refs: [] as { current: unknown }[], cursor: 0, pending: false, policySaved: false, submit: vi.fn() }));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useEffect: () => {},
  useActionState: () => [{ ok: h.policySaved }, h.submit, h.pending],
  useState: () => [h.state, (value: string | null) => { h.state = value; }],
  useRef: (value: unknown) => h.refs[h.cursor++] ?? (h.refs[h.cursor - 1] = { current: value }),
}));
vi.mock("@/lib/use-api-action", () => ({ useApiAction: () => vi.fn() }));
const action = { id: "delete", args: [] };
const cases = [
  ["server", (id: string) => ServerDetailActions({ id, editHref: "/edit", serverName: "api.example.test", enabled: true, toggleAction: action, deleteAction: action })],
  ["upstream", (id: string) => UpstreamDetailActions({ id, targetName: "api-pool", editHref: "/edit", action })],
  ["stream", (id: string) => StreamDetailActions({ id, targetName: "5432/TCP", editHref: "/edit", enabled: true, toggleAction: action, deleteAction: action })],
  ["user", (id: string) => UserDetailActions({ id, targetName: "member@example.test", isSelf: false, enabled: true })],
  ["mail", (id: string) => MailRecipientDetailActions({ id, address: "ops@example.test" })],
  ["webhook", (id: string) => WebhookDetailActions({ id, editRevision: "w1:42", targetName: "Operations", format: "generic", bodyTemplate: null })],
  ["oauth", (id: string) => ProviderDetailActions({ id, targetName: "SSO" })],
] as const;
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...elements(node.props.children as ReactNode)];
}
function render(build: (id: string) => ReactNode, id = "item-1") {
  h.cursor = 0; const tree = elements(build(id));
  return { tree, form: tree.find((node) => node.type === "form" && node.props.ref)!, dialog: tree.find((node) => node.type === ConfirmDialog)! };
}
function submit(form: ReactElement<Record<string, unknown>>) {
  const event = { preventDefault: vi.fn() };
  (form.props.onSubmit as (event: unknown) => void)(event);
  if (!event.preventDefault.mock.calls.length) (form.props.action as () => void)();
  return event.preventDefault;
}
beforeEach(() => { h.state = null; h.refs = []; h.cursor = 0; h.pending = false; h.policySaved = false; vi.clearAllMocks(); });
it.each(cases)("%s confirms exactly one delete and cancel submits nothing", (_, build) => {
  let view = render(build);
  expect(submit(view.form)).toHaveBeenCalledOnce(); view = render(build);
  expect(view.dialog.props.open).toBe(true);
  (view.dialog.props.onClose as () => void)(); expect(render(build).dialog.props.open).toBe(false);
  expect(h.submit).not.toHaveBeenCalled();
  submit(render(build).form); view = render(build);
  const requestSubmit = vi.fn(() => submit(render(build).form));
  (view.form.props.ref as { current: unknown }).current = { requestSubmit };
  (view.dialog.props.onConfirm as () => void)();
  expect(requestSubmit).toHaveBeenCalledOnce(); expect(h.submit).toHaveBeenCalledOnce();
  expect(submit(render(build).form)).toHaveBeenCalledOnce(); expect(h.submit).toHaveBeenCalledOnce();
  expect(elements(view.form.props.children as ReactNode).find((node) => node.type === "input")?.props).toMatchObject({ name: "id", value: "item-1" });
  expect(elements(view.form.props.children as ReactNode).find((node) => node.type === Button)?.props.variant).toBe("dangerOutline");
});
it.each(cases)("%s refuses confirmation after the id changes or while pending", (_, build) => {
  submit(render(build).form);
  let view = render(build, "different-id"); const requestSubmit = vi.fn();
  (view.form.props.ref as { current: unknown }).current = { requestSubmit };
  (view.dialog.props.onConfirm as () => void)(); expect(requestSubmit).not.toHaveBeenCalled();
  h.pending = true; view = render(build);
  (view.dialog.props.onConfirm as () => void)(); expect(requestSubmit).not.toHaveBeenCalled();
  expect(submit(view.form)).toHaveBeenCalledOnce(); expect(h.submit).not.toHaveBeenCalled();
});
it("disconnects the selected gateway only after confirmation", () => {
  const read = () => {
    const tree = elements(DisconnectGateway({ id: "gateway-id", name: "운영 게이트웨이" }));
    return {
      opener: tree.find((node) => node.type === Button)!,
      dialog: tree.find((node) => node.type === ConfirmDialog)!,
    };
  };
  const focus = vi.fn();
  const open = () => (read().opener.props.onClick as (event: unknown) => void)({ currentTarget: { focus } });
  expect(read().opener.props).toMatchObject({ type: "button", variant: "dangerOutline" });
  (read().dialog.props.onConfirm as () => void)();
  open();
  expect(focus).toHaveBeenCalledOnce();
  expect(read().dialog.props).toMatchObject({ open: true, target: "운영 게이트웨이", description: "이 게이트웨이는 다시 연결할 때까지 이 서버를 관리할 수 없습니다." });
  (read().dialog.props.onClose as () => void)();
  expect(read().dialog.props.open).toBe(false);
  expect(h.submit).not.toHaveBeenCalled();

  open();
  h.pending = true;
  (read().dialog.props.onConfirm as () => void)();
  expect(h.submit).not.toHaveBeenCalled();
  h.pending = false;
  (read().dialog.props.onConfirm as () => void)();
  expect(h.submit).toHaveBeenCalledOnce();
  expect(Object.fromEntries(h.submit.mock.calls[0]![0] as FormData)).toEqual({ id: "gateway-id" });
});
it("renders the outlined node unpair submit button", () => {
  const html = renderToStaticMarkup(<UnpairButton id="node-1" name="노드" />);
  const opener = html.match(/<button[^>]*type="submit"[^>]*><span[^>]*><span[^>]*>연결 해제<\/span>/)?.[0];
  expect(opener).toContain(`class="${buttonClassName({ variant: "dangerOutline" })}"`);
  expect(render((id) => UnpairButton({ id, name: "노드" })).dialog.props).toMatchObject({
    target: "노드",
    description: "게이트웨이에서 이 노드를 다시 연결할 때까지 관리할 수 없습니다.",
  });
});

it("user deactivation confirms once with the token consequence; activation does not ask", () => {
  const build = (id: string) => DeactivateUserForm({ id, targetName: "member@example.test", action: h.submit, pending: h.pending });
  let view = render(build);
  expect(submit(view.form)).toHaveBeenCalledOnce(); view = render(build);
  expect(view.dialog.props).toMatchObject({
    open: true, title: "비활성화", confirmLabel: "비활성화", target: "member@example.test",
    description: "비활성화하면 이 사용자의 액세스 토큰이 모두 해지됩니다.",
  });
  (view.dialog.props.onClose as () => void)(); expect(render(build).dialog.props.open).toBe(false);
  expect(h.submit).not.toHaveBeenCalled();
  submit(render(build).form); view = render(build);
  const requestSubmit = vi.fn(() => submit(render(build).form));
  (view.form.props.ref as { current: unknown }).current = { requestSubmit };
  (view.dialog.props.onConfirm as () => void)();
  expect(requestSubmit).toHaveBeenCalledOnce(); expect(h.submit).toHaveBeenCalledOnce();
  expect(submit(render(build).form)).toHaveBeenCalledOnce(); expect(h.submit).toHaveBeenCalledOnce();
  const row = (enabled: boolean) => { h.cursor = 0; return elements(UserDetailActions({ id: "u1", isSelf: false, enabled })); };
  expect(row(true).filter((node) => node.type === DeactivateUserForm)).toHaveLength(1);
  const inactive = row(false);
  expect(inactive.filter((node) => node.type === DeactivateUserForm)).toHaveLength(0);
  expect(inactive.find((node) => node.type === Button && node.props.children === "활성화")?.props.type).toBe("submit");
});
it("oauth delete names the linked-user consequence only when users are linked", () => {
  expect(render((id) => ProviderDetailActions({ id, targetName: "SSO", linkedUsers: 2 })).dialog.props.description)
    .toBe("연결된 사용자는 바로 로그아웃됩니다. 이 공급자로만 로그인하던 사람은 다시 로그인할 수 없습니다. 내 계정도 해당하면 로그인 화면으로 이동합니다.");
  expect(render((id) => ProviderDetailActions({ id, targetName: "SSO", linkedUsers: 0 })).dialog.props.description)
    .toBe("이 공급자를 삭제하시겠습니까?");
});

it("leaves both blocked actions out of one's own account and keeps the edit link", () => {
  h.cursor = 0; const tree = elements(UserDetailActions({ id: "self", isSelf: true, enabled: true }));
  expect(tree.filter((node) => node.type === Button || node.type === DeactivateUserForm || node.type === "form")).toHaveLength(0);
  expect(tree.filter((node) => node.type === Link).map((node) => node.props.href)).toEqual(["/admin/users/self/edit"]);
});

import { AuditDetail } from "./audit/audit-detail";
import { IssueLogPanel } from "./certificates/issue-log-panel";
import { NotificationBellView } from "./notifications/notification-bell-view";
import { PendingListView } from "@/app/admin/pending/pending-list";
import { AdminTwoFactor } from "@/app/admin/users/admin-two-factor";
import type { AdminUserView, PendingUserView } from "@/lib/admin-api";
it("keeps the pending count outside the h1", () => {
  const html = renderToStaticMarkup(<PendingListView pending={[{ id: "pending", email: "pending@example.test", createdAt: "2026-11-18T00:00:00Z" } as PendingUserView]} approvalForm={() => null} rejectionForm={() => null} />);
  expect(html.match(/<h1[^>]*>(.*?)<\/h1>/)?.[1]).toBe("승인 대기");
  expect(html).toContain('data-tag=""'); expect(html).toContain("1명");
});
it("shows the 2FA status and preserves the self link and external-login guidance", () => {
  const props = { user: { totpEnabled: false } as AdminUserView, isSelf: false, canReset: true, passkeyCount: 0 };
  const empty = renderToStaticMarkup(<AdminTwoFactor {...props} />);
  expect(empty).toContain("설정 안 됨");
  expect(empty).not.toContain('data-align="center"');
  const self = renderToStaticMarkup(<AdminTwoFactor {...props} isSelf />);
  expect(self).toMatch(/<\/dl><a[^>]*href="\/account\/2fa"[^>]*>계정 화면에서 관리<\/a>/);
  const external = renderToStaticMarkup(<AdminTwoFactor {...props} user={{ totpEnabled: true } as AdminUserView} canReset={false} />);
  expect(external).toContain("외부 로그인 전용 관리자 계정은 2단계 인증을 초기화할 수 없습니다.");
  expect(external).not.toContain('data-align="center"');
});

it("centres the pending table empty state", () => {
  const html = renderToStaticMarkup(<PendingListView pending={[]} approvalForm={() => null} rejectionForm={() => null} />);
  expect(html).toMatch(/<td[^>]*colSpan="[0-9]+"[^>]*><div[^>]*data-align="center"/);
});

it("centres the empty issuance log under its section title", () => {
  const html = renderToStaticMarkup(<IssueLogPanel entries={[]} live={false} />);
  expect(html).toMatch(/<h2[^>]*>발급 진행 로그<\/h2>.*data-align="center"><p[^>]*>아직 로그가 없습니다\.<\/p>/);
});

it("shows the unread count as plain text after the bell, 99+ above 99 (A-26)", () => {
  for (const [unread, shown] of [[3, "3"], [120, "99+"]] as const) {
    const html = renderToStaticMarkup(<NotificationBellView items={[]} unread={unread} onOpen={vi.fn()} onNavigate={vi.fn()} />);
    expect(html).toContain(`aria-label="알림 ${unread}건"`);
    expect(html).toContain(`<span aria-hidden="true">${shown}</span>`);
    expect(html).not.toContain("data-tag");
  }
});

it("centres the empty notifications inside the open menu", () => {
  h.state = "open";
  const html = renderToStaticMarkup(<NotificationBellView items={[]} unread={0} onOpen={vi.fn()} onNavigate={vi.fn()} />);
  expect(html).toMatch(/role="dialog" aria-label="알림"><div[^>]*data-align="center"><p[^>]*>알림이 없습니다\.<\/p>/);
});

it("announces the notifications as a panel with a list, not as an arrow-key menu", () => {
  h.state = "open";
  const item = { type: "certificate", severity: "warning" as const, body: null, createdAt: "2026-09-28T10:00:00Z" };
  const html = renderToStaticMarkup(<NotificationBellView unread={0} onOpen={vi.fn()} onNavigate={vi.fn()} items={[
    { ...item, id: "a", title: "갈 곳이 있는 알림", link: "/certificates/c" },
    { ...item, id: "b", title: "갈 곳이 없는 알림", link: null },
  ]} />);
  expect(html).toContain('aria-haspopup="dialog"');
  expect(html).not.toMatch(/role="menu|tabindex/);
  expect(html.match(/<li>/g)).toHaveLength(2);
  expect(html.match(/<a /g)).toHaveLength(1);
  expect(html).toMatch(/<li><a href="\/certificates\/c"[^>]*>/);
});

it("closes the notifications when the focus moves to something outside them", () => {
  h.state = "open";
  const view = NotificationBellView({ items: [], unread: 0, onOpen: vi.fn(), onNavigate: vi.fn() });
  const blur = (next: unknown, inside: boolean) =>
    view.props.onBlur({ relatedTarget: next, currentTarget: { contains: () => inside } } as never);
  blur({}, true);
  blur(null, false);
  expect(h.state).toBe("open");
  blur({}, false);
  expect(h.state).toBe(false);
});

it("centres missing audit values and keeps dashes in the target and IP facts", () => {
  const html = renderToStaticMarkup(<AuditDetail basePath="/audit" data={{
    action: "login", at: "2026-11-28T00:00:00Z", actorEmail: null, actorLabel: "관리자",
    ip: null, target: null, beforeJson: null, afterJson: null,
  }} />);
  expect(html).toContain(">이전 값과 이후 값이 없습니다.</p>");
  expect(html.match(/data-align="center"/g)).toHaveLength(1);
  expect(html.match(/<dd[^>]*>—<\/dd>/g)).toHaveLength(2);
});

it.each(["before", "after"] as const)("explains the missing audit side when %s exceeds the diff limit, keeping the raw value", (side) => {
  const large = "large-value-" + "x".repeat(256 * 1024);
  const html = renderToStaticMarkup(<AuditDetail basePath="/audit" data={{
    action: "update", at: "2026-11-28T00:00:00Z", actorEmail: null, actorLabel: "관리자",
    ip: null, target: null, beforeJson: side === "before" ? large : null,
    afterJson: side === "after" ? large : null,
  }} />);
  expect(html).toContain(side === "before"
    ? "이전 값이 비교 크기 제한을 초과했고 이후 값이 없습니다."
    : "이전 값이 없고 이후 값이 비교 크기 제한을 초과했습니다.");
  expect(html.match(/<pre/g)).toHaveLength(1);
  expect(html).toContain(large);
});

it("explains the sign-in effects once before saving the 2FA policy", () => {
  h.policySaved = true;
  const html = renderToStaticMarkup(<SecurityForm requireAdmin requireUser requireOauth />);
  const warning = "저장하면 정책이 바뀐 사용자는 바로 로그아웃됩니다. 내 계정도 해당하면 로그인 화면으로 이동합니다.";
  expect(html.split(warning)).toHaveLength(2);
  expect(html.indexOf(warning)).toBeLessThan(html.indexOf("정책 저장"));
  expect(html).toContain("정책이 저장되었습니다.");
  expect(html).not.toContain("정책이 변경된 사용자는 다시 로그인해야 합니다.");
  expect(html).not.toContain("로그인 후 등록 화면으로");
});

it("asks before unlinking an external login and sends one unlink only on confirm", () => {
  const row = { providerId: "oidc", name: "회사 SSO", linkedAt: new Date("2026-11-01T00:00:00Z") };
  // The row's controls sit in the SettingRow `action` slot.
  const read = () => render(() => (LinkedLoginRow({ row, isLastMethod: false }) as ReactElement<{ action: ReactNode }>).props.action);
  let view = read();
  const button = () => elements(view.form.props.children as ReactNode).find((node) => node.type === Button)!;
  expect(button().props).toMatchObject({ type: "submit", variant: "dangerOutline", size: "sm", pendingLabel: "해제 중…" });
  expect(elements(view.form.props.children as ReactNode).find((node) => node.type === "input")?.props).toMatchObject({ name: "providerId", value: "oidc" });
  expect(view.dialog.props.open).toBeFalsy();
  expect(submit(view.form)).toHaveBeenCalledOnce();
  view = read();
  expect(view.dialog.props).toMatchObject({
    open: true,
    title: "연결 해제",
    description: "다시 연결할 때까지 이 외부 로그인으로 로그인할 수 없습니다. 이 계정의 다른 세션은 모두 로그아웃됩니다.",
    target: "회사 SSO",
    confirmLabel: "연결 해제",
    pendingLabel: "해제 중…",
  });
  (view.dialog.props.onClose as () => void)();
  expect(read().dialog.props.open).toBe(false);
  expect(h.submit).not.toHaveBeenCalled();
  submit(read().form);
  view = read();
  const form = { id: "unlink-form" };
  (view.form.props.ref as { current: unknown }).current = form;
  vi.stubGlobal("FormData", class { constructor(readonly source: unknown) {} });
  try {
    h.pending = true;
    (read().dialog.props.onConfirm as () => void)();
    expect(h.submit).not.toHaveBeenCalled();
    h.pending = false;
    (read().dialog.props.onConfirm as () => void)();
    expect(h.submit).toHaveBeenCalledOnce();
    expect((h.submit.mock.calls[0]![0] as { source: unknown }).source).toBe(form);
  } finally {
    vi.unstubAllGlobals();
  }
});
it("opens the link form with the secondary row link and without a confirmation", () => {
  const view = render(() => (LinkedLoginRow({ row: { providerId: "oidc", name: "회사 SSO", linkedAt: null }, isLastMethod: false }) as ReactElement<{ action: ReactNode }>).props.action);
  expect(view.tree.find((node) => node.type === "form")).toBeUndefined();
  expect(view.dialog).toBeUndefined();
  expect(view.tree.find((node) => node.type === Link)?.props).toMatchObject({
    href: "/account/linked-logins/new?provider=oidc",
    className: buttonClassName({ variant: "secondary", size: "sm" }),
  });
});
