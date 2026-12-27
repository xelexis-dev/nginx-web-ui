import { renewalButtonLabel } from "@/components/certificates/certificate-vm";
import { breadcrumbMetadata, type BreadcrumbPageProps } from "@/lib/breadcrumbs";
import type { CertificateDetailView } from "@repo/contracts";
import { CertificateDetail } from "@/components/certificates/certificate-detail";
import { CertificateDetailActions } from "@/components/certificates/certificate-detail-actions";
import { DnsChallengePanel } from "@/components/certificates/dns-challenge-panel";
import type { RestoreHold } from "@/components/certificates/restore-hold-actions";
import { readSession } from "@/lib/api-client";
import { readPageApi, readPageView } from "@/lib/api-page";
import { certificateDetailPresentation } from "@/lib/certificate-api";
export const runtime = "nodejs";

export function generateMetadata(props: BreadcrumbPageProps) {
  return breadcrumbMetadata("/certificates/[id]", "인증서", props);
}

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
  // Only an admin can clear a hold, and only the admin's list has its id. Everybody else reads it from the view.
  const admin = session.user.role === "admin";
  const reviews = admin
    ? await readPageApi<RestoreHold[]>(`/api/ui/v1/certificates/${encodeURIComponent(id)}/restore-holds`)
    : [];
  const [hold, ...rest] = reviews;
  const holds = admin ? reviews : view.data.restoreHolds;
  const held = holds.length > 0;
  const { canWrite, uncovered } = view;
  const data = certificateDetailPresentation(held ? { ...view.data, dnsOrder: null } : view.data);
  const activeJob = !!data.renewalPhase && data.renewalPhase !== "awaiting-txt";
  const orderTarget = data.stopTarget?.startsWith("order:") ? data.stopTarget : null;
  const jobTarget = data.stopTarget?.startsWith("job:") ? data.stopTarget : undefined;
  const issued = data.status === "issued";
  const restartLabel = !issued ? "새로 발급"
    : data.dnsProvider === "cloudflare" ? "지금 갱신 (자동)" : "지금 갱신";
  const renewLabel = canWrite && !held ? renewalButtonLabel(data) : undefined;
  return (
    <CertificateDetail
      renewLabel={renewLabel}
      restore={held ? { holds, review: admin } : undefined}
      data={data}
      basePath="/certificates"
      serverBasePath="/reverse-proxy"
      uncovered={uncovered}
      dnsPanel={
        !held && data.dnsOrder?.phase === "awaiting-txt" ? (
          <DnsChallengePanel
            id={data.id}
            submitAction={{id:"certificates.submitDnsChallengeAction",args:[]}}
            cancelPath={`/api/certificates/${data.id}/cancel`}
            records={data.dnsOrder.records}
            mode={data.status === "awaiting-dns" ? "initial" : "renew"}
            canWrite={canWrite && (!data.renewalPhase || data.renewalPhase === "awaiting-txt")}
            stopTarget={orderTarget}
          />
        ) : null
      }
      actions={
        canWrite && (!held || admin) ? (
          <CertificateDetailActions
            hold={hold && { hold, rest, restartLabel, showRelease: issued }}
            targetName={data.alias ?? data.domains.primary ?? "인증서"}
            id={data.id}
            cancelPath={`/api/certificates/${data.id}/cancel`}
            local
            activeJob={activeJob}
            stopTarget={hold ? undefined : jobTarget}
            editHref={`/certificates/${data.id}/edit`}
            replaceHref={`/certificates/${data.id}/replace`}
            status={data.status}
            linkedCount={data.linkedServers.length}
            source={data.source}
            challengeType={data.challengeType}
            dnsCheckStopReason={data.dnsCheckStopped ? data.lastError : null}
            renewLabel={renewLabel}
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
