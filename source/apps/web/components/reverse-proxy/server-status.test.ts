import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigDiff } from "@/lib/config-diff";
import { toCertificateOptions } from "./server-form-vm";
import {
  EXPIRING_DAYS,
  byHealth,
  certificateIndex,
  healthOf,
  isExpiringSoon,
  pendingIndex,
  tlsOf,
  tlsForDetail,
  healthForDetail,
  toOpsRow,
  type CertificateSummary,
} from "./server-status";

/**
 * Operations 목록·개요의 상태 판정. 전부 실제 데이터(서버 행, 인증서 목록, 미적용 diff)에서만
 * 나오는지, 그리고 읽지 못한 것을 추측하지 않는지를 붙든다.
 */

const NOW = new Date("2026-09-27T00:00:00Z");
const day = (n: number) => new Date(NOW.getTime() + n * 24 * 60 * 60 * 1000);
const cert = (over: Partial<CertificateSummary> = {}): CertificateSummary => ({ id: "c1", status: "issued", source: "acme", issuedAt: day(-1), expiresAt: day(90), ...over });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe("tlsOf", () => {
  it("no certificate is plain HTTP, not a problem and not unknown", () => {
    expect(tlsOf(null, certificateIndex([]))).toEqual({ label: "HTTP", tone: "neutral", problem: null, unknown: false });
    // Even with the list unreadable: a server without a certificate needs no list.
    expect(tlsOf(null, null).unknown).toBe(false);
  });

  it("does not guess when the certificate list could not be read", () => {
    expect(tlsOf("c1", null)).toEqual({ label: "확인 불가", tone: "neutral", problem: null, unknown: true });
  });

  it("an issued certificate without an expiry date is unknown, not healthy", () => {
    expect(tlsOf("c1", certificateIndex([cert({ expiresAt: null })]))).toMatchObject({ label: "만료일 모름", tone: "neutral", unknown: true });
  });

  it("a status the API adds later is unknown, not read with the issued rules", () => {
    expect(tlsOf("c1", certificateIndex([cert({ status: "revoked", expiresAt: day(90) })]))).toMatchObject({ label: "상태 모름", unknown: true });
  });

  it("a certificate id missing from the list is a deleted certificate", () => {
    expect(tlsOf("gone", certificateIndex([cert()]))).toMatchObject({ label: "인증서 삭제됨", tone: "error" });
  });

  it("uses the API's exact boundary: expires_at <= now + 30 days", () => {
    const at = (ms: number) => new Date(NOW.getTime() + ms);
    const thirty = 30 * 86_400_000;
    expect(isExpiringSoon(at(thirty))).toBe(true);
    expect(isExpiringSoon(at(thirty + 1))).toBe(false);
    // 30.5 days is not expiring for the API, and the days left say 31.
    expect(isExpiringSoon(at(thirty + 12 * 3_600_000))).toBe(false);
    expect(tlsOf("c1", certificateIndex([cert({ expiresAt: at(thirty + 12 * 3_600_000) })]))).toMatchObject({ label: "HTTPS · 31일", tone: "success" });
    expect(tlsOf("c1", certificateIndex([cert({ expiresAt: at(5 * 3_600_000) })]))).toMatchObject({ label: "만료 1일 전", tone: "warning" });
    expect(tlsOf("c1", certificateIndex([cert({ expiresAt: at(1) })]))).toMatchObject({ label: "만료 1일 전", tone: "warning" });
    expect(isExpiringSoon(null)).toBe(false);
  });

  it("uses the API's 30-day rule for 'expiring'", () => {
    expect(EXPIRING_DAYS).toBe(30);
    expect(tlsOf("c1", certificateIndex([cert({ expiresAt: day(31) })]))).toMatchObject({ label: "HTTPS · 31일", tone: "success" });
    expect(tlsOf("c1", certificateIndex([cert({ expiresAt: day(30) })]))).toMatchObject({ label: "만료 30일 전", tone: "warning" });
    expect(tlsOf("c1", certificateIndex([cert({ expiresAt: day(-1) })]))).toMatchObject({ label: "만료됨", tone: "error" });
  });

  it.each([0, 30])("shares certificate expiry wording at %i days", (days) => {
    const expiresAt = day(days);
    const tls = tlsOf("c1", certificateIndex([cert({ expiresAt })]));
    expect(toCertificateOptions([
      { id: "c1", domains: ["a.example.com"], staging: false, status: "issued", source: "acme", expiresAt: expiresAt.toISOString() },
    ])[0]!.note).toBe(tls.label);
    expect(tls.problem).toBe(`인증서 ${tls.label}`);
  });

  it.each([["renew", "갱신 적용 재시도 중"], ["initial", "발급 적용 재시도 중"], ["replace", "교체 적용 재시도 중"]] as const)("a certificate nginx has not taken (%s) needs a look, without the days of the new one", (applyRetry, label) => {
    const tls = tlsOf("c1", certificateIndex([cert({ applyRetry })]));
    expect(tls).toEqual({ label, tone: "warning", problem: `인증서 ${label}`, unknown: false });
    expect(healthOf(true, tls, null)).toEqual({ tone: "warning", label: "주의", reason: `인증서 ${label}` });
    expect(tlsForDetail("c", { id: "c", status: "issued", source: "acme", expiresAt: day(90).toISOString(), applyRetry })).toEqual(tls);
    // The new certificate has ended while nginx still refused it: the certificate list says so too.
    const ended = tlsOf("c1", certificateIndex([cert({ applyRetry, expiresAt: day(-1) })]));
    expect(ended).toEqual({ label: "만료됨", tone: "error", problem: "인증서 만료됨", unknown: false });
    expect(healthOf(true, ended, null)).toEqual({ tone: "error", label: "확인 필요", reason: "인증서 만료됨" });
    // One that only ends soon keeps the retry in front.
    expect(tlsOf("c1", certificateIndex([cert({ applyRetry, expiresAt: day(5) })]))).toEqual(tls);
    // Applied: back to the days by itself.
    expect(tlsOf("c1", certificateIndex([cert({ applyRetry: null })]))).toMatchObject({ label: "HTTPS · 90일", problem: null });
  });

  it("a manual certificate before its start is told like on its own page", () => {
    const early = { source: "manual", issuedAt: day(2) } as const;
    const tls = tlsOf("c1", certificateIndex([cert(early)]));
    expect(tls).toEqual({ label: "유효 기간 전", tone: "warning", problem: "인증서 유효 기간 전", unknown: false });
    expect(healthOf(true, tls, null)).toEqual({ tone: "warning", label: "주의", reason: "인증서 유효 기간 전" });
    // From the first second on, and for one that Let's Encrypt issued, the days speak.
    expect(tlsOf("c1", certificateIndex([cert({ ...early, issuedAt: NOW })]))).toMatchObject({ label: "HTTPS · 90일", problem: null });
    expect(tlsOf("c1", certificateIndex([cert({ issuedAt: day(2) })]))).toMatchObject({ label: "HTTPS · 90일", problem: null });
    const detail = { id: "c", status: "issued", source: "manual", expiresAt: day(90).toISOString() } as const;
    expect(tlsForDetail("c", { ...detail, issuedAt: day(2).toISOString() })).toEqual(tls);
    // A start that cannot be read is no reason to doubt the certificate.
    for (const issuedAt of [undefined, null, "invalid"]) {
      expect(tlsForDetail("c", { ...detail, issuedAt })).toMatchObject({ label: "HTTPS · 90일", problem: null });
    }
  });

  it("issuance states", () => {
    expect(tlsOf("c1", certificateIndex([cert({ status: "failed", expiresAt: null })]))).toMatchObject({ label: "발급 실패", tone: "error" });
    expect(tlsOf("c1", certificateIndex([cert({ status: "issuing", expiresAt: null })]))).toMatchObject({ label: "발급 중", tone: "warning" });
    expect(tlsOf("c1", certificateIndex([cert({ status: "awaiting-dns", expiresAt: null })]))).toMatchObject({ label: "TXT 대기", tone: "warning" });
  });

  it("a first issue held since a restore is not told as running", () => {
    const held = (over: Partial<CertificateSummary>) => tlsOf("c1", certificateIndex([cert(over)]));
    const mark = { label: "발급 보류", tone: "warning", problem: "인증서 발급 보류", unknown: false };
    expect(held({ status: "issuing", expiresAt: null, held: "first" })).toEqual(mark);
    expect(held({ status: "awaiting-dns", expiresAt: null, held: "first" })).toEqual(mark);
    // The page of the server reads the same mark.
    expect(tlsForDetail("c", { id: "c", status: "issuing", source: "acme", held: "first" })).toEqual(mark);
    // It had failed before the backup: that is still the stronger news.
    expect(held({ status: "failed", expiresAt: null, held: "first" })).toMatchObject({ label: "발급 실패", tone: "error" });
    // An issued certificate serves while its renewal or cleanup is held.
    for (const work of ["renew", "cleanup"] as const) {
      expect(held({ held: work })).toMatchObject({ tone: "success", problem: null });
    }
    expect(held({ status: "issuing", expiresAt: null, held: null })).toMatchObject({ label: "발급 중" });
    expect(healthOf(true, held({ status: "issuing", expiresAt: null, held: "first" }), null))
      .toEqual({ tone: "warning", label: "주의", reason: "인증서 발급 보류" });
  });
});

