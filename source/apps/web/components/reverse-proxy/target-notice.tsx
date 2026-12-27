import { Banner } from "@repo/ui";
import type { UnresolvedTarget } from "@repo/contracts";
import styles from "./target-notice.module.css";

export interface TargetNoticeData {
  unresolvedTargets?: UnresolvedTarget[];
  uncheckedTargetCount?: number;
  uncheckedTargetPaths?: string[];
  selfProxyUncheckedPaths?: string[];
}

export function SkippedApplyNotice({ reason }: { reason: string }) {
  return (
    <Banner tone="error" role="status" title="적용에서 제외됨">
      이 항목은 지금 동작하지 않습니다.<br />{reason}
    </Banner>
  );
}

/** An apply leaves out the whole server or Stream, or keeps the file of the last apply. */
const applyEffect = {
  server: "이 서버 전체가 적용에서 제외되거나, 전에 적용한 설정이 그대로 남을 수 있습니다.",
  upstream: "이 Upstream을 쓰는 서버가 적용에서 제외되거나, 전에 적용한 설정이 그대로 남을 수 있습니다.",
  stream: "이 Stream이 적용에서 제외되거나, 전에 적용한 설정이 그대로 남을 수 있습니다.",
};

/** `enabled`: an item that is switched off is not applied anyway, so nothing follows from its names. An Upstream has no switch. */
export function TargetNotice({ data, resource, enabled = true }: { data: TargetNoticeData; resource: keyof typeof applyEffect; enabled?: boolean }) {
  const unresolved = data.unresolvedTargets ?? [];
  const uncheckedPaths = data.uncheckedTargetPaths ?? data.selfProxyUncheckedPaths ?? [];
  const uncheckedCount = data.uncheckedTargetCount ?? uncheckedPaths.length;
  if (!unresolved.length && !uncheckedCount) return null;

  const server = resource === "server";
  if (!unresolved.length) {
    return <Banner tone="info" title={server ? "일부 경로는 아직 확인하지 않았습니다" : "일부 이름은 아직 확인하지 않았습니다"}>
      {enabled ? <p>{`${server ? "대상의 " : ""}주소를 찾지 못하면 ${applyEffect[resource]}`}</p> : null}
      {uncheckedPaths.length > 0 && <ul role="list" className={styles.targets}>
        {uncheckedPaths.map((path) => <li key={path}><code>{path}</code></li>)}
      </ul>}
    </Banner>;
  }
  const nameCount = new Set(unresolved.map(({ host, port }) => `${host}:${port}`)).size;
  return (
    <Banner tone="warning" title={`지금 주소를 찾지 못한 대상 이름 ${nameCount}개`}>
      {enabled ? <p>{`이대로 적용하면 ${applyEffect[resource]}`}</p> : null}
      <ul role="list" className={styles.targets}>
        {unresolved.map(({ host, port, where }) => (
          <li key={JSON.stringify([host, port, where])}>
            <code>{host}:{port}</code><span>{where}</span>
          </li>
        ))}
      </ul>
      <p className={styles.remedy}>이름을 확인하거나 이름 확인 방식을 「실행 중에 이름 확인」으로 바꾸세요.</p>
      {uncheckedCount > 0 && <p className={styles.unchecked}>
        이름 {uncheckedCount}개를 확인하지 않았습니다{uncheckedPaths.length > 0 ? <>:{" "}
          {uncheckedPaths.map((path, index) => <span key={path}>{index > 0 ? ", " : ""}<code>{path}</code></span>)}
        </> : "."}
      </p>}
    </Banner>
  );
}
