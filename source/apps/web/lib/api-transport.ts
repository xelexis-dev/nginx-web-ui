import type { ActionRef, ApiErrorBody, FormResult } from "@repo/contracts";
import { forgetScreen, noteDone, rememberScreen, safeLocalRedirect, takeReturnScreen } from "./return-screen";

export { safeLocalRedirect } from "./return-screen";

const RETURN_AFTER_SIGN_IN = new Set([
  "login.loginAction", "login.verifyTwoFactor", "login.passkeyFinish", "account.verifyTwoFactor",
]);

/** For a read, and for a command that a proxy refused before our API saw it. */
export const TRANSPORT_ERROR = "API 서버에 요청을 전달하지 못했습니다. 잠시 후 다시 시도하세요.";
const NO_ANSWER = "API 서버의 응답을 받지 못했습니다.";
const TIME_OVER = "정해진 시간 안에 응답이 없어 요청을 중단했습니다.";
/** Time over where asking again does no harm. */
export const TIMEOUT_RETRY = `${TIME_OVER} 잠시 후 다시 시도하세요.`;
/** The command may well be running when this limit is over. For a screen that has a list. */
export const TIMEOUT_ERROR = `${TIMEOUT_RETRY} 이미 처리됐을 수 있으니 목록에서 결과를 먼저 확인하세요.`;

const checkFirst = (what: string, place: string) => `${what} 이미 처리됐을 수 있으니 ${place} 결과를 먼저 확인하세요.`;
const RELOAD = "화면을 새로 고쳐";
/** The same two cases on a screen without a list. */
export const TIMEOUT_RELOAD = checkFirst(TIME_OVER, RELOAD);
export const NO_ANSWER_RELOAD = checkFirst(NO_ANSWER, RELOAD);

const HISTORY_COMMANDS = new Set([
  "apply.applyConfig", "history.rollback", "node.applyNodeConfig", "node.rollbackNodeSnapshot",
]);
/** They change nothing that a second try could double: the start of a ceremony, a new look, a test. */
const REPEATABLE = new Set([
  "login.passkeyStart", "account.passkeys.start", "login.oauthSignIn", "account.startLink", "nodes.refreshStatuses",
  "admin.smtp.test", "admin.webhooks.test", "admin.mailRecipients.test",
]);
/** Commands on things that stand in a list. Any other command names the reload, which every screen has. */
const LISTED = /^(?:reverse-proxy|stream|upstreams|certificates|nodes?|account\.(?:tokens|passkeys|unlink)|admin\.(?:users|oauth|webhooks|mailRecipients|tokens|pending))(?:\.|$)/;

/** The sentence after a command that may have run without a usable answer, or null where that does not matter. */
function lostText(id: string, timeOver: boolean): string | null {
  if (REPEATABLE.has(id)) return null;
  const what = timeOver ? TIME_OVER : NO_ANSWER;
  if (HISTORY_COMMANDS.has(id)) return checkFirst(what, "적용 기록에서");
  if (!LISTED.test(id)) return checkFirst(what, RELOAD);
  return timeOver ? TIMEOUT_ERROR : checkFirst(what, "목록에서");
}

/** Ordinary commands answer in well under a second; waiting minutes only hides a problem. */
export const SUBMIT_TIMEOUT_MS = 30_000;
/** Applying a configuration and certificate work legitimately run for minutes. */
export const LONG_SUBMIT_MS = 310_000;
const LONG_RUNNING = new Set([
  "apply.applyConfig", "history.rollback", "nodes.pairNode",
  "node.applyNodeConfig", "node.rollbackNodeSnapshot", "node.renewNodeCertificate", "node.replaceNodeCertificate",
  "node.createNodeCertificate", "node.updateNodeCertificate", "node.submitNodeDnsChallenge",
]);

/** Our API answers these with a next screen or a result; without either the answer was not usable. */
const CERTIFICATE_SAVES = new Set([
  "certificates.createCertificate", "certificates.updateCertificate",
  "node.createNodeCertificate", "node.updateNodeCertificate",
]);

export function submitTimeoutMs(actionId: string): number {
  // Three 10-second webhook attempts plus retry backoff can take 34 seconds.
  if (actionId === "admin.webhooks.test") return 40_000;
  return LONG_RUNNING.has(actionId) || actionId.startsWith("certificates.") ? LONG_SUBMIT_MS : SUBMIT_TIMEOUT_MS;
}

/** Only OIDC initiation may leave this origin (see `safeProviderRedirect`). */
export function isProviderRedirectAction(actionId: string): boolean {
  return actionId === "login.oauthSignIn" || actionId === "account.startLink";
}

/** Whether our own limit ended a request. Its DOMException has a `code` and a `message` like an error of the API,
 * but the message is the browser's own, in English. */
