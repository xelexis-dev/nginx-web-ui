import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { LONG_SUBMIT_MS, SUBMIT_TIMEOUT_MS, isProviderRedirectAction, submitApiForm, submitTimeoutMs } from "./api-transport";

// A save must not sit for five minutes with no word. Only the commands that really take minutes
// keep the long budget.
it("gives ordinary commands a short budget and long jobs the long one", () => {
  expect(submitTimeoutMs("reverse-proxy.createServer")).toBe(SUBMIT_TIMEOUT_MS);
  expect(submitTimeoutMs("admin.users.create")).toBe(SUBMIT_TIMEOUT_MS);
  expect(SUBMIT_TIMEOUT_MS).toBeLessThanOrEqual(60_000);
  for (const long of ["apply.applyConfig", "certificates.createCertificate", "certificates.renewCertificate", "nodes.pairNode"]) {
    expect(submitTimeoutMs(long)).toBe(LONG_SUBMIT_MS);
  }
});

// The browser gives up last. The nginx in front of the API waits longer than the API itself does (asserted in
// `certificates/service.rs`), so the answer that names the result comes first.
it("waits longer for a long job than the nginx in front of the API", () => {
  const nginx = readFileSync(new URL("../../../docker/nginx.conf", import.meta.url), "utf8");
  const limits = [...nginx.matchAll(/proxy_read_timeout (\d+)s;/g)].map(([, seconds]) => Number(seconds) * 1000);
  expect(limits).toHaveLength(1);
  expect(LONG_SUBMIT_MS).toBeGreaterThanOrEqual(limits[0]! + 5_000);
});

// Only OIDC initiation may send the browser off this origin.
it("names the actions allowed to return an absolute URL", () => {
  expect(isProviderRedirectAction("login.oauthSignIn")).toBe(true);
  expect(isProviderRedirectAction("account.startLink")).toBe(true);
  for (const other of ["login.loginAction", "apply.applyConfig", "admin.users.create"]) {
    expect(isProviderRedirectAction(other)).toBe(false);
  }
});

