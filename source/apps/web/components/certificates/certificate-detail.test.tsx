import {
  Banner,
  CodePane,
  EmptyState,
  Facts,
  PageHeader,
  StatusBadge,
  Surface,
  Table,
  Td,
  Th,
  Tr,
} from "@repo/ui";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { CertificateDetail, type CertificateDetailProps } from "./certificate-detail";
import { heldLabels, type HoldView } from "./restore-hold-labels";
import { RestoreHoldNotice } from "./restore-hold-notice";
import { StopRefusalScope } from "./cancel-button";
import { IssuancePoller } from "./issuance-poller";
import { IssueLogPanel } from "./issue-log-panel";
import { renewalButtonLabel, type CertificateDetailVM, type IssueLogLineVM } from "./certificate-vm";

/**
 * **뷰모델이 맞아도 화면이 안 그리면 아무 일도 안 일어난다.** 노드 페이지
 * 검사(`(node)/nodes/[id]/certificates/**`)는 `loadNodePageAll` 에 무엇을
 * 넘기는지까지만 본다 — 폴러가 실제로 트리에 들어가는지, 연결 서버 링크가 어느
 * 경로로 만들어지는지는 여기서만 확인된다.
 *
 * `CertificateDetail` 은 훅도 상태도 없는 서버 컴포넌트라 **직접 불러 반환된
 * 엘리먼트 트리를 훑으면** DOM 없이 확인할 수 있다(`components/node-error.test.tsx`
 * ·`components/apply-bar.test.tsx` 와 같은 방식 — jsdom 도 툴체인 변경도 필요 없다).
 *
 * **판별은 의미론으로 한다** — `element.type === IssuancePoller`, `href` 값.
 * CSS 모듈 클래스는 이 환경(`environment: node`, CSS 처리 없음)에서 빈 객체라
 * `className` 단언은 무의미하다.
 */

type AnyElement = ReactElement<{ children?: ReactNode; output?: string; href?: string; "data-tag"?: string; "data-wide"?: string; role?: string }>;

/**
 * The shared presentational components this screen is built from (@repo/ui). They are plain
 * functions without hooks, so a check reads what they draw by calling them, as PageHeader always
 * was: the `dt`/`dd` pairs of Facts, the `tr` of Table rows, the titles of Surface and Banner.
 */
const EXPAND = new Set<unknown>([
  PageHeader,
  Surface,
  Facts,
  Banner,
  EmptyState,
  Table,
  Tr,
  Td,
  Th,
  StatusBadge,
  RestoreHoldNotice,
]);
const expand = (el: AnyElement): ReactNode =>
  (el.type as unknown as (props: unknown) => ReactNode)(el.props);

/** 트리 전체를 훑어 조건에 맞는 엘리먼트를 전부 모은다. */
function collect(
  node: ReactNode,
  pick: (el: AnyElement) => boolean,
): AnyElement[] {
  if (Array.isArray(node))
    return node.flatMap((c) => collect(c as ReactNode, pick));
  if (!isValidElement(node)) return [];
  const el = node as AnyElement;
  if (EXPAND.has(el.type)) return collect(expand(el), pick);
  const here = pick(el) ? [el] : [];
  return [...here, ...collect(el.props.children ?? null, pick)];
}

function hrefs(tree: ReactNode): string[] {
  return collect(tree, (el) => typeof el.props.href === "string").map(
    (el) => el.props.href!,
  );
}

/** 트리 아래 모든 텍스트 — **값이 화면까지 갔는지**를 보는 검사가 쓴다. */
function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean")
    return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node))
    return node.map((c) => textOf(c as ReactNode)).join("");
  if (isValidElement(node) && EXPAND.has(node.type))
    return textOf(expand(node as AnyElement));
  if (isValidElement(node)) {
    // A Banner draws its raw output in a part of its own. That part has hooks and cannot be called here; its text is
    // the `output` that the Banner handed on.
    const { children, output } = (node as AnyElement).props;
    return textOf(children ?? output ?? null);
  }
  return "";
}

/**
 * 정의목록의 `dt` → `dd` 쌍. **텍스트 전체에 `toContain` 하는 것으로는 모자란다** —
 * 이 라운드에서 실패 횟수 `3` 이 포트 `8443` 안의 `3` 때문에 통과했고, 그래서
 * 「실패 횟수를 안 그린다」 변이가 살아남았다. 라벨에 붙여서 봐야 그 값이다.
 */
function dlPairs(tree: ReactNode): Record<string, string> {
  const cells = collect(tree, (el) => el.type === "dt" || el.type === "dd");
  const pairs: Record<string, string> = {};
  for (let i = 0; i + 1 < cells.length; i += 2) {
    pairs[textOf(cells[i]!)] = textOf(cells[i + 1]!);
  }
  return pairs;
}

const BASE = "/nodes/node-1/certificates";
const SERVER_BASE = "/nodes/node-1/reverse-proxy";

