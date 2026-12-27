import {
  linkClassName,
  Banner,
  CodePane,
  Facts,
  Icon,
  PageHeader,
  StatusBadge,
  Surface,
} from "@repo/ui";
import Link from "next/link";
import type { RuntimeDnsStatus } from "@repo/contracts";
import { SkippedApplyNotice, TargetNotice, type TargetNoticeData } from "@/components/reverse-proxy/target-notice";
import { healthForDetail, tlsOf } from "@/components/reverse-proxy/server-status";
import { RuntimeDnsNotice } from "@/components/reverse-proxy/runtime-dns";
import { runtimeDnsModeLabel } from "@/components/reverse-proxy/runtime-dns-state";
import { configPreview, type ConfigPreview } from "@/lib/config-preview";
import type { NodeFormAction } from "@/lib/node-action-state";
import { StreamDetailActions } from "./detail-actions";
import layout from "@/components/page-layout.module.css";

/** Shared local/node detail. nginx previews are rendered by the target API. */
export interface StreamDetailVM extends TargetNoticeData {
  resolveAtRuntime?: boolean;
  preview?: ConfigPreview;
  id: string;
  listen: number;
  protocol: "tcp" | "udp";
  proxyPass: string;
  enabled: boolean;
}

export interface StreamDetailProps {
  runtimeDns?: RuntimeDnsStatus;
  data: StreamDetailVM;
  /** null means no skipped entry, undefined means the changes could not be read. */
  skippedReason?: string | null;
  /** `/stream`(로컬) 또는 `/nodes/<id>/stream`(노드). */
  basePath: string;
  canWrite: boolean;
  /** 로컬은 `toggleStream`, 노드는 `toggleNodeStream.bind(null, nodeId)`. */
  toggleAction: NodeFormAction;
  /** 로컬은 `deleteStream`, 노드는 `deleteNodeStream.bind(null, nodeId)`. */
  deleteAction: NodeFormAction;
}

export function StreamDetail({
  data,
  skippedReason,
  runtimeDns,
  basePath,
  canWrite,
  toggleAction,
  deleteAction,
}: StreamDetailProps) {
  const {
    config: renderedConfig,
    error: previewError,
  } = configPreview(data.preview);
  const health = healthForDetail(data.enabled, tlsOf(null, null), skippedReason);

  return (
    <div className={layout.page}>
      <PageHeader
        eyebrow={
          <Link href={basePath} className={linkClassName({ variant: "back" })}>
            <Icon name="arrowLeft" size={14} />
            Stream 목록
          </Link>
        }
        title={`${data.listen}/${data.protocol.toUpperCase()}`}
        status={<StatusBadge tone={health.tone}>{health.label}</StatusBadge>}
        actions={
          canWrite ? (
            <StreamDetailActions
              id={data.id}
              targetName={`${data.listen}/${data.protocol.toUpperCase()}`}
              enabled={data.enabled}
              toggleAction={toggleAction}
              deleteAction={deleteAction}
              editHref={`${basePath}/${encodeURIComponent(data.id)}/edit`}
            />
          ) : undefined
        }
      />

      {data.enabled && skippedReason ? (
        <SkippedApplyNotice reason={skippedReason} />
      ) : health.reason ? (
        <Banner tone={health.tone} role="status" title={health.reason} />
      ) : null}
      <TargetNotice data={data} resource="stream" enabled={data.enabled} />
      <RuntimeDnsNotice
        status={runtimeDns}
        active={data.resolveAtRuntime === true}
      />

      <div className={layout.page}>
        <Surface firstInPage title="설정 요약">
          <Facts
            columns={2}
            items={[
              { term: "listen", value: String(data.listen) },
              { term: "protocol", value: data.protocol.toUpperCase() },
              { term: "proxy_pass", value: data.proxyPass, mono: true },
              {
                term: "이름 확인",
                value: runtimeDnsModeLabel(data.resolveAtRuntime),
              },
            ]}
          />
        </Surface>
        <CodePane
          title="생성되는 nginx 설정"
          code={renderedConfig ?? undefined}
          error={
            previewError
              ? `미리보기를 만들 수 없습니다: ${previewError}`
              : undefined
          }
        />
      </div>
    </div>
  );
}
