import { isValidElement, type ReactElement, type ReactNode } from "react";
import { Button, ConfirmDialog } from "@repo/ui";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LinkedLoginRow } from "@/app/(app)/account/linked-logins";
import { TokenDetail } from "@/app/(app)/account/tokens/token-detail";
import { RollbackButton } from "@/app/(app)/history/rollback-button";
import { UnpairButton } from "@/app/(node)/nodes/[id]/edit/unpair-button";
import { NodeRollbackButton } from "@/app/(node)/nodes/[id]/history/rollback-button";
import { MailRecipientDetailActions } from "@/app/admin/notifications/mail/[id]/detail-actions";
import { WebhookDetailActions } from "@/app/admin/notifications/webhooks/[id]/detail-actions";
import { ProviderDetailActions } from "@/app/admin/oauth/provider-detail-actions";
import { ProviderToggle } from "@/app/admin/oauth/provider-toggle";
import { DeactivateUserForm, UserDetailActions } from "@/app/admin/users/[id]/detail-actions";
import { CertificateDetailActions } from "@/components/certificates/certificate-detail-actions";
import { ServerDetailActions } from "@/components/reverse-proxy/detail-actions";
import { StreamDetailActions } from "@/components/streams/detail-actions";
import { UpstreamDetailActions } from "@/components/upstreams/detail-actions";

// Hooks by order of call, so that a press, the question and its answer can be played without a browser.
const h = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0, pending: false, submit: vi.fn() }));
vi.mock("react", async (original) => {
  const slot = <T,>(first: () => T) => (h.slots[h.cursor++] ??= first()) as T;
  return {
    ...await original<typeof import("react")>(),
    useEffect: () => {},
    useContext: (context: { _currentValue: unknown }) => context._currentValue,
    useActionState: (_action: unknown, first: unknown) => [first, h.submit, h.pending],
    useRef: (first: unknown) => slot(() => ({ current: first })),
    useState: (first: unknown) => {
      const own = slot(() => ({ value: first }));
      return [own.value, (value: unknown) => { own.value = value; }];
    },
  };
});
vi.mock("@/lib/use-api-action", () => ({ useApiAction: () => vi.fn() }));

const NodeFormData = FormData;
beforeEach(() => {
  Object.assign(h, { slots: [], cursor: 0, pending: false });
  vi.clearAllMocks();
  // Node has no form elements to read.
  vi.stubGlobal("FormData", class extends NodeFormData { constructor(_form?: unknown) { super(); } });
});
afterEach(() => vi.unstubAllGlobals());

const ref = { id: "command", args: [] };
type Case = readonly [name: string, button: string, build: () => ReactNode];
/** Their question lets the form's own submit through (`useActionQuestion`, `useStopQuestion`). */
const resubmitting: Case[] = [
  ["server", "삭제", () => ServerDetailActions({ id: "a", editHref: "/edit", serverName: "api.example.test", enabled: true, toggleAction: ref, deleteAction: ref })],
  ["Upstream", "삭제", () => UpstreamDetailActions({ id: "a", editHref: "/edit", action: ref })],
  ["Stream", "삭제", () => StreamDetailActions({ id: "a", editHref: "/edit", enabled: true, toggleAction: ref, deleteAction: ref })],
  ["certificate", "삭제", () => CertificateDetailActions({
    id: "a", cancelPath: "/cancel", editHref: "/edit", replaceHref: null, status: "issued", linkedCount: 0, source: "manual",
    challengeType: "http-01", dnsVerifying: false, retryAction: ref, renewAction: ref, renewDnsAction: ref, deleteAction: ref,
  })],
  ["mail recipient", "삭제", () => MailRecipientDetailActions({ id: "a", address: "ops@example.test" })],
  ["Webhook", "삭제", () => WebhookDetailActions({ id: "a", editRevision: "w1:1", format: "generic", bodyTemplate: null })],
  ["provider", "삭제", () => ProviderDetailActions({ id: "a" })],
  ["user", "삭제", () => UserDetailActions({ id: "a", isSelf: false, enabled: true })],
  ["user", "비활성화", () => DeactivateUserForm({ id: "a", targetName: "member@example.test", action: h.submit, pending: h.pending })],
  ["provider in the list", "사용 중지", () => ProviderToggle({ id: "a", name: "SSO", enabled: true, linkedUsers: 2 })],
];
/** Their dialog sends by itself and stays open until the answer is there. */
const sending: Case[] = [
  ["linked login", "연결 해제", () => LinkedLoginRow({ row: { providerId: "a", name: "SSO", linkedAt: new Date(0) }, isLastMethod: false })],
  ["token", "토큰 해지", () => TokenDetail({
    view: { id: "a", name: "ci", masked: "…abcd", scopes: [], status: "active", createdAt: "2026-12-25T00:00:00Z", lastUsedAt: null, expiresAt: null, revokedAt: null, revoked: false },
    basePath: "/account/tokens", revoke: ref,
  })],
  ["node", "연결 해제", () => UnpairButton({ id: "a", name: "edge" })],
  ["snapshot", "이 스냅샷으로 롤백", () => RollbackButton({ snapshotId: "a", confirmLabel: "saved" })],
  ["snapshot of a node", "이 스냅샷으로 롤백", () => NodeRollbackButton({ nodeId: "n", nodeName: "edge", snapshotId: "a", iso: "2026-12-25T00:00:00Z", retryHref: "/retry", listHref: "/list" })],
];
const cases = [...resubmitting, ...sending];