function vm(over: Partial<CertificateDetailVM> = {}): CertificateDetailVM {
  return {
    id: "cert-1",
    domains: { primary: "a.example.com", all: "a.example.com", extra: 0 },
    alias: null,
    status: "issued",
    source: "acme",
    staging: false,
    challengeType: "http-01",
    dnsProvider: null,
    issuedAt: new Date("2026-08-01T00:00:00.000Z"),
    expiresAt: new Date(Date.now() + 90 * 86_400_000),
    lastAttemptAt: null,
    failureCount: 0,
    lastError: null,
    issueLog: [],
    dnsOrder: null,
    linkedServers: [{ id: "srv-1", serverName: "a.example.com", tlsPort: 443 }],
    ...over,
  };
}

function render(
  over: Partial<CertificateDetailVM> = {},
  slots: Pick<Partial<CertificateDetailProps>, "dnsPanel" | "actions" | "restore"> = {},
) {
  return CertificateDetail({
    data: vm(over),
    basePath: BASE,
    serverBasePath: SERVER_BASE,
    uncovered: [],
    dnsPanel: slots.dnsPanel ?? null,
    actions: slots.actions ?? null,
    restore: slots.restore,
  });
}

function hasPoller(tree: ReactNode): boolean {
  return collect(tree, (el) => el.type === IssuancePoller).length > 0;
}

function issueLogPanel(
  tree: ReactNode,
): ReactElement<{ live: boolean }> | null {
  const found = collect(tree, (el) => el.type === IssueLogPanel);
  return (found[0] as ReactElement<{ live: boolean }> | undefined) ?? null;
}

describe("인증서 상세 — 자동 새로고침을 실제로 붙이는가", () => {
  it("발급 중에는 폴러를 그린다", () => {
    expect(hasPoller(render({ status: "issuing" }))).toBe(true);
  });

  it("끝난 인증서에는 폴러가 없다 — 있으면 아무도 안 보는 화면이 2초마다 노드를 부른다", () => {
    expect(hasPoller(render())).toBe(false);
  });

  /**
   * TXT 대기는 **사용자가 움직이기 전에는 아무것도 안 바뀌는** 상태다. 여기서
   * 폴러가 돌면 사람이 DNS 를 만지는 몇 분 동안 계속 조회한다.
   */
  it("TXT 대기 중에는 폴러가 없다", () => {
    expect(
      hasPoller(render({ dnsOrder: { phase: "awaiting-txt", records: [] } })),
    ).toBe(false);
  });

  it("verifying 단계에서는 폴러를 그린다", () => {
    expect(hasPoller(render({ dnsOrder: { phase: "verifying" } }))).toBe(true);
  });

  /** 폴러와 「(실시간)」 표시가 **같은 판정**을 써야 한다 — 갈리면 멈춘 로그에 실시간이라고 붙는다. */
  it("발급 로그의 「실시간」 표시가 폴러와 같이 움직인다", () => {
    const live = render({ status: "issuing" });
    expect(hasPoller(live)).toBe(true);
    expect(issueLogPanel(live)?.props.live).toBe(true);

    const done = render({
      issueLog: [{ at: "2026-08-01 00:00:01", zone: "UTC", level: "info", msg: "완료" }],
    });
    expect(hasPoller(done)).toBe(false);
    expect(issueLogPanel(done)?.props.live).toBe(false);
  });

  /** ACME 가 아니면 발급 로그가 아예 없다 — 수동 등록 인증서는 발급 과정이 없다. */
  it("수동 등록 인증서에는 발급 로그 패널이 없다", () => {
    expect(
      issueLogPanel(render({ source: "manual", status: "issuing" })),
    ).toBeNull();
  });
});

describe("인증서 상세 — 링크가 어디로 가는가", () => {
  /**
   * **연결된 서버 링크는 인증서 경로에서 파생하면 안 된다.** `${basePath}/srv-1`
   * 은 존재하지 않는 인증서를 찾고, 로컬 `/reverse-proxy/srv-1` 은 노드를 보다가
   * 게이트웨이 자신의 서버로 새어 나간다.
   */
  it("연결된 서버는 서버 경로로, 「← 인증서 목록」은 인증서 경로로 간다", () => {
    const all = hrefs(render());

    expect(all).toContain(`${SERVER_BASE}/srv-1`);
    expect(all).toContain(BASE);
    expect(all).not.toContain(`${BASE}/srv-1`);
  });
});

