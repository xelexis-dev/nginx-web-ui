import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Banner, Button, Checkbox, CodePane, ConfirmDialog, Field, Switch } from "@repo/ui";
import { RestoreHoldActions, type RestoreHold } from "@/components/certificates/restore-hold-actions";
import { BackupList } from "./backup-list";
import { BackupOperation } from "./backup-operation";
import { Attachment } from "./attachment";
import { HeldWork } from "./restore/held-work";
import RestoreGuidePage from "./restore/page";
import BackupsPage from "./page";
import { RestoreNotice, RestoreRefreshBanner, type RestoreRecord } from "./restore-notice";
import { BackupSettings } from "./settings/settings-form";
import { TIMEOUT_ERROR, TIMEOUT_RELOAD, TIMEOUT_RETRY } from "@/lib/api-transport";
import { REQUEST_TIME_OVER, backupReason, type BackupSchema, type Command, type Settings } from "./backup-api";

const mock = vi.hoisted(() => ({ props: [] as unknown[], cursor: 0, refs: [] as { current: unknown }[], refCursor: 0, request: vi.fn(), page: vi.fn(), read: vi.fn(), refresh: vi.fn(), replace: vi.fn(), toast: vi.fn(), effects: [] as (() => void | (() => void))[] }));
vi.mock("@/lib/api-page", () => ({ readPageApi: mock.page }));
vi.mock("@/lib/api-client", () => ({ apiRead: mock.read }));
vi.mock("@/lib/version", () => ({ APP_SEMVER: "9.8.7" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mock.refresh, replace: mock.replace }) }));
vi.mock("@/components/notifications/toast-provider", () => ({
  useToast: () => ({ toast: mock.toast }), ToastProvider: ({ children }: { children: ReactNode }) => children, ToastViewport: () => null,
}));
vi.mock("./backup-api", async (original) => ({ ...await original<typeof import("./backup-api")>(), backupRequest: mock.request }));
vi.mock("@/lib/passkey-client", () => ({ usePasskeySupport: () => true }));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState<T>(value?: T | (() => T)) {
      if (mock.cursor < 0) return react.useState(value);
      const index = mock.cursor++;
      if (!(index in mock.props)) mock.props[index] = typeof value === "function" ? (value as () => T)() : value;
      return [mock.props[index], (next: T | ((prior: T) => T)) => {
        mock.props[index] = typeof next === "function" ? (next as (prior: T) => T)(mock.props[index] as T) : next;
      }];
    },
    useRef: <T,>(value: T) => mock.cursor < 0 ? react.useRef(value) : mock.refs[mock.refCursor++] ??= { current: value },
    useContext: <T,>(context: React.Context<T>) => mock.cursor < 0 ? react.useContext(context) : null,
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
      if (mock.cursor < 0) react.useEffect(effect, deps);
      else mock.effects.push(effect);
    },
    useSyncExternalStore: <T,>(subscribe: (callback: () => void) => () => void, snapshot: () => T, server?: () => T) =>
      mock.cursor < 0 ? react.useSyncExternalStore(subscribe, snapshot, server) : server?.(),
  };
});

const epoch = "2bdb8f36-8cc9-4725-9ebb-2a0506f3c143";
const at = "2026-11-27T01:42:00Z";
const record: RestoreRecord = {
  epoch, restoredAt: at, archiveCreatedAt: at, sourceVersion: "2.3.0", sourceArchitecture: "arm64",
  heldJobCount: 4, closedNotificationCount: 12, acknowledgedAt: null, acknowledgedBy: null,
  previousSchedule: { enabled: true, localTime: "03:00", keepScheduled: 7 },
};
const hold: RestoreHold = {
  id: epoch, certificateId: "c-1", displayName: "old.example.test", mode: "renew", kind: "dns_auto", step: "cleanup",
  txtNames: ["_acme-challenge.old.example.test"], orphan: true,
};
const options = { password: true, passkey: false, authenticator: false };
const settings: Settings = {
  enabled: false, stale: false, timeZone: "UTC", location: "/var/lib/nginx-web-ui/backups", localTime: "03:00",
  lastResult: null, lastSuccessAt: null, nextRunAt: null, retryAt: null, keepScheduled: 7, restoreScheduleConfirmationRequired: true,
};
const currentKey = { id: "key-id", current: true, createdAt: at, savedAt: at, shownAt: at };

type Element = ReactElement<Record<string, unknown>>;
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement(node)) return [];
  const element = node as Element;
  return [element, ...elements(element.props.children as ReactNode),
    ...elements(element.props.action as ReactNode), ...elements(element.props.actions as ReactNode)];
}
function view(render: () => ReactNode) {
  mock.cursor = 0;
  mock.refCursor = 0;
  try { return elements(render()); } finally { mock.cursor = -1; }
}
function click(button: Element) {
  return (button.props.onClick as () => void | Promise<void>)();
}

/** What `keyApi` was asked for and does not have. The product catches the refusal, so each test compares this at its end. */
let wrongAddresses: string[] = [];

beforeEach(() => {
  vi.resetAllMocks();
  wrongAddresses = [];
  mock.props = [];
  mock.refs = [];
  mock.effects = [];
  mock.cursor = -1;
  mock.request.mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
  expect(wrongAddresses).toEqual([]);
});

it("reports the manual backup failure reason in the toast", async () => {
  const initial: BackupSchema<"BackupList"> = {
    settings,
    storage: { code: null, freeBytes: 100, requiredBytes: 50 },
    archives: [],
    requests: [],
    keys: [],
  };
  mock.request.mockResolvedValueOnce({
    ...initial,
    requests: [{ id: epoch, kind: "create", label: null, createdAt: at, startedAt: at, finishedAt: at,
      result: "backup_db_unavailable", archiveId: null }],
  });
  const setInterval = vi.fn<(refresh: () => Promise<void>, milliseconds: number) => number>().mockReturnValue(1);
  vi.stubGlobal("window", { setInterval, clearInterval: vi.fn(), history: { replaceState: vi.fn() } });
  view(() => BackupList({ initial, requestId: epoch }));
  const stop = mock.effects[0]?.();
  await setInterval.mock.calls[0]![0]();
  expect(mock.toast).toHaveBeenCalledExactlyOnceWith({
    key: epoch, severity: "error", title: "백업에 실패했습니다", body: "데이터베이스에 연결하지 못했습니다.",
  });
  stop?.();
});

it("shows only an unacknowledged restore and sends only the epoch it displayed", async () => {
  expect(renderToStaticMarkup(<RestoreNotice record={null} />)).toBe("");
  expect(renderToStaticMarkup(<RestoreNotice record={{ ...record, acknowledgedAt: at }} />)).toBe("");
  const html = renderToStaticMarkup(<RestoreNotice record={record} />);
  expect(html).toContain('href="/admin/backups/restore#held"');
  expect(html).toContain("멈춘 작업 4건 보기");
  expect(html).not.toContain("알림 12건");
  const inner = RestoreNotice({ record }) as ReactElement<{ record: RestoreRecord }>;
  const render = () => (inner.type as (props: typeof inner.props) => ReactNode)(inner.props);
  await click(view(render).find((el) => el.type === Button)!);
  expect(mock.request).toHaveBeenCalledExactlyOnceWith("/restore/acknowledge", { epoch });
  expect(view(render)).toEqual([]);
  expect(mock.refresh).toHaveBeenCalledOnce();
});

