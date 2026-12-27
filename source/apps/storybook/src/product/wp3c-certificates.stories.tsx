import { useEffect, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import routeMeta from "./ui-impl-certificates.stories";

// Keep the real shared local/node compositions; this lane never changes Stream fixtures.
const meta = {
  ...routeMeta,
  render: CertificateRoute,
  id: "product-wp3c-certificates",
  title: "Product/WP3C Certificates",
  args: { ...routeMeta.args, route: "certificateList" },
} satisfies Meta<typeof routeMeta.component>;
export default meta;
type Story = StoryObj<typeof meta>;
export const LocalList: Story = { args: { route: "certificateList" } };
export const LocalDetail: Story = { args: { route: "certificateDetail" } };
export const LocalNew: Story = { args: { route: "certificateNew" } };
export const LocalEdit: Story = { args: { route: "certificateEdit" } };
export const LocalImport: Story = { args: { route: "certificateImport" } };
export const LocalReplace: Story = { args: { route: "certificateReplace" } };
export const NodeList: Story = {
  args: { route: "certificateList", node: true },
};
export const NodeDetail: Story = {
  args: { route: "certificateDetail", node: true, linkedCount: 1 },
};
export const NodeNew: Story = { args: { route: "certificateNew", node: true } };
export const NodeEdit: Story = {
  args: { route: "certificateEdit", node: true },
};
export const NodeImport: Story = {
  args: { route: "certificateImport", node: true },
};
export const NodeReplace: Story = {
  args: { route: "certificateReplace", node: true },
};
export const ViewerList: Story = {
  args: { route: "certificateList", viewer: true },
};
export const ViewerDetail: Story = {
  args: { route: "certificateDetail", viewer: true },
};
export const OfflineNode: Story = {
  args: { route: "certificateDetail", node: true, offline: true },
};

import { CertificateDetail } from "@/components/certificates/certificate-detail";
import { CertificateDetailActions } from "@/components/certificates/certificate-detail-actions";
import { DnsChallengePanel } from "@/components/certificates/dns-challenge-panel";
import { renewalButtonLabel, type CertificateDetailVM, type CertificateRowVM } from "@/components/certificates/certificate-vm";
const fixture: CertificateDetailVM = {
  id: "cert-api",
  alias: "API 서비스 인증서",
  domains: {
    primary: "api.example.test",
    all: "api.example.test, www.example.test",
    extra: 1,
  },
  source: "acme",
  status: "issued",
  staging: false,
  challengeType: "dns-01",
  dnsProvider: null,
  issuedAt: new Date("2026-10-01T04:00:00Z"),
  expiresAt: new Date("2036-12-30T04:00:00Z"),
  lastAttemptAt: new Date("2026-10-01T04:00:00Z"),
  failureCount: 0,
  lastError: null,
  dnsOrder: null,
  issueLog: [
    {
      at: "2026-10-01 04:00:00",
      zone: "UTC",
      level: "info",
      msg: "TXT " + "abcdefghijklmnopqrstuvwxyz0123456789".repeat(12),
    },
  ],
  linkedServers: [],
};
// Reasons as the API sends them after the stop, without the promise of another try.
const stoppedReasons = {
  renewalStopped: "설정 적용 서비스가 아직 준비되지 않아 인증서를 적용하지 못했습니다.",
  renewalStoppedLong: [
    ...["blog", "docs", "mail", "shop", "static", "www"].map((name) => `nginx: [warn] conflicting server name "${name}.example.test" on 0.0.0.0:443, ignored`),
    'nginx: [emerg] host not found in upstream "app.example.test" in /etc/nginx/conf.d/api.conf:24',
    "nginx: configuration file /etc/nginx/nginx.conf test failed",
  ].join("\n"),
};
function StateDetail({
  state,
  node = false,
  viewer = false,
  linked = false,
  http01 = false,
}: {
  state: "dns" | "verifying" | "failed" | "issuing" | "stopping" | "renewing" | "renewalApplying" | "firstApplying" | "cleaning" | "cleaningLong" | "manual" | keyof typeof stoppedReasons;
  node?: boolean;
  viewer?: boolean;
  linked?: boolean;
  http01?: boolean;
}) {
  const base = node ? "/nodes/preview-node/certificates" : "/certificates";
  const waiting = state === "dns" || state === "verifying";
  const source = state === "manual" ? "manual" : "acme";
  // The first issue failed; its TXT record is still being removed at Cloudflare.
  const cleaning = state === "cleaning" || state === "cleaningLong";
  // nginx refused the renewed certificate, and somebody stopped the retry.
  const stopped = state === "renewalStopped" || state === "renewalStoppedLong";
  const status =
    state === "failed" || cleaning ? "failed" : state === "issuing" || state === "stopping" ? "issuing" : "issued";
  const records = [
    {
      domain: "api.example.test",
      recordName: "_acme-challenge.api.example.test",
      recordValue: "fixture-long-txt-" + "abcdef0123456789".repeat(12),
    },
  ];
  const data: CertificateDetailVM = {
    ...fixture,
    source,
    status,
    challengeType: http01 ? "http-01" : fixture.challengeType,
    alias:
      state === "manual" ? "手動-" + "certificate".repeat(12) : fixture.alias,
    ...(cleaning ? { dnsProvider: "cloudflare", issuedAt: null, expiresAt: null } : {}),
    lastError: state === "failed" ? "Fixture failed verification" : cleaning ? "요청이 중단되었습니다." : stopped ? stoppedReasons[state] : null,
    afterIssue: stopped ? "not-applied" : undefined,
    afterIssueMode: stopped ? "renew" : undefined,
    failureCount: state === "failed" ? 2 : cleaning ? 1 : 0,
    dnsOrder: waiting
      ? {
          phase:
            state === "verifying"
              ? ("verifying" as const)
              : ("awaiting-txt" as const),
          records,
        }
      : null,
    // Only the local API sends the renewal phase and stop target.
    renewalPhase: node ? undefined
      : state === "dns" ? "awaiting-txt"
      : state === "verifying" || state === "stopping" ? state
      : state === "renewing" ? "running"
      : state === "renewalApplying" || state === "firstApplying" ? "applying"
      : cleaning ? "cleaning"
      : undefined,
    txtCleanupFailing: !node && state === "cleaningLong",
    firstIssue: state === "stopping" || state === "firstApplying" || cleaning,
    stopTarget: node
      ? undefined
      : state === "dns"
        ? "order:preview"
        : state === "verifying" || state === "issuing" || state === "renewing"
          ? "job:preview"
          : undefined,
    linkedServers: linked ? [{ id: "srv-1", serverName: "api.example.test", tlsPort: 443 }] : [],
  };
  const renewLabel = viewer ? undefined : renewalButtonLabel(data);
  return (
    <CertificateDetail
      renewLabel={renewLabel}
      basePath={base}
      serverBasePath={
        node ? "/nodes/preview-node/reverse-proxy" : "/reverse-proxy"
      }
      data={data}
      uncovered={[]}
      dnsPanel={
        state === "dns" ? (
          <DnsChallengePanel
            id="cert-api"
            records={records}
            canWrite={!viewer}
            mode="renew"
            stopTarget={data.stopTarget}
            cancelPath={base + "/cert-api/cancel"}
            submitAction={{
              id: node
                ? "node.submitNodeDnsChallenge"
                : "certificates.submitDnsChallengeAction",
              args: node ? ["preview-node"] : [],
            }}
          />
        ) : null
      }
      actions={
        viewer ? null : (
          <CertificateDetailActions
            id="cert-api"
            local={!node}
            activeJob={!!data.renewalPhase && data.renewalPhase !== "awaiting-txt"}
            stopTarget={data.stopTarget?.startsWith("job:") ? data.stopTarget : undefined}
            renewLabel={renewLabel}
            targetName={data.alias ?? ""}
            cancelPath={base + "/cert-api/cancel"}
            editHref={base + "/cert-api/edit"}
            replaceHref={base + "/cert-api/replace"}
            status={status}
            linkedCount={data.linkedServers.length}
            source={source}
            challengeType={data.challengeType}
            dnsVerifying={state === "verifying"}
            retryAction={{ id: "certificates.retryCertificate", args: [] }}
            renewAction={{ id: "certificates.renewCertificate", args: [] }}
            renewDnsAction={{
              id: "certificates.renewDnsCertificate",
              args: [],
            }}
            deleteAction={{ id: "certificates.deleteCertificate", args: [] }}
          />
        )
      }
    />
  );
}
export const DnsWaiting: Story = {
  args: { route: "certificateDetail" },
  render: (args) => (
    <StateDetail state="dns" node={args.node} viewer={args.viewer} />
  ),
};
export const NodeDnsWaiting: Story = {
  args: { route: "certificateDetail", node: true },
  render: (args) => (
    <StateDetail state="dns" node={args.node} viewer={args.viewer} />
  ),
};
export const ViewerDnsWaiting: Story = {
  args: { route: "certificateDetail", viewer: true },
  render: (args) => (
    <StateDetail state="dns" node={args.node} viewer={args.viewer} />
  ),
};
export const DnsVerifying: Story = {
  args: { route: "certificateDetail" },
  render: (args) => <StateDetail state="verifying" node={args.node} />,
};
export const FailedDetail: Story = {
  args: { route: "certificateDetail" },
  render: (args) => <StateDetail state="failed" node={args.node} />,
};
export const IssuingDetail: Story = {
  args: { route: "certificateDetail" },
  render: (args) => <StateDetail state="issuing" node={args.node} />,
};
/** 첫 발급의 중단이 접수된 뒤, 멈출 때까지. */
export const StoppingFirstIssue: Story = {
  args: { route: "certificateDetail" },
  render: (args) => <StateDetail state="stopping" node={args.node} />,
};
/** 첫 발급이 끝나고 인증서를 서버에 적용하는 동안. 「지금 갱신」과 「설정 수정」은 끝난 뒤에 나온다. */
export const ApplyingFirstIssue: Story = {
  args: { route: "certificateDetail" },
  render: (args) => <StateDetail state="firstApplying" node={args.node} linked />,
};
/** 실패한 첫 발급을 정리하는 동안. 「다시 발급」과 「설정 수정」은 끝난 뒤에 나온다. */
export const CleaningFailedIssue: Story = {
  args: { route: "certificateDetail" },
  render: (args) => <StateDetail state="cleaning" viewer={args.viewer} />,
};
/** Cloudflare의 TXT 레코드를 한 번에 지우지 못했을 때. 발급이 실패한 이유는 그대로 보인다. */
export const CleaningFailedIssueLong: Story = {
  args: { route: "certificateDetail" },
  render: (args) => <StateDetail state="cleaningLong" viewer={args.viewer} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("발급 정리 중")).toBeVisible();
    await expect(canvas.getByText("Cloudflare의 TXT 레코드를 아직 지우지 못했습니다")).toBeVisible();
    await expect(canvas.getByRole("alert")).toHaveTextContent("요청이 중단되었습니다.");
    await expect(canvas.queryByRole("button", { name: "다시 발급" })).toBeNull();
    await expect(canvas.queryByRole("link", { name: "설정 수정" })).toBeNull();
    await expect(canvas.getByRole("button", { name: "삭제" })).toBeVisible();
  },
};
/** The answer to the press moves the page on, as the refresh after it does. */
function LateStop() {
  const [state, setState] = useState<"renewing" | "renewalApplying">("renewing");
  useEffect(() => {
    const send = window.fetch;
    const refuse: typeof fetch = async () => {
      setState("renewalApplying");
      return Response.json(
        { ok: false, error: "그 사이 작업 상태가 바뀌어 중단 요청을 처리하지 않았습니다. 지금 상태를 확인하세요." },
        { status: 409 },
      );
    };
    window.fetch = refuse;
    return () => { if (window.fetch === refuse) window.fetch = send; };
  }, []);
  return <StateDetail state={state} linked />;
}
/** 갱신이 적용 단계로 넘어간 뒤에 예전 「갱신 중단」을 눌렀을 때. 버튼은 사라지고 거절된 이유가 남는다. */
export const StopTooLate: Story = {
  args: { route: "certificateDetail" },
  render: () => <LateStop />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "갱신 중단" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("중단 요청을 처리하지 않았습니다");
    await expect(canvas.queryByRole("button", { name: "갱신 중단" })).toBeNull();
    await expect(canvas.getByText("갱신 적용 중")).toBeVisible();
    await waitFor(() => expect(canvas.getByRole("heading", { level: 1 })).toHaveFocus());
  },
};
/** A node takes the stop of a renewal and goes on until the work has ended; its status says nothing of the stop. */
function AcceptedStop() {
  useEffect(() => {
    // The renewal is a command and goes through the stand-in; the stop is the only one that uses fetch.
    const previous = window.__NWUI_PREVIEW_ACTION__;
    const send = window.fetch;
    // The renewal is answered when the story is left: an action that never ends would hold back the next story.
    let end: (state: unknown) => void = () => {};
    const renew = () => new Promise<unknown>((resolve) => { end = resolve; });
    const answer: typeof fetch = async (input, init) =>
      String(input).endsWith("/cancel") ? Response.json({ ok: true }) : send(input, init);
    window.__NWUI_PREVIEW_ACTION__ = renew;
    window.fetch = answer;
    return () => {
      if (window.__NWUI_PREVIEW_ACTION__ === renew) window.__NWUI_PREVIEW_ACTION__ = previous;
      if (window.fetch === answer) window.fetch = send;
      end({ ok: false });
    };
  }, []);
  return <StateDetail state="renewing" node http01 />;
}
/** 노드의 갱신에서 중단이 접수된 뒤. 결과가 나올 때까지 버튼 줄 아래에 안내가 있다. */
export const NodeStopAccepted: Story = {
  args: { route: "certificateDetail", node: true },
  render: () => <AcceptedStop />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "지금 갱신" }));
    await userEvent.click(await canvas.findByRole("button", { name: "갱신 중단" }));
    await expect(await canvas.findByText("중단을 요청했습니다.")).toBeVisible();
    await waitFor(() => expect(canvas.getByRole("button", { name: "갱신 중단" })).toHaveFocus());
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
};
const afterStop = (reason: string): Story["play"] => async ({ canvasElement }) => {
  const canvas = within(canvasElement);
  const notice = canvas.getByText("인증서를 갱신했지만 nginx 적용에 실패했습니다.").closest<HTMLElement>("[role=status]")!;
  await expect(within(notice).getByText(
    "자동으로 다시 적용하지 않아 nginx가 이전 인증서를 계속 쓸 수 있습니다. 「지금 갱신」을 누르면 다시 시도합니다.",
  )).toBeVisible();
  await expect(notice.querySelector("pre")!.textContent).toBe(reason);
  await expect(canvas.getByRole("button", { name: "지금 갱신" })).toBeVisible();
};
/** nginx가 새 인증서를 거절해 다시 적용하던 중 「갱신 중단」을 누른 뒤. */
export const StoppedRenewal: Story = {
  args: { route: "certificateDetail" },
  render: () => <StateDetail state="renewalStopped" linked http01 />,
  play: afterStop(stoppedReasons.renewalStopped),
};
/** 같은 상태에서 nginx 출력이 길 때. 안내 문구가 출력보다 위에 있다. */
export const StoppedRenewalLong: Story = {
  args: { route: "certificateDetail" },
  render: () => <StateDetail state="renewalStoppedLong" linked http01 />,
  play: afterStop(stoppedReasons.renewalStoppedLong),
};
export const ManualDetail: Story = {
  args: { route: "certificateDetail" },
  render: (args) => <StateDetail state="manual" node={args.node} />,
};