describe("인증서 상세 — 쓰기 슬롯", () => {
  /**
   * 슬롯이 트리에 안 들어가면 **로컬 화면의 액션 버튼과 DNS 패널이 통째로
   * 사라진다** — 화면은 멀쩡히 뜨고 타입도 통과한다. Task 7 이 노드 쪽을 채울 때
   * 기대는 것도 이 자리다.
   */
  it("넘긴 DNS 패널과 액션 행을 실제로 그린다", () => {
    const panel = <p data-slot="dns" />;
    const actions = <p data-slot="actions" />;
    const tree = render({}, { dnsPanel: panel, actions });

    const slots = collect(
      tree,
      (el) => el.type === "p" && "data-slot" in (el.props as object),
    );
    expect(slots).toHaveLength(2);
  });

  it("슬롯이 null 이면 아무것도 더 그리지 않는다", () => {
    const slots = collect(
      render(),
      (el) => el.type === "p" && "data-slot" in (el.props as object),
    );
    expect(slots).toHaveLength(0);
  });
});

/**
 * **값이 화면까지 가는가.** 위 검사들은 폴러·슬롯·href 만 본다 — 상태 문구를
 * 원시 enum 으로 흘리거나 실패 횟수를 안 그려도 통과한다. `certificate-list`
 * 쪽의 같은 이름 블록과 짝이다.
 */
describe("인증서 상세 — 값이 화면까지 가는가", () => {
  it("상태·도메인을 라벨에 붙은 값으로 그린다", () => {
    const tree = render({
      status: "awaiting-dns",
      staging: true,
      domains: {
        primary: "a.example.com",
        all: "a.example.com, b.example.com",
        extra: 1,
      },
    });
    const pairs = dlPairs(tree);

    const header = collect(tree, (el) => el.type === "header")[0]!;
    expect(textOf(header)).toContain("TXT 대기");
    expect(textOf(header)).not.toContain("awaiting-dns");
    expect(textOf(header)).toContain("STAGING");
    // 제목은 대표 도메인, 「도메인」 행은 전부 — 둘이 다른 값이라 자리를 갈라 본다.
    expect(pairs["도메인"]).toBe("a.example.com, b.example.com");
    expect(textOf(tree)).toContain("a.example.com");
  });

  /**
   * 발급 로그는 **자식 컴포넌트 안**이라 이 얕은 트리에는 글자로 안 나온다 —
   * 그 대신 패널이 받은 줄을 보고, 패널 자신이 그것을 그리는지는 바로 아래에서 본다.
   */
  it("발급 로그를 이미 화면 표기로 바뀐 줄로 패널에 넘긴다", () => {
    const panel = issueLogPanel(
      render({
        issueLog: [
          { at: "2026-08-29 00:00:01", zone: "UTC", level: "info", msg: "TXT 레코드 발급" },
        ],
      }),
    ) as ReactElement<{ entries: IssueLogLineVM[] }> | null;

    expect(panel?.props.entries).toEqual([
      { at: "2026-08-29 00:00:01", zone: "UTC", level: "info", msg: "TXT 레코드 발급" },
    ]);
  });

  it("패널이 그 줄을 그대로 그린다", () => {
    const panel = IssueLogPanel({
        entries: [
          { at: "2026-08-29 00:00:01", zone: "UTC", level: "info", msg: "TXT 레코드 발급" },
        ],
        live: true,
      });
    expect(panel.type).toBe(CodePane);
    const text = `${textOf(panel.props.title)} ${panel.props.code}`;
    expect(text).toContain("[info]");
    expect(text).toContain("2026-08-29 00:00:01");
    expect(text).toContain("TXT 레코드 발급");
    expect(text).toContain("(실시간)");
  });

  it("로그가 비면 패널이 그렇게 말한다", () => {
    expect(textOf(IssueLogPanel({ entries: [], live: false }))).toContain(
      "아직 로그가 없습니다",
    );
  });

  /** 넷 다 이번에 원소 깊이로 읽게 된 값들이다 — 읽어만 놓고 안 그리면 의미가 없다. */
  it("실패 횟수·마지막 오류·연결 서버 셀을 그린다", () => {
    const tree = render({
      status: "failed",
      failureCount: 17,
      lastError: "acme: challenge failed",
      linkedServers: [
        { id: "srv-1", serverName: "a.example.com", tlsPort: 8443 },
      ],
    });
    const text = textOf(tree);
    const rows = collect(tree, (el) => el.type === "tr").map(textOf);
    expect(rows).toContain("서버포트");
    // 휴대폰에서는 이 이름이 값 앞에 붙는다(「포트 8443」).
    expect(collect(tree, (el) => (el.props as Record<string, unknown>)["data-label"] === "포트").map(textOf)).toEqual(["8443"]);

    // **라벨에 붙여서 본다** — 전체 텍스트에 `toContain("17")` 은 다른 숫자
    // 안에서도 참이 될 수 있다(이 검사가 처음엔 그렇게 통과했다).
    expect(dlPairs(tree)["실패 횟수"]).toBe("17");
    expect(text).toContain("acme: challenge failed");
    expect(collect(tree, (el) => el.type === "h2").map(textOf)).toContain("연결된 서버");
    expect(collect(tree, (el) => el.type === "span" && el.props["data-tag"] === "").map(textOf)).toContain("1개");
    // 표의 두 셀이 한 행에 함께 있다.
    expect(
      rows.some((r) => r.includes("a.example.com") && r.includes("8443")),
    ).toBe(true);
  });

  /** 수동 등록은 ACME 가 아니다 — 마지막 시도·실패 횟수·오류 배너가 통째로 빠진다. */
  it("수동 등록에는 ACME 전용 행과 오류 배너를 그리지 않는다", () => {
    const tree = render({
      source: "manual",
      failureCount: 17,
      lastError: "acme: challenge failed",
    });

    expect(dlPairs(tree)["종류"]).toBe("수동 등록");
    expect(dlPairs(tree)["실패 횟수"]).toBeUndefined();
    expect(textOf(tree)).not.toContain("acme: challenge failed");
  });

  it("연결된 서버가 없으면 안내 문구를 그린다", () => {
    expect(textOf(render({ linkedServers: [] }))).toContain(
      "연결된 서버가 없습니다",
    );
  });

  /** 별칭은 사람이 붙인 이름이라 **제목**이 되고, 대표 도메인은 메타 줄에 남는다. */
  it("별칭이 있으면 제목과 「별칭」 행에 그린다", () => {
    const tree = render({ alias: "운영 API" });

    expect(dlPairs(tree)["별칭"]).toBe("운영 API");
    const heading = collect(tree, (el) => el.type === "h1").map(textOf);
    expect(heading).toEqual(["운영 API"]);
    const header = collect(tree, (el) => el.type === "header")[0]!;
    expect(textOf(header)).toContain("a.example.com");
  });

  it("별칭이 없으면 「별칭」 행이 없고 제목은 대표 도메인이다", () => {
    const tree = render({ alias: null });

    expect(dlPairs(tree)["별칭"]).toBeUndefined();
    expect(collect(tree, (el) => el.type === "h1").map(textOf)).toContain(
      "a.example.com",
    );
  });
});