type Element = ReactElement<Record<string, unknown>>;
/** Every element of the tree, also those that a component takes as another prop (`action`, `actions`). */
function elements(node: unknown): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...Object.values(node.props).flatMap(elements)];
}
/** One render, with the form of the button and the question. */
function read([, button, build]: Case) {
  h.cursor = 0;
  const tree = elements(build());
  const form = tree.find((node) => node.type === "form" && elements(node).some((child) => child.type === Button && [child.props.children].flat().includes(button)))!;
  const dialog = tree.find((node) => node.type === ConfirmDialog)!;
  return {
    form: form.props as { ref: { current: unknown }; action: (form: FormData) => void; onSubmit: (event: unknown) => void },
    dialog: dialog.props as unknown as Parameters<typeof ConfirmDialog>[0],
  };
}
/** What React does with a press it kept until the page was ready: the action with the data of then, no `onSubmit`. */
const early = (screen: Case) => read(screen).form.action(new FormData());
/** A submit on the ready page: `onSubmit` first, and the action when nobody stopped the event. */
function press(screen: Case) {
  const { form } = read(screen);
  const element = { requestSubmit: () => press(screen) };
  form.ref.current = element;
  const event = { defaultPrevented: false, currentTarget: element, preventDefault() { this.defaultPrevented = true; } };
  form.onSubmit(event);
  if (!event.defaultPrevented) form.action(new FormData());
}
/** The page is ready: its form stands behind the ref. */
function confirm(screen: Case) {
  read(screen).form.ref.current ??= { requestSubmit: () => press(screen) };
  read(screen).dialog.onConfirm();
}

it.each(cases)("%s «%s»: a press from before the page was ready asks and sends nothing, the answer sends once", (...screen) => {
  early(screen);
  expect(h.submit).not.toHaveBeenCalled();
  expect(read(screen).dialog.open).toBe(true);
  confirm(screen);
  expect(h.submit).toHaveBeenCalledOnce();
  // The answer counted for that one only.
  early(screen);
  expect(h.submit).toHaveBeenCalledOnce();
  expect(read(screen).dialog.open).toBe(true);
});

it.each(cases)("%s «%s»: a press on the ready page asks, 「취소」 sends nothing and the answer sends once", (...screen) => {
  press(screen);
  expect(read(screen).dialog.open).toBe(true);
  read(screen).dialog.onClose();
  expect(read(screen).dialog.open).toBe(false);
  expect(h.submit).not.toHaveBeenCalled();
  press(screen);
  confirm(screen);
  expect(h.submit).toHaveBeenCalledOnce();
  press(screen);
  expect(h.submit).toHaveBeenCalledOnce();
});

it.each(resubmitting)("%s «%s»: neither asks nor sends while the last request runs", (...screen) => {
  h.pending = true;
  early(screen);
  press(screen);
  expect(read(screen).dialog.open).toBe(false);
  expect(h.submit).not.toHaveBeenCalled();
});

it("does not submit when the target changes under an open question", () => {
  let id = "a";
  const screen: Case = ["user", "비활성화", () =>
    DeactivateUserForm({ id, targetName: id, action: h.submit, pending: h.pending })];
  press(screen);
  expect(read(screen).dialog.open).toBe(true);

  id = "b";
  const { form, dialog } = read(screen);
  const requestSubmit = vi.fn();
  form.ref.current = { requestSubmit };
  expect(dialog.open).toBe(false);
  dialog.onConfirm();
  expect(requestSubmit).not.toHaveBeenCalled();
  expect(h.submit).not.toHaveBeenCalled();
});

it("does not submit when the form is gone at confirmation", () => {
  const screen = resubmitting[0]!;
  press(screen);
  const { form, dialog } = read(screen);
  expect(dialog.open).toBe(true);

  form.ref.current = null;
  dialog.onConfirm();
  expect(h.submit).not.toHaveBeenCalled();
});

it.each(cases)("%s «%s»: an answer while pending sends nothing", (...screen) => {
  press(screen);
  expect(read(screen).dialog.open).toBe(true);

  h.pending = true;
  const { form, dialog } = read(screen);
  const requestSubmit = vi.fn();
  form.ref.current = { requestSubmit };
  dialog.onConfirm();
  expect(requestSubmit).not.toHaveBeenCalled();
  expect(h.submit).not.toHaveBeenCalled();
});

it("an early press goes through where there is nothing to ask", () => {
  early(["provider without users", "사용 중지", () => ProviderToggle({ id: "a", name: "SSO", enabled: true, linkedUsers: 0 })]);
  expect(h.submit).toHaveBeenCalledOnce();
});
