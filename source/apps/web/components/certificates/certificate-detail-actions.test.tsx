import { beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Banner, Button, ConfirmDialog, Tr } from "@repo/ui";
import { NodeErrorCard } from "@/components/node-error";
import type { NodeActionState } from "@/lib/node-action-state";
import { CancelIssuanceButton } from "./cancel-button";
import { DnsChallengePanel } from "./dns-challenge-panel";
import { RestoreHoldActions, type RestoreHold } from "./restore-hold-actions";
import { CertificateDetailActions, type CertificateDetailActionsProps } from "./certificate-detail-actions";

const hooks = vi.hoisted(() => ({
  // One place per hook call of a render, as in React.
  states: [] as { value: unknown }[], refs: [] as { current: unknown }[], cursor: 0, pending: false,
  refusal: null as { message: string | null; tell: (message: string | null) => void } | null,
  // What each action answered, by its id; the others have not run.
  answers: {} as Record<string, NodeActionState>,
}));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useActionState: (action: { id: string }) => [hooks.answers[action.id] ?? { ok: false }, vi.fn(), hooks.pending],
  useState: (initial: unknown) => {
    const place = hooks.states[hooks.cursor++] ??= { value: initial };
    return [place.value, (value: unknown) => { place.value = value; }];
  },
  useContext: () => hooks.refusal,
  useRef: (value: unknown) => hooks.refs[hooks.cursor++] ?? (hooks.refs[hooks.cursor - 1] = { current: value }),
}));
vi.mock("@/lib/use-api-action", () => ({ useApiAction: (action: unknown) => action }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
const props: CertificateDetailActionsProps = {
  id: "cert-1", targetName: "api.example.test", cancelPath: "/cancel", editHref: "/edit", replaceHref: "/replace",
  status: "issued", linkedCount: 0, source: "manual", challengeType: "http-01", dnsVerifying: false,
  retryAction: { id: "certificates.retryCertificate", args: [] }, renewAction: { id: "certificates.renewCertificate", args: [] },
  renewDnsAction: { id: "certificates.renewDnsCertificate", args: [] }, deleteAction: { id: "certificates.deleteCertificate", args: [] },
};
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement(node)) return [];
  const element = node as ReactElement<Record<string, unknown>>;
  return [element, ...elements(element.props.children as ReactNode)];
}
function render(over: Partial<CertificateDetailActionsProps> = {}) {
  hooks.cursor = 0;
  const tree = elements(CertificateDetailActions({ ...props, ...over }));
  return { form: tree.find((element) => element.type === "form")!, dialog: tree.find((element) => element.type === ConfirmDialog)! };
}
const submit = (form: ReactElement<Record<string, unknown>>) => {
  const event = { preventDefault: vi.fn() };
  (form.props.onSubmit as (event: unknown) => void)(event);
  return event.preventDefault;
};
beforeEach(() => { hooks.states = []; hooks.refs = []; hooks.pending = false; hooks.refusal = null; hooks.answers = {}; });
describe("certificate delete confirmation", () => {
  it("cancel never submits; confirmation resubmits the same native form exactly once", () => {
    let view = render();
    expect(submit(view.form)).toHaveBeenCalledOnce();
    view = render();
    expect(view.dialog.props.open).toBe(true);
    (view.dialog.props.onClose as () => void)();
    expect(render().dialog.props.open).toBe(false);
    submit(view.form);
    view = render();
    // The answer counts inside this call and not after it.
    const requestSubmit = vi.fn(() => expect(submit(render().form)).not.toHaveBeenCalled());
    hooks.refs[0]!.current = { requestSubmit };
    (view.dialog.props.onConfirm as () => void)();
    expect(requestSubmit).toHaveBeenCalledOnce();
    expect(submit(render().form)).toHaveBeenCalledOnce();
  });
  it.each([{ linkedCount: 1 }, { id: "cert-2" }, { pending: true }])("refuses changed authority or pending: %j", (over) => {
    submit(render().form);
    hooks.pending = "pending" in over;
    const view = render(over);
    const requestSubmit = vi.fn();
    hooks.refs[0]!.current = { requestSubmit };
    (view.dialog.props.onConfirm as () => void)();
    expect(requestSubmit).not.toHaveBeenCalled();
    // A linked certificate has no delete form at all (A-27).
    if ("linkedCount" in over) expect(view.form).toBeUndefined();
    else expect(submit(view.form)).toHaveBeenCalledOnce();
  });
});