it("shows the shared ACME account as a wide fact and hides it for older or imported certificates", () => {
  const account = { email: "operator@example.test", ca: "custom" as const,
    directoryHost: "ca.example.test", recordedAt: "2026-03-02T00:00:00.000Z" };
  const tree = render({ acmeAccount: account });
  const fact = collect(tree, (el) => el.type === "div" && "data-wide" in el.props
    && el.props["data-wide"] === "" && textOf(el).includes("ACME 계정"));
  expect(fact).toHaveLength(1);
  expect(renderToStaticMarkup(fact[0]).replace(/<[^>]+>/g, "")).toContain("operator@example.test · 사용자 지정 CA (ca.example.test) · 이 서버에 처음 기록 2026-03-02");
  expect(textOf(fact[0])).not.toContain("함께 씁니다");
  expect(textOf(render()).includes("ACME 계정")).toBe(false);
  expect(textOf(render({ acmeAccount: account, source: "manual" })).includes("ACME 계정")).toBe(false);
});

it("a linked certificate says why 「삭제」 is missing in a wide fact, only where a delete would be (A-27)", () => {
  const actions = <p data-slot="actions" />;
  const linked = [{ id: "s1", serverName: "a.example.com", tlsPort: 443 }, { id: "s2", serverName: "b.example.com", tlsPort: 443 }];
  const text = textOf(render({ linkedServers: linked }, { actions }));
  expect(text).toContain("삭제할 수 없음");
  expect(text).toContain("연결된 서버 2개에서 이 인증서를 빼야 합니다.");
  // no write path, nothing linked, or a held issued certificate (hold actions, no delete): no fact
  expect(textOf(render({ linkedServers: linked })).includes("삭제할 수 없음")).toBe(false);
  expect(textOf(render({ linkedServers: [] }, { actions })).includes("삭제할 수 없음")).toBe(false);
  expect(textOf(render({ linkedServers: linked }, { actions, restore: { holds: [] } as never })).includes("삭제할 수 없음")).toBe(false);
});

it("the status tag does not describe the page's own refresh (A-27)", () => {
  const text = textOf(render({ status: "issuing" }));
  expect(text).toContain("발급 중");
  expect(text).not.toContain("자동 새로고침");
});

it("uses the issued warning and retains the DNS error and remedy", () => {
  const tree = render({ status: "issued", dnsCheckStopped: true, lastError: "이 서버의 DNS에서 주소를 찾지 못했습니다." });
  expect(collect(tree, (el) => "role" in el.props && el.props.role === "status"
    && textOf(el).includes("수동 갱신이 DNS 확인에서 멈췄습니다"))).toHaveLength(1);
  expect(textOf(tree)).toContain("이 서버의 DNS에서 주소를 찾지 못했습니다.");
  expect(textOf(tree)).toContain("공개 DNS와 다르게 답하는 환경이면 「DNS 확인 없이 갱신」을 쓰세요.");
});