it.each([undefined, null, 0, "invalid"])("reads certificate expiry only from a valid string (%j)", (expiresAt) => {
  expect(tlsForDetail("c", { id: "c", status: "issued", source: "acme", expiresAt })).toMatchObject({ unknown: true, label: "만료일 모름" });
});
it("uses the expiry string and keeps known problems when apply information is unavailable", () => {
  const expired = tlsForDetail("c", { id: "c", status: "issued", source: "acme", expiresAt: "2000-01-01T00:00:00Z" });
  expect(healthForDetail(true, expired, undefined)).toEqual({ tone: "error", label: "확인 필요", reason: "인증서 만료됨" });
  expect(healthForDetail(false, expired, undefined)).toEqual({ tone: "neutral", label: "비활성", reason: null });
  expect(healthForDetail(true, tlsOf(null, null), undefined)).toEqual({ tone: "neutral", label: "확인 불가", reason: "적용 상태를 읽지 못했습니다" });
  expect(healthForDetail(true, tlsOf(null, null), null)).toEqual({ tone: "success", label: "활성", reason: null });
  expect(healthForDetail(false, tlsOf(null, null), undefined)).toEqual({ tone: "neutral", label: "비활성", reason: null });
});

describe("pendingIndex", () => {
  const diff = (servers: ConfigDiff["servers"]): ConfigDiff => ({ servers, streams: [], upstreams: [], hasChanges: servers.length > 0 });

  it("keys are server ids: added/changed are pending, skipped carries its reason, removed is neither", () => {
    const idx = pendingIndex(
      diff([
        { key: "a", label: "a.example.test", status: "added", changes: [] },
        { key: "b", label: "b.example.test", status: "changed", changes: [] },
        { key: "c", label: "c.example.test", status: "skipped", reason: "인증서 없음", changes: [] },
        { key: "d", label: "d.example.test", status: "removed", changes: [] },
      ]),
    );
    expect([...idx.changed]).toEqual(["a", "b"]);
    expect([...idx.skipped]).toEqual([["c", "인증서 없음"]]);
  });

  it("reads stream keys separately and applies skipped status before TLS", () => {
    const streams: ConfigDiff["streams"] = [
      { key: "a", label: "5432/TCP", status: "skipped", reason: "대상 없음", changes: [] },
      { key: "b", label: "1883/TCP", status: "changed", changes: [] },
    ];
    const combined = { ...diff([{ key: "a", label: "a.example.test", status: "added", changes: [] }]), streams };
    const index = pendingIndex(combined, "streams");
    expect([...index.changed]).toEqual(["b"]);
    expect(pendingIndex(combined).changed.has("a")).toBe(true);
    expect(healthOf(true, tlsOf("unknown", null), index.skipped.get("a") ?? null)).toEqual({
      label: "확인 필요", tone: "error", reason: "적용 제외: 대상 없음",
    });
  });

  it.each(["", "  "])("keeps a skipped row out of the active state with a blank reason (%j)", (reason) => {
    const index = pendingIndex({
      ...diff([]),
      streams: [{ key: "stream", label: "5432/TCP", status: "skipped", reason, changes: [] }],
    }, "streams");
    expect(healthOf(true, tlsOf(null, null), index.skipped.get("stream") ?? null)).toEqual({
      label: "확인 필요", tone: "error", reason: "적용 제외: 적용에서 제외됨",
    });
  });

  it("no diff means nothing pending", () => {
    expect(pendingIndex(null).changed.size).toBe(0);
  });
});