export function isTimeOver(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

/** Cloudflare answers 524 where nginx answers 504. */
export function isGatewayTimeout(status: number): boolean {
  return status === 504 || status === 524;
}

function failure<T>(error = TRANSPORT_ERROR, fieldErrors?: Record<string, string>): FormResult<T> {
  return { result: { ok: false, error, ...(fieldErrors ? { fieldErrors } : {}) } as T };
}

/**
 * No usable answer, in time or at all, except a refusal (4xx): the command may well have run. The mark lets a form say
 * so itself.
 */
function lost<T>(id: string, timeOver = false): FormResult<T> {
  if (["certificates.renewCertificate", "certificates.renewDnsCertificate",
    "certificates.submitDnsChallengeAction"].includes(id)) {
    return {
      ...failure<T>("접수 여부를 확인하지 못했습니다. 다시 요청하기 전에 인증서 상세를 확인하세요."),
      refresh: true,
    };
  }
  const error = lostText(id, timeOver);
  return error === null
    ? failure<T>(timeOver ? TIMEOUT_RETRY : TRANSPORT_ERROR)
    : { result: { ok: false, error, timedOut: true } as T };
}

/** Whether an answer is a refusal of our own API, not the page or the JSON of a proxy in front of it. */
export function isApiError(value: unknown): value is ApiErrorBody {
  if (!value || typeof value !== "object" || !("error" in value)) return false;
  const error = value.error;
  return !!error && typeof error === "object" && "code" in error && typeof error.code === "string"
    && "message" in error && typeof error.message === "string";
}

/** `/login` as the answer of these: the caller was linked to the provider that went away, and is signed out too. */
const PROVIDER_ENDINGS = new Map<string, "providerOff" | "providerGone">([
  ["admin.oauth.toggle", "providerOff"],
  ["admin.oauth.update", "providerOff"],
  ["admin.oauth.delete", "providerGone"],
]);

function succeeded(result: unknown): boolean {
  return !!result && typeof result === "object" && "ok" in result && result.ok === true;
}

export async function submitApiForm<T>(ref: ActionRef, form: FormData): Promise<FormResult<T>> {
  if (!/^[a-zA-Z0-9_.-]+$/.test(ref.id) || ref.args.length > 8) return failure<T>();
  const body = new FormData();
  for (const [key, value] of form) if (key !== "_apiArgs") body.append(key, value);
  body.set("_apiArgs", JSON.stringify(ref.args));
  try {
    const response = await fetch(`/api/ui/v1/forms/${encodeURIComponent(ref.id)}`, {
      method: "POST", body, credentials: "same-origin", cache: "no-store", redirect: "error",
      headers: { Accept: "application/json" }, signal: AbortSignal.timeout(submitTimeoutMs(ref.id)),
    });
    const timedOut = isGatewayTimeout(response.status);
    // A 4xx without our error format is the refusal of a proxy in front: the command never reached the API. A 408 only
    // says that somebody stopped waiting.
    const refused = response.status >= 400 && response.status < 500 && response.status !== 408;
    const value: unknown = timedOut || refused ? await response.json().catch(() => null) : await response.json();
    // A proxy in front of the API gave up first and answers with its own page: the command may well be running.
    if (timedOut && !isApiError(value)) return lost<T>(ref.id, true);
    if (!response.ok) {
      if (response.status === 401 && value !== null) {
        rememberScreen();
        return { redirectTo: "/login" };
      }
      if (isApiError(value)) {
        if (response.status === 403 && value.error.code === "two_factor_required") return { redirectTo: "/account/2fa" };
        const fields = value.error.fieldErrors;
        const validFields = fields && typeof fields === "object" && !Array.isArray(fields)
          && Object.values(fields).every((v) => typeof v === "string") ? fields : undefined;
        const failed = failure<T>(value.error.message, validFields);
        // An apply or a rollback whose end is unknown. The API itself answers, so the page can be read again; after
        // an answer of a proxy or none at all it may not, and the refresh would replace the result by an error page.
        return value.error.code === "apply_unconfirmed" ? { ...failed, refresh: true } : failed;
      }
      return refused ? failure<T>() : lost<T>(ref.id);
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return lost<T>(ref.id);
    const result = value as FormResult<T>;
    if (result.redirectTo !== undefined && (typeof result.redirectTo !== "string"
      || !(safeLocalRedirect(result.redirectTo) || safeProviderRedirect(ref.id, result.redirectTo)))) return lost<T>(ref.id);
    if (result.refresh !== undefined && typeof result.refresh !== "boolean") return lost<T>(ref.id);
    // Without either their forms would wait for a screen that never comes.
    if (CERTIFICATE_SAVES.has(ref.id) && !result.redirectTo && !result.result) return lost<T>(ref.id);
    if (result.redirectTo === "/" && RETURN_AFTER_SIGN_IN.has(ref.id)) {
      result.redirectTo = takeReturnScreen() ?? "/";
    } else if (result.redirectTo === "/account" && ref.id === "account.finishTwoFactorSetup") {
      result.redirectTo = takeReturnScreen(true) ?? "/account";
    } else if (result.redirectTo === "/login" && ref.id === "admin.security.updateTwoFactorPolicy") {
      if (succeeded(result.result)) noteDone("policySaved");
    } else if (result.redirectTo === "/login" && ref.id !== "login.cancelTwoFactor") {
      const ending = PROVIDER_ENDINGS.get(ref.id);
      if (ending && succeeded(result.result)) noteDone(ending);
      else forgetScreen();
    }
    return result;
  } catch (error) {
    // The browser cannot tell a request that never left from one whose answer got lost.
    return lost<T>(ref.id, isTimeOver(error));
  }
}

/** Only OIDC initiation may leave the UI; the API derives the endpoint from the configured provider. */
function safeProviderRedirect(action: string, target: string): boolean {
  if (!isProviderRedirectAction(action)) return false;
  try {
    if (/[\\\s]/.test(target) || [...target].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return false;
    const url = new URL(target);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
  } catch { return false; }
}