it.each([
  ["레코드를 방금 만들었다면 약 2분 뒤에 다시 발급하세요.", "레코드를 방금 만들었다면 약 2분 뒤에 다시 발급하세요."],
  ["레코드를 방금 만들었다면 이 서버의 DNS가 이전의 「없음」 답을 약 2분 더 기억할 수 있습니다.", "기억할 수 있습니다. 그 뒤에 다시 발급하세요."],
])("shows one retry instruction for persisted and current DNS messages", (lastError, guidance) => {
  const tree = render({ status: "failed", dnsCheckStopped: true, stoppedDnsNames: ["a.example.com"], lastError });
  expect(textOf(tree)).toContain(guidance);
  expect(textOf(tree).match(/다시 발급하세요\./g)).toHaveLength(1);
});

it("shows held DNS issue facts, suppresses the old DNS panel, and keeps an issued leaf issued", () => {
  const hold = { id: "hold-1", certificateId: "cert-1", displayName: "a.example.com", kind: "manual_dns",
    mode: null, step: "awaiting-dns", txtNames: ["_acme-challenge.a.example.com"], orphan: false };
  const initial = render({ status: "awaiting-dns", challengeType: "dns-01" }, {
    restore: { holds: [hold], review: true }, dnsPanel: <div>OLD TXT VALUE</div>,
  });
  expect(textOf(initial)).toContain("보류 · 복원 후 확인");
  expect(textOf(initial)).not.toContain("OLD TXT VALUE");
  expect(textOf(initial)).toContain("「새로 발급」으로 다시 발급하세요.");
  expect(dlPairs(initial)["멈춘 작업"]).toBe("발급 · DNS TXT 확인 대기(백업 당시)");
  expect(hasPoller(initial)).toBe(false);

  const issued = render({ challengeType: "dns-01", dnsProvider: "cloudflare" }, {
    restore: { holds: [{ ...hold, kind: "dns_auto", mode: "renew", step: "active" }], review: true },
  });
  expect(textOf(issued)).toContain("발급 완료");
  expect(textOf(issued)).toContain("갱신 보류");
  expect(textOf(issued)).toContain("자동 갱신이 멈춰 있습니다.");
});

it("marks a held certificate with the words the list uses", () => {
  const job = { kind: "http", mode: "renew" as const, step: "active" };
  const cleanup = { ...job, step: "cleanup" };
  const text = (status: "issuing" | "issued", ...holds: HoldView[]) =>
    textOf(render({ status }, { restore: { holds, review: false } }));
  expect(text("issuing", { ...job, mode: "initial" })).toContain(heldLabels.first);
  expect(text("issued", job)).toContain(heldLabels.renew);
  expect(text("issued", cleanup)).toContain(heldLabels.cleanup);
  // One hold that is more than a cleanup makes it a held renewal. The API marks the list the same way.
  expect(text("issued", job, cleanup)).toContain(heldLabels.renew);
  expect(text("issued", job, cleanup)).not.toContain(heldLabels.cleanup);
});

it("names the step of a first issue whose TXT was being checked at the backup", () => {
  const order = { kind: "manual_dns", mode: null, step: "issuing" };
  const tree = render({ status: "issuing", challengeType: "dns-01" }, { restore: { holds: [order], review: false } });
  expect(dlPairs(tree)["멈춘 작업"]).toBe("수동 DNS 주문 · TXT 확인·검증 중(백업 당시)");
  // A step this version does not know still asks to look.
  const unknown = render({ status: "issuing" }, { restore: { holds: [{ ...order, step: "later-step" }], review: false } });
  expect(dlPairs(unknown)["멈춘 작업"]).toBe("수동 DNS 주문 · 단계 확인 필요(백업 당시)");
});

it("tells a reader who cannot clear the hold that an admin has to, and names no button", () => {
  const hold = { kind: "http", mode: "renew" as const, step: "active" };
  const needsAdmin = "관리자의 검토가 필요합니다.";

  const issued = render({}, { restore: { holds: [hold], review: false } });
  expect(textOf(issued)).toContain("백업에서 복원할 때 진행 중이던 갱신이라 멈춰 두었습니다");
  expect(textOf(issued)).toContain(needsAdmin);
  expect(textOf(issued)).toContain("발급 완료");
  expect(textOf(issued)).toContain("갱신 보류");
  expect(dlPairs(issued)["멈춘 작업"]).toBe("갱신 · 처리 중(백업 당시)");
  for (const button of ["보류 풀기", "지금 갱신", "새로 발급"]) expect(textOf(issued)).not.toContain(button);

  // A held first issue is not a running one: nothing changes until an admin acts.
  const initial = render({ status: "issuing" }, { restore: { holds: [{ ...hold, mode: "initial" }], review: false } });
  expect(textOf(initial)).toContain("보류 · 복원 후 확인");
  expect(textOf(initial)).toContain(needsAdmin);
  expect(textOf(initial)).not.toContain("새로 발급");
  expect(hasPoller(initial)).toBe(false);

  const admin = render({}, { restore: { holds: [hold], review: true } });
  expect(textOf(admin)).toContain("보류 풀기");
  expect(textOf(admin)).not.toContain(needsAdmin);
});