describe("healthOf", () => {
  const ok = { label: "HTTPS · 90일", tone: "success" as const, problem: null, unknown: false };
  it("disabled wins over everything", () => {
    expect(healthOf(false, { label: "만료됨", tone: "error", problem: "인증서 만료됨", unknown: false }, "x")).toEqual({ tone: "neutral", label: "비활성", reason: null });
  });
  it("an apply-skipped server needs attention, with the reason", () => {
    expect(healthOf(true, ok, "인증서 없음")).toEqual({ tone: "error", label: "확인 필요", reason: "적용 제외: 인증서 없음" });
  });
  it("TLS problems map to 확인 필요 / 주의; no problem is 활성 (saved config, not a runtime probe)", () => {
    expect(healthOf(true, { label: "인증서 삭제됨", tone: "error", problem: "인증서 삭제됨", unknown: false }, null)).toMatchObject({ label: "확인 필요", reason: "인증서 삭제됨" });
    expect(healthOf(true, { label: "만료 6일 전", tone: "warning", problem: "인증서 만료 6일 전", unknown: false }, null)).toMatchObject({ label: "주의" });
    expect(healthOf(true, ok, null)).toEqual({ tone: "success", label: "활성", reason: null });
  });

  it("unknown TLS never reads as 활성", () => {
    const unknown = tlsOf("c1", null);
    expect(healthOf(true, unknown, null)).toEqual({ tone: "neutral", label: "확인 불가", reason: "TLS 확인 불가" });
  });

  it("keeps the exact issuance semantics: failed is 확인 필요, issuing and TXT 대기 are 주의", () => {
    const idx = certificateIndex([cert({ id: "f", status: "failed", expiresAt: null }), cert({ id: "i", status: "issuing", expiresAt: null }), cert({ id: "d", status: "awaiting-dns", expiresAt: null })]);
    expect(healthOf(true, tlsOf("f", idx), null)).toMatchObject({ label: "확인 필요", reason: "인증서 발급 실패" });
    expect(healthOf(true, tlsOf("i", idx), null)).toMatchObject({ label: "주의", reason: "인증서 발급 중" });
    expect(healthOf(true, tlsOf("d", idx), null)).toMatchObject({ label: "주의", reason: "DNS TXT 대기" });
  });
});

