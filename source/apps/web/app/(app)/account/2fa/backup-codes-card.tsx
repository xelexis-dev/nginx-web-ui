"use client";

import { useState } from "react";
import Link from "next/link";
import { Surface, CodePane, Button, buttonClassName, Banner, Icon } from "@repo/ui";
import { ApiForm, ApiFormButton } from "@/components/api-form";
import { ShownNow } from "@/components/time/time";
import styles from "./two-factor.module.css";

/**
 * Freshly issued backup codes, shown once: after enabling 2FA ("enrollment": the finish form ends
 * the setup) or after issuing new codes from 2FA management ("regenerated": a link back to it, no
 * action). Either way the codes can be saved as a .txt file. The file is made here in the browser from
 * the codes on screen (a Blob behind a temporary download link): nothing is sent, stored or logged,
 * and the codes are neither changed nor hidden by saving.
 */

export const BACKUP_CODES_FILENAME = "nginx-web-ui-backup-codes.txt";
/** The object URL is revoked this long after the click, once the browser has taken the download. */
const REVOKE_AFTER_MS = 1_000;

/** The file's text: a heading, what the codes are for and how to keep them, then one code per line. */
export function backupCodesText(codes: readonly string[]): string {
  return [
    "nginx-web-ui 2단계 인증 백업 코드",
    "",
    "인증 앱을 쓸 수 없을 때 로그인 화면의 「백업 코드로 인증」에서 하나씩 입력합니다.",
    "각 코드는 한 번만 쓸 수 있습니다. 이 파일은 비밀번호처럼 안전한 곳에 보관하세요.",
    "",
    ...codes,
    "",
  ].join("\n");
}

/** What saving needs from the browser; tests pass a stand-in. */
export interface SaveEnvironment {
  Blob: typeof Blob;
  URL: Pick<typeof URL, "createObjectURL" | "revokeObjectURL">;
  document: {
    createElement(tag: "a"): HTMLAnchorElement;
    body: Pick<HTMLElement, "append">;
  };
  setTimeout: (handler: () => void, ms: number) => unknown;
}

const browser = (): SaveEnvironment => ({
  Blob,
  URL,
  document,
  setTimeout: (handler, ms) => window.setTimeout(handler, ms),
});

/**
 * Starts a download of the codes as a UTF-8 text file. `true` once the browser was handed the
 * download; `false` if the file could not be prepared (the codes are still on screen to copy). It
 * cannot know whether the person kept the file, so it never says so.
 */
export function saveBackupCodesFile(
  codes: readonly string[],
  env: SaveEnvironment = browser(),
): boolean {
  let url: string | null = null;
  let link: HTMLAnchorElement | null = null;
  try {
    url = env.URL.createObjectURL(
      new env.Blob([backupCodesText(codes)], {
        type: "text/plain;charset=utf-8",
      }),
    );
    link = env.document.createElement("a");
    link.href = url;
    link.download = BACKUP_CODES_FILENAME;
    link.rel = "noopener";
    link.style.display = "none";
    env.document.body.append(link);
    link.click();
    return true;
  } catch {
    return false;
  } finally {
    link?.remove();
    if (url) {
      const made = url;
      env.setTimeout(() => env.URL.revokeObjectURL(made), REVOKE_AFTER_MS);
    }
  }
}

export interface BackupCodesCardProps {
  codes: string[];
  /** Why the codes are shown. Default "enrollment". */
  context?: "enrollment" | "regenerated";
}

export function BackupCodesCard({
  codes,
  context = "enrollment",
}: BackupCodesCardProps) {
  const [saved, setSaved] = useState<"idle" | "started" | "failed">("idle");
  const title = context === "enrollment" ? "2단계 인증을 설정했습니다" : "백업 코드를 새로 발급했습니다";
  return (
    <Surface id="two-factor-backup-codes" title={title}>
      <div className={styles.backupCard}>
        <Banner tone="warning" title="이 화면을 떠나면 다시 볼 수 없습니다. 지금 복사해 안전한 곳에 보관하세요." />
        <CodePane
          title="백업 코드"
          description={<ShownNow />}
          variant="secret"
          code={codes.join("\n")}
          actions={
            // Outside every form and type=button: saving never finishes the setup or sends anything.
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() =>
                setSaved(saveBackupCodesFile(codes) ? "started" : "failed")
              }
            >
              <Icon name="download" />
              파일로 받기
            </Button>
          }
        />
        {/* Always present so the change is announced; it says the download started, not that a file was kept. */}
        <p className={styles.saveNote} role="status">
          {saved === "started"
            ? `${BACKUP_CODES_FILENAME} 내려받기를 시작했습니다. 브라우저의 다운로드에서 확인하세요.`
            : ""}
        </p>
        {saved === "failed" ? (
          <Banner tone="error" role="alert" title="파일을 만들지 못했습니다.">
            위 코드를 직접 옮겨 적어 보관하세요.
          </Banner>
        ) : null}

        {context === "enrollment" ? (
          <ApiForm action={{ id: "account.finishTwoFactorSetup", args: [] }}>
            <ApiFormButton className={styles.doneAction} pendingLabel="처리 중…">
              완료
            </ApiFormButton>
          </ApiForm>
        ) : (
          <Link
            href="/account/2fa"
            className={buttonClassName({ className: styles.doneAction })}
          >
            완료
          </Link>
        )}
      </div>
    </Surface>
  );
}