const explanations = {
  "local-new": (
    <>
      Let&apos;s Encrypt에서 인증서를 발급받습니다. 검증 방식에 따라 필요한
      준비가 다릅니다.
    </>
  ),
  "local-edit": (
    <>
      인증서 ID는 그대로라 <strong>연결된 서버는 그대로 유지</strong>
      됩니다. 저장은 설정만 바꾸며, 실제 재발급은 상세 화면에서 실행합니다.
    </>
  ),
  "local-import": (
    <>
      보유한 PEM 인증서와 개인키를 붙여넣거나 파일로 업로드해 등록합니다.
      도메인·만료일은 인증서에서 자동 추출됩니다.
    </>
  ),
  "local-replace": <>연결된 서버가 있으면 즉시 재적용됩니다.</>,
  "node-new": (
    <>
      이 노드에서 Let&apos;s Encrypt 인증서를 발급받습니다. 검증 방식에 따라
      필요한 준비가 다릅니다.
    </>
  ),
  "node-edit": (
    <>
      인증서 ID는 그대로라 <strong>연결된 서버는 그대로 유지</strong>
      됩니다. 저장은 설정만 바꾸며, 실제 재발급은 상세 화면에서 실행합니다.
    </>
  ),
  "node-import": (
    <>
      보유한 PEM 인증서와 개인키를 붙여넣거나 파일로 업로드해 이 노드에
      등록합니다. 도메인·만료일은 인증서에서 자동 추출됩니다.
    </>
  ),
  "node-replace": <>연결된 서버가 있으면 이 노드에서 즉시 재적용됩니다.</>,
};

