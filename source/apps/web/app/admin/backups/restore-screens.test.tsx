import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Banner, Button, Checkbox, CodePane, ConfirmDialog, Switch } from "@repo/ui";
import { RestoreHoldActions, type RestoreHold } from "@/components/certificates/restore-hold-actions";
import { BackupList } from "./backup-list";
import { BackupOperation } from "./backup-operation";
import { Attachment } from "./attachment";
import { HeldWork } from "./restore/held-work";
import RestoreGuidePage from "./restore/page";
import { RestoreNotice, RestoreRefreshBanner, type RestoreRecord } from "./restore-notice";
import { BackupSettings } from "./settings/settings-form";
import type { BackupSchema, Settings } from "./backup-api";

const mock = vi.hoisted(() => ({ props: [] as unknown[], cursor: 0, request: vi.fn(), page: vi.fn(), refresh: vi.fn(), replace: vi.fn(), toast: vi.fn(), effects: [] as (() => void | (() => void))[] }));
vi.mock("@/lib/api-page", () => ({ readPageApi: mock.page }));
vi.mock("@/lib/version", () => ({ APP_SEMVER: "9.8.7" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mock.refresh, replace: mock.replace }) }));
vi.mock("@/components/notifications/toast-provider", () => ({ useToast: () => ({ toast: mock.toast }) }));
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
    useRef: <T,>(value: T) => mock.cursor < 0 ? react.useRef(value) : { current: value },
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
  try { return elements(render()); } finally { mock.cursor = -1; }
}
function click(button: Element) {
  return (button.props.onClick as () => void | Promise<void>)();
}

beforeEach(() => {
  vi.resetAllMocks();
  mock.props = [];
  mock.effects = [];
  mock.cursor = -1;
  mock.request.mockResolvedValue({ ok: true });
});

afterEach(() => vi.unstubAllGlobals());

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

it("keeps the displayed restore and displays the refresh refusal when acknowledgement is stale", async () => {
  mock.request.mockRejectedValue({ code: "restore_refresh_needed", message: "stale" });
  const inner = RestoreNotice({ record }) as ReactElement<{ record: RestoreRecord }>;
  const render = () => (inner.type as (props: typeof inner.props) => ReactNode)(inner.props);
  await click(view(render).find((el) => el.type === Button)!);
  const refused = view(render);
  expect(refused.find((el) => el.type === Button)!.props.disabled).toBe(true);
  expect(refused.some((el) => el.type === RestoreRefreshBanner)).toBe(true);
  expect(renderToStaticMarkup(<RestoreRefreshBanner onRefresh={() => {}} />)).toContain("다른 복원 기록이 있습니다");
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
  const form = { currentTarget: {}, preventDefault() {} };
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
  const form = { currentTarget: {}, preventDefault() {} };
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

it("shows only release on an orphan and releases only after ConfirmDialog confirmation", async () => {
  const html = renderToStaticMarkup(<HeldWork holds={[hold]} />);
  expect(html).toContain("삭제된 인증서");
  expect(html).toContain("old.example.test");
  expect(html).not.toContain("<dialog");
  expect(html).not.toMatch(/<button[^>]*>새로 시작<\/button>/);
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
