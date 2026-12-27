import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import {
  Banner,
  CodePane,
  Modal,
  Select,
  Combobox,
  StatusBadge,
  StatusDot,
  KpiRow,
  Facts,
  EmptyState,
  Surface,
} from "@repo/ui";
import { ConfirmDialog } from "../../../packages/ui/src/confirm-dialog";

it("keeps error alerts, explicit roles, raw output escaping and action labels", () => {
  const html = renderToStaticMarkup(
    <Banner
      tone="error"
      title="검사 실패"
      data-wide
      output={"<nginx>\nline 2"}
      action={<button>다시 검사</button>}
      onDismiss={() => {}}
    >
      설정을 확인하세요.
    </Banner>,
  );
  expect(html).toMatch(/^<div[^>]*data-wide=""[^>]*role="alert"/);
  expect(html).toContain("&lt;nginx&gt;\nline 2");
  expect(html).toMatch(/bannerBody[^"]*"[^>]*>[\s\S]*?<\/pre><div class="[^"]*bannerAction[^"]*"><button>다시 검사<\/button><\/div><\/div>/);
  expect(html).toContain('aria-label="알림 닫기"');
  expect(
    renderToStaticMarkup(<Banner tone="error" title="실패" role="alert" />),
  ).toContain('role="alert"');
});
it("allows hiding or overriding the decorative tone icon", () => {
  expect(
    renderToStaticMarkup(<Banner tone="info" title="안내" icon={false} />),
  ).not.toContain("<svg");
  expect(
    renderToStaticMarkup(<Banner tone="info" title="안내" icon="check" />),
  ).toContain('aria-hidden="true"');
});
it("code previews retain escaped text, copy opt-out and error semantics", () => {
  const html = renderToStaticMarkup(
    <CodePane title="설정" code={"<upstream>\nlisten 80;"} copyLabel={false} />,
  );
  expect(html).toContain("&lt;upstream&gt;\n");
  expect(html).toContain("listen 80;");
  expect(html.match(/aria-hidden="true">[12]<\/span>/g)).toHaveLength(2);
  expect(html).not.toContain("<button");
  const error = renderToStaticMarkup(
    <CodePane title="설정" code="hidden" error="미리보기 실패" />,
  );
  expect(error).toContain('role="alert"');
  expect(error).not.toContain("hidden");
});
it("Modal labels its native dialog and links an optional description", () => {
  const html = renderToStaticMarkup(
    <Modal open title="확인" description="내용 확인" onClose={() => {}}>
      <button>본문</button>
    </Modal>,
  );
  expect(html).toContain("<dialog");
  const id = html.match(/aria-describedby="([^"]+)"/)?.[1];
  expect(id).toBeTruthy();
  expect(html).toContain('id="' + id + '"');
  expect(html).toContain('aria-label="닫기"');
  expect(html.match(/<svg\b/g)).toHaveLength(1);
  expect(html).not.toContain('data-tone="warning"');
  expect(html).not.toContain('data-tone="danger"');
  expect(
    renderToStaticMarkup(
      <Modal open={false} title="안내" onClose={() => {}}>
        본문
      </Modal>,
    ),
  ).not.toContain("aria-describedby");
});
it.each([false, true])(
  "ConfirmDialog preserves the target and controlled busy state (%s)",
  (pending) => {
    const html = renderToStaticMarkup(
      <ConfirmDialog
        open
        title="서버 삭제"
        description="되돌릴 수 없습니다."
        target="<서울 운영>"
        confirmLabel="삭제"
        pending={pending}
        onClose={() => {}}
        onConfirm={() => {}}
      />,
    );
    expect(html).toContain("&lt;서울 운영&gt;");
    expect(html).toContain('data-tone="danger"');
    expect(html).toContain("취소");
    expect(html).toContain("처리 중…");
    expect(html).toContain("삭제");
    expect(html.includes('data-pending="true"')).toBe(pending);
    expect(html.includes('aria-busy="true"')).toBe(pending);
    expect(/<button[^>]*disabled/.test(html)).toBe(pending);
  },
);

it("uses the custom pending label only while confirmation is pending", () => {
  const props = {
    open: true,
    title: "토큰 해지",
    description: "되돌릴 수 없습니다.",
    confirmLabel: "해지 확인",
    pendingLabel: "해지 중…",
    onClose: () => {},
    onConfirm: () => {},
  };
  // Both labels are always in the markup (the idle one reserves the width); data-pending picks the visible one.
  const pending = renderToStaticMarkup(<ConfirmDialog {...props} pending />);
  expect(pending).toMatch(/data-pending="true"><span[^>]*>해지 확인<\/span><span[^>]*><svg[^]*?<\/svg>해지 중…<\/span>/);
  expect(pending).not.toContain("처리 중…");
  const idle = renderToStaticMarkup(<ConfirmDialog {...props} />);
  expect(idle).toContain("해지 확인");
  expect(idle).not.toContain("data-pending");
});

it("centres the EmptyState and its action by default", () => {
  const html = renderToStaticMarkup(
    <EmptyState title="비어 있음" description="비어 있습니다." action={<button>만들기</button>} />,
  );
  expect(html).toContain('data-align="center"');
  expect(html).toContain("<button>만들기</button>");
});

