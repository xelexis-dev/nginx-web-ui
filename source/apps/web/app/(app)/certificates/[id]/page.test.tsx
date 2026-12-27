import { beforeEach, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import type { CertificateDetailDataView, CertificateDetailView } from "@repo/contracts";
import type { CertificateDetailProps } from "@/components/certificates/certificate-detail";
import type { CertificateDetailActionsProps } from "@/components/certificates/certificate-detail-actions";
import type { RestoreHold } from "@/components/certificates/restore-hold-actions";

/** What the page hands to the detail. How it is drawn: `components/certificates/certificate-detail.test.tsx`. */
const api = vi.hoisted(() => ({ view: vi.fn(), list: vi.fn(), session: vi.fn() }));
vi.mock("@/lib/api-page", () => ({ readPageView: api.view, readPageApi: api.list }));
vi.mock("@/lib/api-client", () => ({ readSession: api.session }));
vi.mock("@/lib/breadcrumbs", () => ({ breadcrumbMetadata: vi.fn() }));
vi.mock("@/components/certificates/certificate-detail", () => ({ CertificateDetail: () => null }));
vi.mock("@/components/certificates/certificate-detail-actions", () => ({ CertificateDetailActions: () => null }));
vi.mock("@/components/certificates/dns-challenge-panel", () => ({ DnsChallengePanel: () => null }));

import { CertificateDetailActions } from "@/components/certificates/certificate-detail-actions";
import { DnsChallengePanel } from "@/components/certificates/dns-challenge-panel";
import Page from "./page";

type Role = "admin" | "editor" | "viewer";
type Holds = CertificateDetailDataView["restoreHolds"];

const HOLDS: Holds = [
  { kind: "http", mode: "renew", step: "active" },
  { kind: "manual_dns", mode: null, step: "awaiting-dns" },
];
// Another step than in the view, so a check sees which of the two reads the page used.
const ROWS: RestoreHold[] = [{
  id: "0d6c6c1e-3c52-4a3e-9a55-6d1f8f0b7a31", certificateId: "c1", displayName: "example.test",
  kind: "http", mode: "renew", step: "queued", txtNames: [], orphan: false,
}];

function detail(over: Partial<CertificateDetailDataView>): CertificateDetailDataView {
  return {
    id: "c1", domains: { primary: "example.test", all: "example.test", extra: 0 }, alias: null,
    status: "issued", source: "acme", staging: false, challengeType: "http-01", dnsProvider: null, lastError: null,
    issuedAt: "2026-09-01T00:00:00.000Z", expiresAt: "2026-12-01T00:00:00.000Z", lastAttemptAt: null,
    renewalNoticeSentAt: null, createdAt: "2026-09-01T00:00:00.000Z", failureCount: 0, hasDnsToken: false,
    acmeEmail: "ops@example.test", dnsRecords: null, dnsSubmittedAt: null, issueLog: [], linkedServers: [],
    dnsOrder: null, restoreHolds: [], ...over,
  };
}

async function load(role: Role, over: Partial<CertificateDetailDataView> = {}, rows: RestoreHold[] = []) {
  const view: CertificateDetailView = { data: detail(over), canWrite: role !== "viewer", uncovered: [] };
  api.view.mockResolvedValue(view);
  api.session.mockResolvedValue({ user: { role } });
  api.list.mockResolvedValue(rows);
  const page = await Page({ params: Promise.resolve({ id: "c1" }), searchParams: Promise.resolve({}) });
  return (page as ReactElement<CertificateDetailProps>).props;
}

beforeEach(() => { vi.resetAllMocks(); });

it.each(["editor", "viewer"] as const)("tells the %s that the certificate is held and offers no action", async (role) => {
  const props = await load(role, { restoreHolds: HOLDS });
  expect(props.restore).toEqual({ holds: HOLDS, review: false });
  expect(props.actions).toBeNull();
  // Otherwise an expired certificate would name a button that is not there.
  expect(props.renewLabel).toBeUndefined();
  expect(api.list).not.toHaveBeenCalled();
});

it("gives the editor the usual actions when nothing is held", async () => {
  const props = await load("editor");
  expect(props.restore).toBeUndefined();
  expect(props.renewLabel).toBe("지금 갱신");
  const actions = props.actions as ReactElement<CertificateDetailActionsProps>;
  expect(actions.type).toBe(CertificateDetailActions);
  expect(actions.props.hold).toBeUndefined();
  expect(api.list).not.toHaveBeenCalled();
});

it("holds back renewal, edit and stop while a first issue is being applied", async () => {
  const props = await load("editor", { renewalPhase: "applying", jobMode: "initial", stopTarget: null });
  expect(props.data).toMatchObject({ renewalPhase: "applying", firstIssue: true });
  expect(props.renewLabel).toBeUndefined();
  const actions = props.actions as ReactElement<CertificateDetailActionsProps>;
  expect(actions.props).toMatchObject({ activeJob: true, renewLabel: undefined, stopTarget: undefined });
});

it("offers the stop of a renewal that nginx refused until it was pressed, then the renewal again", async () => {
  const actions = async (over: Partial<CertificateDetailDataView>) =>
    ((await load("editor", { jobMode: "renew", ...over })).actions as ReactElement<CertificateDetailActionsProps>).props;
  expect(await actions({ renewalPhase: "retrying", stopTarget: "job:refused" }))
    .toMatchObject({ status: "issued", activeJob: true, renewLabel: undefined, stopTarget: "job:refused" });
  expect(await actions({ renewalPhase: "cleaning", stopTarget: null }))
    .toMatchObject({ activeJob: true, renewLabel: undefined, stopTarget: undefined });
  expect(await actions({ renewalPhase: null, jobMode: null, stopTarget: null }))
    .toMatchObject({ activeJob: false, renewLabel: "지금 갱신", stopTarget: undefined });
  expect((await load("viewer", { renewalPhase: "retrying", jobMode: "renew", stopTarget: "job:refused" })).actions).toBeNull();
});

it.each(["stopping", "cleaning"])("holds back a new try and the edit while a failed first issue is %s", async (renewalPhase) => {
  const props = await load("editor", {
    status: "failed", renewalPhase, jobMode: "initial", stopTarget: null, txtCleanupFailing: renewalPhase === "cleaning",
  });
  expect(props.data).toMatchObject({ renewalPhase, firstIssue: true, txtCleanupFailing: renewalPhase === "cleaning" });
  const actions = props.actions as ReactElement<CertificateDetailActionsProps>;
  expect(actions.props).toMatchObject({ status: "failed", activeJob: true, stopTarget: undefined });
});

it("offers both again once the cleanup of a failed first issue has ended", async () => {
  const props = await load("editor", { status: "failed", renewalPhase: null, jobMode: null, stopTarget: null, txtCleanupFailing: false });
  expect((props.actions as ReactElement<CertificateDetailActionsProps>).props).toMatchObject({ status: "failed", activeJob: false });
});

it("gives the viewer no action when nothing is held", async () => {
  const props = await load("viewer");
  expect(props.restore).toBeUndefined();
  expect(props.renewLabel).toBeUndefined();
  expect(props.actions).toBeNull();
  expect(api.list).not.toHaveBeenCalled();
});

it("keeps the old TXT panel away while held", async () => {
  const dnsOrder = { phase: "awaiting-txt" as const, records: [
    { domain: "example.test", recordName: "_acme-challenge.example.test", recordValue: "proof" },
  ] };
  const waiting = { status: "awaiting-dns" as const, challengeType: "dns-01" as const, dnsOrder };
  expect((await load("editor", { ...waiting, restoreHolds: HOLDS })).dnsPanel).toBeNull();
  expect(((await load("editor", waiting)).dnsPanel as ReactElement).type).toBe(DnsChallengePanel);
});

it("lets the admin clear the hold from the admin's own list", async () => {
  const props = await load("admin", { restoreHolds: HOLDS }, ROWS);
  expect(api.list.mock.calls).toEqual([["/api/ui/v1/certificates/c1/restore-holds"]]);
  expect(props.restore).toEqual({ holds: ROWS, review: true });
  expect(props.renewLabel).toBeUndefined();
  const actions = props.actions as ReactElement<CertificateDetailActionsProps>;
  expect(actions.type).toBe(CertificateDetailActions);
  expect(actions.props.hold?.hold).toBe(ROWS[0]);
  expect(actions.props.hold?.rest).toEqual([]);
});

it("gives 「보류 풀기」 every open hold of the certificate: its job and its order", async () => {
  const order: RestoreHold = { ...ROWS[0]!, id: "5f0f7a44-6a0e-4c39-8a63-0b0f6c1f2d10", kind: "manual_dns", mode: null, step: "verifying" };
  const props = await load("admin", { restoreHolds: HOLDS }, [...ROWS, order]);
  const actions = props.actions as ReactElement<CertificateDetailActionsProps>;
  expect(actions.props.hold).toMatchObject({ hold: ROWS[0], rest: [order], showRelease: true });
});
