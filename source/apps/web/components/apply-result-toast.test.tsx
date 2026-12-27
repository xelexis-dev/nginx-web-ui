import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import type { ApplyBarResult } from "./apply-bar";
import { applyResultToast } from "./apply-bar";
import { CloseAfterSuccess, useReviewAction } from "./apply-dialog";
import { NodeErrorCard, type NodeErrorCardProps } from "./node-error";

const hooks = vi.hoisted(() => ({
  result: null as ApplyBarResult | null,
  ref: { current: null as ApplyBarResult | null },
  toast: vi.fn(),
  role: null as string | null,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useActionState: () => [hooks.result, () => {}, false],
  useRef: () => hooks.ref,
  // The only context read here is the shell's role.
  useContext: () => hooks.role,
  useEffect: (fn: () => void) => fn(),
}));
vi.mock("./notifications/toast-provider", () => ({
  useToast: () => ({ toast: hooks.toast }),
}));
vi.mock("@/lib/use-api-action", () => ({
  useApiAction: (action: unknown) => action,
}));
beforeEach(() => {
  hooks.result = null;
  hooks.ref.current = null;
  hooks.role = null;
  hooks.toast.mockClear();
});
const output = "nginx: [emerg] bad directive\nnginx: test failed";
it.each([
  [{ ok: true, output }, "success", "nginx -t 통과, reload 완료", false],
  [
    {
      ok: true,
      output:
        "nginx: test is successful\n\n새 변경을 적용하지 못한 설정 1개:\n- 리버스 프록시 a.test: nginx -t 실패",
    },
    "warning",
    "일부 설정을 적용하지 못했습니다",
    true,
  ],
  [
    {
      ok: true,
      output:
        "nginx: test is successful\n\n적용에서 제외한 설정 2개 — 이 항목들은 지금 동작하지 않습니다:\n- stream 1: 포트 충돌",
    },
    "warning",
    "일부 설정을 적용하지 못했습니다",
    true,
  ],
  [
    { ok: false, output },
    "error",
    "적용 실패 — nginx -t 실패 (변경 사항은 롤백됨)",
    true,
  ],
  [{ ok: false, error: "연결 실패" }, "error", "연결 실패", true],
] as const)(
  "maps result %j to a toast",
  (result, severity, title, persistent) => {
    expect(applyResultToast(result)).toMatchObject({
      key: "apply-result",
      severity,
      title,
      persistent,
    });
    expect(applyResultToast(result).output).toBe(
      "output" in result ? result.output : undefined,
    );
  },
);
const failures: NodeErrorCardProps["failure"][] = [
  { kind: "unreachable", message: output },
  { kind: "unauthorized", message: "끊김" },
  { kind: "forbidden", message: "권한 없음" },
  { kind: "version_mismatch", message: "버전", nodeVersion: "1.0.0" },
  { kind: "too_old", message: "이전 버전" },
  { kind: "not_found", message: "없음" },
  { kind: "node_error", message: "오류" },
  { kind: "conflict", message: "충돌" },
  { kind: "rate_limited", message: "너무 많은 요청" },
  { kind: "domain_failure", message: output },
];
it.each(failures)("shares card title/body/action for $kind", (failure) => {
  const nodeError = {
    failure,
    nodeId: "n",
    retryHref: "/retry",
    listHref: "/list",
  };
  const toast = applyResultToast({ ok: false, nodeError });
  const html = renderToStaticMarkup(<NodeErrorCard {...nodeError} command="apply" />);
  expect(html).toContain(toast.title);
  if (toast.body) expect(html).toContain(toast.body);
  if (failure.kind === "domain_failure") {
    expect(toast.output).toBe(failure.message);
    expect(toast.body).toBeUndefined();
  } else expect(toast.output).toBeUndefined();
  if (toast.link) {
    expect(html).toContain(`href="${toast.link}"`);
    expect(html).toContain(toast.linkLabel);
  }
});
it("closes once for each success, also on rerender/reopen, and says nothing itself", () => {
  const close = vi.fn();
  const renderResult = () => {
    CloseAfterSuccess({ result: hooks.result, onSuccess: close });
  };
  renderResult();
  hooks.result = { ok: false, output };
  renderResult();
  expect(close).not.toHaveBeenCalled();
  hooks.result = { ok: true };
  renderResult();
  renderResult();
  expect(close).toHaveBeenCalledTimes(1);
  hooks.result = { ok: true };
  renderResult();
  expect(close).toHaveBeenCalledTimes(2);
  // Every end was said when its answer came.
  expect(hooks.toast).not.toHaveBeenCalled();
});

// The page drawn again after an apply may have no dialog any more, so no render may be needed to say its end.
it.each<[string, ApplyBarResult]>([
  ["failure", { ok: false, output }],
  ["success", { ok: true, output: "nginx: test is successful" }],
  ["partial success", { ok: true, output: "nginx: test is successful\n\n적용에서 제외한 설정 1개" }],
])("says every %s once with its answer, without a render", async (_, first) => {
  let answer = first;
  const send = useReviewAction(async () => answer);
  const form = new FormData();
  expect(await send(null, form)).toBe(answer);
  expect(hooks.toast).toHaveBeenCalledExactlyOnceWith(applyResultToast(answer));
  answer = { ...first };
  await send(first, form);
  expect(hooks.toast).toHaveBeenCalledTimes(2);
  // No new result: the hook hands the old state back, for example on the way to the sign-in page.
  await send(answer, form);
  expect(hooks.toast).toHaveBeenCalledTimes(2);
});

