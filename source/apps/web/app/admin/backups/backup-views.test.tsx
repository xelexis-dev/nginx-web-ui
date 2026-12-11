import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BackupList } from "./backup-list";
import { BackupOperation } from "./backup-operation";
import { ArchiveDetail } from "./backup-views";
import { Attachment } from "./attachment";
import { backupSize, exportFailure, runBanner, type BackupSchema, type Settings } from "./backup-api";
import { KeyDetail, KeysPageView, type Key } from "./keys/key-pages";
import { BackupSettings, scheduleBrowserTime } from "./settings/settings-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, replace() {} }) }));
vi.mock("@/components/notifications/toast-provider", () => ({ useToast: () => ({ toast() {} }) }));

const id = "3894a104-689c-4388-875d-17b13d8206ed";
const now = "2026-11-26T18:00:04.000Z";
const settings: Settings = {
  enabled: true, stale: true, lastResult: "backup_timeout", lastSuccessAt: null, nextRunAt: null,
  timeZone: "UTC", localTime: "03:00", keepScheduled: 7, location: "/var/lib/nginx-web-ui/backups", retryAt: null,
  restoreScheduleConfirmationRequired: false,
};
const data: BackupSchema<"BackupList"> = {
  settings,
  storage: { code: null, freeBytes: 1024 ** 3, requiredBytes: 64 * 1024 ** 2 },
  archives: [],
  requests: [],
  keys: [],
};