it("keeps delete outlined on the page and danger inside its existing confirmation", () => {
  const { form, dialog } = render();
  const button = elements(form.props.children as ReactNode).find(e => e.type === Button)!;
  expect(button.props.variant).toBe("dangerOutline");
  expect(dialog.props.confirmLabel).toBe("삭제");
});

it("hides the linked certificate's delete instead of disabling it (A-27)", () => {
  const { form } = render({ linkedCount: 1 });
  expect(form).toBeUndefined();
  hooks.cursor = 0;
  const buttons = elements(CertificateDetailActions({ ...props, linkedCount: 1 })).filter((e) => e.type === Button);
  expect(buttons.some((b) => String(b.props.children).startsWith("삭제"))).toBe(false);
});

it("orders ACME actions before delete and keeps edit last", () => {
  hooks.cursor = 0;
  const tree = elements(CertificateDetailActions({ ...props, source: "acme", status: "issued", renewLabel: "지금 갱신" }));
  const row = tree.find(element => typeof element.props.className === "string" && element.props.className.includes("actionsRow"))!;
  const controls = elements(row.props.children as ReactNode).filter(element => element.type === Button || element.props.href === props.editHref);
  expect(controls.map(element => element.props.children)).toEqual(["지금 갱신", "삭제", "설정 수정"]);
});

it.each([
  ["failed", "DNS 확인 없이 다시 발급"],
  ["issued", "DNS 확인 없이 갱신"],
] as const)("offers one-attempt DNS skip beside the regular %s action", (status, label) => {
  const buttons = (stopped: boolean) => {
    hooks.cursor = 0;
    return elements(CertificateDetailActions({ ...props, source: "acme", status, renewLabel: status === "issued" ? "지금 갱신" : undefined, dnsCheckStopReason: stopped ? "DNS 확인에서 멈췄습니다." : null }))
      .filter((element) => element.type === Button);
  };
  expect(buttons(false).some(({ props }) => props.name === "skipDnsCheck")).toBe(false);
  const [primary, skip] = buttons(true);
  expect(primary?.props.name).toBeUndefined();
  expect(skip?.props).toMatchObject({ name: "skipDnsCheck", value: "true", variant: "secondary", children: label });
});

it.each([
  ["failed", "요청 중…"],
  ["issued", "갱신 중…"],
] as const)("shows the wait on the pressed one of the two %s buttons", (status, waiting) => {
  const buttons = () => {
    hooks.cursor = 0;
    return elements(CertificateDetailActions({ ...props, linkedCount: 1, source: "acme", local: true, status, renewLabel: status === "issued" ? "지금 갱신" : undefined, dnsCheckStopReason: "DNS 확인에서 멈췄습니다." }))
      .filter((element) => element.type === Button).map((element) => element.props);
  };
  for (const pressed of [0, 1]) {
    hooks.pending = false;
    (buttons()[pressed]!.onClick as () => void)();
    hooks.pending = true;
    expect(buttons().map((button) => [button.pending, button.pendingLabel, button.disabled])).toEqual([
      [pressed === 0, waiting, true], [pressed === 1, waiting, true],
    ]);
  }
});

it("keeps local stop bound to the observed job and leaves standalone delete available", () => {
  const actions = (stopTarget?: string) => {
    hooks.cursor = 0;
    return elements(CertificateDetailActions({
      ...props, source: "acme", local: true, activeJob: true, stopTarget,
    }));
  };
  const work = actions("job:observed");
  expect(work.find(element => element.type === CancelIssuanceButton)?.props).toMatchObject({
    stopTarget: "job:observed", label: "갱신 중단",
  });
  const buttons = work.filter(element => element.type === Button).map(element => element.props.children);
  expect(buttons).toEqual(["삭제"]);
  expect(actions().some(element => element.type === CancelIssuanceButton)).toBe(false);
  expect(work.some(element => element.props.href === props.editHref)).toBe(false);

  hooks.cursor = 0;
  const waiting = elements(CertificateDetailActions({
    ...props, source: "acme", challengeType: "dns-01", local: true,
  }));
  expect(waiting.some(element => element.props.href === props.editHref)).toBe(true);
  expect(waiting.filter(element => element.type === Button).map(element => element.props.children)).toEqual(["삭제"]);
});

