import { Banner } from "@repo/ui";
import type { UnresolvedTarget } from "@repo/contracts";
import styles from "./target-notice.module.css";

export interface TargetNoticeData {
  unresolvedTargets?: UnresolvedTarget[];
  uncheckedTargetCount?: number;
  uncheckedTargetPaths?: string[];
  selfProxyUncheckedPaths?: string[];
}

const applyEffect = {
  server: "이 경로는 적용에서 빠질 수 있습니다.",
  upstream: "이 Upstream을 쓰는 경로가 적용에서 빠질 수 있습니다.",
  stream: "이 Stream은 적용에서 빠질 수 있습니다.",
};

export function TargetNotice({ data, resource }: { data: TargetNoticeData; resource: keyof typeof applyEffect }) {
  const unresolved = data.unresolvedTargets ?? [];
  const uncheckedPaths = data.uncheckedTargetPaths ?? data.selfProxyUncheckedPaths ?? [];
  const uncheckedCount = data.uncheckedTargetCount ?? uncheckedPaths.length;
  if (!unresolved.length && !uncheckedCount) return null;

  const server = resource === "server";
  if (!unresolved.length) {
    return <Banner tone="info" title={server ? "일부 경로는 아직 확인하지 않았습니다" : "일부 이름은 아직 확인하지 않았습니다"}>
      <p>{server ? "주소가 있는지, 이 관리 화면 자신을 가리키는지 모두 확인하지 않은 경로입니다(한 번에 8개까지 확인합니다)."
        : "주소를 확인하지 않은 이름이 있습니다(한 번에 8개까지 확인합니다)."}</p>
      {uncheckedPaths.length > 0 && <ul role="list" className={styles.targets}>
        {uncheckedPaths.map((path) => <li key={path}><code>{path}</code></li>)}
      </ul>}
    </Banner>;
  }
  const nameCount = new Set(unresolved.map(({ host, port }) => `${host}:${port}`)).size;
  return (
    <Banner tone="warning" title={`지금 주소를 찾지 못한 대상 이름 ${nameCount}개`}>
      <p>이 서버에서 지금 다음 이름의 주소를 찾지 못했습니다. 이대로 적용하면 {applyEffect[resource]}</p>
      <ul role="list" className={styles.targets}>
        {unresolved.map(({ host, port, where }) => (
          <li key={JSON.stringify([host, port, where])}>
            <code>{host}:{port}</code><span>{where}</span>
          </li>
        ))}
      </ul>
      <p className={styles.remedy}>이름이 맞는지 확인하세요. 대상이 늘 켜져 있지 않거나 주소가 바뀔 수 있다면 {server && "그 대상의 "}이름 확인 방식을 「실행 중에 이름 확인」으로 바꾸세요.</p>
      {uncheckedCount > 0 && <p className={styles.unchecked}>
        이름 {uncheckedCount}개는 확인하지 않았습니다(한 번에 8개까지 확인합니다).
        {uncheckedPaths.length > 0 && <> {server ? "주소도, 관리 화면을 가리키는지도 보지 않은 경로" : "확인하지 않은 위치"}:{" "}
          {uncheckedPaths.map((path, index) => <span key={path}>{index > 0 ? ", " : ""}<code>{path}</code></span>)}
        </>}
      </p>}
    </Banner>
  );
}
