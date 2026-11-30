import { CodePane, PageHeader, Surface, Table, Td, Th, Tr } from "@repo/ui";
import layout from "@/components/page-layout.module.css";
import { readPageApi } from "@/lib/api-page";
import { API, type BackupSchema } from "../backup-api";
import { HeldWork } from "./held-work";
import { Back } from "../backup-views";
import styles from "../backup.module.css";

const archive = "nwui-backup-20261126T180004Z-scheduled-a1b2c3d4.nwbk";
const key = "nwui-backup-key-a1b2c3d4-1234-4abc-8def-123456789abc.txt";
const IMAGE = "ghcr.io/xelexis-dev/nginx-web-ui:2.3.0-arm64";

export default async function RestoreGuidePage() {
  const [{ restore }, holds] = await Promise.all([
    readPageApi<BackupSchema<"BackupRestoreRecordResponse">>(`${API}/restore`),
    readPageApi<BackupSchema<"BackupRestoreHoldList">>(`${API}/restore/holds`),
  ]);
  return <section className={layout.page}>
    <PageHeader eyebrow={<Back />} title="복원 방법" description="복원은 웹에서 하지 않고, 서버에서 새 빈 볼륨에 명령으로 합니다. 원래 볼륨은 건드리지 않으므로 그대로 되돌아갈 수 있습니다." />
    {restore && <HeldWork key={restore.epoch} record={restore} holds={holds} />}
    <Surface title="준비할 것">
      <div className={styles.prose}>
      <ul>
        <li><strong>백업 파일</strong>: 내려받은 파일, 호스트 폴더의 파일, 또는 아래 1단계처럼 컨테이너에서 꺼낸 파일</li>
        <li><strong>그 백업의 키</strong>: 키 화면에서 내보낸 키. 백업 상세의 「키」와 같은 ID여야 합니다.</li>
        <li><strong>이미지</strong>: 백업 상세의 「복원할 수 있는 이미지」 이상 버전</li>
      </ul>
      <p><strong>원래 설치와 복원한 설치를 동시에 켜지 마세요.</strong> 둘은 같은 설치로 취급되어 노드·게이트웨이 연결이 겹칩니다.</p>
      </div>
    </Surface>
    <Surface title="순서">
      <div className={styles.restoreSteps}>
        <section className={styles.guideStep}>
          <h3>1 · 백업 파일과 키를 한 폴더에 둡니다</h3>
          <p>기본 폴더(앱 볼륨 안)의 백업은 <code>docker cp</code>로 꺼냅니다. 키 화면에서 내려받은 키 파일 <code>{key}</code>도 이 폴더에 둡니다. 키를 복사해 두었다면 같은 이름의 파일로 저장합니다. 아래 예의 파일 이름과 키 ID는 실제 값으로 바꾸세요.</p>
          <CodePane title="명령" headingLevel={4} code={`mkdir restore\ndocker cp nginx-web-ui:/var/lib/nginx-web-ui/backups/${archive} restore/`} />
        </section>
        <section className={styles.guideStep}>
          <h3>2 · 원래 컨테이너를 멈춥니다</h3>
          <p>볼륨은 지우지 마세요. 되돌아갈 길입니다.</p>
          <CodePane title="명령" headingLevel={4} code="docker compose stop -t 600 nginx-web-ui" />
        </section>
        <section className={styles.guideStep}>
          <h3>3 · 새 빈 볼륨 두 개를 만듭니다</h3>
          <CodePane title="명령" headingLevel={4} code={"docker volume create nwu-pg-restored\ndocker volume create nwu-app-restored"} />
        </section>
        <section className={styles.guideStep}>
          <h3>4 · 복원 명령을 실행합니다</h3>
          <p>네트워크 없이 한 번 도는 컨테이너입니다. 두 볼륨이 비어 있지 않으면 아무것도 쓰지 않고 멈추고, 쓰기 전에 파일과 키를 모두 확인합니다. 복원하는 서버의 아키텍처에 맞는 태그를 쓰세요(AMD64는 <code>2.3.0</code>, ARM64는 <code>2.3.0-arm64</code>).</p>
          <CodePane title="명령" headingLevel={4} code={[
            "docker run --rm --network none", "  --entrypoint /usr/local/bin/nwui-backup",
            "  -v nwu-pg-restored:/var/lib/postgresql/data",
            "  -v nwu-app-restored:/var/lib/nginx-web-ui", '  -v "$PWD/restore:/restore:ro"',
            `  ${IMAGE}`, `  restore /restore/${archive}`, `  --key-file /restore/${key}`,
          ].join(" \\\n")} />
          <p>키를 표준 입력으로 전달하려면 <code>--key-file -</code>를 쓰고 <code>docker run -i</code>로 실행하세요.</p>
          <p className={styles.guideHint}>끝나면 복원 결과에 다시 확인할 것(쓸 수 없는 경로·인증서, 백업 당시와 다른 서버 설정)이 나옵니다. 서버 설정은 기록만 보여 주고 바꾸지 않습니다.</p>
        </section>
        <section className={styles.guideStep}>
          <h3>5 · compose 파일의 볼륨을 새 볼륨으로 바꾸고 시작합니다</h3>
          <CodePane title="compose.yaml" headingLevel={4} code={"volumes:\n  pg-data:\n    name: nwu-pg-restored\n  app-data:\n    name: nwu-app-restored"} />
          <CodePane title="명령" headingLevel={4} code="docker compose up -d" />
        </section>
        <section className={styles.guideStep}>
          <h3>6 · 로그인해 확인합니다</h3>
          <p>모든 사용자가 다시 로그인해야 합니다. 관리자가 처음 들어오면 복원 뒤 확인할 일이 보입니다. 되돌리려면 compose의 볼륨 이름을 원래대로 바꾸고 다시 시작합니다.</p>
        </section>
      </div>
    </Surface>
    <Surface title="다른 아키텍처로 옮기기"><p className={styles.prose}>같은 아키텍처로 복원하세요. 다른 아키텍처 복원은 아직 확인하지 않았습니다.</p></Surface>
    <Surface title="어느 이미지로 복원할 수 있나" flush>
      <Table label="복원 이미지 호환성" narrow="stacked">
        <thead><Tr><Th>복원에 쓰는 이미지</Th><Th>결과</Th></Tr></thead>
        <tbody>{([
          ["백업과 같은 버전", "복원합니다."],
          ["백업보다 새 버전", "복원하고, 첫 시작 때 새 버전의 데이터 변경을 적용합니다."],
          ["백업보다 오래된 버전", <>거부합니다(<code>backup_newer</code>). 백업 상세의 「복원할 수 있는 이미지」가 그 버전까지 내려가 있을 때만 복원합니다.</>],
          ["PostgreSQL 메이저가 백업보다 낮음", "거부합니다."],
          ["알 수 없는 백업 형식", "거부합니다."],
        ] as const).map(([version, result]) => <Tr key={version}><Td cell="primary">{version}</Td><Td label="결과" wrap><span>{result}</span></Td></Tr>)}</tbody>
      </Table>
    </Surface>
    <Surface title="복원하면 달라지는 것">
      <ul className={styles.prose}>
        <li><strong>모든 사용자가 다시 로그인합니다.</strong> 복원 전에 받은 로그인은 모두 끊깁니다.</li>
        <li><strong>액세스 토큰과 노드·게이트웨이 연결은 그대로 씁니다.</strong> 대신 백업 시각 뒤에 한 토큰 해지와 비밀번호 변경은 되돌아갑니다. 그 사이에 해지한 토큰이나 바꾼 비밀번호가 있으면 다시 하세요.</li>
        <li><strong>백업 시각에 진행 중이던 인증서 발급·갱신과 DNS TXT 주문은 멈춰 둡니다.</strong> 예전 주문은 다시 보내지 않으므로, 인증서 화면에서 확인하고 새로 시작하세요.</li>
        <li><strong>백업 시각에 보내지 못한 알림은 보내지 않고 닫습니다.</strong></li>
        <li><strong>자동 백업은 꺼진 채로 시작합니다.</strong> 관리자가 백업 키와 저장 위치를 확인한 뒤 켭니다.</li>
        <li>nginx 설정 파일과 인증서 파일은 저장된 설정으로 다시 만듭니다. 로그 파일은 백업에 들어 있지 않습니다.</li>
      </ul>
    </Surface>
  </section>;
}
