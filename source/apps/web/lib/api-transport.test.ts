import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LONG_SUBMIT_MS, safeLocalRedirect, submitApiForm, submitTimeoutMs } from "./api-transport";

afterEach(() => vi.unstubAllGlobals());

describe("API form boundary", () => {
  it("gives slow node certificate forms the long timeout", () => {
    for (const id of ["node.createNodeCertificate", "node.updateNodeCertificate", "node.submitNodeDnsChallenge"]) {
      expect(submitTimeoutMs(id)).toBe(LONG_SUBMIT_MS);
    }
  });

  it("passes the local storage failure message to the form", async () => {
    const message = "저장 공간이 부족해 저장하지 못했습니다. 디스크 공간을 확보한 뒤 다시 시도하세요.";
    vi.stubGlobal("fetch", async () => Response.json({ error: { code: "insufficient_storage", message } }, { status: 507 }));
    expect(await submitApiForm({ id: "upstreams.createUpstream", args: [] }, new FormData())).toEqual({
      result: { ok: false, error: message },
    });
  });

  it("allows provider navigation only for the two OIDC start commands", async () => {
    const url = "https://identity.example.test/authorize?state=random&code_challenge=proof";
    vi.stubGlobal("fetch", async () => Response.json({ redirectTo: url }));
    for (const id of ["login.oauthSignIn", "account.startLink"]) {
      expect(await submitApiForm({ id, args: [] }, new FormData())).toEqual({ redirectTo: url });
    }
    expect((await submitApiForm<{ ok: boolean }>({ id: "account.unlink", args: [] }, new FormData())).result?.ok).toBe(false);
    for (const redirectTo of ["javascript:alert(1)", "//identity.example.test", "https://user:secret@identity.example.test/"]) {
      vi.stubGlobal("fetch", async () => Response.json({ redirectTo }));
      expect((await submitApiForm<{ ok: boolean }>({ id: "login.oauthSignIn", args: [] }, new FormData())).result?.ok).toBe(false);
    }
  });
  it("navigates to required MFA enrollment after session policy changes",async()=>{
    vi.stubGlobal("fetch",async()=>Response.json({error:{code:"two_factor_required",message:"enroll"}},{status:403}));
    expect(await submitApiForm({id:"nodes.pairNode",args:[]},new FormData())).toEqual({redirectTo:"/account/2fa"});
  });
  it("preserves repeated fields and replaces caller-supplied dispatch arguments", async () => {
    const original = new FormData();
    original.append("events", "issued");
    original.append("events", "failed");
    original.set("_apiArgs", '["injected"]');
    let requestBody: FormData | undefined;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      requestBody = init.body as FormData;
      return Response.json({ result: { ok: true }, refresh: true });
    });
    const result = await submitApiForm({ id: "certificates.updateCertificate", args: ["cert-1"] }, original);
    expect(requestBody?.getAll("events")).toEqual(["issued", "failed"]);
    expect(requestBody?.get("_apiArgs")).toBe('["cert-1"]');
    expect(original.get("_apiArgs")).toBe('["injected"]');
    expect(result).toEqual({ result: { ok: true }, refresh: true });
  });

  it.each(["certificates.renewCertificate", "certificates.renewDnsCertificate", "certificates.submitDnsChallengeAction"])(
    "refreshes after an uncertain %s without replaying the form",
    async id => {
      const request = vi.fn(async () => { throw new DOMException("timed out", "TimeoutError"); });
      vi.stubGlobal("fetch", request);
      const response = await submitApiForm({ id, args: [] }, new FormData());
      expect(response).toMatchObject({ refresh: true, result: { ok: false } });
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it("turns non-JSON upstream failures into a safe form error", async () => {
    vi.stubGlobal("fetch", async () => new Response("database password must never be displayed", { status: 502 }));
    const result = await submitApiForm({ id: "certificates.createCertificate", args: [] }, new FormData());
    expect(result.result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).not.toContain("database password");
  });

  it("rejects unsafe navigation while keeping local paths and query strings", () => {
    expect(safeLocalRedirect("/certificates/a?updated=1")).toBe("/certificates/a?updated=1");
    for (const target of ["https://evil.test/", "//evil.test/", "/\\evil.test/", "javascript:alert(1)", "/a\nLocation: evil", "/%2f%2fevil.test", "/%5cevil.test"]) {
      expect(safeLocalRedirect(target)).toBeNull();
    }
  });
});

