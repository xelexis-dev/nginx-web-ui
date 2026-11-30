import { Banner, Button, EmptyState, Icon, StatusBadge } from "@repo/ui";
import type { RemoteRenderedDiffResult, RenderedDiffFile } from "@repo/contracts";
import { useId, useState } from "react";
import styles from "./rendered-diff-view.module.css";

export type RenderedDiffState = RemoteRenderedDiffResult | { status: "loading" };

const kinds = ["changed", "removed", "added"] as const;
const markers = { changed: "~", added: "+", removed: "−" };
const labels = { changed: "변경", added: "추가", removed: "삭제" };
const resources = { server: "리버스 프록시", stream: "Stream", upstream: "Upstream" };
const checkedTime = new Intl.DateTimeFormat("ko-KR", { timeStyle: "medium", hour12: false });

function ByteSize({ size }: { size: number }) {
  return size < 1024 ? <>{size} B</> : <>{(size / 1024).toFixed(1)} KiB</>;
}

function FileComparison({ file }: { file: RenderedDiffFile }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return (
    <li className={styles.file}>
      <div className={styles.fileRow}>
        <span className={styles.marker} data-kind={file.change} aria-label={labels[file.change]}>{markers[file.change]}</span>
        <div className={styles.fileMeta}>
          <div className={styles.fileLabel}>
            <strong>{resources[file.resource]} · {file.label}</strong>
            {file.unresolvedPaths.before.length || file.unresolvedPaths.after.length ? (
              <StatusBadge tone="warning" dot={false}>◆ 이름 확인에 따라 실제 파일과 다를 수 있음</StatusBadge>
            ) : null}
            {file.lastApplySkipped && <StatusBadge tone="neutral" dot={false}>지난 적용에서 빠졌거나 직전 적용본을 유지함</StatusBadge>}
            {file.dependentOn.length > 0 && (
              <StatusBadge tone="neutral" dot={false}>다른 항목 때문에 바뀜: {file.dependentOn.join(", ")}</StatusBadge>
            )}
          </div>
          <span className={styles.path}>{file.path}</span>
        </div>
        <span className={styles.fileCounts}>
          {file.omitted ? "비교 생략" : (
            <>
              {file.addedLines ? <span data-kind="added" aria-label={`추가 ${file.addedLines}줄`}>+{file.addedLines}</span> : null}
              {file.removedLines ? <span data-kind="removed" aria-label={`삭제 ${file.removedLines}줄`}>−{file.removedLines}</span> : null}
            </>
          )}
        </span>
        <Button type="button" variant="ghost" size="sm" aria-expanded={expanded}
          aria-controls={id} aria-label={`${file.label} 비교 ${expanded ? "접기" : "펼치기"}`}
          onClick={() => setExpanded(!expanded)}>
          <span className={expanded ? styles.flipped : undefined}><Icon name="chevronDown" size={14} /></span>
          {expanded ? "접기" : "펼치기"}
        </Button>
      </div>
      <div id={id} className={styles.expandedFile} hidden={!expanded}>
        {expanded && (file.omitted ? (
          <p className={styles.omission}>
            {file.omitted === "deadline" ? "비교 시간이 넘어 줄 단위 비교를 생략했습니다"
              : "변경이 많아 줄 단위 비교를 생략했습니다"} · 이전 <ByteSize size={file.beforeBytes} /> · 이후 <ByteSize size={file.afterBytes} />
          </p>
        ) : (
          <div className={styles.code} data-rendered-code tabIndex={0} role="region" aria-label={`${file.label} 줄 단위 비교`}>
            {file.hunks?.map((hunk) => {
              const oldCount = hunk.lines.filter(([kind]) => kind !== "added").length;
              const newCount = hunk.lines.filter(([kind]) => kind !== "removed").length;
              let old = hunk.oldStart + 1;
              let next = hunk.newStart + 1;
              return (
                <div key={`${old}-${next}`}>
                  <div className={styles.hunk}>
                    @@ -{oldCount ? old : old - 1},{oldCount} +{newCount ? next : next - 1},{newCount} @@
                  </div>
                  {hunk.lines.map(([kind, line], index) => (
                    <div key={index} className={styles.line} data-kind={kind}>
                      <span>{kind !== "added" ? old++ : ""}</span>
                      <span>{kind !== "removed" ? next++ : ""}</span>
                      <span>{kind === "added" ? "+" : kind === "removed" ? "−" : ""}</span>
                      <code>{line.endsWith("\n") ? line.slice(0, -1) : `${line}\n\\ 파일 끝에 줄바꿈 없음`}</code>
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </li>
  );
}

export function RenderedDiffView({ result, onRetry }: { result: RenderedDiffState; onRetry: () => void }) {
  if (result.status === "loading") return (
    <div className={styles.loading} role="status">
      <span aria-hidden className={styles.progress} />
      <p>nginx 설정을 비교하는 중…</p>
      <span aria-hidden className={styles.skeleton} />
      <span aria-hidden className={styles.skeleton} />
      <span aria-hidden className={styles.skeleton} />
    </div>
  );
  if (result.status !== "ready") {
    if (result.status === "node_too_old") return (
      <EmptyState compact description={<><strong>2.3 이상에서 볼 수 있습니다.</strong>{result.nodeVersion ? ` 이 노드는 ${result.nodeVersion}입니다.` : ""} 노드를 2.3 이상으로 올리면 nginx 설정을 비교해 볼 수 있습니다. 변경 목록과 적용은 그대로 쓸 수 있습니다.</>} />
    );
    const retry = <Button type="button" size="sm" variant="secondary" onClick={onRetry}>다시 불러오기</Button>;
    if (result.status === "busy") return (
      <EmptyState compact description={<><strong>다른 비교를 만드는 중이라 지금은 볼 수 없습니다.</strong> 잠시 뒤 다시 불러오세요. 변경 목록과 적용은 그대로 쓸 수 있습니다.</>} action={retry} />
    );
    return (
      <div className={styles.state}>
        <Banner tone="error" title="비교를 불러오지 못했습니다">설정 비교에 필요한 응답을 받지 못했습니다. 변경 목록은 그대로 볼 수 있습니다.</Banner>
        {retry}
      </div>
    );
  }

  const allFiles = [...result.files, ...result.namesOnly];
  const skippedIds = new Set(result.renderSkipped.map(({ kind, id }) => `${kind}/${id}`));
  const previouslySkipped = result.lastApplySkipped.filter(({ kind, id }) => !skippedIds.has(`${kind}/${id}`));
  const limited = result.deadlineReached || result.workLimitReached || result.remainingEntries > 0;
  const omitted = result.files.some((file) => file.omitted) || result.namesOnly.length > 0;
  return (
    <div className={styles.view}>
      <p className={styles.note}>
        이름 확인과 인증서 확인 없이 만든 비교입니다. 지난 적용에서 빠졌거나 직전 적용본을 유지한 항목, 이름 확인에 따라 달라지는 항목은 실제 파일과 다를 수 있습니다(표시됨). nginx -t 검사는 적용할 때 합니다.{" · "}
        <time dateTime={result.checkedAt}>{checkedTime.format(new Date(result.checkedAt))}</time> 기준
      </p>
      {result.baseline !== "applied" && (
        <Banner tone={result.baseline === "none" ? "info" : "warning"}
          title={result.baseline === "none"
            ? "아직 적용한 적이 없어, 저장된 설정으로 만들 파일을 모두 추가로 보여 줍니다."
            : "마지막 적용 결과가 확실하지 않아, 저장된 설정으로 만들 파일을 모두 추가로 보여 줍니다."}>
          {result.baseline === "uncertain" && "적용하면 실제 파일이 이 내용으로 바뀝니다."}
        </Banner>
      )}
      {allFiles.length > 0 && (
        <p className={styles.summary}>
          <span>{limited ? "확인한 파일" : "바뀐 파일"} <strong>{allFiles.length}</strong>개</span>
          {kinds.map((kind) => {
            const count = allFiles.filter((file) => file.change === kind).length;
            return count > 0 && <span key={kind}><span data-kind={kind}>{markers[kind]}</span> {labels[kind]} {count}</span>;
          })}
        </p>
      )}
      {result.renderSkipped.length > 0 && (
        <section className={styles.skipped}>
          <h3><span className={styles.skippedMarker} aria-hidden>◆</span> 적용할 때 빠질 것으로 보이는 설정 <StatusBadge tone="neutral" dot={false}>{result.renderSkipped.length}</StatusBadge></h3>
          <ul>
            {result.renderSkipped.map(({ kind, id, label, reason, keptPrevious, lastApplySkipped }) => (
              <li key={`${kind}/${id}`}>
                <span className={styles.skippedMarker} aria-hidden>◆</span>
                <div>
                  <div className={styles.fileLabel}>
                    <strong>{resources[kind]} · {label}</strong>
                    {lastApplySkipped && <StatusBadge tone="neutral" dot={false}>지난 적용에서도 빠짐</StatusBadge>}
                  </div>
                  <p>{reason}{!keptPrevious && " 새 설정 파일은 만들지 않았습니다."}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {previouslySkipped.length > 0 && (
        <section className={styles.skipped}>
          <h3>지난 적용에서 빠졌거나 직전 적용본을 유지한 설정</h3>
          <ul>
            {previouslySkipped.map(({ kind, id, label, reason }) => (
              <li key={`${kind}/${id}`}>
                <span className={styles.skippedMarker} aria-hidden>◆</span>
                <div><div className={styles.fileLabel}><strong>{resources[kind]} · {label}</strong></div><p>{reason}</p></div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {result.namesOnly.length > 0 && (
        <Banner tone="warning" title={result.files.length === 200 ? "파일이 많아 200개까지만 비교했습니다" : "결과가 길어 일부 파일은 이름만 보여 줍니다"}>
          나머지 {result.namesOnly.length}개는 이름만 보여 줍니다. 이 파일들도 바뀌었습니다.
        </Banner>
      )}
      {limited && (
        <Banner tone="warning" title="일부 설정만 비교했습니다">
          {result.deadlineReached && <p>비교 시간이 넘어 남은 파일을 줄 단위로 비교하지 못했습니다. 이 파일들이 바뀌지 않았다는 뜻은 아닙니다.</p>}
          {result.workLimitReached && <p>변경이 많아 일부 파일은 줄 단위로 비교하지 못했습니다.</p>}
          {result.remainingEntries > 0 && <p>결과가 길어 항목 {result.remainingEntries}개를 표시하지 못했습니다.</p>}
        </Banner>
      )}
      {!allFiles.length && !limited && !omitted && <EmptyState compact description="바뀐 nginx 파일이 없습니다." />}
      <ul className={styles.files}>
        {kinds.flatMap((kind) => [
          ...result.files.filter((file) => file.change === kind).map((file) => <FileComparison key={file.path} file={file} />),
          ...result.namesOnly.filter((file) => file.change === kind).map((file) => (
            <li key={file.path} className={styles.fileRow}>
              <span className={styles.marker} data-kind={kind} aria-label={labels[kind]}>{markers[kind]}</span>
              <span className={styles.path}>{file.path}</span>
              <span className={styles.fileCounts}>이름만</span>
            </li>
          )),
        ])}
      </ul>
    </div>
  );
}