it.each(["http-01", "dns-01"] as const)("offers 「갱신 중단」 alone while nginx refuses a renewed %s certificate, also one that servers use", (challengeType) => {
  hooks.cursor = 0;
  const row = elements(CertificateDetailActions({
    ...props, source: "acme", local: true, status: "issued", challengeType, linkedCount: 1,
    activeJob: true, renewLabel: undefined, stopTarget: "job:refused",
  }));
  const stops = row.filter((element) => element.type === CancelIssuanceButton);
  expect(stops.map((element) => element.props)).toMatchObject([
    { cancelPath: props.cancelPath, stopTarget: "job:refused", label: "갱신 중단", duringAction: false },
  ]);
  expect(row.filter((element) => element.type === Button)).toEqual([]);
  expect(row.some((element) => element.props.href === props.editHref)).toBe(false);
});

it.each(["http-01", "dns-01"] as const)("offers a new try and the edit of a failed %s issue only after its job has ended", (challengeType) => {
  const row = (activeJob: boolean) => {
    hooks.cursor = 0;
    return elements(CertificateDetailActions({
      ...props, source: "acme", local: true, status: "failed", challengeType, activeJob, dnsCheckStopReason: "DNS 확인에서 멈췄습니다.",
    })).filter((element) => element.type === Button || element.type === CancelIssuanceButton || element.props.href === props.editHref)
      .map((element) => element.props.children);
  };
  // 「삭제」 works meanwhile: the job cleans up without the certificate.
  expect(row(true)).toEqual(["삭제"]);
  expect(row(false)).toEqual([
    "다시 발급", ...(challengeType === "http-01" ? ["DNS 확인 없이 다시 발급"] : []), "삭제", "설정 수정",
  ]);
});

it.each(["issued", "failed", "awaiting-dns"] as const)("hides 「설정 수정」 of a held %s certificate until the hold is cleared", (status) => {
  const hold = { hold: { id: "hold-1" }, restartLabel: "지금 갱신", showRelease: true } as CertificateDetailActionsProps["hold"];
  const edit = (over: Partial<CertificateDetailActionsProps>) => {
    hooks.cursor = 0;
    return elements(CertificateDetailActions({ ...props, source: "acme", local: true, status, ...over }))
      .some((element) => element.props.href === props.editHref);
  };
  expect(edit({ hold })).toBe(false);
  expect(edit({})).toBe(true);
});