it("says that the TXT of a held renewal was being checked, not that the work had ended", () => {
  const job = { kind: "dns_complete", mode: "renew" as const, step: "active" };
  const order = { kind: "manual_dns", mode: null, step: "verifying" };
  const held = (step: string) => dlPairs(render({ challengeType: "dns-01" }, {
    restore: { holds: [job, { ...order, step }], review: false },
  }))["멈춘 작업"];
  expect(held("verifying")).toBe("갱신 · 처리 중(백업 당시), 수동 DNS 주문 · TXT 확인·검증 중(백업 당시)");
  // Work held before this step had a name keeps what was stored.
  expect(held("issued")).toBe("갱신 · 처리 중(백업 당시), 수동 DNS 주문 · TXT 대기(작업은 끝남)(백업 당시)");
});

it("names a held cleanup and a held first issue with the particle that fits", () => {
  const hold = { kind: "http", mode: "initial" as const, step: "cleanup" };
  const cleanup = render({}, { restore: { holds: [hold], review: false } });
  expect(textOf(cleanup)).toContain("백업에서 복원할 때 진행 중이던 정리라 멈춰 두었습니다");
  expect(textOf(cleanup)).toContain("정리 보류");
  expect(dlPairs(cleanup)["멈춘 작업"]).toBe("정리 · 정리 대기(백업 당시)");

  const initial = render({ status: "issuing" }, { restore: { holds: [{ ...hold, step: "active" }], review: false } });
  expect(textOf(initial)).toContain("백업에서 복원할 때 진행 중이던 발급이라 멈춰 두었습니다");
});

it("shows expired manual and ACME certificates alongside coverage", () => {
  const expired = vm({ source: "manual", expiresAt: new Date("2000-01-01T00:00:00Z") });
  const props = { basePath: BASE, serverBasePath: SERVER_BASE, uncovered: ["old.example.test"], dnsPanel: null, actions: null };
  const html = renderToStaticMarkup(CertificateDetail({ ...props, data: expired }));
  expect(html).toContain("만료됨");
  expect(html).toContain("만료된 인증서입니다.");
  expect(html).not.toContain("새 인증서로 교체하세요.");
  const writable = renderToStaticMarkup(CertificateDetail({ ...props, data: expired, actions: <button>인증서 교체</button> }));
  expect(writable).toContain("만료된 인증서입니다. 새 인증서로 교체하세요.");
  expect(html).toContain("커버리지 경고");
  const acme = renderToStaticMarkup(CertificateDetail({ ...props, data: { ...expired, source: "acme" } }));
  expect(acme).toContain("만료됨");
  expect(acme).toContain("만료된 인증서입니다.");
  expect(acme).not.toContain("을 누르세요.");
});

it.each([
  ["http-01", null, "지금 갱신"],
  ["dns-01", "cloudflare", "지금 갱신 (자동)"],
  ["dns-01", null, "갱신 (새 TXT 발급)"],
] as const)("names the visible renewal button for %s (%s)", (challengeType, dnsProvider, label) => {
  const data = vm({ challengeType, dnsProvider, expiresAt: new Date(0) });
  const renewLabel = renewalButtonLabel(data);
  expect(renewLabel).toBe(label);
  expect(textOf(CertificateDetail({
    data, renewLabel, basePath: BASE, serverBasePath: SERVER_BASE, uncovered: [], dnsPanel: null, actions: null,
  }))).toContain(`만료된 인증서입니다. 「${label}」을 누르세요.`);
});

it("keeps the renewal state and STAGING when the certificate expires", () => {
  const data = vm({ expiresAt: new Date(0), staging: true, renewalPhase: "retrying" });
  const tree = render(data);
  expect(renewalButtonLabel(data)).toBeUndefined();
  expect(textOf(tree)).toContain("만료됨 · STAGING");
  expect(hasPoller(tree)).toBe(true);
});

it.each([null, { phase: "verifying" }] as const)("says that a first issue is being stopped (order: %j)", (dnsOrder) => {
  const tree = render({ status: "issuing", renewalPhase: "stopping", dnsOrder, staging: true, issuedAt: null, expiresAt: null });
  const text = textOf(tree);
  expect(text).toContain("발급 중단 중 · STAGING");
  expect(text).not.toMatch(/발급 중(?!단)|TXT 확인·검증 중|갱신 중단 중/);
  expect(hasPoller(tree)).toBe(true);
});

/** The props of every element of one shared component, which `collect` expands and does not hand out. */
function propsOf(node: ReactNode, type: unknown): Record<string, unknown>[] {
  if (Array.isArray(node)) return node.flatMap((child) => propsOf(child as ReactNode, type));
  if (!isValidElement(node)) return [];
  const el = node as AnyElement;
  if (el.type === type) return [el.props as Record<string, unknown>];
  return propsOf(EXPAND.has(el.type) ? expand(el) : el.props.children ?? null, type);
}
/** Tone and text of the badges beside the title, in their order. */
const badges = (tree: ReactNode) => propsOf(propsOf(tree, PageHeader)[0]!.status as ReactNode, StatusBadge)
  .map(({ tone, children }) => [tone, children]);
