import Link from "next/link";
import {
  Banner, EmptyState, Facts, Icon, PageHeader, StatusBadge, Surface, Table, Td, Th, Tr, buttonClassName, linkClassName,
} from "@repo/ui";
import { HistoryTime } from "@/components/history/history-time";
import layout from "@/components/page-layout.module.css";
import { BACKUPS, type BackupSchema } from "../backup-api";
import { Back, KeyStatus } from "../backup-views";
import styles from "../backup.module.css";

export type Key = BackupSchema<"BackupKeyDetail">;

export function KeysPageView({ keys }: { keys: Key[] }) {
  return <section className={layout.page}>
    <PageHeader title="백업 키" eyebrow={<Back />} description="백업 파일을 암호화하는 키입니다. 서버는 키를 봉인해 보관하고 자동 백업에 씁니다. 복원할 때는 내보내 둔 키가 필요합니다."
      actions={<Link className={buttonClassName({ variant: "secondary" })} href={`${BACKUPS}/keys/new`}><Icon name="plus" />새 키 만들기</Link>} />
    <Surface title="키" flush>
      <Table label="백업 키" density="comfortable" narrow="stacked">
        <thead><Tr><Th>키</Th><Th>상태</Th><Th>만든 날</Th><Th>내보내기</Th><Th align="end">이 서버의 백업</Th></Tr></thead>
        <tbody>
          {keys.length === 0 && <Tr><Td colSpan={5}><EmptyState description="아직 만든 백업 키가 없습니다." /></Td></Tr>}
          {keys.map((key) => <Tr key={key.id}>
            <Td cell="primary"><Link href={`${BACKUPS}/keys/${key.id}`}>{key.id}</Link></Td>
            <Td label="상태"><KeyRole current={key.current} /></Td>
            <Td label="만든 날"><HistoryTime iso={key.createdAt} precision="calendar" /></Td>
            <Td label="내보내기">{key.savedAt ? <span className={styles.cellValue}><HistoryTime iso={key.savedAt} precision="calendar" /><span className={styles.cellQualifier}>내보냄</span></span> : <KeyStatus keyInfo={key} archiveCount={key.archiveCount} />}</Td>
            <Td label="이 서버의 백업" numeric>{key.archiveCount}개</Td>
          </Tr>)}
        </tbody>
      </Table>
      <p className={styles.keyListNote}>새 백업은 사용 중인 키로 만듭니다. 이전 키는 그 키로 만든 백업이 이 서버에 남아 있는 동안 폐기할 수 없습니다.</p>
    </Surface>
  </section>;
}

function KeyRole({ current, size = "sm" }: { current: boolean; size?: "sm" | "md" }) {
  return <StatusBadge tone={current ? "success" : "neutral"} size={size}>{current ? "사용 중" : "이전 키"}</StatusBadge>;
}

export function KeyDetail({ item, archive, created }: { item: Key; created?: boolean; archive?: BackupSchema<"BackupArchive"> }) {
  const root = `${BACKUPS}/keys/${item.id}`;
  const retire = !item.current && item.archiveCount === 0 && !!item.savedAt;
  const exportLabel = !item.current || item.shownAt ? "다시 내보내기" : "내보내기";
  const archiveReason = archive
    ? <Link className={linkClassName()} href={`${BACKUPS}/${archive.id}`}><HistoryTime iso={archive.createdAt} /> 백업</Link>
    : null;
  const reason = item.current
    ? "사용 중인 키는 폐기할 수 없습니다. 새 키를 만들어 이 키가 이전 키가 되면, 이 키로 만든 백업이 서버에 없을 때 폐기할 수 있습니다."
    : item.archiveCount > 0
      ? "폐기할 수 없습니다. 이 키가 필요한 백업이 이 서버에 남아 있습니다. 그 백업을 지우면 폐기할 수 있습니다."
      : !item.savedAt ? "먼저 내보내야 폐기할 수 있습니다." : "서버 밖의 백업 사본은 이 키가 계속 필요합니다.";
  return <section className={layout.page}>
    <PageHeader title={`키 ${item.id}`} eyebrow={<Back href={`${BACKUPS}/keys`}>백업 키</Back>}
      status={<KeyRole current={item.current} size="md" />}
      actions={<>
        <Link className={buttonClassName({ variant: item.current && !item.savedAt ? "primary" : "secondary" })} href={`${root}/export`}>{exportLabel}</Link>
        {retire && <Link className={buttonClassName({ variant: "dangerOutline" })} href={`${root}/retire`}>키 폐기</Link>}
      </>} />
    {created && <Banner tone="success" title="새 키를 만들었습니다 — 지금 내보내세요">
      이 키로 만드는 백업을 복원하려면 키가 필요합니다. 내보낸 키를 서버 밖 안전한 곳에 보관하세요.
    </Banner>}
    {!created && item.current && !item.savedAt && <Banner tone="warning" title={item.shownAt ? "이 키는 아직 내보낸 키로 기록되지 않았습니다" : "이 키를 아직 내보내지 않았습니다"}>
      {item.shownAt
        ? <><HistoryTime iso={item.shownAt} />에 키를 보여 줬지만 「저장했습니다」 확인이 없었습니다. 키를 저장해 두었다면 다시 내보내 확인을 마치세요. 같은 키가 나옵니다.</>
        : <>이 서버의 백업 {item.archiveCount}개가 이 키로 암호화돼 있습니다. 서버를 잃으면 이 키 없이 복원할 수 없습니다.</>}
    </Banner>}
    <Surface title="키 정보">
      <Facts columns={2} items={[
        ...(item.current ? [{ term: "키 ID", value: item.id }] : []),
        { term: "만든 때", value: <HistoryTime iso={item.createdAt} /> },
        { term: "내보내기", wide: !item.savedAt, value: item.savedAt
          ? <><HistoryTime iso={item.savedAt} precision="calendar" /> 내보냄{item.shownAt && Date.parse(item.shownAt) <= Date.parse(item.savedAt) && item.shownBy && ` · ${item.shownBy}`}</>
          : <><KeyStatus keyInfo={item} archiveCount={item.archiveCount} />{item.shownAt && <span className={styles.factQualifier}><HistoryTime iso={item.shownAt} /> 보여 줌{item.shownBy && ` · ${item.shownBy}`}</span>}</> },
        { term: "이 키가 필요한 백업", value: <>이 서버에 {item.archiveCount}개{archiveReason && <> — {archiveReason}</>}</> },
        { term: "폐기", wide: true, value: reason },
      ]} />
    </Surface>
  </section>;
}