describe("results of the buttons that send their own request", () => {
  // Direct children of the header's action group: the row, the dialog, then the results.
  const results = (over: Partial<CertificateDetailActionsProps>) => {
    hooks.cursor = 0;
    const [group] = elements(CertificateDetailActions({ ...props, source: "acme", ...over }));
    return (group!.props.children as ReactNode[]).filter((node) => isValidElement(node) && node.type === Banner)
      .map((node) => (node as ReactElement<{ tone: string; title: string }>).props).map(({ tone, title }) => [tone, title]);
  };

  it("shows a refused stop below the row while its button is there", () => {
    const over = { local: true, activeJob: true, stopTarget: "job:observed" };
    hooks.cursor = 0;
    const stop = elements(CertificateDetailActions({ ...props, source: "acme", ...over })).find((element) => element.type === CancelIssuanceButton)!;
    (stop.props.onError as (message: string | null) => void)("중단 권한이 없습니다");
    expect(results(over)).toEqual([["error", "중단 권한이 없습니다"]]);
    expect(results({ ...over, stopTarget: "job:next" })).toEqual([]);
    expect(results({ ...over, stopTarget: undefined })).toEqual([]);
    (stop.props.onError as (message: string | null) => void)(null);
    expect(results(over)).toEqual([]);
  });

  describe("an accepted stop on a node", () => {
    const stopOf = (over: Partial<CertificateDetailActionsProps>) => {
      hooks.cursor = 0;
      return elements(CertificateDetailActions({ ...props, source: "acme", ...over })).find((element) => element.type === CancelIssuanceButton)!;
    };
    const accept = (over: Partial<CertificateDetailActionsProps>) => (stopOf(over).props.onAccepted as () => void)();
    const asked = [["info", "중단을 요청했습니다."]];

    // The node ends this work with its answer: the button and any notice would go with the same refresh.
    it.each([
      ["발급 중단", { status: "issuing" }],
      ["검증 중단", { status: "awaiting-dns", dnsVerifying: true }],
      ["검증 중단", { status: "issued", dnsVerifying: true }],
    ] as const)("leaves the answer to 「%s」 to the changed state", (label, running) => {
      expect(stopOf(running).props).toMatchObject({ label, duringAction: false });
      expect(stopOf(running).props.onAccepted).toBeUndefined();
    });

    it("says it after 「갱신 중단」 and drops it with the end of that renewal", () => {
      hooks.pending = true;
      expect(stopOf({}).props).toMatchObject({ label: "갱신 중단", duringAction: true });
      accept({});
      expect(results({})).toEqual(asked);
      hooks.pending = false;
      expect(results({})).toEqual([]);
      // The next renewal was not stopped by anyone.
      hooks.pending = true;
      expect(results({})).toEqual([]);
    });

    it("gives way to the answer to the next press", () => {
      hooks.pending = true;
      accept({});
      const { onError } = stopOf({}).props as { onError: (message: string | null) => void };
      onError(null);
      expect(results({})).toEqual([]);
      onError("중단 권한이 없습니다");
      expect(results({})).toEqual([["error", "중단 권한이 없습니다"]]);
    });

    it("says nothing for a certificate of this server, whose status changes by itself", () => {
      expect(stopOf({ local: true, activeJob: true, stopTarget: "job:observed" }).props.onAccepted).toBeUndefined();
    });
  });

  it("keeps a refused stop when its button is gone, beside a new job and beside nothing", () => {
    const message = "그 사이 작업 상태가 바뀌어 중단 요청을 처리하지 않았습니다. 지금 상태를 확인하세요.";
    const tell = vi.fn();
    hooks.refusal = { message, tell };
    const gone = { local: true, activeJob: true, stopTarget: undefined };
    for (const over of [gone, { ...gone, stopTarget: "job:next" }, { local: true, status: "failed" }] as const)
      expect(results(over)).toEqual([["error", message]]);
    hooks.cursor = 0;
    const stop = elements(CertificateDetailActions({ ...props, source: "acme", ...gone, stopTarget: "job:next" })).find((element) => element.type === CancelIssuanceButton)!;
    expect(stop.props.onRefused).toBe(tell);
    hooks.refusal = { message: null, tell };
    expect(results(gone)).toEqual([]);
  });

  it("sends a refused stop of the TXT panel to the same place", () => {
    const tell = vi.fn();
    hooks.refusal = { message: null, tell };
    const panel = elements(DnsChallengePanel({
      id: "cert-1", submitAction: { id: "certificates.submitDnsChallengeAction", args: [] }, cancelPath: "/cancel",
      stopTarget: "order:waiting", records: [], mode: "initial", canWrite: true,
    }));
    expect(panel.find((element) => element.type === CancelIssuanceButton)!.props.onRefused).toBe(tell);
  });

  it("tells the TXT rows of a name and its wildcard apart", () => {
    const record = (recordValue: string) => ({ domain: "example.com", recordName: "_acme-challenge.example.com", recordValue });
    const rows = elements(DnsChallengePanel({
      id: "cert-1", submitAction: { id: "certificates.submitDnsChallengeAction", args: [] }, cancelPath: "/cancel",
      records: [record("first"), record("second")], mode: "initial", canWrite: false,
    })).filter((element) => element.type === Tr);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.key)).size).toBe(2);
  });

  it("shows the result of a held certificate's action below the row while the hold is there", () => {
    const hold = { hold: { id: "hold-1" }, restartLabel: "지금 갱신", showRelease: true } as CertificateDetailActionsProps["hold"];
    hooks.cursor = 0;
    const held = elements(CertificateDetailActions({ ...props, source: "acme", hold })).find((element) => element.type === RestoreHoldActions)!;
    expect(held.props).toMatchObject({ detail: true, restartLabel: "지금 갱신", showRelease: true });
    // 「복원된 발급 작업을 먼저 검토하세요.」 of a late stop is no longer true after this.
    const tell = vi.fn();
    hooks.refusal = { message: "복원된 발급 작업을 먼저 검토하세요.", tell };
    hooks.cursor = 0;
    const late = elements(CertificateDetailActions({ ...props, source: "acme", hold })).find((element) => element.type === RestoreHoldActions)!;
    (late.props.onResult as (result: unknown) => void)({ ok: true, message: "보류를 풀었습니다." });
    expect(tell).toHaveBeenCalledExactlyOnceWith(null);
    hooks.refusal = null;
    expect(results({ hold })).toEqual([["success", "보류를 풀었습니다."]]);
    expect(results({})).toEqual([]);
  });

  it("keeps the failure of a release with the hold that is left", () => {
    const [job, order, other] = ["hold-1", "hold-2", "hold-3"].map((id) => ({ id })) as RestoreHold[];
    const held = (hold: RestoreHold, rest: RestoreHold[]) => ({ hold: { hold, rest, restartLabel: "지금 갱신", showRelease: true } });
    hooks.cursor = 0;
    const both = elements(CertificateDetailActions({ ...props, source: "acme", ...held(job!, [order!]) }))
      .find((element) => element.type === RestoreHoldActions)!;
    expect(both.props).toMatchObject({ hold: job, rest: [order] });
    (both.props.onResult as (result: unknown) => void)({ ok: false, message: "fixture failure" });
    expect(results(held(job!, [order!]))).toEqual([["error", "fixture failure"]]);
    // The first was released and the page read again.
    expect(results(held(order!, []))).toEqual([["error", "fixture failure"]]);
    expect(results(held(other!, []))).toEqual([]);
    expect(results({})).toEqual([]);
  });
});

