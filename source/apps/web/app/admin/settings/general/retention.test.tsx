import { Children, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { RetentionCollectionView, RetentionSettingsView } from "@repo/contracts";
import { AuditList } from "@/components/audit/audit-list";
import { HistoryList } from "@/components/history/history-list";
import { NO_ANSWER_RELOAD, TIMEOUT_RELOAD, TRANSPORT_ERROR } from "@/lib/api-transport";
import { RetentionForm, needsRetentionConfirmation } from "./retention-form";

const hooks = vi.hoisted(() => ({ state: [] as unknown[], cursor: 0, active: false }));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState<T>(initial: T | (() => T)) {
      if (!hooks.active) return react.useState(initial);
      const i = hooks.cursor++;
      if (!(i in hooks.state)) hooks.state[i] = typeof initial === "function" ? (initial as () => T)() : initial;
      return [hooks.state[i] as T, (value: T | ((previous: T) => T)) => {
        hooks.state[i] = typeof value === "function" ? (value as (previous: T) => T)(hooks.state[i] as T) : value;
      }] as const;
    },
  };
});

// `renderForm` calls the form outside React, where the refs of this hook have no home; no test here is about the focus.
vi.mock("@/lib/use-form-error-focus", async (original) => ({
  ...await original<typeof import("@/lib/use-form-error-focus")>(),
  useFormErrorFocus: () => () => undefined,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => "/audit",
}));

const at = "2026-11-20T06:24:10Z";
const off: RetentionCollectionView = {
  days: null,
  count: 412,
  oldestAt: null,
  lastCleanup: null,
  nextRunAt: null,
  remaining: 0,
  lastFailure: null,
  status: "off",
};
const cleaned = { at, deleted: 20_000 };

describe("record retention settings", () => {
  it.each([
    [null, null, false],
    [null, 90, true],
    [365, 90, true],
    [90, 365, false],
    [90, 90, false],
    [90, null, false],
  ])("confirms proposed limits only on enabling or shortening (%s → %s)", (before, after, confirms) => {
    expect(needsRetentionConfirmation(before, after)).toBe(confirms);
  });

  it.each([
    ["off", "꺼짐", "없음"],
    ["waiting", "첫 정리 대기", "약 10분 뒤"],
    ["running", "정리 중", "2,000건 남음"],
    ["done", "정리 완료", "지울 기록이 있을 때"],
    ["failed", "정리 실패", "다시 시도"],
  ] as const)("renders status and next cleanup for %s", (status, label, next) => {
    const audit: RetentionCollectionView = {
      ...off, status, days: status === "off" ? null : 90, nextRunAt: at,
      remaining: 2_000, lastCleanup: cleaned, lastFailure: { at, deleted: 25, message: "fixture cleanup error" },
    };
    const html = renderToStaticMarkup(<RetentionForm values={{ audit, history: off }} />);
    expect(html).toContain(label);
    expect(html).toContain(next);
    expect(html).toContain("20,000건");
    expect(html).toMatch(/<dt>마지막 정리<\/dt><dd[^>]*>—<\/dd>/);
    expect(html).toContain("90–3650일, 비우면 무제한</");
    expect(html).toContain("30–3650일, 비우면 무제한</");
    expect(html).not.toContain("placeholder=");
    expect(html.includes("fixture cleanup error")).toBe(status === "failed");
  });
});

function renderForm(values: RetentionSettingsView) {
  hooks.cursor = 0;
  hooks.active = true;
  try {
    return RetentionForm({ values });
  } finally {
    hooks.active = false;
  }
}

function findInput(node: ReactNode, name: string): { value: string; onChange: (event: { target: { value: string } }) => void } | undefined {
  if (!isValidElement<{ children?: ReactNode; name?: string; value: string; onChange: (event: { target: { value: string } }) => void }>(node)) return;
  if (node.props.name === name) return node.props;
  return Children.toArray(node.props.children).map((child) => findInput(child, name)).find(Boolean);
}

type ElementProps = { children?: ReactNode; footer?: ReactNode; title?: ReactNode; open?: boolean; onClick?: () => void };

/** The first element whose props `match`; a card and a dialog keep their buttons in `footer`. */
function findElement(node: ReactNode, match: (props: ElementProps) => boolean): ElementProps | undefined {
  if (!isValidElement<ElementProps>(node)) return;
  if (match(node.props)) return node.props;
  return [...Children.toArray(node.props.children), node.props.footer].map((child) => findElement(child, match)).find(Boolean);
}

