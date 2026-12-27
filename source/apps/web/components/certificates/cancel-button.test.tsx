import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
const mock=vi.hoisted(()=>({pending:false,effects:[] as (()=>void|(()=>void))[],error:null as unknown,push:vi.fn(),refresh:vi.fn()}));
vi.mock("react",async original=>({...await original<typeof import("react")>(),
  useRef:(initial:unknown)=>({current:initial}),
  useEffect:(effect:()=>void|(()=>void))=>{mock.effects.push(effect);},
  useTransition:()=>[mock.pending,(run:()=>void)=>run()],
  useState:(initial:unknown)=>[initial===null?mock.error:initial,(value:unknown)=>{if(initial===null)mock.error=value;}],
}));
vi.mock("next/navigation",()=>({useRouter:()=>({push:mock.push,refresh:mock.refresh})}));
import { CancelIssuanceButton } from "./cancel-button";
const title={focus:vi.fn()};
const page={body:{},activeElement:null as unknown,querySelector:()=>title};
beforeEach(()=>{mock.error=null;mock.pending=false;mock.effects=[];title.focus.mockClear();page.activeElement=page.body;vi.stubGlobal("document",page);mock.push.mockClear();mock.refresh.mockClear();});
afterEach(()=>vi.unstubAllGlobals());
const localPath = "/api/certificates/test/cancel";
const pairedPath = "/api/nodes/peer/certificates/test/cancel";
const challenge = 'Session realm="nginx-web-ui"';

async function cancel(status: number | Error, body: unknown, cancelPath = localPath, header?: string, stopTarget?: string) {
  const fetcher = vi.fn(async () => {
    if (status instanceof Error) throw status;
    return Response.json(body, {
      status,
      headers: header ? { "www-authenticate": header } : undefined,
    });
  });
  vi.stubGlobal("fetch", fetcher);
  const tree = CancelIssuanceButton({ cancelPath, stopTarget }) as ReactElement<{ children: ReactElement<{ onClick: () => Promise<void> }>[] }>;
  await tree.props.children[0]!.props.onClick();
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(cancelPath, {
    method: "POST",
    ...(stopTarget ? { headers: { "X-Certificate-Stop-Target": stopTarget } } : {}),
  });
}
it.each([403,500])("renders a structured HTTP %i error as text",async status=>{
  await cancel(status,{error:{code:"denied",message:"중단 권한이 없습니다"}});
  expect(mock.error).toBe("중단 권한이 없습니다");
  expect(renderToStaticMarkup(<CancelIssuanceButton cancelPath="/test"/>)).toContain("중단 권한이 없습니다");
});
it("keeps legacy string errors and a safe fallback for malformed errors",async()=>{
  await cancel(409,{error:"이미 완료되었습니다"});expect(mock.error).toBe("이미 완료되었습니다");
  await cancel(502,{error:{message:{unexpected:true}}});expect(mock.error).toBe("중단하지 못했습니다 (HTTP 502)");
});
it.each([localPath, pairedPath])("navigates to login for gateway expiry on %s", async path => {
  await cancel(401, { error: { code: "unauthorized", message: "로그인 필요" } }, path, challenge);
  expect(mock.push).toHaveBeenCalledExactlyOnceWith("/login");
  expect(mock.refresh).not.toHaveBeenCalled();
  expect(mock.error).toBeNull();
});

it.each([[401, undefined], [401, "Bearer"], [403, challenge]] as const)(
  "keeps HTTP %i with challenge %s inline",
  async (status, header) => {
    await cancel(status, { error: { message: "중단 요청이 거부되었습니다" } }, pairedPath, header);
    expect(mock.push).not.toHaveBeenCalled();
    expect(mock.refresh).not.toHaveBeenCalled();
    expect(mock.error).toBe("중단 요청이 거부되었습니다");
  },
);

it.each([localPath, pairedPath])("refreshes once after success on %s", async path => {
  await cancel(200, { ok: true }, path);
  expect(mock.refresh).toHaveBeenCalledTimes(1);
  expect(mock.push).not.toHaveBeenCalled();
  expect(mock.error).toBeNull();
});

it("tells the page of an accepted stop before the page is read again, and of nothing else", async () => {
  const press = async (answer: () => Promise<Response>) => {
    vi.stubGlobal("fetch", vi.fn(answer));
    const onAccepted = vi.fn(() => { expect(mock.refresh).not.toHaveBeenCalled(); });
    const tree = CancelIssuanceButton({ cancelPath: pairedPath, onAccepted }) as ReactElement<{ children: ReactElement<{ onClick: () => Promise<void> }>[] }>;
    await tree.props.children[0]!.props.onClick();
    return onAccepted.mock.calls.length;
  };
  expect(await press(async () => Response.json({ ok: true }))).toBe(1);
  expect(mock.refresh).toHaveBeenCalledTimes(1);
  mock.refresh.mockClear();
  expect(await press(async () => Response.json({ error: "중단 권한이 없습니다." }, { status: 403 }))).toBe(0);
  expect(await press(async () => Response.json(null, { status: 502 }))).toBe(0);
  expect(await press(async () => { throw new TypeError("connection closed"); })).toBe(0);
});

