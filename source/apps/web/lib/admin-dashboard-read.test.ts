import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError, apiRead } from "./api-client";
import { readAdminDashboard } from "./admin-dashboard-read";

vi.mock("./api-client", async (original) => ({
  ...(await original<typeof import("./api-client")>()),
  apiRead: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  redirect: (location: string) => { throw new Error(location); },
}));

const at = "2026-12-17T01:42:00Z";
const backup = { archives: [{ createdAt: at }] };
const inputs: Record<string, unknown> = {
  users: [{ role: "admin" }, { role: "viewer" }, { role: "viewer" }],
  pending: [{ id: "pending" }],
  tokens: { tokens: [{ status: "active" }, { status: "expired" }, { status: "revoked" }] },
  security: { gateways: [{ revokedAt: null }, { revokedAt: null, legacyOrphaned: true }, { revokedAt: at }] },
  backups: backup,
  secrets: [{ state: "plaintext" }, { state: "sealed-broken" }, { state: "sealed-ok" }],
  "notifications/mail": [
    { enabled: false, events: ["backup-failed"], id: "mail-1", label: "운영팀", address: "one@example.test", lastAttemptAt: at, lastError: "failed" },
    { enabled: true, events: [], id: "mail-2", label: null, address: "two@example.test", lastAttemptAt: at, lastError: "failed" },
    { enabled: true, events: ["backup-failed"], id: "mail-3", address: "three@example.test", lastAttemptAt: null, lastError: "failed" },
    { enabled: false, events: [], id: "mail-4", address: "four@example.test", lastAttemptAt: at, lastError: null },
  ],
  "notifications/webhooks": [
    { id: "hook-1", name: "hook", lastAttemptAt: at, lastError: "failed" },
    { id: "hook-2", lastAttemptAt: at, lastError: null },
    { id: "hook-3", lastAttemptAt: null, lastError: "failed" },
  ],
  "settings/smtp": { readiness: { reason: "password-unreadable", message: "비밀번호를 열 수 없습니다." } },
};
const base = "/api/ui/v1/admin/";
const mockRead = vi.mocked(apiRead);

beforeEach(() => {
  mockRead.mockReset();
  mockRead.mockImplementation(async (path) => inputs[path.slice(base.length)] as never);
});

it("reads nine direct admin endpoints once and returns the source screens’ counts and failure rows", async () => {
  const vm = await readAdminDashboard();
  expect(mockRead.mock.calls).toEqual(Object.keys(inputs).map((path) => [base + path]));
  expect(vm.users).toEqual({ ok: true, data: { count: 3, roles: { admin: 1, editor: 0, viewer: 2 } } });
  expect(vm.pending).toEqual({ ok: true, data: inputs.pending });
  expect(vm.activeTokens).toEqual({ ok: true, data: 1 });
  expect(vm.connectedGateways).toEqual({ ok: true, data: 2 });
  expect(vm.backups).toEqual({ ok: true, data: backup });
  expect(vm.brokenSecrets).toEqual({ ok: true, data: 1 });
  expect(vm.mail).toEqual({ ok: true, data: { activeCount: 1, failures: [
    { id: "mail-1", name: "운영팀 <one@example.test>", at },
    { id: "mail-2", name: "two@example.test", at },
  ] } });
  expect(vm.failedWebhooks).toEqual({ ok: true, data: [{ id: "hook-1", name: "hook", at }] });
  expect(vm.smtp).toEqual({ ok: true, data: "password-unreadable" });
});

it.each(["not-configured", "disabled"])("retains SMTP readiness reason %s independently of the mail result", async (reason) => {
  mockRead.mockImplementation(async (path) => path === base + "settings/smtp"
    ? { readiness: { reason, message: "SMTP를 사용할 수 없습니다." } } as never
    : inputs[path.slice(base.length)] as never);
  const vm = await readAdminDashboard();
  expect(vm.smtp).toEqual({ ok: true, data: reason });
});

it("uses no SMTP reason when ready and the reason is omitted", async () => {
  mockRead.mockImplementation(async (path) => path === base + "settings/smtp"
    ? { readiness: { ok: true } } as never
    : inputs[path.slice(base.length)] as never);
  expect((await readAdminDashboard()).smtp).toEqual({ ok: true, data: null });
});

it.each([
  ["users", "users", new ApiRequestError(503, "api_timeout", "timeout")],
  ["pending", "pending", new Error("network")],
  ["tokens", "activeTokens", new ApiRequestError(500, "api_error", "server error")],
  ["security", "connectedGateways", new Error("network")],
  ["backups", "backups", new ApiRequestError(404, "not_found", "missing")],
  ["secrets", "brokenSecrets", new Error("network")],
  ["notifications/mail", "mail", new Error("network")],
  ["notifications/webhooks", "failedWebhooks", new Error("network")],
  ["settings/smtp", "smtp", new Error("network")],
] as const)("isolates a failure of %s to its own result", async (path, field, error) => {
  mockRead.mockImplementation(async (request) => {
    if (request === base + path) throw error;
    return inputs[request.slice(base.length)] as never;
  });
  const vm = await readAdminDashboard();
  expect(vm[field]).toMatchObject({ ok: false, reason: "error" });
  expect(Object.values(vm).filter((value) => !value.ok)).toHaveLength(1);
  expect(mockRead.mock.calls.filter(([request]) => request === base + "pending")).toHaveLength(1);
});

it.each([
  ["users", "users", null],
  ["tokens", "activeTokens", { tokens: null }],
  ["security", "connectedGateways", {}],
] as const)("uses a generic reason when %s returns a malformed projection input", async (path, field, data) => {
  mockRead.mockImplementation(async (request) =>
    (request === base + path ? data : inputs[request.slice(base.length)]) as never);
  const vm = await readAdminDashboard();
  expect(vm[field]).toEqual({ ok: false, reason: "error", message: "읽지 못했습니다." });
  expect(Object.values(vm).filter((value) => !value.ok)).toHaveLength(1);
  expect(vm.pending).toEqual({ ok: true, data: inputs.pending });
});

it("uses a generic reason when an attention source fails during projection", async () => {
  mockRead.mockImplementation(async (path) => path === base + "notifications/mail"
    ? { filter() { throw new Error("internal diagnostics"); } } as never
    : inputs[path.slice(base.length)] as never);
  const vm = await readAdminDashboard();
  expect(vm.mail).toEqual({ ok: false, reason: "error", message: "읽지 못했습니다." });
  expect(vm.failedWebhooks.ok).toBe(true);
});

describe.each(Object.keys(inputs))("sign-in errors from %s", (path) => {
  it.each([
    [401, "invalid_session", "/login"],
    [403, "two_factor_required", "/account/2fa"],
    [403, "forbidden", "/login"],
  ] as const)("navigates on API status %i with code %s", async (status, code, location) => {
    mockRead.mockImplementation(async (request) => {
      if (request === base + path) throw new ApiRequestError(status, code, "failure");
      return inputs[request.slice(base.length)] as never;
    });
    await expect(readAdminDashboard()).rejects.toThrow(location);
  });
});
