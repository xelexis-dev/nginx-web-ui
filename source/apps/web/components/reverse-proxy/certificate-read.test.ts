import { expect, it, vi } from "vitest";
import { readOptionalView } from "@/lib/optional-read";
import {
  readLocalCertificateNames,
  readLocalCertificateSummaries,
  readNodeCertificateNames,
  readNodeCertificateSummaries,
} from "./certificate-read";

vi.mock("@/lib/optional-read", () => ({ readOptionalView: vi.fn() }));

it("uses the local primary domain and includes certificates still being issued", async () => {
  vi.mocked(readOptionalView).mockResolvedValueOnce({
    ok: true,
    data: { data: { items: [
      { id: "cert", alias: "와일드카드", domains: { primary: "*.example.com", all: "", extra: 0 }, status: "issuing" },
      { id: "unlabelled", alias: null, domains: { primary: null } },
    ] } },
  });
  expect(await readLocalCertificateNames()).toEqual({ cert: "와일드카드 (*.example.com)" });
});

it("hands the held mark and the waiting apply of the gateway's own list on and needs none from a node", async () => {
  const row = { id: "cert", status: "issuing", source: "acme", issuedAt: null, expiresAt: null };
  vi.mocked(readOptionalView)
    .mockResolvedValueOnce({ ok: true, data: { data: { items: [{ ...row, held: "first", applyRetry: "renew" }] } } })
    .mockResolvedValueOnce({ ok: true, data: { ok: true, data: { certificates: { certificates: [row] } } } });
  expect(await readLocalCertificateSummaries()).toEqual([{ ...row, held: "first", applyRetry: "renew" }]);
  expect(await readNodeCertificateSummaries("node-1")).toEqual([row]);
});

it("reads the start of the validity from both sides and does without it on a node", async () => {
  const at = "2026-12-26T00:00:00.000Z";
  const row = { id: "cert", status: "issued", source: "manual", issuedAt: at, expiresAt: at };
  vi.mocked(readOptionalView)
    .mockResolvedValueOnce({ ok: true, data: { data: { items: [row] } } })
    .mockResolvedValueOnce({ ok: true, data: { ok: true, data: { certificates: { certificates: [row, { ...row, issuedAt: undefined }] } } } });
  const read = { ...row, issuedAt: new Date(at), expiresAt: new Date(at) };
  expect(await readLocalCertificateSummaries()).toEqual([read]);
  expect(await readNodeCertificateSummaries("node-1")).toEqual([read, { ...read, issuedAt: null }]);
});

it("uses an older node's primary domain without an alias and stays empty on failure", async () => {
  vi.mocked(readOptionalView)
    .mockResolvedValueOnce({
      ok: true,
      data: { ok: true, data: { certificates: { certificates: [{ id: "cert", domains: ["api.test", "other.test"] }] } } },
    })
    .mockResolvedValueOnce({ ok: false, reason: "forbidden" });
  expect(await readNodeCertificateNames("node/1")).toEqual({ cert: "api.test" });
  expect(readOptionalView).toHaveBeenCalledWith("/nodes/node%2F1/certificates");
  expect(await readNodeCertificateNames("node/1")).toEqual({});
});
