import { expect, it } from "vitest";
import type { CertificateDetailResponse, CertificateRowResponse } from "./certificate-api";
import { certificateDetailPresentation, certificateRowPresentation } from "./certificate-api";

const row: CertificateRowResponse = {
  id: "c1", domains: { primary: "example.test", all: "example.test", extra: 0 },
  alias: null, status: "issued", source: "acme", staging: false,
  issuedAt: "2026-09-02T00:00:00.000Z", expiresAt: "2026-12-01T00:00:00.000Z", linkedCount: 1, held: null, applyRetry: null,
};
const detail: CertificateDetailResponse = {
  id: "c1", domains: row.domains, alias: null, status: "issued", source: "acme", staging: false,
  challengeType: "dns-01", dnsProvider: null, lastError: null,
  issuedAt: "2026-09-01T00:00:00.000Z", expiresAt: row.expiresAt, lastAttemptAt: null,
  renewalNoticeSentAt: null, createdAt: "2026-09-01T00:00:00.000Z", failureCount: 0,
  hasDnsToken: false, acmeEmail: "ops@example.test", dnsRecords: null, dnsSubmittedAt: null,
  issueLog: [{ at: "2026-09-01 00:00:00", level: "info", msg: "발급 완료" }],
  linkedServers: [{ id: "s1", serverName: "example.test", listen: 80, tlsPort: 443 }],
  restoreHolds: [],
  dnsOrder: { phase: "awaiting-txt", records: [{ domain: "example.test", recordName: "_acme-challenge.example.test", recordValue: "proof" }] },
};

it("API certificate dates become instants while display domains and log times remain unchanged", () => {
  const result = certificateRowPresentation(row);
  expect(result.expiresAt?.toISOString()).toBe(row.expiresAt);
  expect(result.domains).toEqual(row.domains);
  expect(certificateRowPresentation({ ...row, held: "renew" }).held).toBe("renew");
  const value = certificateDetailPresentation(detail);
  expect(value.issuedAt?.toISOString()).toBe(detail.issuedAt);
  expect(value.lastAttemptAt).toBeNull();
  // The gateway sends UTC without a zone mark; the screen shows it in the installation zone (TZ=Asia/Seoul here).
  expect(value.issueLog).toEqual([{ at: "2026-09-01 09:00:00", zone: "UTC+9", level: "info", msg: "발급 완료" }]);
  expect(value.dnsOrder).toEqual(detail.dnsOrder);
});

it.each(["domain", "recordName", "recordValue"] as const)("incomplete DNS %s is rejected before the record reaches the TXT table", key => {
  expect(() => certificateDetailPresentation({ ...detail, dnsOrder: {
    phase: "awaiting-txt", records: [{ domain: "example.test", recordName: "_acme-challenge.example.test", recordValue: "proof", [key]: null }],
  } })).toThrow();
});

it("accepts local renewal progress and ignores an unknown phase", () => {
  expect(certificateDetailPresentation({ ...detail, renewalPhase: "retrying", stopTarget: null }).renewalPhase).toBe("retrying");
  expect(certificateDetailPresentation({ ...detail, renewalPhase: "unknown" }).renewalPhase).toBeUndefined();
  expect([detail, { ...detail, jobMode: null }, { ...detail, jobMode: "renew" as const }, { ...detail, jobMode: "initial" as const }]
    .map((row) => certificateDetailPresentation(row).firstIssue)).toEqual([false, false, false, true]);
  expect([detail, { ...detail, txtCleanupFailing: true }].map((row) => certificateDetailPresentation(row).txtCleanupFailing))
    .toEqual([undefined, true]);
  expect([detail, { ...detail, afterIssueMode: null }, { ...detail, afterIssueMode: "renew" as const }]
    .map((row) => certificateDetailPresentation(row).afterIssueMode)).toEqual([undefined, null, "renew"]);
});