it("keeps explicit polite errors and non-error status roles", () => {
  expect(
    renderToStaticMarkup(<Banner tone="error" title="실패" role="status" />),
  ).toContain('role="status"');
  expect(renderToStaticMarkup(<Banner tone="info" title="안내" />)).toContain(
    'role="status"',
  );
});
it("a one-line info alert has no title paragraph", () => {
  const html = renderToStaticMarkup(<Banner tone="info" title="안내" />);
  expect(html).toContain("안내");
  expect(html).not.toMatch(/<p(?:\s|>)/);
});
it("preserves native form values for both dropdowns", () => {
  const html = renderToStaticMarkup(
    <form>
      <Select
        name="protocol"
        id="protocol-select"
        defaultValue="udp"
        options={[{ value: "udp", label: "UDP" }]}
      />
      <Combobox
        name="header"
        value="X-Custom"
        options={[]}
        onChange={() => {}}
      />
    </form>,
  );
  expect(html).toMatch(
    /type="hidden" name="protocol" value="udp"\/><button[^>]*id="protocol-select"[^>]*role="combobox"/,
  );
  expect(html).toMatch(/<input[^>]*name="header"[^>]*value="X-Custom"/);
});
it("keeps status meaning in labels, decorative shapes and tag attributes", () => {
  const status = renderToStaticMarkup(
    <StatusBadge tone="warning">주의</StatusBadge>,
  );
  expect(status).toContain("주의");
  expect(status).toContain('aria-hidden="true"');
  expect(status).not.toContain("data-tag");
  expect(
    renderToStaticMarkup(
      <StatusBadge tone="info" dot={false}>
        v2
      </StatusBadge>,
    ),
  ).toContain('data-tag=""');
  expect(renderToStaticMarkup(<StatusDot tone="error" />)).toContain(
    'data-size="8"',
  );
});
it("retains all data and dl semantics for readouts and facts", () => {
  const html = renderToStaticMarkup(
    <>
      <KpiRow
        label="연결"
        items={[{ label: "연결 수", value: "1,284", note: "현재" }]}
      />
      <Facts items={[{ term: "대상", value: "<server>", wide: true }]} />
    </>,
  );
  expect(html.match(/<dl/g)).toHaveLength(2);
  expect(html).toContain('aria-label="연결"');
  for (const text of ["연결 수", "1,284", "현재", "대상", "&lt;server&gt;"])
    expect(html).toContain(text);
  expect(html).toContain('data-wide=""');
});

it.each(["warning", "danger"] as const)(
  "Modal opts into a decorative %s icon",
  (icon) => {
    const html = renderToStaticMarkup(
      <Modal open title="확인" icon={icon} onClose={() => {}}>
        내용
      </Modal>,
    );
    expect(html).toContain(`data-tone="${icon}"`);
    expect(html.match(/<svg\b/g)).toHaveLength(2);
    expect(html).toContain('aria-hidden="true"');
  },
);

it("keeps plain surfaces by default and opts boxed sections into flush bodies and a separate foot", () => {
  const plain = renderToStaticMarkup(<Surface title="기본">본문</Surface>);
  expect(plain).not.toContain('data-variant="boxed"');
  expect(plain).not.toContain('data-flush');
  const boxed = renderToStaticMarkup(<Surface variant="boxed" flush title="구성" actions={<a href="/metrics">접속 지표</a>} footer={<a href="/history">마지막 적용</a>}>본문</Surface>);
  expect(boxed).toContain('data-variant="boxed"');
  expect(boxed).toContain('data-flush=""');
  expect(boxed).toMatch(/본문<\/div><div[^>]*><a href="\/history">마지막 적용<\/a><\/div><\/section>/);
});
it("KpiRow marks text values with a length bucket for the size steps", () => {
  const values = ["312", "1,284", "123,456,789", "1,234,567,890", "18,420,771,204.5 GB"];
  const html = renderToStaticMarkup(
    <KpiRow label="연결" items={[...values.map((value) => ({ label: value, value })), { label: "숫자", value: 1234 }, { label: "노드", value: <b>상태</b> }]} />,
  );
  expect([...html.matchAll(/class="[^"]*kpiValue[^"]*"( data-len="(\w+)")?/g)].map((m) => m[2] ?? "-")).toEqual(["-", "s", "m", "l", "xl", "s", "-"]);
  expect(html).not.toContain("--value-chars");
});
it.each([undefined, true, false])("KpiRow outer rules are opt-out (%s)", (ruled) => {
  const html = renderToStaticMarkup(<KpiRow ruled={ruled} label="연결" columns={2} items={[{label: "활성", value: 1}, {label: "대기", value: 0}]} />);
  expect(html.includes('data-ruled="false"')).toBe(ruled === false);
  expect(html).toContain('aria-label="연결"');
  expect(html).toContain('data-columns="2"');
  expect(html.match(/<dt>/g)).toHaveLength(2);
});

it("marks the whole last row of two-column Facts, counting wide items as full rows", () => {
  const rows = (items: { term: string; value: string; wide?: boolean }[], columns: 1 | 2 = 2) =>
    [...renderToStaticMarkup(<Facts columns={columns} items={items} />).matchAll(/<div[^>]*?(data-last-row="")?><dt>([^<]*)</g)]
      .filter((match) => match[1])
      .map((match) => match[2]);
  const item = (term: string, wide?: boolean) => ({ term, value: term, wide });
  expect(rows([item("a"), item("b")])).toEqual(["a", "b"]);
  expect(rows([item("a"), item("b"), item("c")])).toEqual(["c"]);
  expect(rows([item("w", true), item("a"), item("b"), item("c")])).toEqual(["c"]);
  expect(rows([item("a"), item("w", true), item("b"), item("c")])).toEqual(["b", "c"]);
  expect(rows([item("a"), item("b"), item("w", true)])).toEqual(["w"]);
  expect(rows([item("a"), item("w", true)])).toEqual(["w"]);
  expect(rows([item("a"), item("b")], 1)).toEqual([]);
});
