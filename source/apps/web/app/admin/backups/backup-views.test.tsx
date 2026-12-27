import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BackupList } from "./backup-list";
import { BackupOperation } from "./backup-operation";
import { ArchiveDetail } from "./backup-views";
import { Attachment } from "./attachment";
import { HOST_BACKUP_FOLDER, REQUEST_TIME_OVER, backupRequest, backupSize, exportFailure, failure, runBanner, type BackupSchema, type Settings } from "./backup-api";
import { TIMEOUT_ERROR } from "@/lib/api-transport";
import { KeyDetail, KeysPageView, type Key } from "./keys/key-pages";
import { KeyExport } from "./key-export";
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
    expect(stale).toContain("48시간 넘게 백업에 성공하지 못했습니다");
    expect(stale).toContain("마지막 실패 이유는");
    expect(stale).not.toContain("마지막 백업에 실패했습니다");
    const off = { ...data, settings: { ...data.settings, enabled: false } };
    expect(runBanner(off)).toBe("failed");
    const unavailable: typeof data = { ...data, storage: { code: "backup_location_unavailable", freeBytes: null, requiredBytes: null } };
    expect(runBanner(unavailable)).toBe("backup_location_unavailable");
    const blocked = renderToStaticMarkup(<BackupList initial={unavailable} />);
    expect(blocked).toMatch(/<button[^>]*disabled[^>]*><span[^>]*><span[^>]*>지금 백업<\/span>/);
    expect(blocked).not.toContain("48시간 넘게 백업에 성공하지 못했습니다");
  });

  it("labels the schedule time once, with or without a next run", () => {
    const row = (html: string) => html.slice(html.indexOf("매일 "), html.indexOf("예약 백업 7개"));
    const off = row(renderToStaticMarkup(<BackupList initial={{ ...data, settings: { ...settings, enabled: false, stale: false } }} />));
    expect(off).toMatch(/^매일 <strong class="[^"]*">03:00<\/strong><span class="[^"]*zone[^"]*"> UTC\+9<\/span>/);
    const on = row(renderToStaticMarkup(<BackupList initial={{ ...data, settings: { ...settings, stale: false, nextRunAt: "2026-11-27T18:00:00.000Z" } }} />));
    expect(on).toContain("다음 정기 실행 <time");
    expect(on.match(/> UTC\+9</g)).toHaveLength(1);
  });

  it("separates recorded retries from regular times using the API response", () => {
    const retryAt = "2026-11-27T18:00:00.000Z";
    const render = (patch: Partial<Settings>) => renderToStaticMarkup(
      <BackupList initial={{ ...data, settings: { ...settings, retryAt, ...patch } }} />,
    );
    const future = render({ nextRunAt: "2026-11-28T03:00:00+09:00", localTime: "04:00" });
    expect(future).toContain("04:00");
    expect(future.match(/기록된 재시도/g)).toHaveLength(1);
    expect(future).not.toContain("다음 정기 실행");
    expect(future).not.toContain("지난 시각");
    expect(future).not.toContain("다음 시도");

    const elapsed = render({ nextRunAt: "2026-11-28T18:00:00.000Z", lastResult: "verified", stale: false });
    expect(elapsed).toContain("다음 정기 실행 <time");
    expect(elapsed).toContain("기록된 재시도 <time");
    expect(elapsed).toContain("지난 시각");
    expect(elapsed).not.toContain("마지막 백업에 실패했습니다");

    const off = render({ enabled: false, nextRunAt: retryAt });
    expect(off).not.toContain("기록된 재시도");
    expect(off).not.toContain("다음 정기 실행");
  });

  it.each(["manual", "scheduled"] as const)("omits the global retry from a failed %s archive", (kind) => {
    const archive: BackupSchema<"BackupArchiveDetail"> = {
      id, kind, fileName: null, keyId: null, sizeBytes: null, createdAt: now, verifiedAt: null,
      failedAt: now, result: "backup_timeout", historical: false, filePresent: false, label: null,
      protection: null, details: null, retryAt: "2026-11-27T18:00:00.000Z",
    };
    const html = renderToStaticMarkup(<ArchiveDetail archive={archive} />);
    expect(html).toContain("실패 이유");
    expect(html).toContain("backup_timeout");
    expect(html).not.toContain("다음 시도");
    expect(html).not.toContain("기록된 재시도");
    expect(html).not.toContain("2026-11-27T18:00");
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

  it("makes export primary for an unconfirmed current key or a key needed by a backup", () => {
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
    expect(previous).toContain("이 키를 아직 내보내지 않았습니다");
    expect(previous).toMatch(/<a[^>]*nwui-btn-primary[^>]*>내보내기<\/a>/);
    const previousShown = renderToStaticMarkup(<KeyDetail item={{ ...key, current: false, shownAt: now }} />);
    expect(previousShown).toContain("이 키는 아직 내보낸 키로 기록되지 않았습니다");
    expect(previousShown).toMatch(/<a[^>]*nwui-btn-primary[^>]*>다시 내보내기<\/a>/);
    const unused = renderToStaticMarkup(<KeyDetail item={{ ...key, current: false, archiveCount: 0 }} />);
    expect(unused).not.toContain("이 키를 아직 내보내지 않았습니다");
    expect(unused).not.toContain("nwui-btn-primary");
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

  it("tells a new key without a backup to be exported now, as a notice and not a warning", () => {
    const key: Key = { id, current: true, createdAt: now, shownAt: null, savedAt: null, shownBy: null, archiveCount: 0 };
    const row = renderToStaticMarkup(<BackupList initial={{ ...data, keys: [key] }} />);
    expect(row).toContain(`키 ${id} · 지금 내보내 서버 밖에 보관하세요.`);
    const unused = renderToStaticMarkup(<KeyDetail item={key} />);
    expect(unused).toMatch(/data-tone="info"[^>]*role="status"/);
    expect(unused).toContain("지금 내보내 서버 밖에 보관하세요.");
    expect(unused).not.toContain("백업 0개가");
    const needed = renderToStaticMarkup(<KeyDetail item={{ ...key, archiveCount: 1 }} />);
    expect(needed).toMatch(/data-tone="warning"[^>]*role="status"/);
    expect(needed).toContain("백업 1개가 이 키로 암호화돼 있습니다. 키 없이는 복원할 수 없습니다.");
    expect(renderToStaticMarkup(<KeyDetail item={{ ...key, shownAt: now }} />)).toMatch(/data-tone="warning"[^>]*role="status"/);
  });

  it("says why the exported key matters and that a new proof shows it again", () => {
    const html = renderToStaticMarkup(<KeyExport id={id} proofId={id} restart={() => {}}
      reveal={{ text: "key text", shownAt: now, expiresAt: "2026-11-26T18:05:04.000Z" }} />);
    expect(html).toContain("이 키를 서버 밖 안전한 곳에 보관하세요");
    expect(html).toContain("서버를 잃으면 이 키 없이는 백업을 복원할 수 없습니다. 다시 보려면 본인 확인이 필요합니다.");
    expect(html).not.toContain("다시 보여 주지 않습니다");
  });

  it("warns about all unexported keys needed by surviving backup files", () => {
    const oldId = "50a7aa9c-689c-4388-875d-17b13d8206ed";
    const current: Key = { id, current: true, createdAt: now, shownAt: null, savedAt: null, shownBy: null, archiveCount: 0 };
    const old: Key = { ...current, id: oldId, current: false, shownAt: now, archiveCount: 1 };
    const archive: BackupSchema<"BackupArchive"> = {
      id, kind: "manual", fileName: null, keyId: oldId, sizeBytes: 100, createdAt: now,
      verifiedAt: now, result: "verified", historical: false, filePresent: true, label: null,
    };
    const list = { ...data, keys: [current, old] };
    const one = renderToStaticMarkup(<BackupList initial={{ ...list, archives: [archive] }} />);
    expect(one).toContain("이전 백업 키를 아직 내보내지 않았습니다");
    expect(one).toContain("이 서버의 백업 1개를 복원하려면 이전 키(50a7aa9c)가 필요합니다.");
    expect(one).toContain(`href="/admin/backups/keys/${oldId}/export"`);
    const both = renderToStaticMarkup(<BackupList initial={{ ...list, archives: [archive, { ...archive, id: oldId, keyId: id }] }} />);
    expect(both).toContain("백업 키 2개를 아직 내보내지 않았습니다");
    expect(both).toMatch(/href="\/admin\/backups\/keys">키 관리<\/a>/);
    const missing = renderToStaticMarkup(<BackupList initial={{ ...list, archives: [{ ...archive, filePresent: false }] }} />);
    expect(missing).not.toContain("이전 백업 키를 아직 내보내지 않았습니다");
  });

  it.each([undefined, `/admin/backups/keys/${id}/export`])("warns about the current key before rotating when its export path is %s", (href) => {
    const html = renderToStaticMarkup(<BackupOperation command={{ action: "rotate" }}
      options={{ password: true, authenticator: false, passkey: false }} back="/admin/backups/keys"
      currentKeyExportHref={href} />);
    expect(html.includes("지금 키를 아직 내보내지 않았습니다. 새 키를 만들기 전에 먼저 내보내세요.")).toBe(Boolean(href));
    if (href) expect(html).toContain(`href="${href}">지금 키 내보내기</a>`);
    expect(html).toContain("새 키 만들기");
  });

  it("keeps backup sizes together with their units", () => {
    expect(backupSize(686_400_000_000)).toBe("686.4\u00a0GB");
    expect(backupSize(2_100_000)).toBe("2.1\u00a0MB");
    expect(backupSize(null)).toBe("—");
  });

  it("never shows the browser's own English message of a request without an answer", () => {
    // A DOMException has `code` and `message`, like a refusal of the API.
    for (const name of ["TimeoutError", "AbortError"]) {
      expect(failure(new DOMException("signal timed out", name)), name).toEqual({ code: REQUEST_TIME_OVER, message: TIMEOUT_ERROR });
    }
    const unknown = { code: "request_failed", message: "요청을 마치지 못했습니다. 잠시 후 다시 시도하세요." };
    expect(failure(new DOMException("The operation is insecure.", "SecurityError"))).toEqual(unknown);
    expect(failure(new TypeError("Failed to fetch"))).toEqual(unknown);
    const refusal = { code: "backup_busy", message: "fixture refusal", fieldErrors: { label: "fixture field" } };
    expect(failure(refusal)).toBe(refusal);
  });

  it.each([
    ["a 504 with a page of nginx", () => new Response("<h1>504 Gateway Time-out</h1>", { status: 504 }), REQUEST_TIME_OVER, TIMEOUT_ERROR],
    ["a 524 with a page of Cloudflare", () => new Response("<h1>Error 524</h1>", { status: 524 }), REQUEST_TIME_OVER, TIMEOUT_ERROR],
    ["a 504 with the JSON of another proxy", () => Response.json({ error: "timeout" }, { status: 504 }), REQUEST_TIME_OVER, TIMEOUT_ERROR],
    ["a 504 of our own API", () => Response.json({ error: { code: "fixture", message: "fixture 504" } }, { status: 504 }), "fixture", "fixture 504"],
    ["a 502 with a page of nginx", () => new Response("<h1>502 Bad Gateway</h1>", { status: 502 }), "request_failed",
      "요청을 마치지 못했습니다. 잠시 후 다시 시도하세요."],
    ["a 413 with a page of nginx", () => new Response("<h1>413 Request Entity Too Large</h1>", { status: 413 }), "request_failed",
      "요청을 마치지 못했습니다. 잠시 후 다시 시도하세요."],
  ])("reads %s as what it is", async (_, answer, code, message) => {
    vi.stubGlobal("fetch", async () => answer());
    try {
      const error: unknown = await backupRequest("/fixture").catch((reason: unknown) => reason);
      expect(failure(error)).toEqual({ code, message });
    } finally {
      vi.unstubAllGlobals();
    }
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

  it("shows pending creation and kind tags", () => {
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
  });

  it("shows a storage note only when a host folder is connected", () => {
    const storageRow = (location: string) => {
      const html = renderToStaticMarkup(<BackupList initial={{ ...data, settings: { ...settings, location } }} />);
      return html.slice(html.indexOf("저장 위치"), html.indexOf("백업 키</div>"));
    };
    const appVolume = storageRow(settings.location);
    expect(appVolume).toContain(`앱 볼륨 안 <code>${settings.location}</code>`);
    expect(appVolume).toContain("남은 공간");
    expect(appVolume).not.toContain("함께 사라집니다");
    expect(appVolume).not.toContain("호스트 폴더 연결 방법");
    expect(appVolume).not.toMatch(/settingMessage|storageNote|<svg/);
    const host = storageRow(HOST_BACKUP_FOLDER);
    expect(host).toContain("호스트 폴더가 이 서버의 같은 디스크라면 그 디스크와 함께 사라집니다.");
    expect(host).toMatch(/storageNote[^>]*><svg/);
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

  it.each([
    ["3:30", true, true],
    ["", true, true],
    ["24:00", true, true],
    ["03:30", true, false],
    ["3:30", false, false],
  ])("says under the field how to write the run time %j (enabled=%s)", (localTime, enabled, shown) => {
    const html = renderToStaticMarkup(<BackupSettings settings={{ ...settings, localTime, enabled }}
      options={{ password: true, authenticator: false, passkey: false }} />);
    expect(html.includes("03:30처럼 두 자리씩 입력하세요. (00:00–23:59)")).toBe(shown);
    expect(/<input[^>]*id="backup-time"[^>]*>/.exec(html)?.[0].includes('aria-invalid="true"')).toBe(shown);
  });

  it.each([
    ["03:00", 7, 0, undefined],
    ["03:00", 2, 1, "「보관할 예약 백업」을 고치세요."],
    ["03:00", 91, 1, "「보관할 예약 백업」을 고치세요."],
    ["3:30", 7, 1, "「실행 시각」을 고치세요."],
    ["3:30", 100, 2, "「실행 시각」과 「보관할 예약 백업」을 고치세요."],
  ])("counts wrong fields in the card and names them beside 「저장」 (%s, %i)", (localTime, keepScheduled, count, note) => {
    const render = (enabled: boolean) => renderToStaticMarkup(<BackupSettings settings={{ ...settings, localTime, keepScheduled, enabled }}
      options={{ password: true, authenticator: false, passkey: false }} />);
    const html = render(true);
    const wrongKeep = keepScheduled < 3 || keepScheduled > 90;
    expect(html.includes("3–90 사이의 정수로 입력하세요.")).toBe(wrongKeep);
    expect(html.includes("3–90개")).toBe(!wrongKeep);
    expect(/<input[^>]*id="backup-keep"[^>]*>/.exec(html)?.[0].includes('aria-invalid="true"')).toBe(wrongKeep);
    expect(/오류 (\d)/.exec(html)?.[1]).toBe(count ? String(count) : undefined);
    const footer = html.slice(html.lastIndexOf("<footer"));
    if (note) expect(footer).toContain(note);
    else expect(footer).not.toContain("고치세요");
    // Switched off, the saved pair is sent and nothing has to be corrected.
    expect(render(false)).not.toMatch(/고치세요|오류 \d|aria-invalid="true"/);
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
