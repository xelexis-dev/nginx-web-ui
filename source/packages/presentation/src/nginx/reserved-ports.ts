/**
 * 「이 포트로 리스너를 하나 더 열면 인스턴스가 죽는가」 판정.
 *
 * ## 기준은 하나다 — 같은 (프로토콜, 포트)에 리스닝 소켓이 이미 있는가
 *
 * 이 제품은 **한 컨테이너 안에 nginx · node · postgres 를 함께** 돌린다. 커널
 * 규칙은 단순하다: **같은 프로토콜·같은 주소·같은 포트**에 두 번째 `bind()` 를
 * 하면 `EADDRINUSE` 다. nginx 마스터는 http 블록과 stream 블록의 리스닝 소켓을
 * **한 번에** 연다. 둘이 겹치면 두 번째 bind 가 실패하고 nginx 는 **아예 뜨지
 * 않는다** — 관리 UI 까지 함께 사라진다.
 *
 * 실측(nginx 1.30.4, 이미지의 그 바이너리):
 *
 * | 설정 | `nginx -t` | 기동 |
 * |---|---|---|
 * | http :8443 만 / stream tcp :8443 만 | 통과 | 각각 뜬다 |
 * | **http :8443 + stream tcp :8443** | **통과** | **실패** — `bind() to 0.0.0.0:8443 failed (98: …)` |
 * | http :8080/:80/:443 여러 개 | 통과 | 뜬다 — **정상 가상호스팅**(리스닝 소켓 하나를 공유) |
 * | stream tcp :15432 두 개 | 통과 | 뜬다 (소켓 공유) |
 * | stream tcp :15432 + stream udp :15432 | 통과 | 뜬다 |
 * | stream udp :8080 + http :8080 | 통과 | 뜬다 |
 * | **다른 프로세스**가 tcp :15999 를 쥔 상태에서 stream **udp** :15999 | — | **뜬다** |
 * | 〃 stream **tcp** :15999 (대조군) | — | **실패** — `EADDRINUSE` |
 *
 * 여기서 세 가지가 나온다.
 *
 * 1. **포트가 `nginx.conf` 에 적혀 있는지는 상관없다.** 중요한 것은 *지금 듣고
 *    있는가* 다. 저장된 리버스 프록시가 :8443 을 듣게 만들면, `nginx.conf` 는
 *    :8443 을 한 번도 언급하지 않아도 그 포트는 **점유된 것**이다. 그래서 예약
 *    집합은 `nginx.conf` 뿐 아니라 **DB 에 저장된 행에서도** 나와야 한다.
 * 2. **방향이 대칭이다.** L7 먼저 + L4 나중이든 그 반대든 결과는 같다. 그래서
 *    `http` 맥락에서는 stream 이 쥔 포트를, `stream` 맥락에서는 http 가 쥔 포트를
 *    거절한다.
 * 3. **UDP 는 TCP 예약 포트와 겹치지 않는다.** 이름 확인 서비스처럼 UDP도
 *    여는 구성요소의 포트만 별도 `processUdp` 집합으로 받아 검사한다.
 *
 * 같은 프로토콜·같은 포트의 **동종** 리스너는 겹치지 않는다(http 끼리, stream
 * 끼리 소켓을 공유한다 — 위 표). 그래서 자기 테이블은 예약 대상이 아니고,
 * 그 덕에 **행을 수정할 때 자기 자신을 제외할 필요가 없다.**
 *
 * ## 왜 `nginx -t` 가 못 막는가
 *
 * `-t` 는 **바인드를 하지 않는다** — 위 표에서 치명적인 두 줄이 모두 통과했다.
 * 적용 경로의 `reload()` 도 `nginx -s reload` 의 **종료 코드만** 보는데, 그
 * 명령은 마스터에 신호만 주고 끝나고 실제 `bind()` 실패는 비동기로 에러 로그에만
 * 남는다. 그래서 **적용은 초록 성공을 보고하고** 고장은 다음 재시작에 드러난다.
 * 검사를 **입력 시점에** 두는 것 말고는 막을 자리가 없다.
 *
 * ## 왜 목록을 여기에 박지 않는가
 *
 * 목록의 출처가 셋이고 셋 다 런타임 값이다: `PORT`(env), `DATABASE_URL`(env),
 * 그리고 **DB 에 저장된 서버·stream 행**. 이 패키지는 순수해야 하므로(렌더·검증만
 * 한다) env 도 DB 도 읽지 않고 **집합을 인자로 받는다.** 실제 값을 만드는 곳은
 * `apps/web/lib/reserved-ports.ts` 하나뿐이다.
 */

import { ADMIN_UI_PORT } from "./self-proxy";

/**
 * `listen` 이 만들 리스닝 소켓의 종류. 포트가 같아도 이 값에 따라 판정이 갈린다 —
 * 프로토콜이 다르면 소켓도 다르고, 겹치지 않는다.
 */
export type ListenContext = "http" | "stream-tcp" | "stream-udp";

/** 포트를 쓰는 것. `name` 은 서버의 이름이나 Stream의 대상이다. */
export interface PortHolder {
  readonly kind: "admin" | "database" | "dns" | "nginx" | "server" | "stream";
  readonly name?: string;
}