/** Tone and title of the banners, in their order. */
const banners = (tree: ReactNode) => propsOf(tree, Banner).map(({ tone, title }) => [tone, title]);

const REASON = "인증기관이 발급을 거절했습니다.";
const failedIssue: Partial<CertificateDetailVM> = {
  status: "failed", firstIssue: true, issuedAt: null, expiresAt: null, lastError: REASON, linkedServers: [],
};
const NOTICE = "Cloudflare의 TXT 레코드를 아직 지우지 못했습니다";
const STOPPED_RENEWAL = "자동으로 다시 적용하지 않아 nginx가 이전 인증서를 계속 쓸 수 있습니다.";

it("shows only the stop while the job of a failed first issue has yet to end", () => {
  const tree = render({ ...failedIssue, renewalPhase: "stopping" });
  expect(badges(tree)).toEqual([["info", "발급 중단 중"]]);
  expect(hasPoller(tree)).toBe(true);
});

it("shows the cleanup beside a failed first issue, and its reason", () => {
  const tree = render({ ...failedIssue, renewalPhase: "cleaning" });
  expect(badges(tree)).toEqual([["error", "실패"], ["info", "발급 정리 중"]]);
  expect(textOf(tree)).not.toContain(NOTICE);
  expect(propsOf(tree, Banner)).toEqual([{ tone: "error", title: "마지막 발급/갱신 실패", output: REASON }]);
  const [poller] = collect(tree, (el) => el.type === IssuancePoller);
  expect(poller!.props).toMatchObject({ delay: 2_000, slowAfter: 60_000 });
});

it("says before the reason that the TXT record is still at Cloudflare", () => {
  const failing = { ...failedIssue, renewalPhase: "cleaning", txtCleanupFailing: true } as const;
  expect(banners(render(failing))).toEqual([["warning", NOTICE], ["error", "마지막 발급/갱신 실패"]]);
  expect(textOf(render(failing))).toContain("30초마다 다시 시도합니다. Cloudflare가 응답하지 않으면 하루쯤 걸릴 수 있습니다. 바로 발급하려면 새 인증서를 HTTP-01이나 수동 TXT로 만드세요.");
  expect(banners(render({ ...failing, lastError: null }))).toEqual([["warning", NOTICE]]);
});

it("stops refreshing once the cleanup of a failed first issue has ended", () => {
  const tree = render({ ...failedIssue, firstIssue: false, txtCleanupFailing: false });
  expect(badges(tree)).toEqual([["error", "실패"]]);
  expect(hasPoller(tree)).toBe(false);
  expect(banners(tree)).toEqual([["error", "마지막 발급/갱신 실패"]]);
});

it.each([
  ["applying", "발급 적용 중", "갱신 적용 중"], ["retrying", "발급 적용 재시도 중", "갱신 적용 재시도 중"],
  ["cleaning", "발급 정리 중", "갱신 정리 중"],
] as const)("names %s after the job and offers no renewal meanwhile", (renewalPhase, first, renewal) => {
  for (const [firstIssue, label, other] of [[true, first, renewal], [false, renewal, first]] as const) {
    const text = textOf(render({ renewalPhase, firstIssue }));
    expect(text).toContain("발급 완료");
    expect(text).toContain(label);
    expect(text).not.toContain(other);
    expect(renewalButtonLabel(vm({ renewalPhase, firstIssue }))).toBeUndefined();
  }
});

it("names a replaced file nginx has not taken, with the reason, and never a renewal", () => {
  const uploaded = { source: "manual", status: "issued", lastError: REASON } as const;
  const waiting = render({ ...uploaded, renewalPhase: "retrying", firstIssue: false, afterIssue: "apply", afterIssueMode: "replace" });
  expect(textOf(waiting)).toContain("교체 적용 재시도 중");
  expect(textOf(waiting)).not.toContain("갱신 적용 재시도 중");
  expect(propsOf(waiting, Banner)).toEqual([
    { tone: "warning", title: "교체한 인증서를 nginx에 적용하지 못했습니다. 다시 적용합니다.", output: REASON },
  ]);
  // A node sends the error alone. Its page gets no new mark.
  expect(propsOf(render(uploaded), Banner)).toEqual([]);
});

it("puts the header's actions and the TXT panel under one keeper of a refused stop", () => {
  const tree = render({}, { actions: <i data-tag="actions" />, dnsPanel: <i data-tag="panel" /> });
  const [scope] = collect(tree, (el) => el.type === StopRefusalScope);
  expect(collect(scope, (el) => el.type === "i").map((el) => el.props["data-tag"])).toEqual(["actions", "panel"]);
});