describe("backup pages", () => {
  it("uses storage, then scheduled staleness, then failure and disables creation on storage errors", () => {
    expect(runBanner(data)).toBe("stale");
    const stale = renderToStaticMarkup(<BackupList initial={data} />);
    expect(stale).toContain("48시간 넘게 자동 백업에 성공하지 못했습니다");
    expect(stale).toContain("마지막 이유는");
    expect(stale).not.toContain("마지막 백업에 실패했습니다");
    const off = { ...data, settings: { ...data.settings, enabled: false } };
    expect(runBanner(off)).toBe("failed");
    const unavailable: typeof data = { ...data, storage: { code: "backup_location_unavailable", freeBytes: null, requiredBytes: null } };
    expect(runBanner(unavailable)).toBe("backup_location_unavailable");
    const blocked = renderToStaticMarkup(<BackupList initial={unavailable} />);
    expect(blocked).toMatch(/<button[^>]*disabled[^>]*><span[^>]*><span[^>]*>지금 백업<\/span>/);
    expect(blocked).not.toContain("48시간 넘게 자동 백업에 성공하지 못했습니다");
  });

  it("labels the schedule time once, with or without a next run", () => {
    const row = (html: string) => html.slice(html.indexOf("매일 "), html.indexOf("예약 백업 7개"));
    const off = row(renderToStaticMarkup(<BackupList initial={{ ...data, settings: { ...settings, enabled: false, stale: false } }} />));
    expect(off).toMatch(/^매일 <strong class="[^"]*">03:00<\/strong><span class="[^"]*zone[^"]*"> UTC\+9<\/span>/);
    const on = row(renderToStaticMarkup(<BackupList initial={{ ...data, settings: { ...settings, stale: false, nextRunAt: "2026-11-27T18:00:00.000Z" } }} />));
    expect(on).toContain("다음 실행 <time");
    expect(on.match(/> UTC\+9</g)).toHaveLength(1);
  });

  it("keeps historical receipts visible without file actions", () => {
    const archive: BackupSchema<"BackupArchiveDetail"> = {
      id, kind: "scheduled", fileName: "nwui-backup-20261126T180004Z-scheduled-3894a104.nwbk",
      keyId: null, sizeBytes: 100, createdAt: now, verifiedAt: now, result: "verified",
      historical: true, filePresent: false, label: null, protection: null, details: null, retryAt: null,
    };
    const list = renderToStaticMarkup(<BackupList initial={{ ...data, archives: [{ ...archive, filePresent: true }] }} />);
    expect(list).toContain(`href="/admin/backups/${id}"`);
    expect(list).toContain("확인됨");
    expect(list).not.toContain("이 서버에 파일 없음");
    expect(list).not.toContain("만드는 중");
    const html = renderToStaticMarkup(<ArchiveDetail archive={archive} />);
    expect(html).toContain("이 서버에 파일 없음");
    expect(html).not.toContain(`/${id}/download`);
    expect(html).not.toContain(`/${id}/delete`);
    const protectedFile = renderToStaticMarkup(<ArchiveDetail archive={{ ...archive, historical: false, filePresent: true, protection: "newest" }} />);
    expect(protectedFile).toContain(`/${id}/download`);
    expect(protectedFile).not.toContain(`/${id}/delete`);
    expect(protectedFile).toMatch(/data-tone="neutral" data-size="sm"[^>]*><span[^>]*aria-hidden="true"[^>]*><\/span>서버 명령으로만 지울 수 있습니다/);
    expect(protectedFile).toContain("가장 최근에 확인된 백업이라 보호합니다. 꼭 지워야 하면 서버에서 <code>nwui-backup delete</code>를 쓰세요.");
    const scheduled = renderToStaticMarkup(<ArchiveDetail archive={{ ...archive, historical: false, filePresent: true, protection: "scheduled" }} />);
    expect(scheduled).toContain("가장 최근에 확인된 예약 백업 3개 중 하나라 보호합니다.");
  });

  it("shows the minimum restore version and the archive architecture requirement", () => {
    const archive: BackupSchema<"BackupArchiveDetail"> = {
      id, kind: "scheduled", fileName: null, keyId: null, sizeBytes: 100,
      createdAt: now, verifiedAt: now, result: "verified", historical: false,
      filePresent: false, label: null, protection: null, retryAt: null,
      details: {
        productVersion: "2.3.0", minReaderVersion: "2.3.0", architecture: "arm64",
        pgMajor: 17, migrationLevel: 1, sealedBrokenCounts: {},
      },
    };
    const html = renderToStaticMarkup(<ArchiveDetail archive={archive} />);
    expect(html).toContain("2.3.0 이상 · 같은 아키텍처");
  });

  it("uses the account proof fields and refuses an OIDC-only account", () => {
    const render = (password: boolean, authenticator: boolean) => renderToStaticMarkup(
      <BackupOperation command={{ action: "export", id }} options={{ password, authenticator, passkey: false }} back="/admin/backups" />,
    );
    expect(render(true, false)).toContain('name="currentPassword"');
    expect(render(true, false)).not.toContain("placeholder=");
    expect(render(true, false)).toMatch(/<form[^>]*method="post"/);
    expect(render(true, false)).not.toContain('name="code"');
    expect(render(true, true)).toContain('name="code"');
    expect(render(false, true)).not.toContain('name="currentPassword"');
    const refusal = render(false, false);
    expect(refusal).toContain('href="/account/2fa"');
    expect(refusal).toContain("계정 → 2단계 인증에서 인증 앱을 등록한 뒤 다시 시도하세요.");
    expect(refusal).not.toContain('type="submit"');
  });

  it("makes export the sole primary only for a current key awaiting export confirmation", () => {
    const key: Key = { id, current: true, createdAt: now, shownAt: null, savedAt: null, shownBy: null, archiveCount: 3 };
    const listing = renderToStaticMarkup(<KeysPageView keys={[key]} />);
    expect(listing).toContain('href="/admin/backups/keys/new"');
    expect(listing).not.toContain('nwui-btn-primary');
    const savedListing = renderToStaticMarkup(<KeysPageView keys={[{ ...key, savedAt: now }]} />);
    expect(savedListing).toMatch(/data-label="내보내기"[^>]*><span[^>]*><time[^>]*>[^<]+<\/time><span[^>]*>내보냄/);
    expect(savedListing).toMatch(/data-numeric=""[^>]*data-label="이 서버의 백업"/);
    const current = renderToStaticMarkup(<KeyDetail item={key} />);
    expect(current).toMatch(/<a[^>]*nwui-btn-primary[^>]*>내보내기<\/a>/);
    const shown = renderToStaticMarkup(<KeyDetail item={{ ...key, shownAt: now }} />);
    expect(shown).toContain('<dt>만든 때</dt>');
    expect(shown).toMatch(/<div[^>]*data-wide=""[^>]*><dt>내보내기<\/dt>/);
    const saved = renderToStaticMarkup(<KeyDetail item={{ ...key, current: false, savedAt: now }} />);
    expect(saved).toMatch(/<div class="[^"]+"><dt>내보내기<\/dt>/);
    expect(shown).toMatch(/<a[^>]*nwui-btn-primary[^>]*>다시 내보내기<\/a>/);
    const previous = renderToStaticMarkup(<KeyDetail item={{ ...key, current: false }} />);
    expect(previous).toContain("다시 내보내기");
    expect(previous).not.toContain("nwui-btn-primary");
  });

  it.each([[0, "neutral"], [1, "warning"]] as const)(
    "uses the archive count %i for a never-shown key in the backup list, key list and detail",
    (archiveCount, tone) => {
      const key: Key = { id, current: true, createdAt: now, shownAt: null, savedAt: null, shownBy: null, archiveCount };
      const archive: BackupSchema<"BackupArchive"> = {
        id, kind: "manual", fileName: null, keyId: id, sizeBytes: 100, createdAt: now,
        verifiedAt: now, result: "verified", historical: false, filePresent: true, label: null,
      };
      const list = { ...data, keys: [key], archives: archiveCount ? [archive] : [{ ...archive, filePresent: false }] };
      const status = new RegExp(`data-tone="${tone}"[^>]*><span[^>]*aria-hidden="true"[^>]*><\\/span>내보내지 않음`);
      expect(renderToStaticMarkup(<BackupList initial={list} />)).toMatch(status);
      expect(renderToStaticMarkup(<KeysPageView keys={[key]} />)).toMatch(status);
      expect(renderToStaticMarkup(<KeyDetail item={key} />)).toMatch(status);
    },
  );

  it("keeps backup sizes together with their units", () => {
    expect(backupSize(686_400_000_000)).toBe("686.4\u00a0GB");
    expect(backupSize(2_100_000)).toBe("2.1\u00a0MB");
    expect(backupSize(null)).toBe("—");
  });

  it("uses the export failure frame associated with each refusal code", () => {
    const audit = { code: "backup_export_failed", message: "Generic" };
    const invalid = { code: "backup_proof_invalid", message: "Generic" };
    expect(exportFailure(audit)).toEqual({
      title: "키를 보여 주지 못했습니다",
      body: expect.stringContaining("감사 기록을 남기지 못해"),
    });
    expect(exportFailure(invalid)).toEqual({
      title: "이 내보내기를 쓸 수 없습니다",
      body: expect.stringContaining("다른 로그인 세션에서 시작했거나 다른 키"),
    });
    expect(exportFailure(invalid, true)).toEqual({
      title: "파일을 받지 못했습니다",
      body: expect.stringContaining("다른 로그인 세션에서 시작했거나 다른 키"),
    });
  });

  it("shows pending creation and kind tags, and links to host folder setup", () => {
    const html = renderToStaticMarkup(<BackupList initial={{ ...data, archives: [{
      id, kind: "cli", fileName: null, keyId: null, sizeBytes: null, createdAt: now,
      verifiedAt: null, result: "running", historical: false, filePresent: false, label: "before-upgrade",
    }] }} />);
    expect(html).toMatch(/<button[^>]*disabled[^>]*aria-busy="true"[^>]*><span[^>]*data-pending="true">[^]*?<svg[^]*?<\/svg>백업 중…<\/span>/);
    expect(html).toMatch(/<span[^>]*data-tag=""[^>]*>서버 명령<\/span>/);
    expect(html).toMatch(/data-label="종류"[^>]*><span[^>]*><span[^>]*data-tag=""[^>]*>서버 명령<\/span><span[^>]*>before-upgrade/);
    expect(html).toMatch(/data-numeric=""[^>]*data-label="크기"/);
    expect(html).toMatch(/data-align="end"[^>]*>크기<\/th>/);
    expect(html).toMatch(/data-cell="status"[^>]*data-label="결과"/);
    expect(html).toContain('data-label="키"');
    expect(html).toContain('href="/admin/backups/settings#backup-location"');
  });

  it("keeps backup settings off by default while showing the location and proof cards", () => {
    const options = { password: true, authenticator: true, passkey: true };
    const off = renderToStaticMarkup(<BackupSettings settings={{ ...data.settings, enabled: false }} options={options} />);
    expect(off).toContain("저장 위치");
    expect(off).toContain("본인 확인");
    expect(off).toContain('hidden=""');
    const on = renderToStaticMarkup(<BackupSettings settings={{ ...data.settings, freeBytes: 1024 ** 3 }} options={options} />);
    expect(on).toContain("보관할 예약 백업");
    expect(on).toContain('min="3"');
    expect(on).toContain('max="90"');
    expect(on).toContain("남은 공간");
  });

  it("uses a native POST form for key attachments and names the browser zone", () => {
    const endpoint = `/keys/${id}/export/download`;
    const html = renderToStaticMarkup(<Attachment endpoint={endpoint} proofId={id} onError={() => {}}>파일로 받기</Attachment>);
    expect(html).toContain(`action="/api/ui/v1/admin/backups${endpoint}"`);
    expect(html).toContain('method="post"');
    expect(html).toContain('name="proofId"');
    const result = scheduleBrowserTime("03:00", "UTC", "Asia/Seoul", new Date(now));
    expect(result).toContain("12:00");
  });
});
