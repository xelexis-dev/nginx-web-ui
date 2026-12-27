import Link from "next/link";
import {
  Banner, EmptyState, Facts, Icon, PageHeader, StatusBadge, Surface, Table, Td, Th, Tr, buttonClassName, linkClassName,
} from "@repo/ui";
import { Time } from "@/components/time/time";
import layout from "@/components/page-layout.module.css";
import { BACKUPS, type BackupSchema } from "../backup-api";
import { Back, KeyStatus } from "../backup-views";
import styles from "../backup.module.css";

export type Key = BackupSchema<"BackupKeyDetail">;

export function KeysPageView({ keys }: { keys: Key[] }) {
  return <section className={layout.page}>
    <PageHeader title="백업 키" eyebrow={<Back />}
      actions={<Link className={buttonClassName({ variant: "secondary" })} href={`${BACKUPS}/keys/new`}><Icon name="plus" />새 키</Link>} />
    <Surface flush>
      <Table label="백업 키" density="comfortable" narrow="stacked">
        <thead><Tr><Th>키</Th><Th>상태</Th><Th>만든 때</Th><Th>내보내기</Th><Th align="end">이 서버의 백업</Th></Tr></thead>
        <tbody>
          {keys.length === 0 && <Tr><Td colSpan={5}><EmptyState description="아직 만든 백업 키가 없습니다." /></Td></Tr>}
          {keys.map((key) => <Tr key={key.id}>
            <Td cell="primary"><Link href={`${BACKUPS}/keys/${key.id}`}>{key.id}</Link></Td>
            <Td label="상태"><KeyRole current={key.current} /></Td>
            <Td label="만든 때"><Time value={key.createdAt} precision="date" /></Td>
            <Td label="내보내기">{key.savedAt ? <span className={styles.cellValue}><Time value={key.savedAt} precision="date" /><span className={styles.cellQualifier}>내보냄</span></span> : <KeyStatus keyInfo={key} archiveCount={key.archiveCount} />}</Td>
            <Td label="이 서버의 백업" numeric>{key.archiveCount}개</Td>
          </Tr>)}
        </tbody>
      </Table>
    </Surface>
  </section>;
}

function KeyRole({ current, size = "sm" }: { current: boolean; size?: "sm" | "md" }) {
  return <StatusBadge tone={current ? "success" : "neutral"} size={size}>{current ? "사용 중" : "이전 키"}</StatusBadge>;
}

export function KeyDetail({ item, archive, created }: { item: Key; created?: boolean; archive?: BackupSchema<"BackupArchive"> }) {
  const root = `${BACKUPS}/keys/${item.id}`;
  const retire = !item.current && item.archiveCount === 0 && !!item.savedAt;
  const needsExport = !item.savedAt && (item.current || item.archiveCount > 0);
  const exportLabel = item.savedAt || item.shownAt ? "다시 내보내기" : "내보내기";
  const archiveReason = archive
    ? <Link className={linkClassName()} href={`${BACKUPS}/${archive.id}`}><Time value={archive.createdAt} label="none" /> 백업</Link>
    : null;
  const reason = item.current
    ? "사용 중인 키는 폐기할 수 없습니다."
    : item.archiveCount > 0
      ? "이 키가 필요한 백업이 이 서버에 남아 있어 폐기할 수 없습니다."
      : !item.savedAt ? "먼저 내보내야 폐기할 수 있습니다." : "서버 밖의 백업 사본은 이 키가 계속 필요합니다.";
  return <section className={layout.page}>
    <PageHeader title={`키 ${item.id}`} eyebrow={<Back href={`${BACKUPS}/keys`}>백업 키</Back>}
      status={<KeyRole current={item.current} size="md" />}
      actions={<>
        <Link className={buttonClassName({ variant: needsExport ? "primary" : "secondary" })} href={`${root}/export`}>{exportLabel}</Link>
        {retire && <Link className={buttonClassName({ variant: "dangerOutline" })} href={`${root}/retire`}>키 폐기</Link>}
      </>} />
    {created && <Banner tone="success" title="새 키를 만들었습니다 — 지금 내보내세요">
      이 키로 만드는 백업을 복원하려면 키가 필요합니다. 내보낸 키를 서버 밖 안전한 곳에 보관하세요.
    </Banner>}
    {!created && needsExport && <Banner tone={item.archiveCount || item.shownAt ? "warning" : "info"} title={item.shownAt ? "이 키는 아직 내보낸 키로 기록되지 않았습니다" : "이 키를 아직 내보내지 않았습니다"}>
      {item.shownAt
        ? <><Time value={item.shownAt} />에 키를 보여 줬지만 「저장했습니다」 확인이 없었습니다. 다시 내보내 확인을 마치세요.</>
        : item.archiveCount ? <>백업 {item.archiveCount}개가 이 키로 암호화돼 있습니다. 키 없이는 복원할 수 없습니다.</>
          : "지금 내보내 서버 밖에 보관하세요."}
    </Banner>}
    <Surface title="키 정보">
      <Facts columns={2} items={[
        ...(item.current ? [{ term: "키 ID", value: item.id }] : []),
        { term: "만든 때", value: <Time value={item.createdAt} /> },
        { term: "내보내기", wide: !item.savedAt, value: item.savedAt
          ? <><Time value={item.savedAt} precision="date" /> 내보냄{item.shownAt && Date.parse(item.shownAt) <= Date.parse(item.savedAt) && item.shownBy && ` · ${item.shownBy}`}</>
          : <><KeyStatus keyInfo={item} archiveCount={item.archiveCount} />{item.shownAt && <span className={styles.factQualifier}><Time value={item.shownAt} /> 보여 줌{item.shownBy && ` · ${item.shownBy}`}</span>}</> },
        { term: "이 키가 필요한 백업", value: <>이 서버에 {item.archiveCount}개{archiveReason && <> — {archiveReason}</>}</> },
        { term: "폐기", wide: true, value: reason },
      ]} />
    </Surface>
  </section>;
}
