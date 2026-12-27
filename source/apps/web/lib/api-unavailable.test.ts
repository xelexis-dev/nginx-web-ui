import { afterEach, expect, it, vi } from "vitest";
import { apiUnavailableHtml, apiUnavailableResponse, readRetryStep, rememberRetry, RETRY_KEY, RETRY_STEPS } from "./api-unavailable";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// What a person sees while the API is restarting: the product's own screen, not a bare sentence.
it("renders a styled screen with the Korean message and a retry control", () => {
  const html = apiUnavailableHtml();
  expect(html).toContain("<!DOCTYPE html>");
  expect(html).toContain('lang="ko"');
  expect(html).toContain("API 서버에 연결하지 못했습니다");
  expect(html).toMatch(/다시 시도/);
  expect(html).toContain('href="/">개요로 가기</a>');
  expect(html).toContain("nginx-web-ui");
});

it("works on a phone and in dark mode", () => {
  const html = apiUnavailableHtml();
  expect(html).toContain('name="viewport"');
  expect(html).toContain("prefers-color-scheme: dark");
  // A fixed width would overflow a 390px viewport; a max-width does not.
  const fixed = [...html.matchAll(/(^|[^-\w])width:\s*(\d+)px/g)].map((m) => Number(m[2]));
  expect(fixed.every((w) => w <= 390)).toBe(true);
});

it("comes back on its own without the user clicking", () => {
  const html = apiUnavailableHtml();
  expect(html).toMatch(/location\.reload|http-equiv="refresh"/);
});

it("answers 503 as HTML that browsers render, and asks to be retried", () => {
  const response = apiUnavailableResponse();
  expect(response.status).toBe(503);
  expect(response.headers.get("content-type")).toMatch(/^text\/html/);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
});

/** Opens the plain document's own script in a tab whose storage is given, and says how long it waits before the reload. */
function openDocument() {
  const label = { textContent: "" };
  const reload = vi.fn();
  vi.stubGlobal("document", { getElementById: () => label });
  vi.stubGlobal("location", { reload });
  new Function(apiUnavailableHtml().match(/<script>([\s\S]*?)<\/script>/)![1]!)();
  return { label, reload };
}
function tab() {
  const values = new Map<string, string>();
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) });
  return values;
}

it("waits 5, 10, 20 and then always 30 seconds while the API stays away", () => {
  vi.useFakeTimers();
  tab();
  for (const seconds of [5, 10, 20, 30, 30]) {
    // The React screen reads the same note, so a change of screen keeps the pace.
    expect(RETRY_STEPS[readRetryStep()]).toBe(seconds);
    const { label, reload } = openDocument();
    expect(label.textContent).toBe(String(seconds));
    vi.advanceTimersByTime((seconds - 1) * 1000);
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    // Once: a second call would cut off the request that is under way.
    vi.advanceTimersByTime(5000);
    expect(reload).toHaveBeenCalledTimes(1);
  }
});

it("moves on only with an automatic reload, and starts again for a later outage", () => {
  vi.useFakeTimers();
  tab();
  rememberRetry(0);
  expect(readRetryStep()).toBe(1);
  // 「다시 시도」 opens the page again without a note of its own.
  vi.advanceTimersByTime(8000);
  expect(readRetryStep()).toBe(1);
  expect(openDocument().label.textContent).toBe("10");
  vi.clearAllTimers();
  vi.advanceTimersByTime(60_000);
  expect(readRetryStep()).toBe(0);
  expect(openDocument().label.textContent).toBe("5");
});

it.each(["nonsense", "null", '{"step":9,"at":1e15}', '{"step":1}'])("takes the first wait for the note %s", (note) => {
  vi.useFakeTimers();
  tab().set(RETRY_KEY, note);
  expect(readRetryStep()).toBe(0);
  expect(openDocument().label.textContent).toBe("5");
});

it("still counts and reloads where the tab has no storage", () => {
  vi.useFakeTimers();
  const { label, reload } = openDocument();
  expect(readRetryStep()).toBe(0);
  expect(label.textContent).toBe("5");
  vi.advanceTimersByTime(5000);
  expect(reload).toHaveBeenCalledTimes(1);
});

it("says the retry once in the alert and keeps the counting line out of it", () => {
  const html = apiUnavailableHtml();
  const alert = html.match(/<div class="said" role="alert">([\s\S]*?)<\/div>\s*<div class="actions">/)![1]!;
  expect(alert).toContain('<p class="sr">자동으로 다시 시도합니다.</p>');
  expect(alert).not.toContain("nwui-retry-left");
  expect(html).toContain('<p class="countdown" aria-hidden="true"><span id="nwui-retry-left">');
  expect(html.match(/role="alert"/g)).toHaveLength(1);
});