// `AbortSignal.timeout` fires on a platform timer, so the mapping is what this pins: an aborted
// request must read as "no answer in time", not as "could not send".
it("tells the user the request timed out instead of a generic failure", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(() => Promise.reject(new DOMException("timed out", "TimeoutError"))) as unknown as typeof fetch;
  try {
    const result = await submitApiForm({ id: "admin.users.create", args: [] }, new FormData());
    const error = String((result.result as { error?: string } | undefined)?.error);
    expect(error).toMatch(/응답이 없어/);
    expect(error).not.toMatch(/전달하지 못했습니다/);
    expect(result.result).toHaveProperty("timedOut", true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// nginx, or a proxy in front of it, can give up before the browser does and answers with a page of its own.
it.each([
  ["a 504 with a page of nginx", () => new Response("<html><h1>504 Gateway Time-out</h1></html>", { status: 504 })],
  ["a 504 with an empty answer", () => new Response(null, { status: 504 })],
  ["a 504 with the JSON of another proxy", () => Response.json({ message: "upstream timed out" }, { status: 504 })],
  ["a 524 with a page of Cloudflare", () => new Response("<html><h1>Error 524: A timeout occurred</h1></html>", { status: 524 })],
])("reads %s as the time over", async (_, answer) => {
  const request = vi.fn(async () => answer());
  vi.stubGlobal("fetch", request);
  try {
    const replaced = await submitApiForm({ id: "certificates.replaceCertificate", args: [] }, new FormData());
    expect(replaced).toEqual({ result: { ok: false, timedOut: true, error: expect.stringMatching(/응답이 없어.*이미 처리됐을 수 있으니/) } });
    const renewed = await submitApiForm({ id: "certificates.renewCertificate", args: [] }, new FormData());
    expect(renewed).toEqual({
      refresh: true, result: { ok: false, error: expect.stringMatching(/^접수 여부를 확인하지 못했습니다/) },
    });
    // Nothing is sent again by itself.
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps the message of our own API when its answer is a 504", async () => {
  const message = "외부 서비스가 제시간에 응답하지 않았습니다.";
  vi.stubGlobal("fetch", async () => Response.json({ error: { code: "upstream_timeout", message } }, { status: 504 }));
  try {
    for (const id of ["certificates.replaceCertificate", "certificates.renewCertificate"]) {
      expect(await submitApiForm({ id, args: [] }, new FormData())).toEqual({ result: { ok: false, error: message } });
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

// The API that says so still answers, so the page can be read again. After an answer of a proxy, or none, the API may
// be down or stuck: the refresh would put an error page in the place of the result.
it.each(["apply.applyConfig", "history.rollback"])("reads the page again after %s only when the API says that the end is unknown", async (id) => {
  const send = (answer: () => Promise<Response>) => {
    vi.stubGlobal("fetch", answer);
    return submitApiForm({ id, args: [] }, new FormData());
  };
  const refusal = (code: string, status = 503) => async () => Response.json({ error: { code, message: code } }, { status });
  try {
    expect(await send(refusal("apply_unconfirmed"))).toEqual({ refresh: true, result: { ok: false, error: "apply_unconfirmed" } });
    for (const code of ["config_busy", "publisher_unavailable"]) {
      expect(await send(refusal(code))).toEqual({ result: { ok: false, error: code } });
    }
    for (const status of [502, 504, 524]) {
      expect(await send(async () => new Response("<html></html>", { status })), String(status)).not.toHaveProperty("refresh");
    }
    for (const error of [new TypeError("Failed to fetch"), new DOMException("timed out", "TimeoutError")]) {
      expect(await send(() => Promise.reject(error)), error.name).not.toHaveProperty("refresh");
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

// The browser cannot tell a request that never left from one whose answer got lost, so a save names the place to look
// at first: a list only where there is one.
describe("a command without a usable answer", () => {
  afterEach(() => vi.unstubAllGlobals());
  const NO_ANSWER = "API 서버의 응답을 받지 못했습니다. 이미 처리됐을 수 있으니";
  const TIME_OVER = "정해진 시간 안에 응답이 없어 요청을 중단했습니다.";
  const send = (id: string, answer: () => Promise<Response>) => {
    vi.stubGlobal("fetch", answer);
    return submitApiForm({ id, args: [] }, new FormData());
  };
  const broken = async () => { throw new TypeError("Failed to fetch"); };
  const late = async () => { throw new DOMException("timed out", "TimeoutError"); };

  it.each([
    ["the connection broke off", broken],
    ["a proxy answered with its own page", async () => new Response("<h1>502 Bad Gateway</h1>", { status: 502 })],
    ["a proxy answered with its own JSON", async () => Response.json({ message: "bad gateway" }, { status: 502 })],
    ["the answer was cut", async () => new Response("{\"redirectTo\":\"/ser", { status: 200 })],
    ["the answer was no object", async () => Response.json([])],
  ])("may have been saved when %s", async (_case, answer) => {
    expect(await send("reverse-proxy.updateServer", answer)).toEqual({
      result: { ok: false, timedOut: true, error: `${NO_ANSWER} 목록에서 결과를 먼저 확인하세요.` },
    });
  });

  it.each([
    "reverse-proxy.createServer", "stream.updateStream", "upstreams.deleteUpstream", "certificates.importCertificate",
    "node.updateNodeStream", "nodes.updateNode", "admin.users.create", "admin.oauth.update", "admin.webhooks.create",
    "admin.mailRecipients.delete", "admin.tokens.revoke", "admin.pending.approve", "account.tokens.issue",
    "account.passkeys.finish", "account.unlink",
  ])("%s names its list", async (id) => {
    expect(await send(id, broken)).toHaveProperty("result.error", `${NO_ANSWER} 목록에서 결과를 먼저 확인하세요.`);
    expect(await send(id, late)).toHaveProperty("result.error",
      `${TIME_OVER} 잠시 후 다시 시도하세요. 이미 처리됐을 수 있으니 목록에서 결과를 먼저 확인하세요.`);
  });

  it.each([
    "login.loginAction", "login.verifyTwoFactor", "setup.createFirstAdmin", "account.changePassword",
    "account.regenerateBackupCodes", "admin.settings.updateMetrics", "admin.settings.updatePublicBaseUrl",
    "admin.smtp.update", "admin.security.updateTwoFactorPolicy", "admin.security.revokeGateway", "session.signOut",
    // A command nobody sorted yet must not promise a list either.
    "later.command",
  ])("%s has no list and names the reload", async (id) => {
    expect(await send(id, broken)).toEqual({
      result: { ok: false, timedOut: true, error: `${NO_ANSWER} 화면을 새로 고쳐 결과를 먼저 확인하세요.` },
    });
    expect(await send(id, late)).toEqual({
      result: { ok: false, timedOut: true, error: `${TIME_OVER} 이미 처리됐을 수 있으니 화면을 새로 고쳐 결과를 먼저 확인하세요.` },
    });
  });

  it.each(["apply.applyConfig", "history.rollback", "node.applyNodeConfig", "node.rollbackNodeSnapshot"])(
    "%s names the history", async (id) => {
      expect(await send(id, broken)).toHaveProperty("result.error", `${NO_ANSWER} 적용 기록에서 결과를 먼저 확인하세요.`);
      expect(await send(id, late)).toHaveProperty("result.error",
        `${TIME_OVER} 이미 처리됐을 수 있으니 적용 기록에서 결과를 먼저 확인하세요.`);
    });

  it.each(["login.passkeyStart", "account.passkeys.start", "admin.smtp.test", "admin.webhooks.test", "nodes.refreshStatuses"])(
    "%s can simply be tried again", async (id) => {
      expect(await send(id, broken)).toEqual({
        result: { ok: false, error: "API 서버에 요청을 전달하지 못했습니다. 잠시 후 다시 시도하세요." },
      });
      expect(await send(id, late)).toEqual({ result: { ok: false, error: `${TIME_OVER} 잠시 후 다시 시도하세요.` } });
    });

  // Refused before our API saw it: nothing was saved.
  it("keeps the plain sentence for a proxy's own refusal", async () => {
    expect(await send("reverse-proxy.updateServer", async () => new Response("<h1>413</h1>", { status: 413 }))).toEqual({
      result: { ok: false, error: "API 서버에 요청을 전달하지 못했습니다. 잠시 후 다시 시도하세요." },
    });
  });
});

// Whether these were saved is as open after a broken connection as after the time limit: their forms name where to look.
describe.each([
  "certificates.createCertificate", "certificates.updateCertificate", "node.createNodeCertificate", "node.updateNodeCertificate",
])("%s", (id) => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["the connection broke off", async () => { throw new TypeError("Failed to fetch"); }],
    ["our own limit was over", async () => { throw new DOMException("timed out", "TimeoutError"); }],
    ["a proxy answered with its own page", async () => new Response("<html><h1>502 Bad Gateway</h1></html>", { status: 502 })],
    ["a proxy answered with its own JSON", async () => Response.json({ message: "bad gateway" }, { status: 502 })],
    ["a proxy stopped waiting for the request", async () => new Response("<html><h1>408 Request Time-out</h1></html>", { status: 408 })],
    ["a proxy stopped waiting and says so in JSON", async () => Response.json({ message: "request timeout" }, { status: 408 })],
    ["the answer could not be read", async () => new Response("{\"redirectTo\":\"/certi", { status: 200 })],
    ["the answer was no object", async () => Response.json([])],
    ["the answer was empty", async () => Response.json({})],
    ["the answer named neither a next screen nor a result", async () => Response.json({ refresh: true, status: "ok" })],
    ["the result was null", async () => Response.json({ result: null })],
  ])("is marked as open when %s", async (_case, answer) => {
    const request = vi.fn(answer);
    vi.stubGlobal("fetch", request);
    expect(await submitApiForm({ id, args: [] }, new FormData())).toEqual({
      result: { ok: false, timedOut: true, error: expect.any(String) },
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("is not marked when our own API saved it", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ redirectTo: "/certificates/c1", refresh: true }));
    expect(await submitApiForm({ id, args: [] }, new FormData())).toEqual({ redirectTo: "/certificates/c1", refresh: true });
  });

  it("is not marked when our own API refused it", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: { code: "conflict", message: "발급이 진행 중입니다." } }, { status: 409 }));
    expect(await submitApiForm({ id, args: [] }, new FormData())).toEqual({ result: { ok: false, error: "발급이 진행 중입니다." } });
  });
});

// The request never reached the API, so nothing can exist that a card would tell the person to look for.
it.each([
  "certificates.createCertificate", "certificates.updateCertificate", "node.createNodeCertificate", "node.updateNodeCertificate",
  "certificates.renewCertificate", "certificates.renewDnsCertificate", "certificates.submitDnsChallengeAction",
  "admin.users.create", "reverse-proxy.createServer",
])("takes the refusal of a proxy in front for an ordinary failure of %s", async (id) => {
  const page = (status: number) => new Response("<html><h1>Refused</h1></html>", { status });
  try {
    for (const [name, answer] of [
      ["401 page", page(401)], ["403 page", page(403)], ["413 page", page(413)], ["429 page", page(429)],
      ["429 empty", new Response(null, { status: 429 })],
      ["403 JSON", Response.json({ message: "blocked" }, { status: 403 })],
      ["413 JSON with a text as its error", Response.json({ error: "too large" }, { status: 413 })],
    ] as const) {
      vi.stubGlobal("fetch", async () => answer);
      expect(await submitApiForm({ id, args: [] }, new FormData()), name).toEqual({
        result: { ok: false, error: expect.stringMatching(/전달하지 못했습니다/) },
      });
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

// Decided so: any JSON with a 401 counts as the end of the own login, also in the format of somebody else. A page with a
// 401 does not, see above.
it.each([
  ["our own API", { error: { code: "unauthorized", message: "fixture login" } }],
  ["a proxy in front, as an object", { message: "Unauthorized" }],
  ["a proxy in front, with a text as its error", { error: "unauthorized" }],
])("leads to the login after a 401 with JSON of %s", async (_, body) => {
  vi.stubGlobal("fetch", async () => Response.json(body, { status: 401 }));
  try {
    expect(await submitApiForm({ id: "reverse-proxy.createServer", args: [] }, new FormData())).toEqual({ redirectTo: "/login" });
  } finally {
    vi.unstubAllGlobals();
  }
});

// nwui-105, page M9 point 3. The form of a replacement has no card of its own and shows this sentence as it is.
it("says that another certificate command may be done, and names the list, when the connection broke off", async () => {
  vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
  try {
    const { result } = await submitApiForm({ id: "certificates.replaceCertificate", args: [] }, new FormData());
    expect(result).toEqual({
      ok: false, timedOut: true, error: "API 서버의 응답을 받지 못했습니다. 이미 처리됐을 수 있으니 목록에서 결과를 먼저 확인하세요.",
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

// Other forms take an answer without a result for done, for example a switch that only reads the page again.
it("leaves an answer without a result to every other form", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ refresh: true }));
  try {
    for (const id of ["certificates.replaceCertificate", "certificates.deleteCertificate", "reverse-proxy.toggleServer"]) {
      expect(await submitApiForm({ id, args: [] }, new FormData()), id).toEqual({ refresh: true });
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["node.applyNodeConfig", "node.rollbackNodeSnapshot", "node.renewNodeCertificate", "node.replaceNodeCertificate", "node.createNodeCertificate", "node.updateNodeCertificate", "node.submitNodeDnsChallenge", "history.rollback"])("keeps %s within its server budget", (id) => {
  expect(submitTimeoutMs(id)).toBe(LONG_SUBMIT_MS);
});

it.each(["node.createNodeServer", "node.deleteNodeCertificate", "node.retryNodeCertificate", "node.applyNodeConfig.extra", "node.updateNodeCertificate.extra", "node.submitNodeDnsChallenges", "node.createNodeCertificates"])("keeps ordinary or unknown remote command %s short", (id) => {
  expect(submitTimeoutMs(id)).toBe(SUBMIT_TIMEOUT_MS);
});

it("gives the real webhook test more than its 34 second retry worst case",()=>{
  expect(submitTimeoutMs("admin.webhooks.test")).toBeGreaterThanOrEqual(40_000);
});
it("uses registered API IDs for the timeout examples",()=>{
  const spec=JSON.parse(readFileSync(new URL("../../../packages/contracts/openapi.json",import.meta.url),"utf8"));
  for(const id of ["reverse-proxy.createServer","certificates.createCertificate","certificates.renewCertificate"]){
    expect(spec.paths[`/api/ui/v1/forms/${id}`]).toBeDefined();
  }
});
