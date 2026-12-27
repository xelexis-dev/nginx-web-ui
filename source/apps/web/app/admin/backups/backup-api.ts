import type { ApiErrorBody, components } from "@repo/contracts";
import { TIMEOUT_ERROR, isApiError, isGatewayTimeout, isTimeOver } from "@/lib/api-transport";

export const BACKUPS = "/admin/backups";
export const API = `/api/ui/v1${BACKUPS}`;
export type BackupSchema<T extends keyof components["schemas"]> = components["schemas"][T];
export type Archive = BackupSchema<"BackupArchive">;
export type Command = BackupSchema<"BackupCommand">;
export type ProofOptions = BackupSchema<"BackupProofOptions">;
export type Settings = BackupSchema<"BackupSettings"> & { restoreScheduleConfirmationRequired?: boolean };
export type BackupRequest = BackupSchema<"BackupRequest">;
export type Failure = ApiErrorBody["error"];

export async function backupRequest<T>(suffix = "", data?: object, method = data ? "POST" : "GET"): Promise<T> {
  const response = await fetch(API + suffix, {
    method, body: data && JSON.stringify(data),
    headers: data ? { "Content-Type": "application/json" } : undefined,
    credentials: "same-origin", cache: "no-store", redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as ApiErrorBody | null;
    // A proxy in front of the API gave up first and answers with its own page: the request may well be running.
    if (isGatewayTimeout(response.status) && !isApiError(body)) throw { code: REQUEST_TIME_OVER, message: TIMEOUT_ERROR } satisfies Failure;
    throw body?.error ?? new Error("백업 요청을 처리하지 못했습니다.");
  }
  return response.json() as Promise<T>;
}

/** The code of a request that got no answer in time. What it asked for may have been done. */
export const REQUEST_TIME_OVER = "request_time_over";

/** For a deletion whose identity check got no answer in time: it was never sent. */
export const DELETE_NOT_SENT = "정해진 시간 안에 응답이 없어 요청을 중단했습니다. 파일은 지우지 않았습니다. 잠시 후 다시 시도하세요.";

/** `late`: the sentence for a request without an answer in time, where the one that names a list does not fit. */
export function failure(error: unknown, late = TIMEOUT_ERROR): Failure {
  if (isTimeOver(error) || (typeof error === "object" && error && "code" in error && error.code === REQUEST_TIME_OVER))
    return { code: REQUEST_TIME_OVER, message: late };
  // An error of the API is a plain object. Every other DOMException has `code` and `message` as well, in English.
  if (typeof error === "object" && error && !(error instanceof Error) && "code" in error && "message" in error) return error as Failure;
  return { code: "request_failed", message: "요청을 마치지 못했습니다. 잠시 후 다시 시도하세요." };
}

/** The refusals and results that end a deletion before it touches its file. Not here: `backup_failed` and
 * `backup_disk_full` can follow the removal, `backup_interrupted` comes after a stop at any point, `backup_not_found`
 * is also the answer after an earlier deletion that worked, `backup_proof_used` means that an earlier request got
 * through, and a 5xx can come from a commit that did reach the database. */
const DELETE_NOT_STARTED = new Set([
  "backup_proof_invalid", "backup_proof_unavailable", "backup_proof_expired", "forbidden", "not_found",
  "backup_delete_protected", "backup_delete_rate_limited", "backup_location_unavailable", "backup_file_invalid",
]);

export function deleteNotStarted(code: string) {
  return DELETE_NOT_STARTED.has(code);
}

/** The answers to a status poll that the next poll gets as well. */
const POLL_REFUSED = new Set(["unauthorized", "forbidden", "two_factor_required", "not_found"]);

export function pollRefused(code: string) {
  return POLL_REFUSED.has(code);
}

export function exportFailure(error: Failure, download = false) {
  const messages: Record<string, { title: string; body: string }> = {
    backup_export_failed: {
      title: "키를 보여 주지 못했습니다",
      body: download
        ? "감사 기록을 남기지 못해 키 파일을 보내지 않았습니다. 잠시 뒤 다시 본인 확인을 하세요. 계속되면 컨테이너 로그를 확인하세요."
        : "감사 기록을 남기지 못해 키를 돌려주지 않았습니다. 잠시 뒤 다시 본인 확인을 하세요. 계속되면 컨테이너 로그를 확인하세요.",
    },
    backup_proof_invalid: {
      title: "이 내보내기를 쓸 수 없습니다",
      body: download
        ? "다른 로그인 세션에서 시작했거나 다른 키의 내보내기입니다. 키 파일은 보내지 않았습니다. 이 키로 다시 본인 확인을 하세요."
        : "다른 로그인 세션에서 시작했거나 다른 키의 내보내기입니다. 키는 보여 주지 않았습니다. 이 키로 다시 본인 확인을 하세요.",
    },
  };
  const message = messages[error.code];
  return {
    title: download ? "파일을 받지 못했습니다" : message?.title ?? "키를 보여 주지 못했습니다",
    body: message?.body ?? error.message,
  };
}

export function protectionReason(protection: BackupSchema<"BackupArchiveDetail">["protection"]) {
  if (protection === "newest") return "가장 최근에 확인된 백업이라 보호합니다.";
  if (protection === "scheduled") return "가장 최근에 확인된 예약 백업 3개 중 하나라 보호합니다.";
}

export const HOST_BACKUP_FOLDER = "/var/backups/nginx-web-ui";

export const KIND = { scheduled: "예약", manual: "수동", cli: "서버 명령" } as const;

/** The list, the detail and the health of backups show these for a backup that was not made. Where a deletion or a key
 * command ends with the same code, `COMMAND_REASONS` has its sentence. */
const REASONS: Record<string, string> = {
  backup_busy: "이미 백업을 만들고 있습니다.",
  backup_failed: "백업을 만들지 못했습니다.",
  backup_disk_full: "백업에 필요한 공간이 부족합니다.",
  backup_location_unavailable: "백업 저장 위치를 사용할 수 없습니다.",
  backup_db_unavailable: "데이터베이스에 연결하지 못했습니다.",
  backup_data_key_unavailable: "데이터 키를 열 수 없습니다.",
  backup_pg_unsupported: "이 PostgreSQL 버전은 백업을 지원하지 않습니다.",
  backup_timeout: "백업을 마칠 시간이 지났습니다.",
  backup_file_invalid: "백업 파일을 확인할 수 없습니다.",
  verify_failed: "만든 백업을 검증하지 못했습니다.",
  backup_interrupted: "백업 도중 서버가 중지됐습니다.",
  backup_delete_protected: "최근에 정상 확인된 백업을 보호합니다.",
  backup_delete_rate_limited: "삭제 요청이 너무 잦습니다.",
  backup_key_current: "현재 쓰는 키입니다. 먼저 새 키를 만드세요.",
  backup_key_in_use: "서버에 이 키가 필요한 백업이 남아 있습니다.",
  backup_key_not_saved: "키를 내보내고 저장을 확인한 뒤 폐기할 수 있습니다.",
  backup_key_unreadable: "이 서버에서 키를 열 수 없습니다.",
  backup_key_missing: "키를 찾을 수 없습니다.",
  backup_not_found: "이 서버에 파일 없음",
};

export function backupReason(code: string | null) {
  return code ? REASONS[code] ?? "작업을 마치지 못했습니다." : null;
}

/** The results that a deletion and a key command share with the making of a backup. Each can follow the change itself. */
const COMMAND_REASONS: Partial<Record<Command["action"], Record<string, string>>> = {
  delete: {
    backup_failed: "삭제를 마치지 못했습니다. 파일은 이미 지워졌을 수 있으니 목록에서 확인하세요.",
    backup_interrupted: "삭제하는 중에 서버가 중지됐습니다. 파일은 이미 지워졌을 수 있으니 목록에서 확인하세요.",
    backup_disk_full: "디스크 공간이 부족해 삭제를 마치지 못했습니다. 파일은 이미 지워졌을 수 있으니 목록에서 확인하세요.",
  },
  rotate: {
    backup_failed: "새 키 만들기를 마치지 못했습니다. 키가 이미 만들어졌을 수 있으니 키 목록에서 확인하세요.",
    backup_interrupted: "새 키를 만드는 중에 서버가 중지됐습니다. 키가 이미 만들어졌을 수 있으니 키 목록에서 확인하세요.",
  },
  retire: {
    backup_failed: "키 폐기를 마치지 못했습니다. 키가 이미 폐기됐을 수 있으니 키 목록에서 확인하세요.",
    backup_interrupted: "키를 폐기하는 중에 서버가 중지됐습니다. 이미 폐기됐을 수 있으니 키 목록에서 확인하세요.",
  },
};

export function commandReason(action: Command["action"], code: string) {
  return COMMAND_REASONS[action]?.[code] ?? backupReason(code);
}

export function backupScheduleTimes(settings: Settings) {
  const retryAt = settings.enabled ? settings.retryAt : null;
  const nextRunAt = settings.enabled ? settings.nextRunAt : null;
  // The API returns the same instant in both fields while the retry is still in the future.
  const sameTime = retryAt !== null && nextRunAt !== null && Date.parse(retryAt) === Date.parse(nextRunAt);
  return { retryAt, regularAt: sameTime ? null : nextRunAt, retryElapsed: retryAt !== null && !sameTime };
}

export function runBanner(data: BackupSchema<"BackupList">) {
  if (data.storage.code) return data.storage.code;
  if (data.settings.enabled && data.settings.stale) return "stale";
  if (data.settings.lastResult && data.settings.lastResult !== "verified") return "failed";
  return null;
}

export function backupSize(bytes: number | null) {
  if (bytes === null) return "—";
  const gigabytes = bytes >= 1_000_000_000;
  const size = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 1 }).format(bytes / (gigabytes ? 1_000_000_000 : 1_000_000));
  return `${size}\u00a0${gigabytes ? "GB" : "MB"}`;
}