it("tells a refused save once, inside the confirmation that stays open", async () => {
  hooks.state = [];
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(JSON.stringify({ audit: { cutoff: at, deleted: 1_234 }, history: null })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: "service_unavailable", message: "fixture refusal" } }), { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  try {
    const props = { audit: off, history: off };
    const dialog = (form: ReactNode) => findElement(form, ({ title }) => title === "보존 기간 저장")!;
    const refusal = '"저장 실패: ","fixture refusal"';
    findInput(renderForm(props), "auditRetentionDays")!.onChange({ target: { value: "120" } });
    await renderForm(props).props.onSubmit({ preventDefault() {} });

    const asked = renderForm(props);
    expect(dialog(asked).open).toBe(true);
    expect(JSON.stringify(asked)).not.toContain("저장 실패: ");
    findElement(asked, ({ children }) => children === "저장하고 정리 시작")!.onClick!();
    await vi.waitFor(() => expect(JSON.stringify(renderForm(props))).toContain(refusal));

    const refused = renderForm(props);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.lastCall?.[1]?.method).toBe("PUT");
    expect(dialog(refused).open).toBe(true);
    expect(JSON.stringify(dialog(refused).children)).toContain(refusal);
    // Not a second time in the card behind the dialog.
    expect(JSON.stringify(refused).split(refusal)).toHaveLength(2);
  } finally {
    vi.unstubAllGlobals();
    hooks.state = [];
  }
});

// The browser's own limit rejects with a DOMException, which has a `code` and an English `message`.
const timeOver = new DOMException("signal timed out", "TimeoutError");
const LATE = `null,"${TIMEOUT_RELOAD}"`;
const LOST = `null,"${NO_ANSWER_RELOAD}"`;
const PLAIN = `"저장 실패: ","${TRANSPORT_ERROR}"`;
it.each<[string, string, () => Promise<Response>, string]>([
  // The estimate changes nothing: it can simply be asked for again.
  ["the estimate", "our own limit was over", () => Promise.reject(timeOver), PLAIN],
  ["the estimate", "the connection broke off", () => Promise.reject(new TypeError("Failed to fetch")), PLAIN],
  ["the estimate", "a proxy gave up waiting", async () => new Response("<h1>504</h1>", { status: 504 }), PLAIN],
  // The save may have been done. No list here, and no word of a failure.
  ["the save", "our own limit was over", () => Promise.reject(timeOver), LATE],
  ["the save", "a proxy gave up waiting", async () => new Response("<h1>504</h1>", { status: 504 }), LATE],
  ["the save", "a proxy says so in JSON", async () => Response.json({ error: "timeout" }, { status: 524 }), LATE],
  ["the save", "the connection broke off", () => Promise.reject(new TypeError("Failed to fetch")), LOST],
  ["the save", "a proxy answered with its own page", async () => new Response("<h1>502</h1>", { status: 502 }), LOST],
  ["the save", "the answer was cut", async () => new Response("{\"schedules", { status: 200 }), LOST],
  ["the save", "a proxy refused it", async () => new Response("<h1>413</h1>", { status: 413 }), PLAIN],
])("words a lost answer of %s when %s", async (step, _case, answer, text) => {
  hooks.state = [];
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(answer);
  vi.stubGlobal("fetch", fetch);
  try {
    // Only a shorter period asks for the estimate first; a longer one is saved at once.
    const props = { audit: { ...off, days: 180, status: "done" } as const, history: off };
    findInput(renderForm(props), "auditRetentionDays")!.onChange({ target: { value: step === "the estimate" ? "120" : "365" } });
    await renderForm(props).props.onSubmit({ preventDefault() {} });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.lastCall?.[1]?.method).toBe(step === "the estimate" ? "GET" : "PUT");
    const shown = JSON.stringify(renderForm(props));
    expect(shown).toContain(text);
    expect(shown).not.toContain("목록에서");
    expect(shown).not.toContain(timeOver.message);
  } finally {
    vi.unstubAllGlobals();
    hooks.state = [];
  }
});

it.each([false, true])("binds submissions to the right policies after a refresh (dirty = %s)", async (dirty) => {
  hooks.state = [];
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(dirty
    ? new Response(JSON.stringify({ error: { code: "conflict", message: "changed" } }), { status: 409 })
    : new Response(JSON.stringify({ schedulesCleanup: false })));
  vi.stubGlobal("fetch", fetch);
  try {
    const audit = { ...off, days: 90, status: "done" } as const;
    const initial = renderForm({ audit, history: off });
    if (dirty) findInput(initial, "auditRetentionDays")!.onChange({ target: { value: "120" } });

    const props = { audit, history: { ...off, days: 365, status: "done" } as const };
    const refreshed = renderForm(props);
    expect(findInput(refreshed, "historyRetentionDays")!.value).toBe(dirty ? "" : "365");
    findInput(refreshed, "auditRetentionDays")!.onChange({ target: { value: "150" } });
    const edited = renderForm(props);
    await edited.props.onSubmit({ preventDefault() {} });

    expect(fetch).toHaveBeenCalledTimes(1);
    const body = fetch.mock.lastCall?.[1]?.body;
    if (!(body instanceof URLSearchParams)) throw new Error("Expected URL-encoded retention form");
    expect(body.get("auditRetentionDays")).toBe("150");
    expect(body.get("expectedAuditRetentionDays")).toBe("90");
    expect(body.get("historyRetentionDays")).toBe(dirty ? "" : "365");
    expect(body.get("expectedHistoryRetentionDays")).toBe(dirty ? "" : "365");
    if (dirty) expect(JSON.stringify(renderForm(props))).toContain('"저장 실패: ","changed"');
  } finally {
    vi.unstubAllGlobals();
    hooks.state = [];
  }
});

