"use client";

import { Fragment, useId, useState } from "react";
import { Button, CodePane } from "@repo/ui";
import type { auditDiff } from "@repo/presentation/audit-diff";
import styles from "./audit.module.css";
import sourceStyles from "../rendered-diff-view.module.css";

type Diff = NonNullable<ReturnType<typeof auditDiff>>;
type DiffLine = Diff["lines"][number];

function Lines({ lines }: { lines: DiffLine[] }) {
  return lines.map(({ kind, oldLine, newLine, text, emphasis }) => (
    <div className={sourceStyles.line} data-kind={kind} key={`${oldLine ?? ""}:${newLine ?? ""}`}>
      <span>{oldLine}</span>
      <span>{newLine}</span>
      <span>{kind === "added" ? "+" : kind === "removed" ? "−" : ""}</span>
      <code>
        {emphasis ? <>{text.slice(0, emphasis[0])}<strong>{text.slice(...emphasis)}</strong>{text.slice(emphasis[1])}</> : text}
      </code>
    </div>
  ));
}

export function AuditCompare({
  diff,
  beforeMissing,
  afterMissing,
}: {
  diff: Diff;
  beforeMissing: boolean;
  afterMissing: boolean;
}) {
  const bodyId = useId();
  const [full, setFull] = useState(false);
  const showAll = full || !diff.folded;

  return (
    <CodePane
      title="변경 내용"
      copyLabel={false}
      actions={
        <div className={styles.diffActions}>
          {beforeMissing ? <span>이전 값 없음</span>
            : diff.removed > 0 && <span className={styles.removed}>− 이전 {diff.removed}줄</span>}
          {afterMissing ? <span>이후 값 없음</span>
            : diff.added > 0 && <span className={styles.added}>+ 이후 {diff.added}줄</span>}
          {diff.folded && (
            <Button
              type="button" size="sm" variant="ghost"
              aria-expanded={full} aria-controls={bodyId}
              onClick={() => setFull(!full)}
            >
              {full ? "바뀐 곳만 보기" : "전체 보기"}
            </Button>
          )}
        </div>
      }
      body={
        <div className={styles.diffBody} id={bodyId} data-rendered-code>
          {showAll ? <Lines lines={diff.lines} /> : diff.hunks.map((hunk) => {
            const oldLines = hunk.filter((line) => line.oldLine !== undefined);
            const newLines = hunk.filter((line) => line.newLine !== undefined);
            const oldStart = oldLines[0]?.oldLine ?? 0;
            const newStart = newLines[0]?.newLine ?? 0;
            return (
              <Fragment key={`${oldStart}:${newStart}`}>
                <div className={sourceStyles.hunk}>@@ -{oldStart},{oldLines.length} +{newStart},{newLines.length} @@</div>
                <Lines lines={hunk} />
              </Fragment>
            );
          })}
        </div>
      }
    />
  );
}