it("keeps 「발급 중」 and the TXT check until a stop is accepted", () => {
  expect(textOf(render({ status: "issuing", dnsOrder: { phase: "verifying" } }))).toContain("발급 중 · TXT 확인·검증 중");
});

it.each([
  ["applying", 2_000, undefined], ["running", 2_000, undefined],
  ["cleaning", 2_000, 60_000], ["retrying", 30_000, undefined],
] as const)("refreshes the renewal phase %s every %s ms and slows down after %s", (renewalPhase, delay, slowAfter) => {
  const [poller] = collect(render({ renewalPhase }), (el) => el.type === IssuancePoller);
  expect(poller!.props).toMatchObject({ delay, slowAfter });
});

it.each([
  [0, "만료됨"], [1, "만료 1일 전"], [29 * 86_400_000, "만료 29일 전"], [29 * 86_400_000 + 1, "만료 30일 전"],
  [30 * 86_400_000, "만료 30일 전"], [30 * 86_400_000 + 1, "발급 완료"], [null, "발급 완료"],
] as const)("shows the validity status for %s ms remaining", (remaining, expected) => {
  const now = 1_800_000_000_000;
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    expect(textOf(render({ expiresAt: remaining === null ? null : new Date(now + remaining) }))).toContain(expected);
  } finally {
    clock.mockRestore();
  }
});

it.each([
  ["apply", "인증서를 발급했지만 nginx 적용에 실패했습니다. 다시 적용합니다."],
  ["not-applied", "인증서를 발급했지만 nginx 적용에 실패했습니다."],
  ["cleanup", "인증서를 발급했고, 남은 정리를 다시 시도합니다."],
  ["txt-left", "인증서 발급 후 Cloudflare TXT 레코드를 지우지 못했습니다"],
] as const)("does not call the work after a successful issue (%s) a failed issue", (afterIssue, title) => {
  const issued = { ...failedIssue, status: "issued", lastError: REASON } as const;
  expect(propsOf(render({ ...issued, afterIssue }), Banner)).toEqual([{ tone: "warning", title, output: REASON }]);
  // A real failure, and a node that does not send the field.
  for (const none of [null, undefined]) {
    expect(propsOf(render({ ...issued, afterIssue: none }), Banner)).toEqual([{ tone: "error", title: "마지막 발급/갱신 실패", output: REASON }]);
  }
});

it.each([
  ["apply", "renew", "인증서를 갱신했지만 nginx 적용에 실패했습니다. 다시 적용합니다."],
  ["not-applied", "renew", "인증서를 갱신했지만 nginx 적용에 실패했습니다."],
  ["apply", "initial", "인증서를 발급했지만 nginx 적용에 실패했습니다. 다시 적용합니다."],
  ["not-applied", "initial", "인증서를 발급했지만 nginx 적용에 실패했습니다."],
  // The job is no longer known.
  ["not-applied", null, "인증서를 발급했지만 nginx 적용에 실패했습니다."],
  ["cleanup", null, "인증서를 발급했고, 남은 정리를 다시 시도합니다."],
  ["txt-left", null, "인증서 발급 후 Cloudflare TXT 레코드를 지우지 못했습니다"],
] as const)("names a certificate nginx has not taken (%s) after its job (%s)", (afterIssue, afterIssueMode, title) => {
  const tree = render({ ...failedIssue, status: "issued", lastError: REASON, afterIssue, afterIssueMode });
  // Only after a stopped renewal is there an earlier certificate that nginx goes on using.
  const children = afterIssue === "not-applied" && afterIssueMode === "renew" ? STOPPED_RENEWAL : undefined;
  expect(propsOf(tree, Banner)).toEqual([{ tone: "warning", title, output: REASON, children }]);
});

it.each([
  ["http-01", null, "지금 갱신"],
  ["dns-01", "cloudflare", "지금 갱신 (자동)"],
  ["dns-01", null, "갱신 (새 TXT 발급)"],
] as const)("names the button that tries again after a stopped renewal for %s (%s)", (challengeType, dnsProvider, label) => {
  const data = vm({ challengeType, dnsProvider, lastError: REASON, afterIssue: "not-applied", afterIssueMode: "renew" });
  const shown = (over: Partial<CertificateDetailVM>, canWrite = true) => {
    const now = { ...data, ...over };
    return propsOf(CertificateDetail({
      data: now, renewLabel: canWrite ? renewalButtonLabel(now) : undefined,
      basePath: BASE, serverBasePath: SERVER_BASE, uncovered: [], dnsPanel: null, actions: null,
    }), Banner).map((banner) => banner.children);
  };
  expect(shown({})).toEqual([`${STOPPED_RENEWAL} 「${label}」을 누르면 다시 시도합니다.`]);
  // A viewer has no such button, and nobody has it until the stopped job has ended.
  expect(shown({}, false)).toEqual([STOPPED_RENEWAL]);
  expect(shown({ renewalPhase: "cleaning" })).toEqual([STOPPED_RENEWAL]);
});