import { PageHeader } from "@repo/ui";
import layout from "@/components/page-layout.module.css";
import { CertificateForm } from "@/components/certificates/certificate-form";
import { CertificateEditForm } from "@/components/certificates/certificate-edit-form";
import { ImportForm } from "@/components/certificates/import-form";
function CertificateRoute(args: Parameters<typeof routeMeta.component>[0]) {
  const route =
    args.route === "certificateNew"
      ? "new"
      : args.route === "certificateEdit"
        ? "edit"
        : args.route === "certificateImport"
          ? "import"
          : args.route === "certificateReplace"
            ? "replace"
            : undefined;
  if (!route || args.offline) return <routeMeta.component {...args} />;
  const base = args.node ? "/nodes/preview-node/certificates" : "/certificates";
  const cancelHref = base + (route === "edit" || route === "replace" ? "/cert-api" : "");
  const target = args.node
    ? {
        kind: "node" as const,
        id: "preview-node",
        name: "서울 운영 노드 — 긴 이름도 저장 대상을 가리지 않습니다",
      }
    : { kind: "local" as const };
  const actionArgs = args.node ? ["preview-node"] : [];
  const info = explanations[`${args.node ? "node" : "local"}-${route}`];
  return (
    <section className={layout.page}>
      <PageHeader
        title={
          {
            new: "새 인증서",
            edit: "인증서 수정",
            import: "인증서 가져오기",
            replace: "인증서 교체",
          }[route]
        }
      />
      {route === "new" ? (
        <CertificateForm
          info={info}
          target={target}
          action={{
            id: args.node
              ? "node.createNodeCertificate"
              : "certificates.createCertificate",
            args: actionArgs,
          }}
          defaultEmail="operator@example.test"
          cancelHref={cancelHref}
        />
      ) : null}
      {route === "edit" ? (
        <CertificateEditForm
          info={info}
          target={target}
          action={{
            id: args.node
              ? "node.updateNodeCertificate"
              : "certificates.updateCertificate",
            args: actionArgs,
          }}
          id="cert-api"
          cancelHref={cancelHref}
          hasStoredToken
          defaults={{
            alias: "API 서비스 인증서",
            domains: ["api.example.test"],
            email: "operator@example.test",
            staging: false,
            challengeType: "dns-01",
            dnsProvider: "cloudflare",
          }}
        />
      ) : null}
      {route === "import" || route === "replace" ? (
        <ImportForm
          info={info}
          target={target}
          action={{
            id: args.node
              ? route === "replace"
                ? "node.replaceNodeCertificate"
                : "node.importNodeCertificate"
              : route === "replace"
                ? "certificates.replaceCertificate"
                : "certificates.importCertificate",
            args: actionArgs,
          }}
          certId={route === "replace" ? "cert-api" : undefined}
          cancelHref={cancelHref}
        />
      ) : null}
    </section>
  );
}

