import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("./api-client", async (original) => ({
  ...await original<typeof import("./api-client")>(),
  readView: vi.fn(),
}));
import { readView } from "./api-client";
import { readOperationsShellData } from "./operations-shell-data";

const diff = { servers: [], streams: [{ key: "st-1", label: "5432/tcp", status: "added", changes: [] }], upstreams: [], hasChanges: true };
const pending = { count: 3, diff };
const servers = [{ enabled: true }, { enabled: false }];
// In braces: Vitest calls a function that beforeEach returns after the test, and mockReset returns the mock.
beforeEach(() => { vi.mocked(readView).mockReset(); });

describe("Operations shell data ownership", () => {
  it("keeps the local view's permission and counts, including non-server changes", async () => {
    vi.mocked(readView).mockResolvedValue({ servers, pending, canApply: false });
    expect(await readOperationsShellData()).toMatchObject({ available: true, serverTotal: 2,
      serverActive: 1, pendingCount: 3, pendingDiff: diff, pendingNames: {}, canApply: false, applyAction: { id: "apply.applyConfig", args: [] } });
    expect(readView).toHaveBeenCalledExactlyOnceWith("/reverse-proxy");
  });
  it("uses the remote role and pending data with a node-scoped action", async () => {
    vi.mocked(readView).mockResolvedValue({ ok: true, effectiveRole: "viewer", data: { servers: { servers }, pending } });
    expect(await readOperationsShellData("node-1")).toMatchObject({ available: true, canApply: false,
      pendingCount: 3, pendingDiff: diff, applyAction: { id: "node.applyNodeConfig", args: ["node-1", "/nodes/node-1/reverse-proxy"] } });
    expect(readView).toHaveBeenCalledExactlyOnceWith("/nodes/node-1/reverse-proxy");
  });
  it("does not replace a failed remote response with local state", async () => {
    vi.mocked(readView).mockResolvedValue({ ok: false });
    expect(await readOperationsShellData("offline")).toEqual({ available: false });
    expect(readView).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["unauthorized", "unauthorized"], ["version_mismatch", "version_mismatch"], ["too_old", "version_mismatch"], ["node_error", "error"],
  ])("keeps that the node answered and refused: %s reads as %s in the list", async (kind, refused) => {
    vi.mocked(readView).mockResolvedValue({ ok: false, nodeError: { failure: { ok: false, kind, message: "거절", nodeVersion: null }, nodeId: "node-1", retryHref: "/r", listHref: "/l" } });
    expect(await readOperationsShellData("node-1")).toStrictEqual({ available: false, refused });
    expect(readView).toHaveBeenCalledTimes(1);
  });
  it.each(["unreachable", "forbidden", "conflict", "not_found", "validation", "domain_failure", "rate_limited"])("gives a failed read of the kind %s no word of its own", async (kind) => {
    vi.mocked(readView).mockResolvedValue({ ok: false, nodeError: { failure: { ok: false, kind, message: "실패", nodeVersion: null }, nodeId: "node-1", retryHref: "/r", listHref: "/l" } });
    expect(await readOperationsShellData("node-1")).toStrictEqual({ available: false });
  });
  it("does not call a node refused when its answer cannot be used or the read itself fails", async () => {
    vi.mocked(readView).mockResolvedValue({ ok: true, effectiveRole: "viewer", data: { servers: { servers }, pending: { count: -1, diff } } });
    expect(await readOperationsShellData("node-1")).toStrictEqual({ available: false });
    vi.mocked(readView).mockRejectedValue(new Error("unavailable"));
    expect(await readOperationsShellData("node-1")).toStrictEqual({ available: false });
  });
  it("reports an unavailable optional read instead of zero/healthy status", async () => {
    vi.mocked(readView).mockRejectedValue(new Error("unavailable"));
    expect(await readOperationsShellData()).toEqual({ available: false });
    vi.mocked(readView).mockResolvedValue({ servers, pending: { count: -1, diff }, canApply: true });
    expect(await readOperationsShellData()).toEqual({ available: false });
  });
});


it.each([undefined, "node-1"])("preserves the baseline from the selected target %s", async (nodeId) => {
  for (const count of [0, 2]) for (const hasBaseline of [true, false, undefined]) {
    const pending = {count, hasBaseline, diff};
    vi.mocked(readView).mockResolvedValue(nodeId
      ? {ok: true, effectiveRole: "admin", data: {servers: {servers}, pending}}
      : {servers, pending, canApply: true});
    expect(await readOperationsShellData(nodeId)).toMatchObject({available: true, pendingCount: count, pendingHasBaseline: hasBaseline === true, canApply: true});
  }
});


it("carries the node version from the existing remote read without another request", async () => {
  vi.mocked(readView).mockResolvedValue({ok: true, node: {lastVersion: "2.1.1"}, effectiveRole: "viewer", data: {servers: {servers}, pending}});
  expect(await readOperationsShellData("node-1")).toMatchObject({available: true, nodeVersion: "2.1.1"});
  expect(readView).toHaveBeenCalledExactlyOnceWith("/nodes/node-1/reverse-proxy");
});

const certificatePending = {
  count: 1,
  diff: {
    ...diff,
    servers: [{
      key: "server",
      label: "api.test",
      status: "changed",
      changes: [{ field: "certificateId", before: "deleted-cert", after: "cert" }],
    }],
  },
};

it("reads local names only for certificate changes without requiring upstream data", async () => {
  vi.mocked(readView)
    .mockResolvedValueOnce({ servers, canApply: true, pending: certificatePending })
    .mockResolvedValueOnce({ data: { items: [{ id: "cert", domains: { primary: "api.test" } }] } });
  expect(await readOperationsShellData()).toMatchObject({
    available: true,
    pendingCount: 1,
    pendingNames: { cert: "api.test" },
  });
  expect(readView).toHaveBeenCalledTimes(2);
  expect(readView).toHaveBeenNthCalledWith(2, "/certificates", {});
});

it("keeps node Upstream names and apply permissions if the certificate read fails", async () => {
  vi.mocked(readView)
    .mockResolvedValueOnce({
      ok: true,
      effectiveRole: "editor",
      data: {
        servers: { servers },
        pending: certificatePending,
        upstreams: { upstreams: [{ id: "pool", name: "app_pool_v2" }] },
      },
    })
    .mockRejectedValueOnce(new Error("certificate read failed"));
  expect(await readOperationsShellData("node-1")).toMatchObject({
    available: true,
    pendingCount: 1,
    pendingNames: { pool: "app_pool_v2" },
    canApply: true,
  });
  expect(readView).toHaveBeenCalledTimes(2);
  expect(readView).toHaveBeenNthCalledWith(2, "/nodes/node-1/certificates", {});
});
