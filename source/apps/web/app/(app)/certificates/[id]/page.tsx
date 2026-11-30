import type { CertificateDetailView } from "@repo/contracts";
import { CertificateDetail } from "@/components/certificates/certificate-detail";
import { CertificateDetailActions } from "@/components/certificates/certificate-detail-actions";
import { DnsChallengePanel } from "@/components/certificates/dns-challenge-panel";
import { RestoreHoldActions, type RestoreHold } from "@/components/certificates/restore-hold-actions";
import { API, type BackupSchema } from "@/app/admin/backups/backup-api";
import { readSession } from "@/lib/api-client";
import { readPageApi, readPageView } from "@/lib/api-page";
import { certificateDetailPresentation } from "@/lib/certificate-api";
export const runtime = "nodejs";
export default async function CertificateDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ uncovered?: string }>;
}) {
  const { id } = await params;
  const [view, session] = await Promise.all([
    readPageView<CertificateDetailView>(`/certificates/${id}`, await searchParams),
    readSession(),
  ]);
  const holds = session.user.role === "admin"
    ? await readPageApi<RestoreHold[]>(`/api/ui/v1/certificates/${encodeURIComponent(id)}/restore-holds`)
    : [];
  const hold = holds[0];
  const record = hold
    ? (await readPageApi<BackupSchema<"BackupRestoreRecordResponse">>(`${API}/restore`)).restore
    : null;
  const { canWrite, uncovered } = view;
  const data = certificateDetailPresentation(hold ? { ...view.data, dnsOrder: null } : view.data);
  const issued = data.status === "issued";
  const restartLabel = !issued ? "새로 발급"
    : data.dnsProvider === "cloudflare" ? "지금 갱신 (자동)" : "지금 갱신";
  return (
    <CertificateDetail
      restore={hold ? { holds, record } : undefined}
      data={data}
      basePath="/certificates"
      serverBasePath="/reverse-proxy"
      uncovered={uncovered}
      dnsPanel={
        !hold && data.dnsOrder?.phase === "awaiting-txt" ? (
          <DnsChallengePanel
            id={data.id}
            submitAction={{id:"certificates.submitDnsChallengeAction",args:[]}}
            cancelPath={`/api/certificates/${data.id}/cancel`}
            records={data.dnsOrder.records}
            mode={data.status === "awaiting-dns" ? "initial" : "renew"}
            canWrite={canWrite}
          />
        ) : null
      }
      actions={
        canWrite ? (
          <CertificateDetailActions
            holdActions={hold && <RestoreHoldActions key={hold.id} hold={hold} detail restartLabel={restartLabel} showRelease={issued} />}
            targetName={data.alias ?? data.domains.primary ?? "인증서"}
            id={data.id}
            cancelPath={`/api/certificates/${data.id}/cancel`}
            editHref={`/certificates/${data.id}/edit`}
            replaceHref={`/certificates/${data.id}/replace`}
            status={data.status}
            linkedCount={data.linkedServers.length}
            source={data.source}
            challengeType={data.challengeType}
            dnsCheckStopReason={data.dnsCheckStopped ? data.lastError : null}
            dnsAutomated={data.dnsProvider === "cloudflare"}
            dnsOrderInFlight={!!data.dnsOrder}
            dnsVerifying={data.dnsOrder?.phase === "verifying"}
            retryAction={{id:"certificates.retryCertificate",args:[]}}
            renewAction={{id:"certificates.renewCertificate",args:[]}}
            renewDnsAction={{id:"certificates.renewDnsCertificate",args:[]}}
            deleteAction={{id:"certificates.deleteCertificate",args:[]}}
          />
        ) : null
      }
    />
  );
}