describe("remembered screen after signing in", () => {
  const key = "nwui-return-screen";
  let storage: Map<string, string>;
  let send: typeof submitApiForm;

  beforeEach(async () => {
    vi.resetModules();
    storage = new Map([[key, JSON.stringify({ screen: "/stream?range=1h", ended: true })]]);
    vi.stubGlobal("window", Object.assign(new EventTarget(), {
      location: { pathname: "/login", search: "" },
      sessionStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
    }));
    send = (await import("./api-transport")).submitApiForm;
  });

  it.each(["login.loginAction", "login.verifyTwoFactor", "login.passkeyFinish", "account.verifyTwoFactor"])(
    "uses the saved address once after %s succeeds",
    async id => {
      vi.stubGlobal("fetch", async () => Response.json({ redirectTo: "/" }));
      expect(await send({ id, args: [] }, new FormData())).toEqual({ redirectTo: "/stream?range=1h" });
      expect(await send({ id, args: [] }, new FormData())).toEqual({ redirectTo: "/" });
    },
  );

  it("keeps the screen for the second step and its cancellation", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ redirectTo: "/login/2fa" }));
    expect(await send({ id: "login.loginAction", args: [] }, new FormData())).toEqual({ redirectTo: "/login/2fa" });
    vi.stubGlobal("fetch", async () => Response.json({ redirectTo: "/login?error=TwoFactorExpired" }));
    await send({ id: "login.cancelTwoFactor", args: [] }, new FormData());
    expect(JSON.parse(storage.get(key) ?? "null")).toMatchObject({ ended: true });
  });

  it.each(["session.signOut", "account.changePassword"])("forgets the screen after %s", async id => {
    vi.stubGlobal("fetch", async () => Response.json({ redirectTo: "/login" }));
    await send({ id, args: [] }, new FormData());
    expect(storage.has(key)).toBe(false);
  });

  it("returns after enrollment even when initial sign-in already tried the screen", async () => {
    storage.set(key, JSON.stringify({ screen: "/stream", tried: true }));
    vi.stubGlobal("fetch", async () => Response.json({ redirectTo: "/account" }));
    expect(await send({ id: "account.finishTwoFactorSetup", args: [] }, new FormData())).toEqual({ redirectTo: "/stream" });
  });

  it("keeps the remembered screen on a 401 during sign-in", async () => {
    vi.stubGlobal("fetch", async () => Response.json({}, { status: 401 }));
    expect(await send({ id: "login.loginAction", args: [] }, new FormData())).toEqual({ redirectTo: "/login" });
    expect(JSON.parse(storage.get(key) ?? "null")).toMatchObject({ ended: true });
  });

  it("records the policy note only after a successful save that redirects the caller", async () => {
    const id = "admin.security.updateTwoFactorPolicy";
    storage.set(key, JSON.stringify({ screen: "/admin/security" }));

    vi.stubGlobal("fetch", async () => Response.json({ result: { ok: true }, refresh: true }));
    await send({ id, args: [] }, new FormData());
    expect(JSON.parse(storage.get(key) ?? "null")).toEqual({ screen: "/admin/security" });

    vi.stubGlobal("fetch", async () => Response.json({ result: { ok: true }, redirectTo: "/login" }, { status: 401 }));
    expect(await send({ id, args: [] }, new FormData())).toEqual({ redirectTo: "/login" });
    expect(JSON.parse(storage.get(key) ?? "null")).toEqual({ screen: "/admin/security" });

    vi.stubGlobal("fetch", async () => Response.json({ result: { ok: true }, redirectTo: "/login" }));
    expect(await send({ id, args: [] }, new FormData())).toEqual({ result: { ok: true }, redirectTo: "/login" });
    expect(JSON.parse(storage.get(key) ?? "null")).toEqual({
      screen: "/admin/security",
      ended: true,
      policySaved: true,
    });
  });

  it.each([
    ["admin.oauth.toggle", "/admin/oauth", { screen: "/admin/oauth", ended: true, providerOff: true }],
    ["admin.oauth.update", "/admin/oauth/kc/edit", { screen: "/admin/oauth/kc/edit", ended: true, providerOff: true }],
    ["admin.oauth.delete", "/admin/oauth/kc", { screen: "/admin/oauth", ended: true, providerGone: true }],
  ])("records what %s did only when it signed the caller out", async (id, screen, noted) => {
    storage.set(key, JSON.stringify({ screen }));

    // Not linked: the answer leads to a page of the providers, and nothing is noted.
    vi.stubGlobal("fetch", async () => Response.json({ redirectTo: "/admin/oauth" }));
    await send({ id, args: [] }, new FormData());
    expect(JSON.parse(storage.get(key) ?? "null")).toEqual({ screen });

    // The session had ended before: nothing was done, so nothing is claimed.
    vi.stubGlobal("fetch", async () => Response.json({ result: { ok: true }, redirectTo: "/login" }, { status: 401 }));
    await send({ id, args: [] }, new FormData());
    expect(JSON.parse(storage.get(key) ?? "null")).toEqual({ screen });

    vi.stubGlobal("fetch", async () => Response.json({ result: { ok: true }, redirectTo: "/login" }));
    expect(await send({ id, args: [] }, new FormData())).toEqual({ result: { ok: true }, redirectTo: "/login" });
    expect(JSON.parse(storage.get(key) ?? "null")).toEqual(noted);
  });

  it.each(["admin.oauth.toggle", "admin.oauth.update", "admin.oauth.delete"])(
    "claims nothing when %s leads to the sign-in page without a success", async id => {
      vi.stubGlobal("fetch", async () => Response.json({ redirectTo: "/login" }));
      await send({ id, args: [] }, new FormData());
      expect(storage.has(key)).toBe(false);
    });
});
