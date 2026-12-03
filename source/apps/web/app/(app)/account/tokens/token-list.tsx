import { Time, ZoneLabel } from "@/components/time/time";
import {
  Banner,
  EmptyState,
  StatusBadge,
  type Tone,
  Surface,
  Table,
  Th,
  Td,
  Tr,
  Facts,
  PageHeader,
  Icon,
  buttonClassName,
} from "@repo/ui";
import Link from "next/link";
import layout from "@/components/page-layout.module.css";
import { STATUS_LABELS, type TokenRowView, type TokenStatus } from "./tokens";
import styles from "./tokens.module.css";

/**
 * 토큰 목록 표. **훅이 없다** — 서버 컴포넌트로 쓰이고 검사가 직접 부를 수도 있다.
 * 시각은 ISO 문자열로 받아 `<Time>` 이 설치 시간대로 그린다.
 *
 * `basePath` 를 받는 이유는 Task 6(관리자 서버 토큰 화면)이 같은 표를
 * `/admin/tokens` 아래에서 쓰기 때문이다. 경로를 박으면 그 화면의 행이 사용자
 * 화면으로 새어 나간다.
 */
export interface TokenListProps {
  rows: TokenRowView[];
  /** 목록이 사는 경로. 행 링크는 `${basePath}/${row.id}` 다. */
  basePath: string;
  /** 비어 있을 때의 문구 — 종류에 따라 다르다("토큰이 없습니다" 등). */
  emptyMessage?: string;
}

const BADGE_TONE: Record<TokenStatus, Tone> = {
  active: "success",
  expired: "warning",
  revoked: "error",
};

export function TokenList({
  rows,
  basePath,
  emptyMessage = "토큰이 없습니다.",
}: TokenListProps) {
  const used = rows.map((row) => row.lastUsedAt);
  const expires = rows.map((row) => row.expiresAt);
  return (
    <Surface flush>
      <Table density="comfortable" narrow="stacked" label="액세스 토큰">
        <thead>
          <Tr>
            <Th>이름</Th>
            <Th>토큰</Th>
            <Th>권한</Th>
            <Th>마지막 사용<ZoneLabel values={used} /></Th>
            <Th>만료<ZoneLabel values={expires} /></Th>
            <Th>상태</Th>
          </Tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <Tr>
              <Td colSpan={6}>
                <EmptyState description={emptyMessage} align="center" />
              </Td>
            </Tr>
          ) : null}
          {rows.map((row) => (
            <Tr key={row.id}>
              <Td cell="primary" icon={<Icon name="tokens" size={16} />}>
                {/*
                 * ⚠ **링크 대상은 `row.id` 다.** `masked` 는 접두사 + 뒤 4자라
                 * 22비트뿐이고 약 2,400개에서 겹친다(Task 4 실측) — 식별자로 쓰면
                 * 남의 토큰 상세로 가는 날이 온다.
                 */}
                <Link href={`${basePath}/${row.id}`}>{row.name}</Link>
              </Td>
              {/* 평문은 여기 없다. `masked` 는 목록이 가진 전부이고 그것으로 충분하다. */}
              <Td cell="meta" label="토큰" className={styles.mono}>
                {row.masked}
              </Td>
              <Td cell="meta" label="권한">
                <ul className={styles.scopeTags}>
                  {row.scopes.map((scope) => (
                    <li key={scope}>
                      <StatusBadge
                        tone="neutral"
                        size="sm"
                        variant="outline"
                        dot={false}
                      >
                        {scope}
                      </StatusBadge>
                    </li>
                  ))}
                </ul>
              </Td>
              <Td cell="meta" label="마지막 사용">
                {row.lastUsedAt ? <Time value={row.lastUsedAt} precision="minutes" column={used} /> : "사용한 적 없음"}
              </Td>
              <Td cell="meta" label="만료">
                {row.expiresAt ? <Time value={row.expiresAt} precision="minutes" column={expires} /> : "무기한"}
              </Td>
              <Td cell="status" label="상태">
                <StatusBadge tone={BADGE_TONE[row.status]} size="sm">
                  {STATUS_LABELS[row.status]}
                </StatusBadge>
              </Td>
            </Tr>
          ))}
        </tbody>
      </Table>
    </Surface>
  );
}

interface TokensViewProps {
  rows: TokenRowView[];
  revokedName?: string;
}

function RevokedTokenBanner({ name }: { name?: string }) {
  if (name === undefined) return null;
  return <Banner tone="success" role="status" title={`"${name}" 토큰을 해지했습니다.`} />;
}

/** The route and Storybook share the same list composition; API reads stay in the route. */
export function AccountTokensView({ rows, revokedName }: TokensViewProps) {
  return (
    <section className={layout.page}>
      <PageHeader
        title={<>액세스 토큰</>}
        actions={
          <>
            {" "}
            <div className={styles.listActions}>
              <Link
                href="/account/tokens/new"
                className={buttonClassName({ variant: "primary" })}
              >
                <Icon name="plus" />새 토큰
              </Link>
            </div>{" "}
          </>
        }
      />
      <RevokedTokenBanner name={revokedName} />

      <Facts
        layout="strip"
        items={[
          { term: "토큰", value: rows.length },
          {
            term: STATUS_LABELS.active,
            value: rows.filter((row) => row.status === "active").length,
          },
          {
            term: STATUS_LABELS.expired,
            value: rows.filter((row) => row.status === "expired").length,
          },
        ]}
      />
      <TokenList
        rows={rows}
        basePath="/account/tokens"
      />
    </section>
  );
}

/** Same server-token list composition for the route and safe fixtures. */
export function ServerTokensView({ rows, revokedName }: TokensViewProps) {
  return (
    <section className={layout.page}>
      <PageHeader
        title={<>서버 액세스 토큰</>}
        actions={
          <>
            {" "}
            <div className={styles.listActions}>
              <Link
                href="/admin/tokens/new"
                className={buttonClassName({ variant: "primary" })}
              >
                <Icon name="plus" />새 서버 토큰
              </Link>
            </div>{" "}
          </>
        }
      />
      <RevokedTokenBanner name={revokedName} />

      <TokenList
        rows={rows}
        basePath="/admin/tokens"
        emptyMessage="서버 토큰이 없습니다."
      />
    </section>
  );
}