it("keeps a saved disable visible and authoritative until refreshed props arrive", async () => {
  hooks.state = [];
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () =>
    new Response(JSON.stringify({ schedulesCleanup: false })),
  );
  vi.stubGlobal("fetch", fetch);
  try {
    const oldProps = { audit: { ...off, days: 90, status: "done" } as const, history: off };
    const initial = renderForm(oldProps);
    findInput(initial, "auditRetentionDays")!.onChange({ target: { value: "" } });
    await renderForm(oldProps).props.onSubmit({ preventDefault() {} });

    const acknowledged = renderForm(oldProps);
    expect(findInput(acknowledged, "auditRetentionDays")!.value).toBe("");
    expect(JSON.stringify(acknowledged)).toContain("보존 기간을 저장했습니다.");
    await acknowledged.props.onSubmit({ preventDefault() {} });
    const body = fetch.mock.lastCall?.[1]?.body;
    if (!(body instanceof URLSearchParams)) throw new Error("Expected URL-encoded retention form");
    expect(body.get("expectedAuditRetentionDays")).toBe("");

    const refreshed = renderForm({ audit: off, history: off });
    expect(findInput(refreshed, "auditRetentionDays")!.value).toBe("");
    const changedElsewhere = renderForm({ audit: { ...off, days: 180, status: "done" }, history: off });
    expect(findInput(changedElsewhere, "auditRetentionDays")!.value).toBe("180");
  } finally {
    vi.unstubAllGlobals();
    hooks.state = [];
  }
});

it("keeps a newer policy observed before a delayed save acknowledgement", async () => {
  hooks.state = [];
  const success = () => new Response(JSON.stringify({ schedulesCleanup: false }));
  let acknowledge!: (response: Response) => void;
  const delayed = new Promise<Response>((resolve) => { acknowledge = resolve; });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockReturnValueOnce(delayed)
    .mockImplementation(async () => success());
  vi.stubGlobal("fetch", fetch);
  try {
    const oldProps = { audit: { ...off, days: 90, status: "done" } as const, history: off };
    const initial = renderForm(oldProps);
    findInput(initial, "auditRetentionDays")!.onChange({ target: { value: "" } });
    const saving = renderForm(oldProps).props.onSubmit({ preventDefault() {} });

    const refreshedProps = { audit: { ...off, days: 180, status: "done" } as const, history: off };
    renderForm(refreshedProps);
    acknowledge(success());
    await saving;

    const refreshed = renderForm(refreshedProps);
    expect(findInput(refreshed, "auditRetentionDays")!.value).toBe("180");
    await refreshed.props.onSubmit({ preventDefault() {} });
    expect(fetch).toHaveBeenCalledTimes(2);
    const body = fetch.mock.lastCall?.[1]?.body;
    if (!(body instanceof URLSearchParams)) throw new Error("Expected URL-encoded retention form");
    expect(body.get("expectedAuditRetentionDays")).toBe("180");
  } finally {
    vi.unstubAllGlobals();
    hooks.state = [];
  }
});

describe("retention cleanup end notes", () => {
  it("keeps the history list free of the retention explanation", () => {
    const html = renderToStaticMarkup(<HistoryList data={{ items: [], showDetails: true, lastCleanup: cleaned }} />);
    expect(html).toContain("적용 이력이 없습니다.");
    expect(html).not.toContain("목록은 최근 50건까지 보여 줍니다.");
  });

  it.each(["", "retention:prune"])("paginates audit records without the retention note with filter %s", (actionFilter) => {
    const data = {
      items: [], actions: ["retention:prune"], actionFilter, page: 2, totalPages: 2, total: 51, lastCleanup: cleaned,
    };
    const html = renderToStaticMarkup(<AuditList basePath="/audit" data={data} />);
    expect(html).toContain("2 / 2");
    expect(html).not.toContain("오래된 기록 가운데 일부는 보존 기간이 지나 지워졌습니다.");
  });
});
