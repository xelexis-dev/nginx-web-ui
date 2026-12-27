"use client";

import { rememberScreen } from "@/lib/return-screen";
import { createContext, useContext, useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Banner, Button } from "@repo/ui";
// 라우트 그룹의 시트를 그대로 들여온다 — 왜 복사하지 않는지는
// `certificate-list.tsx` 헤더(요약: `composes` 가 걸려 있고 로컬에 남는 형제
// 화면들이 같은 클래스를 쓴다).
import styles from "@/app/(app)/certificates/certificates.module.css";

const StopRefusal = createContext<{ message: string | null; tell: (message: string | null) => void } | null>(null);

/**
 * Keeps the answer to a stop that came too late. The refresh after it takes the button away, in the header as in the
 * TXT panel, so the message lives above both and is shown in one place: below the header's buttons
 * (`CertificateDetailActions`). It ends with the next stop, another page or a reload.
 */
export function StopRefusalScope({ children }: { children: ReactNode }) {
  const [message, tell] = useState<string | null>(null);
  const value = useMemo(() => ({ message, tell }), [message]);
  return <StopRefusal.Provider value={value}>{children}</StopRefusal.Provider>;
}

export const useStopRefusal = () => useContext(StopRefusal);

/** Nobody has moved on: the pressed button lost the focus when it was disabled or taken away. */
const focusLost = () => !document.activeElement || document.activeElement === document.body;

/**
 * 진행 중인 발급·갱신 중단 버튼. 로컬 상세와 노드 상세가 같은 것을 쓴다.
 *
 * 서버 액션이 아니라 `fetch`로 Route Handler를 부른다 — Next.js는 서버 액션을
 * 클라이언트당 직렬로 dispatch하므로, "지금 갱신"이 대기 중일 때 서버 액션 중단은
 * 그 뒤에 줄을 서서 아무것도 끊지 못한다. **노드에서는 더 강하게 성립한다**:
 * 노드의 갱신 라우트가 최대 300초를 붙들고 있어(`maxDuration`) 게이트웨이의 갱신
 * 액션도 그동안 살아 있다.
 *
 * **경로를 props 로 받는 것이 요점이다** — 계획 4a 의 `MetricsView.dataPath`·
 * `LogViewer.streamPath` 와 같은 모양이다. 로컬은
 * `/api/certificates/<id>/cancel`, 노드는 중계 라우트
 * `/api/nodes/<nodeId>/certificates/<cid>/cancel` 을 넘긴다. 여기서 `id` 로부터
 * 경로를 조립하면 노드 화면의 중단이 **게이트웨이 자신의 발급**을 끊으러 간다 —
 * 버튼은 멀쩡히 눌리고 아무 오류도 안 난다.
 *
 */
export function CancelIssuanceButton({
  cancelPath,
  label = "발급 중단",
  stopTarget,
  onError,
  onRefused,
  onAccepted,
  duringAction = false,
}: {
  /** `POST` 할 중단 경로. 로컬/노드가 서로 다른 라우트 핸들러를 가리킨다. */
  cancelPath: string;
  label?: string;
  stopTarget?: string;
  /** Takes the failure instead of the message under the button (a page header shows it on its own row). */
  onError?: (message: string | null) => void;
  /** Takes the refusal of a stop that came too late: this button goes with the refresh (`StopRefusalScope`). */
  onRefused?: (message: string | null) => void;
  /** The stop was accepted, which does not say that the work has ended. Called before the page is read again. */
  onAccepted?: () => void;
  /**
   * The work runs in an action of this page. React holds every transition back until that action ends, so the wait
   * for the refresh would keep this button disabled just as long: it opens again with the answer instead.
   */
  duringAction?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [error, setOwnError] = useState<string | null>(null);
  const setError = onError ?? setOwnError;
  const button = useRef<HTMLButtonElement>(null);
  // Set by a press. `back`: the button was there after the answer and has had its turn.
  const pressed = useRef<{ title: HTMLElement | null; back: boolean } | null>(null);
  const locked = busy || pending;

  useEffect(() => {
    const press = pressed.current;
    if (locked || !press || press.back) return;
    press.back = true;
    // The reader may have scrolled while the answer was out: the page stays where it is, here and below.
    if (focusLost()) button.current?.focus({ preventScroll: true });
  }, [locked]);
  // The button goes with the work it stops. On another page the title is gone too and takes no focus.
  useEffect(() => () => {
    const press = pressed.current;
    if (press && focusLost()) press.title?.focus({ preventScroll: true });
  }, []);

  async function cancel() {
    const unknown = "접수 여부를 확인하지 못했습니다. 다시 요청하기 전에 인증서 상세를 확인하세요.";
    pressed.current = { title: document.querySelector<HTMLElement>("[data-page-header] h1"), back: false };
    setBusy(true);
    setError(null);
    onRefused?.(null);
    try {
      const res = await fetch(cancelPath, {
        method: "POST",
        ...(stopTarget ? { headers: { "X-Certificate-Stop-Target": stopTarget } } : {}),
      });
      if (res.status === 401 && res.headers.get("www-authenticate") === 'Session realm="nginx-web-ui"') {
        rememberScreen();
        router.push("/login");
        return;
      }
      if (!res.ok) {
        const uncertain = stopTarget && res.status >= 500;
        const late = stopTarget && res.status === 409;
        const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
        const error = body?.error;
        (late && onRefused ? onRefused : setError)(typeof error === "string" ? error
          : error && typeof error === "object" && "message" in error && typeof error.message === "string"
            ? error.message : uncertain ? unknown : `중단하지 못했습니다 (HTTP ${res.status})`);
        if (uncertain || late) startTransition(() => router.refresh());
        return;
      }
      onAccepted?.();
      if (duringAction) router.refresh();
      else startTransition(() => router.refresh());
    } catch (err) {
      if (stopTarget) {
        setError(unknown);
        startTransition(() => router.refresh());
      } else {
        setError(err instanceof Error ? err.message : "중단 요청을 보내지 못했습니다.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      {/* danger(빨강)가 아니라 secondary다 — 바로 옆 "삭제"와 같은 빨간 버튼 두 개가
          나란히 서면 오클릭을 부른다. 중단은 되돌릴 수 있고(다시 발급) 삭제는 아니다. */}
      <Button ref={button} type="button" variant="secondary" onClick={cancel} disabled={locked} pending={busy} pendingLabel="중단 중…">
        {label}
      </Button>
      {error ? (
        <Banner tone="error" title={error} />
      ) : null}
    </div>
  );
}