// `node-error.test.tsx` sets `command` itself; which work gets it is decided here and in the TXT panel.
describe("an answer of a node that got lost", () => {
  const page = "/nodes/n1/certificates/cert-1";
  const lost: NodeActionState = {
    ok: false, error: "노드 요청 시간이 초과되었습니다.",
    nodeError: {
      failure: { kind: "unreachable", message: "노드 요청 시간이 초과되었습니다." },
      nodeId: "n1", retryHref: page, listHref: "/nodes/n1/certificates",
    },
  };
  const onNode: Partial<CertificateDetailActionsProps> = {
    source: "acme", renewLabel: "지금 갱신",
    retryAction: { id: "node.retryNodeCertificate", args: ["n1"] }, renewAction: { id: "node.renewNodeCertificate", args: ["n1"] },
    renewDnsAction: { id: "node.renewDnsNodeCertificate", args: ["n1"] }, deleteAction: { id: "node.deleteNodeCertificate", args: ["n1"] },
  };
  const cards = (tree: ReactNode) => elements(tree).filter((element) => element.type === NodeErrorCard).map((card) => renderToStaticMarkup(card));
  const actions = (over: Partial<CertificateDetailActionsProps>) => {
    hooks.cursor = 0;
    return CertificateDetailActions({ ...props, ...onNode, ...over });
  };
  const mayHaveRun = (html: string) => {
    expect(html).toContain("처리 결과를 확인할 수 없습니다");
    expect(html).toContain("노드에서 이미 처리됐을 수 있습니다. 인증서 상태를 먼저 확인하세요.");
    expect(html).toContain(`href="${page}"`);
    expect(html).not.toContain("노드에 연결할 수 없습니다");
  };

  it.each([
    ["http-01", "node.renewNodeCertificate"],
    ["dns-01", "node.renewDnsNodeCertificate"],
  ] as const)("says after 「지금 갱신」 with %s that the renewal may have run", (challengeType, id) => {
    hooks.answers = { [id]: lost };
    const shown = cards(actions({ challengeType }));
    expect(shown).toHaveLength(1);
    mayHaveRun(shown[0]!);
  });

  it("says after 「전파 확인 후 계속」 that the check may have run", () => {
    hooks.answers = { "node.submitNodeDnsChallenge": lost };
    const shown = cards(DnsChallengePanel({
      id: "cert-1", submitAction: { id: "node.submitNodeDnsChallenge", args: ["n1"] }, cancelPath: "/cancel",
      records: [], mode: "renew", canWrite: true,
    }));
    expect(shown).toHaveLength(1);
    mayHaveRun(shown[0]!);
  });

  it.each([
    ["다시 발급", "failed", "node.retryNodeCertificate"],
    ["삭제", "issued", "node.deleteNodeCertificate"],
  ] as const)("keeps the words of an unreachable node after 「%s」", (_label, status, id) => {
    hooks.answers = { [id]: lost };
    const shown = cards(actions({ status }));
    expect(shown).toHaveLength(1);
    expect(shown[0]).toContain("노드에 연결할 수 없습니다");
    expect(shown[0]).not.toContain("처리 결과를 확인할 수 없습니다");
  });
});