it("does not claim rollback for a node validation error", () => {
  const toast = applyResultToast({
    ok: false,
    nodeError: {
      nodeId: "n",
      retryHref: "/retry",
      listHref: "/list",
      failure: { kind: "validation", message: "입력 오류", fieldErrors: {} },
    },
  });
  expect(toast.title).toBe("입력 오류");
});

it.each([["admin", "/nodes/n/edit", "연결 설정"], ["editor", "/nodes", "노드 목록으로"]])("offers %s a way out of a cut connection that opens", async (role, link, linkLabel) => {
  hooks.role = role;
  const result: ApplyBarResult = { ok: false, nodeError: { nodeId: "n", retryHref: "/retry", listHref: "/list", failure: { kind: "unauthorized", message: "끊김" } } };
  await useReviewAction(async () => result)(null, new FormData());
  expect(hooks.toast.mock.calls[0]![0]).toMatchObject({ title: "이 노드가 연결을 끊었습니다", link, linkLabel });
});

it("says that nothing was applied when the preparation ran out of time", () => {
  const text = "30초 안에 적용 준비를 마치지 못했습니다. nginx 설정은 그대로입니다.\n주소 확인이 오래 걸린 이름: api.example.com, img.example.com\nDNS 응답을 확인한 뒤 다시 적용하세요.";
  expect(applyResultToast({ ok: false, output: text, notStarted: "timeout" })).toEqual({
    key: "apply-result", severity: "error", persistent: true, title: "설정을 적용하지 않았습니다", body: text,
  });
});

it.each([
  "nginx 프로세스를 확인하지 못해 설정을 적용하지 않았습니다. 잠시 후 다시 시도하세요.",
  "설정 보관 공간이 부족해 적용하지 않았습니다. 현재 설정은 그대로입니다. 디스크 공간을 확보한 뒤 다시 시도하세요.",
])("does not speak of nginx -t or a rollback over a refusal that never started: %s", (text) => {
  expect(applyResultToast({ ok: false, output: text, notStarted: "refused" })).toEqual({
    key: "apply-result", severity: "error", persistent: true, title: "설정을 적용하지 않았습니다", body: text,
  });
});

it("keeps the title of an apply that nginx -t refused", () => {
  expect(applyResultToast({ ok: false, output: "nginx: [emerg] fixture" })).toEqual({
    key: "apply-result", severity: "error", persistent: true, title: "적용 실패 — nginx -t 실패 (변경 사항은 롤백됨)", output: "nginx: [emerg] fixture",
  });
});

const nodeApply = (message: string, outcome?: NodeErrorCardProps["outcome"]) =>
  applyResultToast({
    ok: false,
    error: message,
    nodeError: { nodeId: "n", retryHref: "/retry", listHref: "/list", failure: { kind: "conflict", message }, outcome },
  });

it("says the same for a node whose preparation ran out of time, without a link", () => {
  const text = "30초 안에 적용 준비를 마치지 못했습니다. nginx 설정은 그대로입니다.\n잠시 후 다시 시도하세요.";
  expect(nodeApply(text, "not_started")).toEqual({
    key: "apply-result", severity: "error", persistent: true, title: "설정을 적용하지 않았습니다", body: text,
  });
});

// What the reader is told after an apply that a node may have done. What provably did not happen is not among it.
it.each<[string, NodeErrorCardProps["failure"], NodeErrorCardProps["outcome"], boolean]>([
  ["its answer got lost", { kind: "unreachable", message: "노드 요청 시간이 초과되었습니다." }, undefined, true],
  ["the node does not know its end", { kind: "node_error", message: "설정 적용 결과를 아직 확인하지 못했습니다." }, "unconfirmed", true],
  ["it never left", { kind: "unreachable", message: "노드 요청 시간이 초과되었습니다." }, "not_sent", false],
  ["the node failed", { kind: "node_error", message: "오류" }, undefined, false],
])("says that the end of an apply is unknown only where it is: %s", (_, failure, outcome, unknown) => {
  const toast = applyResultToast({
    ok: false, nodeError: { nodeId: "n", retryHref: "/retry", listHref: "/list", failure, outcome },
  });
  if (unknown) expect(toast).toEqual({
    key: "apply-result", severity: "error", persistent: true, title: "적용 결과를 확인할 수 없습니다",
    body: "노드에서 이미 처리됐을 수 있습니다. 적용 기록에서 결과를 먼저 확인하세요.",
    link: "/nodes/n/history", linkLabel: "적용 이력",
  });
  else expect(toast.title).toBe(failure.kind === "unreachable" ? "노드에 연결할 수 없습니다" : "노드에서 오류가 발생했습니다");
});

it.each([undefined, "not_sent"] as const)("keeps the message of a waiting node as the title for outcome %s", (outcome) => {
  const waiting = "설정 적용 대기가 30초를 넘었습니다. 잠시 후 다시 시도하세요.";
  expect(nodeApply(waiting, outcome)).toEqual({
    key: "apply-result", severity: "error", persistent: true, title: waiting,
  });
});