it("gives the keyboard back to the button that stays and to the title when the button is gone", async () => {
  const focus = vi.fn();
  const press = async (duringAction = false) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true })));
    mock.effects = []; focus.mockClear(); title.focus.mockClear();
    const tree = CancelIssuanceButton({ cancelPath: localPath, duringAction }) as ReactElement<{ children: ReactElement<{ onClick: () => Promise<void>; ref: { current: unknown }; disabled: boolean }>[] }>;
    const button = tree.props.children[0]!.props;
    button.ref.current = { focus };
    const [settle, leave] = mock.effects;
    settle!();
    expect(focus).not.toHaveBeenCalled();
    await button.onClick();
    return { settle: settle!, gone: leave!() as () => void, disabled: button.disabled };
  };
  // Nothing here moves the page. It stays, and goes later.
  let stop = await press();
  stop.settle();
  expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
  stop.gone();
  expect(title.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
  // It goes with the refresh; until then it is disabled and takes nothing.
  mock.pending = true;
  stop = await press();
  expect(stop.disabled).toBe(true);
  stop.settle();
  expect(focus).not.toHaveBeenCalled();
  stop.gone();
  expect(title.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
  // The user is somewhere else by then.
  mock.pending = false;
  stop = await press();
  page.activeElement = {};
  stop.settle();
  stop.gone();
  expect(focus).not.toHaveBeenCalled();
  expect(title.focus).not.toHaveBeenCalled();
});

it("leaves the title alone when a button goes that nobody pressed", () => {
  CancelIssuanceButton({ cancelPath: localPath });
  (mock.effects[1]!() as () => void)();
  expect(title.focus).not.toHaveBeenCalled();
});

it("sends the observed target and refreshes a stale local stop without retrying it", async () => {
  await cancel(409, { error: "다른 작업이 진행 중입니다." }, localPath, undefined, "job:observed");
  expect(mock.refresh).toHaveBeenCalledTimes(1);
  expect(mock.error).toBe("다른 작업이 진행 중입니다.");
});

it("hands a refusal to the page, which keeps it when the refresh takes the button away", async () => {
  const send = async (status: number, message: string) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: message }, { status })));
    const onRefused = vi.fn();
    const tree = CancelIssuanceButton({ cancelPath: localPath, stopTarget: "job:observed", onRefused }) as ReactElement<{ children: ReactElement<{ onClick: () => Promise<void> }>[] }>;
    await tree.props.children[0]!.props.onClick();
    return onRefused.mock.calls;
  };
  // Every press first takes back what the last one left.
  expect(await send(409, "그 사이 바뀌었습니다.")).toEqual([[null], ["그 사이 바뀌었습니다."]]);
  expect(mock.error).toBeNull();
  expect(mock.refresh).toHaveBeenCalledTimes(1);
  // Another failure is about the button that is still there.
  expect(await send(403, "중단 권한이 없습니다.")).toEqual([[null]]);
  expect(mock.error).toBe("중단 권한이 없습니다.");
});

it.each(["job:observed", "order:waiting"])(
  "refreshes once without replay when the response to stopping %s is lost",
  async stopTarget => {
    await cancel(new TypeError("connection closed"), null, localPath, undefined, stopTarget);
    expect(mock.refresh).toHaveBeenCalledTimes(1);
    expect(mock.push).not.toHaveBeenCalled();
    expect(mock.error).toContain("접수 여부를 확인하지 못했습니다");
  },
);

it.each([
  [502, null, "접수 여부를 확인하지 못했습니다", 1],
  [503, { error: { message: "데이터베이스에 연결할 수 없습니다." } }, "데이터베이스에 연결할 수 없습니다.", 1],
  [403, { error: "중단 권한이 없습니다." }, "중단 권한이 없습니다.", 0],
] as const)("reconciles ambiguous HTTP %i on an observed TXT stop and preserves clear errors", async (status, body, message, refreshes) => {
  await cancel(status, body, localPath, undefined, "order:waiting");
  expect(mock.refresh).toHaveBeenCalledTimes(refreshes);
  expect(mock.push).not.toHaveBeenCalled();
  expect(mock.error).toContain(message);
});

it("keeps a paired stop transport failure inline", async () => {
  await cancel(new TypeError("connection closed"), null, pairedPath);
  expect(mock.refresh).not.toHaveBeenCalled();
  expect(mock.push).not.toHaveBeenCalled();
  expect(mock.error).toBe("connection closed");
});
