import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ read: vi.fn(), redirect: vi.fn((path: string) => { throw new Error(path); }) }));
vi.mock("./api-page", () => ({ readPageApi: mocks.read }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
import { readAdminSession, readPanelSession } from "./admin-api";
beforeEach(() => vi.clearAllMocks());

it("an enrolled admin must complete session verification before admin navigation", async () => {
  mocks.read.mockResolvedValue({ user: { role: "admin", requires2fa: true, totpEnabled: true, verificationRequired: true } });
  await expect(readAdminSession()).rejects.toThrow("/account/2fa");
});

it("an enrolled verified admin keeps access to admin navigation", async () => {
  const session = { user: { role: "admin", requires2fa: true, totpEnabled: true, verificationRequired: false } };
  mocks.read.mockResolvedValue(session);
  expect(await readAdminSession()).toBe(session);
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it.each(["editor", "viewer"])("leads %s away from an admin page, and leaves the panel's layout the session to draw the refusal", async (role) => {
  const session = { user: { role, requires2fa: false, totpEnabled: false, verificationRequired: false } };
  mocks.read.mockResolvedValue(session);
  expect(await readPanelSession()).toBe(session);
  expect(mocks.redirect).not.toHaveBeenCalled();
  await expect(readAdminSession()).rejects.toThrow("/login");
});

it("asks for the second factor before it says anything about the role", async () => {
  mocks.read.mockResolvedValue({ user: { role: "viewer", requires2fa: true, totpEnabled: false, verificationRequired: false } });
  await expect(readAdminSession()).rejects.toThrow("/account/2fa");
  await expect(readPanelSession()).rejects.toThrow("/account/2fa");
  expect(mocks.redirect).not.toHaveBeenCalledWith("/login");
});