export interface ReservedPorts {
  /**
   * **이 인스턴스의 다른 프로세스**가 TCP 로 듣는 포트(node 앱, 내장 DB). nginx 가
   * 먼저 잡으면 그 프로세스가 뜨지 못하고, `web` 이 안 뜨면 관리 UI 도 없다.
   * TCP 리스너라면 http 든 stream 이든 치명적이다.
   */
  readonly process: readonly number[];
  /** UDP로도 듣는 내부 구성요소의 포트. 누락은 빈 집합이다. */
  readonly processUdp?: readonly number[];
  /**
   * 이 nginx 의 **http 블록**이 듣는(듣게 될) 포트 — `docker/nginx.conf` 의 기본
   * 리스너 + **DB 에 저장된 L7 서버 행**. 전부 TCP 다. 여기에 `stream` TCP 리스너를
   * 얹으면 마스터가 `bind()` 에 실패해 nginx 가 시작되지 않는다. 반대로 http
   * server 를 하나 더 얹는 것은 정상 가상호스팅이라 **`http` 맥락에서는 쓰지 않는다.**
   */
  readonly http: readonly number[];
  /**
   * 이 nginx 의 **stream 블록**이 TCP 로 듣는(듣게 될) 포트 — DB 에 저장된 L4
   * stream 행 중 `tcp` 인 것. 여기에 http server 를 얹으면 같은 이유로 nginx 가
   * 시작되지 않는다. stream 끼리는 겹치지 않으므로 **`stream-tcp` 맥락에서는
   * 쓰지 않는다.**
   */
  readonly streamTcp: readonly number[];
  /**
   * 포트 → **그 포트를 쓰는 것**. 제품이 스스로 쓰는 포트는 저장된 행보다 먼저 담겨,
   * 3000에 Stream이 저장돼 있어도 관리 화면의 포트로 부른다.
   *
   * **판정에는 쓰이지 않는다** — 오직 오류 문장이 「무엇이」를 말하기 위한 것이고,
   * 그래서 optional 이다. 한 포트를 여럿이 쓰면 **먼저 등록된 것 하나**를 담는다.
   */
  readonly owners?: Readonly<Record<number, PortHolder>>;
  /** Stream이 쓰는 포트의 이름. 서버와 Stream이 한 포트에 함께 저장돼 있을 수 있어 나눈다. */
  readonly streamOwners?: Readonly<Record<number, PortHolder>>;
}

/** 예약 포트에 걸렸을 때 던지는 오류. 메시지가 그대로 사용자에게 보이는 문장이다. */
export class ReservedPortError extends Error {
  readonly port: number;
  readonly kind: "process" | "http" | "stream";

  constructor(port: number, kind: "process" | "http" | "stream", message: string) {
    super(message);
    this.name = "ReservedPortError";
    this.port = port;
    this.kind = kind;
  }
}

/** 소리 내어 읽은 숫자 뒤의 은/는. */
function topic(port: number): string {
  return /[013678]$/.test(String(port)) ? "은" : "는";
}

/** API의 `control/reserved_ports.rs` 와 같은 문장이다(`reserved-ports.cases.json`). */
function refusal(port: number, { kind, name }: PortHolder): string {
  const place = (label: string) => (name ? `${label} 「${name}」에서` : `${label}에서`);
  const holder = {
    admin: "관리 화면이",
    database: "관리 화면의 데이터베이스가",
    dns: "「실행 중에 이름 확인」이",
    nginx: "nginx가 기본으로",
    server: place("리버스 프록시"),
    stream: place("Stream"),
  }[kind];
  return `${port}${topic(port)} ${holder} 쓰는 포트라 사용할 수 없습니다.`;
}

/**
 * 예약 포트면 `ReservedPortError` 를, 아니면 `null` 을 돌려준다. 던지지 않는 형태를
 * 따로 두는 것은 화면이 「이미 저장된 행이 예약 포트에 걸려 있다」를 표시할 수
 * 있게 하기 위해서다(`components/streams/stream-list.tsx`).
 */
export function findReservedPortConflict(
  port: number,
  context: ListenContext,
  reserved: ReservedPorts,
): ReservedPortError | null {
  const conflict = (
    kind: ReservedPortError["kind"],
    holder: PortHolder | undefined,
    unknown: PortHolder["kind"],
  ) => new ReservedPortError(port, kind, refusal(port, holder ?? { kind: unknown }));

  if (context === "stream-udp") {
    return reserved.processUdp?.includes(port)
      ? conflict("process", reserved.owners?.[port], "admin")
      : null;
  }
  if (reserved.process.includes(port)) {
    return conflict("process", reserved.owners?.[port], "admin");
  }
  // 예약 집합은 `enabled` 도 인증서 발급 상태도 보지 않고 모은다(껐다 켜는 경로로 구멍이
  // 돌아오지 않게). 그래서 지금 듣고 있다고 말하지 않는다.
  if (context === "stream-tcp" && reserved.http.includes(port)) {
    return conflict("http", reserved.owners?.[port], "server");
  }
  if (context === "http" && reserved.streamTcp.includes(port)) {
    return conflict("stream", reserved.streamOwners?.[port], "stream");
  }
  return null;
}