import { CertificateList } from "@/components/certificates/certificate-list";
export const IssuingList: Story = {
  args: { route: "certificateList", viewer: true },
  render: () => (
    <CertificateList
      basePath="/certificates"
      data={{ items: [{ ...fixture, status: "issuing", linkedCount: 0 }] }}
      write={null}
    />
  ),
};
const heldRow = (id: string, over: Partial<CertificateRowVM>): CertificateRowVM => ({
  id, alias: null, domains: { primary: `${id}.example.test`, all: `${id}.example.test`, extra: 0 },
  status: "issued", source: "acme", staging: false, expiresAt: fixture.expiresAt, linkedCount: 0, held: null, ...over,
});
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000 - 60_000);
/** What the dates of a certificate say in the list: the words of the detail page. */
export const ListValidity: Story = {
  args: { route: "certificateList" },
  render: () => (
    <CertificateList
      basePath="/certificates"
      data={{ items: [
        heldRow("api", { linkedCount: 3, expiresAt: inDays(62) }),
        heldRow("www", { linkedCount: 2, expiresAt: inDays(7) }),
        heldRow("mail", { linkedCount: 1, expiresAt: inDays(1) }),
        heldRow("old", { source: "manual", expiresAt: inDays(-7) }),
        heldRow("shop", { linkedCount: 1, expiresAt: inDays(90), applyRetry: "renew" }),
        heldRow("next", { source: "manual", issuedAt: inDays(2), expiresAt: inDays(92) }),
      ] }}
      write={{ newHref: "/certificates/new", importHref: "/certificates/import" }}
    />
  ),
};
/** After a restore: a held first issue, a held renewal and a held cleanup, next to one that is really being issued. */
export const HeldList: Story = {
  args: { route: "certificateList" },
  render: () => (
    <CertificateList
      basePath="/certificates"
      data={{ items: [
        heldRow("api", { linkedCount: 3 }),
        heldRow("shop", { status: "issuing", expiresAt: null, held: "first" }),
        heldRow("www", { linkedCount: 2, held: "renew" }),
        heldRow("mail", { linkedCount: 1, held: "cleanup" }),
        heldRow("docs", { status: "issuing", expiresAt: null }),
      ] }}
      write={{ newHref: "/certificates/new", importHref: "/certificates/import" }}
    />
  ),
};
