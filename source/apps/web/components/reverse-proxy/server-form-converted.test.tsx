import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { NodeActionState } from "@/lib/node-action-state";

type Save = (state: NodeActionState, form: FormData) => Promise<NodeActionState>;
const mocks = vi.hoisted(() => ({
  save: null as unknown, changed: false, finish: vi.fn(), submit: vi.fn(), push: vi.fn(),
}));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useActionState: (save: unknown, initial: unknown) => { mocks.save = save; return [initial, () => {}, false]; },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push, refresh: vi.fn() }) }));
vi.mock("@/lib/api-transport", () => ({ submitApiForm: mocks.submit }));
vi.mock("./use-proxy-form-guard", () => ({
  useProxyFormGuard: () => ({ begin: () => mocks.changed, finish: mocks.finish }),
}));
import { clearResult, resultNoticeOn } from "@/lib/result-notice";
import { ServerForm } from "./server-form";
import { toServerFormValues } from "./server-form-vm";
import type { StoredServerConfig } from "./server-vm";

const OLD: StoredServerConfig = { proxyPass: "http://127.0.0.1:9000" };
const ROUTES: StoredServerConfig = { locations: [{ path: "/", proxyPass: "http://127.0.0.1:9000" }] };
const TARGET = { "reverse-proxy.updateServer": "/reverse-proxy/s", "node.updateNodeServer": "/nodes/n/reverse-proxy/s" };

async function save(id: keyof typeof TARGET, config: StoredServerConfig, answer: object) {
  renderToStaticMarkup(
    <ServerForm
      action={{ id, args: [] }}
      upstreams={[]}
      certificates={[]}
      cancelHref={TARGET[id]}
      defaultValues={toServerFormValues({
        id: "s", version: "v1", serverName: "app.test", listen: 80, enabled: true,
        upstreamId: null, certificateId: null, config,
      }, [])}
    />,
  );
  mocks.submit.mockResolvedValue(answer);
  return (mocks.save as Save)({ ok: false }, new FormData());
}
beforeEach(() => { vi.clearAllMocks(); mocks.changed = false; clearResult(); });

it.each(["reverse-proxy.updateServer", "node.updateNodeServer"] as const)(
  "tells the conversion of an old single target after %s, and whether nothing else was edited (M4-8)",
  async (id) => {
    const saved = { result: { ok: true }, redirectTo: TARGET[id], refresh: true };
    await save(id, OLD, saved);
    expect(resultNoticeOn(TARGET[id])).toEqual({ kind: "server-converted", unchanged: true });
    expect(mocks.finish).toHaveBeenLastCalledWith(true);
    expect(mocks.push).toHaveBeenCalledExactlyOnceWith(TARGET[id]);

    // The sentence may say that the nginx configuration is the same only without another change.
    mocks.changed = true;
    await save(id, OLD, saved);
    expect(resultNoticeOn(TARGET[id])).toEqual({ kind: "server-converted", unchanged: false });
    expect(mocks.finish).toHaveBeenLastCalledWith(true);

    // Every server saved by 2.0 or later is stored with paths, also a single target.
    mocks.changed = false;
    await save(id, ROUTES, saved);
    expect(resultNoticeOn(TARGET[id])).toBeNull();
  },
);

it("tells nothing after a refused save", async () => {
  await save("reverse-proxy.updateServer", OLD, { result: { ok: false, error: "포트를 확인하세요." } });
  expect(resultNoticeOn(TARGET["reverse-proxy.updateServer"])).toBeNull();
  expect(mocks.finish).toHaveBeenLastCalledWith(false);
  expect(mocks.push).not.toHaveBeenCalled();
});
