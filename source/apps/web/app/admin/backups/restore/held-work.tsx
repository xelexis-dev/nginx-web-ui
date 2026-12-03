"use client";

import Link from "next/link";
import { useState } from "react";
import { Banner, StatusBadge, Surface, Table, Td, Th, Tr } from "@repo/ui";
import { RestoreHoldActions, type HoldResult, type RestoreHold } from "@/components/certificates/restore-hold-actions";
import { holdKind, holdStep } from "@/components/certificates/restore-hold-labels";
import styles from "../backup.module.css";

export function HeldWork({ holds }: { holds: RestoreHold[] }) {
  const [result, setResult] = useState<HoldResult>();
  return <>
    {holds.length > 0 && <Surface id="held" className={styles.heldSurface} title="복원 뒤 멈춘 작업" tag={<StatusBadge tone="warning" size="sm" dot={false}>{holds.length}건</StatusBadge>}
      description="하나씩 「보류 풀기」나 「새로 시작」으로 정리하세요." flush>
      <Table label="복원 뒤 멈춘 작업" density="comfortable" narrow="stacked">
        <thead><Tr><Th>인증서</Th><Th>작업</Th><Th>백업 당시 단계</Th><Th>정리하지 않은 TXT 이름</Th><Th align="end">정리</Th></Tr></thead>
        <tbody>{holds.map((hold) => <Tr key={hold.id}>
          <Td cell="primary">
            {hold.orphan ? <span className={styles.cellValue}>삭제된 인증서<span className={styles.cellQualifier}>{hold.displayName}</span></span>
              : <Link className={styles.holdName} href={`/certificates/${encodeURIComponent(hold.certificateId)}`}>{hold.displayName}</Link>}
          </Td>
          <Td label="작업">{holdKind(hold)}</Td>
          <Td label="당시 단계">{holdStep(hold)}</Td>
          <Td label="TXT 이름" wrap><span>{hold.txtNames.length ? hold.txtNames.map((name) => <code className={styles.holdTxt} key={name}>{name}</code>) : "—"}</span></Td>
          <Td label="정리"><div className={styles.holdActions}>
            <RestoreHoldActions hold={hold} restartLabel="새로 시작" onResult={setResult} />
          </div></Td>
        </Tr>)}</tbody>
      </Table>
    </Surface>}
    {result && <Banner tone={result.ok ? "success" : "error"} title={result.message} />}
  </>;
}