it("counts the jobs still held, not the number held at the restore, and drops the line at zero", () => {
  const left = renderToStaticMarkup(<RestoreNotice record={record} openHolds={1} />);
  expect(left).toContain("인증서 작업 1건을 멈춰 두었습니다.");
  expect(left).toContain("멈춘 작업 1건 보기");
  expect(left).not.toContain("4건");
  for (const html of [
    renderToStaticMarkup(<RestoreNotice record={record} openHolds={0} />),
    renderToStaticMarkup(<RestoreNotice record={{ ...record, heldJobCount: 0 }} />),
  ]) {
    expect(html).not.toContain("인증서 작업");
    expect(html).not.toContain("#held");
    expect(html.match(/<li>/g)).toHaveLength(2);
  }
});

/** The props 「백업」 hands to its list, with this restore record and this answer for the open holds. */
async function backupsPage(restore: RestoreRecord | null, holds: () => Promise<RestoreHold[]>) {
  const list = { settings, storage: { code: null, freeBytes: 100, requiredBytes: 50 }, archives: [], requests: [], keys: [] };
  mock.page.mockReset().mockImplementation(async (path: string) => path.endsWith("/restore") ? { restore } : list);
  mock.read.mockReset().mockImplementation(holds);
  const page = await BackupsPage({ searchParams: Promise.resolve({}) });
  return elements(page).find((element) => element.type === BackupList)!.props;
}

it("reads the open holds for 「백업」 only while the restore notice stands", async () => {
  expect((await backupsPage(record, async () => [hold])).openHolds).toBe(1);
  expect(mock.read).toHaveBeenCalledExactlyOnceWith("/api/ui/v1/admin/backups/restore/holds");
  for (const restore of [null, { ...record, acknowledgedAt: at }]) {
    expect((await backupsPage(restore, async () => [hold])).openHolds).toBeUndefined();
    expect(mock.read).not.toHaveBeenCalled();
  }
});

it("keeps 「백업」 and the number of the restore when only the open holds cannot be read", async () => {
  const props = await backupsPage(record, async () => { throw new Error("503"); });
  expect(mock.read).toHaveBeenCalledOnce();
  expect(props).toMatchObject({ restore: record, openHolds: undefined });
  expect(renderToStaticMarkup(<RestoreNotice record={record} openHolds={props.openHolds as number | undefined} />))
    .toContain("인증서 작업 4건을 멈춰 두었습니다.");
});

it("keeps the displayed restore and displays the refresh refusal when acknowledgement is stale", async () => {
  mock.request.mockRejectedValue({ code: "restore_refresh_needed", message: "stale" });
  const inner = RestoreNotice({ record }) as ReactElement<{ record: RestoreRecord }>;
  const render = () => (inner.type as (props: typeof inner.props) => ReactNode)(inner.props);
  await click(view(render).find((el) => el.type === Button)!);
  const refused = view(render);
  expect(refused.find((el) => el.type === Button)!.props.disabled).toBe(true);
  expect(refused.some((el) => el.type === RestoreRefreshBanner)).toBe(true);
  const notice = renderToStaticMarkup(<RestoreRefreshBanner onRefresh={() => {}} />);
  expect(notice).toContain("다른 복원 기록이 있습니다");
  // The sentence and the button beside it use one word.
  expect(notice).toContain("새로고침해 최신 안내를 확인한 뒤 다시 누르세요.");
  expect(renderToStaticMarkup(<RestoreRefreshBanner settings onRefresh={() => {}} />))
    .toContain("새로고침해 최신 백업 키와 저장 위치를 확인한 뒤 다시 시도하세요.");
  expect(mock.refresh).not.toHaveBeenCalled();
});

it("gates enabling on the checkbox and binds confirmation to the displayed epoch, saved key and location", () => {
  const render = () => BackupSettings({ settings, options, restore: record, currentKey });
  const off = view(render);
  expect(off[0]!.props.ready).toBe(true);
  expect(off.some((el) => el.type === Checkbox)).toBe(false);
  (off.find((el) => el.type === Switch)!.props.onCheckedChange as (checked: boolean) => void)(true);
  const on = view(render);
  expect(on[0]!.props.ready).toBe(false);
  const checkbox = on.find((el) => el.type === Checkbox)!;
  expect(checkbox.props.required).toBe(true);
  (checkbox.props.onChange as (event: { target: { checked: boolean } }) => void)({ target: { checked: true } });
  expect(view(render)[0]!.props).toMatchObject({ ready: true, scheduleConfirmation: { epoch, keyId: currentKey.id, location: "internal" } });
});

it.each([
  ["backup-time", "3:30", "04:00", "「실행 시각」을 고치세요."],
  ["backup-keep", "100", "10", "「보관할 예약 백업」을 고치세요."],
  ["backup-keep", "", "3", "「보관할 예약 백업」을 고치세요."],
  ["backup-keep", "1e1", "90", "「보관할 예약 백업」을 고치세요."],
])("names a wrong value of %s (%j) when the field is left, until it is corrected or the backup is switched off", (id, wrong, right, note) => {
  const render = () => BackupSettings({ settings: { ...settings, enabled: true, restoreScheduleConfirmationRequired: false }, options });
  const field = () => view(render).find((el) => el.props.htmlFor === id)!;
  const input = () => (field().props.children as ReactElement<{ onChange: (event: unknown) => void; onBlur: () => void }>).props;
  const type = (value: string) => input().onChange({ target: { value } });
  const toggle = (checked: boolean) => (view(render).find((el) => el.type === Switch)!.props.onCheckedChange as (checked: boolean) => void)(checked);
  const state = () => {
    const all = view(render);
    return { ready: all[0]!.props.ready, note: all[0]!.props.note, count: all.find((el) => el.props.id === "backup-schedule")!.props.errorCount, error: !!field().props.error };
  };
  const named = { ready: false, note, count: 1, error: true };
  const silent = { note: undefined, count: 0, error: false };
  expect(state()).toEqual({ ready: true, ...silent });
  type(wrong);
  expect(state()).toEqual({ ready: false, ...silent });
  input().onBlur();
  expect(state()).toEqual(named);
  toggle(false);
  expect(state()).toEqual({ ready: true, ...silent });
  toggle(true);
  expect(state()).toEqual(named);
  type(right);
  expect(state()).toEqual({ ready: true, ...silent });
  // The next wrong value waits for the field to be left again.
  type(wrong);
  expect(state()).toEqual({ ready: false, ...silent });
});

it("does not show the checkbox when the API says the restore was already confirmed", () => {
  const render = () => BackupSettings({
    settings: { ...settings, restoreScheduleConfirmationRequired: false },
    options, restore: record, currentKey,
  });
  const off = view(render);
  (off.find((el) => el.type === Switch)!.props.onCheckedChange as (checked: boolean) => void)(true);
  const viewSettings = view(render);
  expect(viewSettings[0]!.props.ready).toBe(true);
  expect(viewSettings.some((el) => el.type === Checkbox)).toBe(false);
});

