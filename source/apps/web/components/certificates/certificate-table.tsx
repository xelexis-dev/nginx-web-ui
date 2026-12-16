"use client";

import { useState } from "react";
import {
  Button,
  EmptyState,
  FilterChips,
  Icon,
  SearchField,
  StatusBadge,
  Surface,
  Table,
  Td,
  Th,
  Tr,
} from "@repo/ui";
import Link from "next/link";
import styles from "@/app/(app)/certificates/certificates.module.css";
import toolbarStyles from "@/app/(app)/reverse-proxy/reverse-proxy.module.css";
import { statusLabel, statusTone, type CertificateRowVM } from "./certificate-vm";

type CertificateTableRow = Omit<CertificateRowVM, "expiresAt"> & { left: number | null };
type StatusFilter = "all" | "issued" | "pending" | "attention";
const EXPIRY_WARNING_DAYS = 30;

function matchesStatus({ status, left }: CertificateTableRow, filter: StatusFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "issued":
      return status === "issued";
    case "pending":
      return status === "issuing" || status === "awaiting-dns";
    case "attention":
      return status === "failed" || status === "awaiting-dns" ||
        (left !== null && left < EXPIRY_WARNING_DAYS);
  }
}

export function CertificateTable({
  items,
  basePath,
}: {
  items: CertificateTableRow[];
  basePath: string;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const q = query.trim().toLowerCase();
  const filtered = items.filter(
    (c) =>
      matchesStatus(c, status) &&
      (!q || c.alias?.toLowerCase().includes(q) ||
        c.domains.all.split(", ").some((domain) => domain.toLowerCase().includes(q))),
  );
  const count = (filter: StatusFilter) => items.filter((item) => matchesStatus(item, filter)).length;

  return (
    <Surface
      flush
      toolbar={
        <div className={toolbarStyles.opsToolbar}>
          <FilterChips
            label="상태 필터"
            value={status}
            onChange={(value) => setStatus(value as StatusFilter)}
            options={[
              { value: "all", label: "전체", count: items.length },
              { value: "issued", label: "발급 완료", count: count("issued") },
              { value: "pending", label: "발급 중", count: count("pending") },
              { value: "attention", label: "확인 필요", count: count("attention") },
            ]}
          />
          <SearchField
            label="인증서 검색"
            placeholder="별칭 · 도메인"
            value={query}
            onChange={setQuery}
          />
          <p className={toolbarStyles.opsCount} aria-live="polite">
            {filtered.length}/{items.length}
          </p>
        </div>
      }
    >
      <Table density="comfortable" narrow="stacked" label="인증서">
        <thead>
          <tr>
            <Th>도메인</Th>
            <Th>상태</Th>
            <Th>만료</Th>
            <Th align="end">연결 서버</Th>
          </tr>
        </thead>
        <tbody>
          {filtered.length === 0 ? (
            <Tr>
              <Td colSpan={4}>
                {items.length === 0 ? (
                  <EmptyState description="발급된 인증서가 없습니다." />
                ) : (
                  <EmptyState
                    title="조건에 맞는 인증서가 없습니다"
                    action={
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setQuery("");
                          setStatus("all");
                        }}
                      >
                        필터 초기화
                      </Button>
                    }
                  />
                )}
              </Td>
            </Tr>
          ) : null}
          {filtered.map(({ left, ...c }) => (
            <Tr key={c.id}>
              <Td cell="primary" icon={<Icon name="certificate" />}>
                {/* 별칭이 있으면 그것이 링크 이름이고 도메인은 아래 줄로 — 상세 제목과 같은 배치. */}
                <Link href={`${basePath}/${c.id}`}>
                  {c.alias ?? c.domains.primary ?? "—"}
                  {!c.alias && c.domains.extra > 0
                    ? ` 외 ${c.domains.extra}`
                    : ""}
                </Link>
                {c.alias ? (
                  <span className={styles.rowSub}>
                    {c.domains.primary ?? "—"}
                    {c.domains.extra > 0 ? ` 외 ${c.domains.extra}` : ""}
                  </span>
                ) : null}
              </Td>
              <Td cell="status" label="상태">
                <span className={styles.badgeRow}>
                  <StatusBadge tone={statusTone(c.status)}>
                    {statusLabel(c.status)}
                  </StatusBadge>
                  {c.source === "manual" ? (
                    <StatusBadge tone="neutral" dot={false}>
                      수동
                    </StatusBadge>
                  ) : null}
                  {c.staging ? (
                    <StatusBadge tone="warning" dot={false}>
                      STAGING
                    </StatusBadge>
                  ) : null}
                </span>
              </Td>
              <Td
                label="만료"
                tone={
                  left !== null && left >= 0 && left < EXPIRY_WARNING_DAYS
                    ? "warning"
                    : undefined
                }
              >
                {left === null ? (
                  "—"
                ) : left < 0 ? (
                  <StatusBadge tone="error">만료</StatusBadge>
                ) : (
                  `D-${left}`
                )}
              </Td>
              <Td numeric label="연결 서버">
                {c.linkedCount}
              </Td>
            </Tr>
          ))}
        </tbody>
      </Table>
    </Surface>
  );
}