describe("toOpsRow and byHealth", () => {
  const src = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    serverName: `${id}.example.test`,
    listen: 80,
    enabled: true,
    upstreamId: null,
    certificateId: null,
    config: { proxyPass: "http://10.0.0.1:3000" },
    ...over,
  });

  it("joins the row with its certificate and pending state", () => {
    const row = toOpsRow(src("a", { certificateId: "gone" }), new Map(), certificateIndex([]), pendingIndex({ servers: [{ key: "a", label: "a", status: "changed", changes: [] }], streams: [], upstreams: [], hasChanges: true }));
    expect(row).toMatchObject({ id: "a", targetLabel: "proxy_pass: http://10.0.0.1:3000", pending: true, tls: { label: "인증서 삭제됨" }, health: { label: "확인 필요" } });
  });

  it("sorts 확인 필요 → 주의 → 확인 불가 → 활성 → 비활성, then by name", () => {
    const idx = certificateIndex([cert({ id: "soon", expiresAt: day(5) }), cert({ id: "noexp", expiresAt: null })]);
    const none = pendingIndex(null);
    const rows = [src("b"), src("off", { enabled: false }), src("a", { certificateId: "soon" }), src("c", { certificateId: "gone" }), src("u", { certificateId: "noexp" })]
      .map((s) => toOpsRow(s, new Map(), idx, none))
      .sort(byHealth)
      .map((r) => r.id);
    expect(rows).toEqual(["c", "a", "u", "b", "off"]);
  });
});