it("confirms after fresh proof and before PUT, and maps a confirmation-required refusal back to the 4-C gate", async () => {
  const form = { currentTarget: { ownerDocument: { activeElement: null } }, preventDefault() {} };
  const onScheduleConfirmationRequired = vi.fn();
  const render = () => BackupOperation({
    command: { action: "settings", enabled: true, localTime: "03:00", keepScheduled: 7 },
    options, back: "/admin/backups", onScheduleConfirmationRequired,
    scheduleConfirmation: { epoch, keyId: currentKey.id, location: "internal" },
  });
  mock.request.mockResolvedValueOnce({ id: "proof-id" }).mockResolvedValueOnce({ ok: true })
    .mockRejectedValueOnce({ code: "restore_schedule_confirmation_required", message: "confirmation required" });
  const NativeFormData = FormData;
  vi.stubGlobal("FormData", class extends NativeFormData { constructor() { super(); } });
  vi.stubGlobal("HTMLInputElement", class {});
  try {
    (view(render).find((el) => el.type === "form")!.props.onSubmit as (event: typeof form) => void)(form);
    await vi.waitFor(() => expect(onScheduleConfirmationRequired).toHaveBeenCalledOnce());
    expect(mock.request.mock.calls.map((call) => call[0])).toEqual(["/proof", "/restore/confirm-schedule", "/settings"]);
    expect(mock.request).toHaveBeenLastCalledWith("/settings", expect.objectContaining({ proofId: "proof-id" }), "PUT");
    expect(view(render).filter((el) => el.type === Banner).map((el) => el.props.title)).toContain("백업 키와 저장 위치를 확인하세요");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("tells the user when a download proof expires and lets them try again", async () => {
  const form = { currentTarget: { ownerDocument: { activeElement: null } }, preventDefault() {} };
  const render = () => BackupOperation({ command: { action: "download", id: epoch }, options, back: "/admin/backups" });
  mock.request.mockResolvedValueOnce({ id: "proof-id" });
  const NativeFormData = FormData;
  vi.stubGlobal("FormData", class extends NativeFormData { constructor() { super(); } });
  vi.stubGlobal("HTMLInputElement", class {});
  try {
    (view(render).find((el) => el.type === "form")!.props.onSubmit as (event: typeof form) => void)(form);
    const attachment = await vi.waitFor(() => {
      const element = view(render).find((el) => el.type === Attachment);
      expect(element).toBeDefined();
      return element!;
    });
    (attachment.props.onError as (error: unknown) => void)({ code: "backup_proof_expired", message: "expired" });
    const banner = view(render).find((el) => el.type === Banner && el.props.tone === "warning");
    expect(banner?.props.title).toBe("확인이 만료됐습니다 — 다시 확인하세요");
    expect(view(render).some((el) => el.type === "form")).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});

const LOST = "요청을 마치지 못했습니다. 잠시 후 다시 시도하세요.";
const KEPT = "파일은 지우지 않았습니다.";

/** As many as `backup-operation.tsx` takes in a row: 30 s at one poll in 1.5 s. */
const LOST_POLLS = 20;

/** From here on no status poll gets an answer. The archive can be read. */
function losePolls(result: string) {
  mock.request.mockImplementation(async (url: string) => {
    if (url === `/${epoch}`) return { result };
    throw new TypeError("Failed to fetch");
  });
}

const PASSWORD = "현재 비밀번호";
const CODE = "인증 앱의 6자리 코드";

/** The body of `/proof` for `command` with `typed` in the form. */
const proofOf = (command: Command, typed: object = { currentPassword: "fixture password" }) => ({ method: "authenticator", command, ...typed });

/** The screen of a command with its form sent. The answers of `mock.request` are set before.
 * `typed` has the text of each field by its label. As in a browser, only a drawn field is sent, under its own name. */
function sendCommand(command: Command, typed: Record<string, string> = { [PASSWORD]: "fixture password" }, factors = options) {
  const form = { currentTarget: { ownerDocument: { activeElement: null } }, preventDefault() {} };
  const render = () => BackupOperation({ command, options: factors, back: "/admin/backups" });
  let drawn: Element[] = [];
  const NativeFormData = FormData;
  vi.stubGlobal("FormData", class extends NativeFormData {
    constructor() {
      super();
      for (const field of drawn.filter((el) => el.type === Field)) {
        for (const input of elements(field.props.children as ReactNode)) {
          if (typeof input.props.name === "string") this.append(input.props.name, typed[field.props.label as string] ?? "");
        }
      }
    }
  });
  vi.stubGlobal("HTMLInputElement", class {});
  const press = () => {
    drawn = view(render);
    (drawn.find((el) => el.type === "form")!.props.onSubmit as (event: typeof form) => void)(form);
  };
  press();
  const banner = () => view(render).find((el) => el.type === Banner && el.props.id === "backup-proof-error");
  return { render, banner, press };
}

const deletion: Command = { action: "delete", id: epoch };

function sendDeletion() {
  return sendCommand(deletion);
}

/** The same screen after the API has queued the command, and one status poll. */
async function pollCommand(command: Command) {
  const screen = sendCommand(command);
  const setInterval = vi.fn<(poll: () => Promise<void>, milliseconds: number) => number>().mockReturnValue(1);
  vi.stubGlobal("window", { setInterval, clearInterval: vi.fn() });
  let leave = () => {};
  await vi.waitFor(() => {
    view(screen.render);
    const stop = mock.effects.at(-1)!();
    if (typeof stop === "function") leave = stop;
    expect(setInterval).toHaveBeenCalled();
  });
  return { ...screen, poll: setInterval.mock.calls[0]![0], leave };
}

async function pollDeletion() {
  mock.request.mockResolvedValueOnce({ id: "proof-id" }).mockResolvedValueOnce({ id: "request-id" });
  return pollCommand(deletion);
}

it.each<[string, Command, typeof options, Record<string, string>, object]>([
  ["a password alone", deletion, options, { [PASSWORD]: "fixture password" }, { currentPassword: "fixture password" }],
  ["a password and a code", { action: "settings", enabled: true, localTime: "03:00", keepScheduled: 7 },
    { ...options, authenticator: true }, { [PASSWORD]: "fixture password", [CODE]: "123456" },
    { currentPassword: "fixture password", code: "123456" }],
  ["a code alone, of an account without a password", { action: "retire", id: "old-key" },
    { ...options, password: false, authenticator: true }, { [CODE]: "123456" }, { code: "123456" }],
])("sends %s to the proof together with the command", async (_, command, factors, typed, sent) => {
  mock.request.mockResolvedValueOnce({ id: "proof-id" });
  sendCommand(command, typed, factors);
  await vi.waitFor(() => expect(mock.request).toHaveBeenCalledTimes(2));
  expect(mock.request.mock.calls[0]).toEqual(["/proof", proofOf(command, sent)]);
});

it("sends the password again with the code that the API asked for only in its first answer", async () => {
  const missing = "인증 앱의 6자리 코드를 입력하세요.";
  mock.request.mockRejectedValueOnce({ code: "validation_failed", message: "입력값이 올바르지 않습니다.", fieldErrors: { code: missing } })
    .mockResolvedValueOnce({ id: "proof-id" });
  const typed: Record<string, string> = { [PASSWORD]: "fixture password" };
  const { render, press } = sendCommand(deletion, typed, { ...options, authenticator: true });
  await vi.waitFor(() => expect(view(render).find((el) => el.type === Field && el.props.label === CODE)?.props.error).toBe(missing));
  await vi.waitFor(() => expect(isPending(render)).toBe(false));
  typed[CODE] = "123456";
  press();
  await vi.waitFor(() => expect(mock.request).toHaveBeenCalledTimes(3));
  expect(mock.request.mock.calls).toEqual([
    ["/proof", proofOf(deletion, { currentPassword: "fixture password", code: "" })],
    ["/proof", proofOf(deletion, { currentPassword: "fixture password", code: "123456" })],
    [`/${epoch}/delete`, { proofId: "proof-id" }],
  ]);
});

it.each([
  ["got no answer in time", new DOMException("signal timed out", "TimeoutError"), TIMEOUT_ERROR, undefined],
  ["got a 504 or 524 of a proxy", { code: REQUEST_TIME_OVER, message: TIMEOUT_ERROR }, TIMEOUT_ERROR, undefined],
  ["lost its connection", new TypeError("Failed to fetch"), LOST, undefined],
  ["met a commit without an answer", { code: "service_unavailable", message: "fixture database" }, "fixture database", undefined],
  ["came a second time with the same proof", { code: "backup_proof_used", message: "fixture used" }, "fixture used", undefined],
  ["met an ended login", { code: "unauthorized", message: "fixture login" }, "fixture login", undefined],
  ["found no file, which an earlier deletion may have removed", { code: "backup_not_found", message: "fixture missing" }, "fixture missing", undefined],
  ["was refused", { code: "forbidden", message: "fixture refusal" }, "fixture refusal", KEPT],
  ["came with an expired proof", { code: "backup_proof_expired", message: "fixture expired" }, "fixture expired", KEPT],
])("says that the file is still there only when the deletion %s", async (_, answer, title, body) => {
  mock.request.mockResolvedValueOnce({ id: "proof-id" }).mockRejectedValueOnce(answer).mockResolvedValueOnce({ result: "verified" });
  const { banner } = sendDeletion();
  await vi.waitFor(() => expect(banner()).toBeDefined());
  // Without a sure answer the archive is read once more; a refusal needs no second look.
  expect(mock.request.mock.calls).toEqual([
    ["/proof", proofOf(deletion)], [`/${epoch}/delete`, { proofId: "proof-id" }], ...body ? [] : [[`/${epoch}`]],
  ]);
  expect(banner()!.props.title).toBe(title);
  expect(banner()!.props.children).toBe(body);
  expect(mock.replace).not.toHaveBeenCalled();
});

// The settings stand in no list.
it.each([
  ["our own limit was over", new DOMException("signal timed out", "TimeoutError")],
  ["a proxy gave up waiting", { code: REQUEST_TIME_OVER, message: TIMEOUT_ERROR }],
])("names no list after the backup settings when %s", async (_, answer) => {
  mock.request.mockResolvedValueOnce({ id: "proof-id" }).mockRejectedValueOnce(answer);
  const settings = sendCommand({ action: "settings", enabled: true, localTime: "03:00", keepScheduled: 7 });
  await vi.waitFor(() => expect(settings.banner()).toBeDefined());
  expect(settings.banner()!.props.title).toBe(TIMEOUT_RELOAD);
  expect(mock.replace).not.toHaveBeenCalled();
});

it("only asks for another try when a key was not shown in time", async () => {
  mock.request.mockResolvedValueOnce({ id: "proof-id" }).mockRejectedValueOnce(new DOMException("signal timed out", "TimeoutError"));
  const { render } = sendCommand({ action: "export", id: "key-id" });
  await vi.waitFor(() => expect(view(render).find((el) => el.type === Banner && el.props.title === "키를 보여 주지 못했습니다")?.props.children)
    .toBe(TIMEOUT_RETRY));
});

it("names the reload when the note after a restore got no answer in time", async () => {
  mock.request.mockRejectedValue(new DOMException("signal timed out", "TimeoutError"));
  const inner = RestoreNotice({ record }) as ReactElement<{ record: RestoreRecord }>;
  const render = () => (inner.type as (props: typeof inner.props) => ReactNode)(inner.props);
  await click(view(render).find((el) => el.type === Button)!);
  expect(view(render).some((el) => el.type === Banner && el.props.title === TIMEOUT_RELOAD)).toBe(true);
});

it("says that the file is still there when the proof failed and no deletion was sent", async () => {
  mock.request.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  const { banner } = sendDeletion();
  await vi.waitFor(() => expect(banner()).toBeDefined());
  expect(mock.request).toHaveBeenCalledExactlyOnceWith("/proof", proofOf(deletion));
  expect(banner()!.props.title).toBe(LOST);
  expect(banner()!.props.children).toBe(KEPT);
});

it.each([
  ["our own limit was over", new DOMException("signal timed out", "TimeoutError")],
  ["a proxy gave up waiting", { code: REQUEST_TIME_OVER, message: TIMEOUT_ERROR }],
])("says once that the file is still there when the proof got no answer in time: %s", async (_, answer) => {
  mock.request.mockRejectedValueOnce(answer);
  const { banner } = sendDeletion();
  await vi.waitFor(() => expect(banner()).toBeDefined());
  expect(mock.request).toHaveBeenCalledExactlyOnceWith("/proof", proofOf(deletion));
  expect(banner()!.props.title)
    .toBe("정해진 시간 안에 응답이 없어 요청을 중단했습니다. 파일은 지우지 않았습니다. 잠시 후 다시 시도하세요.");
  expect(banner()!.props.children).toBeUndefined();
});

// The list, the detail and the health of backups read these.
it.each([
  ["backup_failed", "백업을 만들지 못했습니다."],
  ["backup_interrupted", "백업 도중 서버가 중지됐습니다."],
  ["backup_disk_full", "백업에 필요한 공간이 부족합니다."],
])("keeps the sentence for a backup that was not made: %s", (code, sentence) => {
  expect(backupReason(code)).toBe(sentence);
});

it.each([
  ["met an ended login", () => Promise.reject({ code: "unauthorized", message: "fixture login" }), "fixture login", undefined],
  // The same code proves something as the answer to the deletion, and nothing as the answer to a poll.
  ["was refused", () => Promise.reject({ code: "forbidden", message: "fixture refusal" }), "fixture refusal", undefined],
  ["found a stopped worker", async () => ({ finishedAt: at, result: "backup_interrupted" }),
    "삭제하는 중에 서버가 중지됐습니다. 파일은 이미 지워졌을 수 있으니 목록에서 확인하세요.", undefined],
  ["found a failure that can follow the removal", async () => ({ finishedAt: at, result: "backup_failed" }),
    "삭제를 마치지 못했습니다. 파일은 이미 지워졌을 수 있으니 목록에서 확인하세요.", undefined],
  ["found a full disk", async () => ({ finishedAt: at, result: "backup_disk_full" }),
    "디스크 공간이 부족해 삭제를 마치지 못했습니다. 파일은 이미 지워졌을 수 있으니 목록에서 확인하세요.", undefined],
  ["found no file", async () => ({ finishedAt: at, result: "backup_not_found" }), "이 서버에 파일 없음", undefined],
  ["found no storage", async () => ({ finishedAt: at, result: "backup_location_unavailable" }), "백업 저장 위치를 사용할 수 없습니다.", KEPT],
  ["found the limit of deletions", async () => ({ finishedAt: at, result: "backup_delete_rate_limited", retryMinutes: 5 }),
    "삭제 요청이 너무 잦습니다. 5분 뒤 다시 시도하세요.", KEPT],
])("says that the file of an accepted deletion is still there only for a sure result: the poll %s", async (_, answer, title, body) => {
  const { banner, poll } = await pollDeletion();
  mock.request.mockImplementationOnce(answer).mockResolvedValueOnce({ result: "verified" });
  await poll();
  expect(mock.request.mock.calls.slice(2)).toEqual([["/requests/request-id"], ...body ? [] : [[`/${epoch}`]]]);
  expect(banner()!.props.title).toBe(title);
  expect(banner()!.props.children).toBe(body);
  expect(mock.replace).not.toHaveBeenCalled();
});

it.each([
  ["the deletion lost its answer", async () => {
    mock.request.mockResolvedValueOnce({ id: "proof-id" }).mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ result: "deleted" });
    return sendDeletion();
  }],
  ["one poll lost its answer", async () => {
    const screen = await pollDeletion();
    mock.request.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce({ finishedAt: at, result: "ok" });
    await screen.poll();
    expect(mock.replace).not.toHaveBeenCalled();
    expect(screen.banner()).toBeUndefined();
    await screen.poll();
    expect(mock.request.mock.calls.slice(2)).toEqual([["/requests/request-id"], ["/requests/request-id"]]);
    return screen;
  }],
  ["every poll lost its answer", async () => {
    const screen = await pollDeletion();
    losePolls("deleted");
    for (let count = 0; count < LOST_POLLS; count++) await screen.poll();
    return screen;
  }],
  ["the worker found no file, because an earlier request had removed it", async () => {
    const screen = await pollDeletion();
    mock.request.mockResolvedValueOnce({ finishedAt: at, result: "backup_not_found" }).mockResolvedValueOnce({ result: "deleted" });
    await screen.poll();
    return screen;
  }],
  ["the worker was stopped after the removal", async () => {
    const screen = await pollDeletion();
    mock.request.mockResolvedValueOnce({ finishedAt: at, result: "backup_interrupted" }).mockResolvedValueOnce({ result: "deleted" });
    await screen.poll();
    return screen;
  }],
])("goes to the list like after any deletion when the archive is gone although %s", async (_, act) => {
  const { banner } = await act();
  await vi.waitFor(() => expect(mock.replace).toHaveBeenCalledExactlyOnceWith("/admin/backups"));
  expect(mock.refresh).toHaveBeenCalledOnce();
  expect(banner()).toBeUndefined();
});

it("watches an accepted deletion over lost polls and says after the last one that it may have been done", async () => {
  const { render, banner, poll } = await pollDeletion();
  const waiting = () => view(render).some((el) => el.type === Button && el.props.variant === "danger" && el.props.pending === true);
  losePolls("verified");
  for (let count = 1; count < LOST_POLLS; count++) await poll();
  // One answer starts the count again.
  mock.request.mockResolvedValueOnce({ finishedAt: null });
  await poll();
  for (let count = 1; count < LOST_POLLS; count++) await poll();
  expect(mock.request).not.toHaveBeenCalledWith(`/${epoch}`);
  expect(banner()).toBeUndefined();
  expect(waiting()).toBe(true);
  await poll();
  expect(mock.request).toHaveBeenLastCalledWith(`/${epoch}`);
  expect(banner()!.props.title).toBe(TIMEOUT_ERROR);
  expect(banner()!.props.children).toBeUndefined();
  expect(waiting()).toBe(false);
  expect(mock.replace).not.toHaveBeenCalled();
});

it("leaves the person where they are when they went on before the archive was read again", async () => {
  let read = () => {};
  mock.request.mockResolvedValueOnce({ id: "proof-id" }).mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockReturnValueOnce(new Promise((resolve) => { read = () => resolve({ result: "deleted" }); }));
  const { render } = sendDeletion();
  const cleanups = mock.effects.map((effect) => effect());
  await vi.waitFor(() => expect(mock.request).toHaveBeenLastCalledWith(`/${epoch}`));
  for (const cleanup of cleanups) if (typeof cleanup === "function") cleanup();
  read();
  // The wait of the button ends with the whole press.
  await vi.waitFor(() => expect(view(render).some((el) => el.type === Button && el.props.pending === true)).toBe(false));
  expect(mock.replace).not.toHaveBeenCalled();
  expect(mock.refresh).not.toHaveBeenCalled();
});

it("goes to the list at the second press when the first one, whose answer was lost, has deleted the file", async () => {
  mock.request.mockResolvedValueOnce({ id: "proof-1" }).mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValueOnce({ result: "verified" });
  const { banner, press } = sendDeletion();
  await vi.waitFor(() => expect(banner()?.props.title).toBe(LOST));
  mock.request.mockResolvedValueOnce({ id: "proof-2" }).mockRejectedValueOnce({ code: "backup_not_found", message: "이 서버에 파일 없음" })
    .mockResolvedValueOnce({ result: "deleted" });
  press();
  await vi.waitFor(() => expect(mock.replace).toHaveBeenCalledExactlyOnceWith("/admin/backups"));
  expect(mock.request).toHaveBeenCalledWith(`/${epoch}/delete`, { proofId: "proof-2" });
  expect(banner()).toBeUndefined();
});

it("shows the first error when the archive cannot be read again", async () => {
  mock.request.mockResolvedValueOnce({ id: "proof-id" }).mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockRejectedValueOnce({ code: "unauthorized", message: "fixture login" });
  const { banner } = sendDeletion();
  await vi.waitFor(() => expect(banner()).toBeDefined());
  expect(banner()!.props.title).toBe(LOST);
  expect(banner()!.props.children).toBeUndefined();
});

const oldKey = { ...currentKey, id: "old-key" };
const newKey = { ...currentKey, id: "new-key", createdAt: "2026-11-27T02:42:00Z", savedAt: null, shownAt: null };
const formerKey = { ...oldKey, current: false };
type KeyCommand = { command: Command; address: string; before: object[]; after: object[]; page: string };
const rotation: KeyCommand = {
  command: { action: "rotate" }, address: "/keys/rotate", before: [oldKey], after: [newKey, formerKey],
  page: "/admin/backups/keys/new-key",
};
const retirement: KeyCommand = {
  command: { action: "retire", id: "old-key" }, address: "/keys/old-key/retire", before: [newKey, formerKey], after: [newKey],
  page: "/admin/backups/keys",
};
const lose = () => { throw new TypeError("Failed to fetch"); };

/** The API behind the two key screens: it queues the command, and no status poll gets an answer. It has no other address. */
function keyApi({ address, before }: KeyCommand) {
  const api: Record<"keys" | "queue" | "poll", () => unknown> = { keys: () => before, queue: () => ({ id: "request-id" }), poll: lose };
  mock.request.mockImplementation(async (url: string) => {
    switch (url) {
      case "/proof": return { id: "proof-id" };
      case "/keys": return api.keys();
      case address: return api.queue();
      case "/requests/request-id": return api.poll();
    }
    wrongAddresses.push(url);
    throw { code: "not_found", message: "fixture address" };
  });
  return api;
}

function isPending(render: () => ReactNode) {
  return view(render).some((el) => el.type === Button && el.props.pending === true);
}

it.each([
  ["새 키 만들기", rotation, "?request=request-id"],
  ["키 폐기", retirement, ""],
])("watches an accepted 「%s」 over lost polls and goes on like after success when the list of keys proves it", async (_, unit, query) => {
  const api = keyApi(unit);
  const { render, banner, poll } = await pollCommand(unit.command);
  expect(mock.request).toHaveBeenCalledWith(unit.address, { proofId: "proof-id" });
  api.keys = () => unit.after;
  for (let count = 1; count < LOST_POLLS; count++) await poll();
  expect(banner()).toBeUndefined();
  expect(isPending(render)).toBe(true);
  expect(mock.replace).not.toHaveBeenCalled();
  await poll();
  expect(mock.replace).toHaveBeenCalledExactlyOnceWith(unit.page + query);
  expect(mock.refresh).toHaveBeenCalledOnce();
  expect(banner()).toBeUndefined();
});

it.each([
  ["새 키 만들기", rotation, "?request=request-id"],
  ["키 폐기", retirement, ""],
])("takes the result of 「%s」 from the poll after a lost one, without the list of keys", async (_, unit, query) => {
  const api = keyApi(unit);
  const { banner, poll } = await pollCommand(unit.command);
  api.keys = lose;
  await poll();
  expect(banner()).toBeUndefined();
  api.poll = () => ({ finishedAt: at, result: "ok", keyId: unit === rotation ? "new-key" : null });
  await poll();
  expect(mock.replace).toHaveBeenCalledExactlyOnceWith(unit.page + query);
});

it.each([
  ["「새 키 만들기」 with the same current key", rotation, () => rotation.before],
  ["「새 키 만들기」 with an older current key, as after a restore", rotation, () => [{ ...oldKey, id: "older-key", createdAt: "2026-11-26T01:42:00Z" }]],
  ["「새 키 만들기」 without a list", rotation, lose],
  ["「키 폐기」 with the key still in the list", retirement, () => retirement.before],
  ["「키 폐기」 without a list", retirement, lose],
])("says after the last lost poll that the command may have been done: %s", async (_, unit, keys) => {
  const api = keyApi(unit);
  const { render, banner, poll } = await pollCommand(unit.command);
  api.keys = keys;
  for (let count = 0; count < LOST_POLLS; count++) await poll();
  expect(mock.request).toHaveBeenLastCalledWith("/keys");
  expect(banner()!.props.title).toBe(TIMEOUT_ERROR);
  expect(banner()!.props.children).toBeUndefined();
  expect(isPending(render)).toBe(false);
  expect(mock.replace).not.toHaveBeenCalled();
});

it.each([
  ["a lost answer", lose, LOST],
  ["a refusal", () => Promise.reject({ code: "forbidden", message: "fixture refusal" }), "fixture refusal"],
])("does not send the first 「새 키 만들기」 while the keys cannot be read: %s", async (_, keys, title) => {
  const api = keyApi(rotation);
  api.keys = keys;
  const { render, banner, press } = sendCommand(rotation.command);
  await vi.waitFor(() => expect(banner()?.props.title).toBe(title));
  await vi.waitFor(() => expect(isPending(render)).toBe(false));
  expect(rotations()).toHaveLength(0);
  expect(mock.replace).not.toHaveBeenCalled();
  // The answer to the next press is lost, and the date of the old key read by then proves the new one.
  api.keys = () => rotation.before;
  api.queue = lose;
  press();
  await vi.waitFor(() => expect(rotations()).toHaveLength(1));
  await vi.waitFor(() => expect(banner()?.props.title).toBe(LOST));
  api.keys = () => rotation.after;
  press();
  await vi.waitFor(() => expect(mock.replace).toHaveBeenCalledExactlyOnceWith(rotation.page));
  expect(rotations()).toHaveLength(1);
});

it("does not take a key for a new one when the list named no current key before 「새 키 만들기」", async () => {
  const api = keyApi(rotation);
  api.keys = () => [formerKey];
  const { banner, poll } = await pollCommand(rotation.command);
  expect(mock.request).toHaveBeenCalledWith("/keys/rotate", { proofId: "proof-id" });
  api.keys = () => rotation.after;
  for (let count = 0; count < LOST_POLLS; count++) await poll();
  expect(banner()!.props.title).toBe(TIMEOUT_ERROR);
  expect(mock.replace).not.toHaveBeenCalled();
});

it.each([
  ["새 키 만들기", rotation],
  ["키 폐기", retirement],
])("ends the watching of 「%s」 at the first poll that is refused", async (_, unit) => {
  const api = keyApi(unit);
  const { render, banner, poll } = await pollCommand(unit.command);
  api.poll = () => { throw { code: "unauthorized", message: "fixture login" }; };
  await poll();
  expect(banner()!.props.title).toBe("fixture login");
  expect(isPending(render)).toBe(false);
  expect(mock.replace).not.toHaveBeenCalled();
});

it.each([
  ["「새 키 만들기」 stopped at any point", rotation, "backup_interrupted",
    "새 키를 만드는 중에 서버가 중지됐습니다. 키가 이미 만들어졌을 수 있으니 키 목록에서 확인하세요."],
  ["「새 키 만들기」 failed", rotation, "backup_failed",
    "새 키 만들기를 마치지 못했습니다. 키가 이미 만들어졌을 수 있으니 키 목록에서 확인하세요."],
  ["「키 폐기」 stopped at any point", retirement, "backup_interrupted",
    "키를 폐기하는 중에 서버가 중지됐습니다. 이미 폐기됐을 수 있으니 키 목록에서 확인하세요."],
  ["「키 폐기」 failed", retirement, "backup_failed",
    "키 폐기를 마치지 못했습니다. 키가 이미 폐기됐을 수 있으니 키 목록에서 확인하세요."],
  // The API queues a second retirement like the first. Its worker then finds no key.
  ["a second 「키 폐기」", retirement, "backup_key_missing", "키를 찾을 수 없습니다."],
])("lets the list of keys decide about a failed request: %s", async (_, unit, result, title) => {
  for (const done of [false, true]) {
    mock.props = [];
    mock.refs = [];
    const api = keyApi(unit);
    const { banner, poll } = await pollCommand(unit.command);
    api.poll = () => ({ finishedAt: at, result, keyId: null });
    if (done) api.keys = () => unit.after;
    await poll();
    if (done) {
      expect(mock.replace).toHaveBeenCalledExactlyOnceWith(unit.page);
      expect(banner()).toBeUndefined();
    } else {
      expect(mock.replace).not.toHaveBeenCalled();
      expect(banner()!.props.title).toBe(title);
    }
  }
});

it.each([
  ["새 키 만들기", rotation],
  ["키 폐기", retirement],
])("goes on like after success when 「%s」 itself lost its answer and the list of keys proves it", async (_, unit) => {
  const api = keyApi(unit);
  api.queue = () => {
    api.keys = () => unit.after;
    return lose();
  };
  const { banner } = sendCommand(unit.command);
  await vi.waitFor(() => expect(mock.replace).toHaveBeenCalledExactlyOnceWith(unit.page));
  expect(banner()).toBeUndefined();
});

const rotations = () => mock.request.mock.calls.filter(([url]) => url === "/keys/rotate");

it("finds at the second press the key of a first 「새 키 만들기」 whose answer was lost", async () => {
  const api = keyApi(rotation);
  api.queue = lose;
  const { banner, press } = sendCommand(rotation.command);
  await vi.waitFor(() => expect(banner()?.props.title).toBe(LOST));
  expect(mock.replace).not.toHaveBeenCalled();
  // The worker makes the key of the first press only now.
  api.keys = () => rotation.after;
  press();
  await vi.waitFor(() => expect(mock.replace).toHaveBeenCalledExactlyOnceWith(rotation.page));
  expect(banner()).toBeUndefined();
  // It only read the list: another request would make a second key.
  expect(rotations()).toHaveLength(1);
});

it("sends 「새 키 만들기」 again at the second press when the first one made no key", async () => {
  const api = keyApi(rotation);
  api.queue = lose;
  const { banner, press } = sendCommand(rotation.command);
  await vi.waitFor(() => expect(banner()?.props.title).toBe(LOST));
  press();
  await vi.waitFor(() => expect(rotations()).toHaveLength(2));
  await vi.waitFor(() => expect(banner()?.props.title).toBe(LOST));
  expect(mock.replace).not.toHaveBeenCalled();
});

it("sends nothing at the second press while the list of keys cannot be read", async () => {
  const api = keyApi(rotation);
  api.queue = lose;
  const { render, banner, press } = sendCommand(rotation.command);
  await vi.waitFor(() => expect(banner()?.props.title).toBe(LOST));
  const reads = () => mock.request.mock.calls.filter(([url]) => url === "/keys").length;
  const before = reads();
  api.keys = lose;
  press();
  await vi.waitFor(() => expect(reads()).toBeGreaterThan(before));
  await vi.waitFor(() => expect(isPending(render)).toBe(false));
  expect(banner()?.props.title).toBe(LOST);
  // The first press may have made a key: another request would make a second one.
  expect(rotations()).toHaveLength(1);
  expect(mock.replace).not.toHaveBeenCalled();
  // The next press reads the list again and finds that key.
  api.keys = () => rotation.after;
  press();
  await vi.waitFor(() => expect(mock.replace).toHaveBeenCalledExactlyOnceWith(rotation.page));
  expect(rotations()).toHaveLength(1);
});

/** The list of keys answers only when `read` is called. */
function holdKeys(api: ReturnType<typeof keyApi>) {
  const held = { read: () => {} };
  api.keys = () => new Promise((resolve) => { held.read = () => resolve(rotation.after); });
  return held;
}

it("leaves the person where they are when they went on while the second press read the list", async () => {
  const api = keyApi(rotation);
  api.queue = lose;
  const { render, banner, press } = sendCommand(rotation.command);
  const cleanups = mock.effects.map((effect) => effect());
  await vi.waitFor(() => expect(banner()?.props.title).toBe(LOST));
  const held = holdKeys(api);
  press();
  await vi.waitFor(() => expect(mock.request).toHaveBeenLastCalledWith("/keys"));
  for (const cleanup of cleanups) if (typeof cleanup === "function") cleanup();
  held.read();
  await vi.waitFor(() => expect(isPending(render)).toBe(false));
  expect(mock.replace).not.toHaveBeenCalled();
  expect(rotations()).toHaveLength(1);
});

it.each([
  ["a failed request", 1, () => ({ finishedAt: at, result: "backup_interrupted", keyId: null })],
  ["the last lost poll", LOST_POLLS, lose],
])("leaves the person where they are when they went on while the list was read after %s", async (_, polls, answer) => {
  const api = keyApi(rotation);
  const { banner, poll, leave } = await pollCommand(rotation.command);
  api.poll = answer;
  for (let count = 1; count < polls; count++) await poll();
  const held = holdKeys(api);
  const last = poll();
  await vi.waitFor(() => expect(mock.request).toHaveBeenLastCalledWith("/keys"));
  leave();
  held.read();
  await last;
  expect(mock.replace).not.toHaveBeenCalled();
  expect(mock.refresh).not.toHaveBeenCalled();
  expect(banner()).toBeUndefined();
});

it.each([
  ["goes to 「백업」 after the settings are saved", false],
  ["leaves the person where they are when they went on before the settings were saved", true],
])("%s", async (_, leaves) => {
  let save = () => {};
  mock.request.mockResolvedValueOnce({ id: "proof-id" })
    .mockReturnValueOnce(new Promise((resolve) => { save = () => resolve({ ok: true }); }));
  const { render } = sendCommand({ action: "settings", enabled: true, localTime: "03:00", keepScheduled: 7 });
  const cleanups = mock.effects.map((effect) => effect());
  await vi.waitFor(() => expect(mock.request).toHaveBeenLastCalledWith("/settings", expect.anything(), "PUT"));
  if (leaves) for (const cleanup of cleanups) if (typeof cleanup === "function") cleanup();
  save();
  await vi.waitFor(() => expect(isPending(render)).toBe(false));
  expect(mock.replace.mock.calls).toEqual(leaves ? [] : [["/admin/backups"]]);
  expect(mock.refresh).toHaveBeenCalledTimes(leaves ? 0 : 1);
});

it("names the step of a renewal whose TXT was being checked at the backup", () => {
  const html = renderToStaticMarkup(<HeldWork holds={[{ ...hold, kind: "manual_dns", mode: null, step: "verifying" }]} />);
  expect(html).toContain("수동 DNS 주문");
  expect(html).toContain("TXT 확인·검증 중");
  expect(html).not.toContain("작업은 끝남");
});

it("shows only release on an orphan and releases only after ConfirmDialog confirmation", async () => {
  const html = renderToStaticMarkup(<HeldWork holds={[hold]} />);
  expect(html).toContain("삭제된 인증서");
  expect(html).toContain("old.example.test");
  expect(html).not.toContain("<dialog");
  expect(html).not.toMatch(/<button[^>]*>(?:(?!<\/button>)[^])*새로 시작/);
  expect(html).not.toContain('href="/certificates/c-1"');
  expect(renderToStaticMarkup(<HeldWork holds={[]} />)).toBe("");

  const render = () => RestoreHoldActions({ hold, restartLabel: "새로 시작" });
  const open = () => click(view(render).find((el) => el.type === Button)!);
  const dialog = () => view(render).find((el) => el.type === ConfirmDialog)!;
  expect(dialog().props.open).toBe(false);
  await open();
  expect(dialog().props.open).toBe(true);
  expect(dialog().props.portal).toBe(true);
  expect(mock.request).not.toHaveBeenCalled();
  (dialog().props.onClose as () => void)();
  expect(dialog().props.open).toBe(false);
  expect(mock.request).not.toHaveBeenCalled();
  await open();
  (dialog().props.onConfirm as () => void)();
  expect(mock.request).toHaveBeenCalledExactlyOnceWith(`/restore/holds/${hold.id}/release`, undefined, "POST");
  await vi.waitFor(() => expect(mock.refresh).toHaveBeenCalledOnce());
});

const path = (id: string, operation: string) => [`/restore/holds/${id}/${operation}`, undefined, "POST"];

it.each([
  ["both are released", [], [["a", "release"], ["b", "release"]], true, "보류를 풀었습니다."],
  // The API answers 404 only for a hold that is no longer open.
  ["somebody else cleared the first", [{ code: "not_found", message: "fixture 404" }], [["a", "release"], ["b", "release"]], true, "보류를 풀었습니다."],
  ["the first fails", [new TypeError("Failed to fetch")], [["a", "release"]], false, LOST],
  ["the second fails", [undefined, { code: "service_unavailable", message: "fixture database" }],
    [["a", "release"], ["b", "release"]], false, "fixture database"],
])("releases all open holds of a certificate in one press and reads the page again: %s", async (_, answers, calls, ok, message) => {
  for (const answer of answers) if (answer) mock.request.mockRejectedValueOnce(answer); else mock.request.mockResolvedValueOnce({ ok: true });
  const onResult = vi.fn();
  const held = { ...hold, id: "a", orphan: false };
  const render = () => RestoreHoldActions({ hold: held, rest: [{ ...held, id: "b", kind: "manual_dns" }], restartLabel: "지금 갱신", detail: true, onResult });
  const buttons = () => view(render).filter((el) => el.type === Button);
  (buttons()[1]!.props.onClick as () => void)();
  (view(render).find((el) => el.type === ConfirmDialog)!.props.onConfirm as () => void)();
  await vi.waitFor(() => expect(onResult).toHaveBeenCalledExactlyOnceWith({ ok, message }));
  expect(mock.request.mock.calls).toEqual(calls.map(([id, operation]) => path(id!, operation!)));
  expect(mock.refresh).toHaveBeenCalledOnce();
  // After a failure the same button takes the holds that are left.
  await vi.waitFor(() => expect(buttons().map((el) => el.props.disabled)).toEqual([ok, ok]));
});

it("restarts a certificate with two holds with one request: the API clears both", async () => {
  const held = { ...hold, id: "a", orphan: false };
  const render = () => RestoreHoldActions({ hold: held, rest: [{ ...held, id: "b" }], restartLabel: "지금 갱신", detail: true });
  (view(render).find((el) => el.type === Button)!.props.onClick as () => void)();
  await vi.waitFor(() => expect(mock.refresh).toHaveBeenCalledOnce());
  expect(mock.request.mock.calls).toEqual([path("a", "restart")]);
});

it("keeps the error of a single hold that is no longer open", async () => {
  mock.request.mockRejectedValueOnce({ code: "not_found", message: "fixture 404" });
  const onResult = vi.fn();
  const render = () => RestoreHoldActions({ hold, restartLabel: "새로 시작", onResult });
  await click(view(render).find((el) => el.type === Button)!);
  (view(render).find((el) => el.type === ConfirmDialog)!.props.onConfirm as () => void)();
  await vi.waitFor(() => expect(onResult).toHaveBeenCalledExactlyOnceWith({ ok: false, message: "fixture 404" }));
  expect(mock.refresh).not.toHaveBeenCalled();
});

it.each([
  ["restart", 0, new DOMException("signal timed out", "TimeoutError")],
  ["release", 1, { code: REQUEST_TIME_OVER, message: TIMEOUT_ERROR }],
] as const)("reads the page again when the %s of a single hold may have been done", async (operation, index, answer) => {
  mock.request.mockRejectedValueOnce(answer);
  const onResult = vi.fn();
  const render = () => RestoreHoldActions({ hold: { ...hold, orphan: false }, restartLabel: "새로 시작", detail: true, onResult });
  (view(render).filter((el) => el.type === Button)[index]!.props.onClick as () => void)();
  if (operation === "release") (view(render).find((el) => el.type === ConfirmDialog)!.props.onConfirm as () => void)();
  await vi.waitFor(() => expect(onResult).toHaveBeenCalledExactlyOnceWith({ ok: false, message: TIMEOUT_RELOAD }));
  expect(mock.request.mock.calls).toEqual([path(hold.id, operation)]);
  expect(mock.refresh).toHaveBeenCalledOnce();
});

it.each([["restart", 0], ["release", 1]] as const)("shows the wait on the pressed hold button only: %s", async (operation, index) => {
  let finish = () => {};
  mock.request.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
  const render = () => RestoreHoldActions({ hold: { ...hold, orphan: false }, restartLabel: "새로 시작", detail: true });
  const buttons = () => view(render).filter((el) => el.type === Button);
  expect(buttons().map((el) => [el.props.children, el.props.pendingLabel, el.props.pending])).toEqual([
    ["새로 시작", "시작 중…", false], ["보류 풀기", "푸는 중…", false],
  ]);
  (buttons()[index]!.props.onClick as () => void)();
  if (operation === "release") (view(render).find((el) => el.type === ConfirmDialog)!.props.onConfirm as () => void)();
  expect(buttons().map((el) => el.props.pending)).toEqual([index === 0, index === 1]);
  expect(buttons().every((el) => el.props.disabled)).toBe(true);
  finish();
  await vi.waitFor(() => expect(buttons().map((el) => el.props.pending)).toEqual([false, false]));
  // Done: the work starts once.
  expect(buttons().every((el) => el.props.disabled)).toBe(true);
});

it("shows the wait on the button that proves the identity: password or passkey", async () => {
  mock.request.mockReturnValue(new Promise(() => {}));
  const render = () => BackupOperation({
    command: { action: "delete", id: epoch }, options: { password: true, passkey: true, authenticator: false }, back: "/admin/backups",
  });
  const waits = () => view(render).filter((el) => el.type === Button).map((el) => [el.props.pendingLabel, el.props.pending, el.props.disabled]);
  expect(waits()).toEqual([["확인 중…", false, false], ["처리 중…", false, false]]);
  (view(render).filter((el) => el.type === Button)[0]!.props.onClick as () => void)();
  expect(waits()).toEqual([["확인 중…", true, true], ["처리 중…", false, true]]);
});

it("runs the offline restore through the backup entrypoint and uses the running image version", async () => {
  mock.page.mockResolvedValueOnce({ restore: null }).mockResolvedValueOnce([]);
  const guide = await RestoreGuidePage();
  const commands = elements(guide).filter((element) => element.type === CodePane)
    .map((element) => element.props.code as string);
  expect(commands[1]).toBe("docker compose stop -t 600 nginx-web-ui");
  const command = commands.find((code) => code.startsWith("docker run"));
  expect(command).toMatch(/^docker run --rm --network none[^\n]*\n {2}--entrypoint \/usr\/local\/bin\/nwui-backup[^\n]*\n/);
  expect(command).toMatch(/nginx-web-ui:9\.8\.7-arm64[^\n]*\n {2}restore \/restore\/.+\.nwbk/);
  const html = renderToStaticMarkup(guide);
  expect(html).toMatch(/<section class="[^"]*guideStep[^"]*"><h3>1 · 백업 파일과 키를 한 폴더에 둡니다<\/h3>[\s\S]*?<h4[^>]*>명령<\/h4>/);
  expect(html).toMatch(/data-label="결과"[^>]*><span>거부합니다\(<code>backup_newer<\/code>\)/);
  expect(html).toContain("AMD64는 <code>9.8.7</code>, ARM64는 <code>9.8.7-arm64</code>");
  expect(html).toContain("같은 아키텍처로 복원하세요. 다른 아키텍처 복원은 아직 확인하지 않았습니다.");
  expect(html).not.toContain("아키텍처와 상관없이");
});
