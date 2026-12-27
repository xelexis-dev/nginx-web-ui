import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { RollbackViewResult } from "@/lib/overview-views";
const mocks=vi.hoisted(() => ({actions:[] as Array<(state:RollbackViewResult|null,form:FormData)=>Promise<RollbackViewResult|null>>,result:null as RollbackViewResult|null,fetch:vi.fn(),push:vi.fn(),refresh:vi.fn()}));
vi.mock("react",async original=>({...await original<typeof import("react")>(),useActionState:(action:(state:RollbackViewResult|null,form:FormData)=>Promise<RollbackViewResult|null>)=>{mocks.actions.push(action);return[mocks.result,()=>undefined,false];}}));
vi.mock("next/navigation",()=>({useRouter:()=>({push:mocks.push,refresh:mocks.refresh})}));
import { RollbackButton } from "./rollback-button";
beforeEach(()=>{vi.clearAllMocks();mocks.actions.length=0;mocks.result=null;vi.stubGlobal("fetch",mocks.fetch);});
afterEach(()=>vi.unstubAllGlobals());
it("posts the bound snapshot through browser API transport and refreshes on success",async()=>{
  renderToStaticMarkup(<RollbackButton snapshotId="snap-id" confirmLabel="saved"/>);
  mocks.fetch.mockResolvedValue(Response.json({result:{ok:true,output:"reload passed"},refresh:true}));
  const form=new FormData();form.set("_apiArgs",'["forged"]');
  expect(await mocks.actions[0]!(null,form)).toEqual({ok:true,output:"reload passed"});
  const [url,init]=mocks.fetch.mock.calls[0]!;expect(url).toBe("/api/ui/v1/forms/history.rollback");expect(init.method).toBe("POST");expect(init.credentials).toBe("same-origin");expect(init.body.get("_apiArgs")).toBe('["snap-id"]');expect(mocks.refresh).toHaveBeenCalledOnce();
});
// nwui-105, page M9 point 3: the rollback may have run, so the history is named first.
it("shows a transport failure without claiming any nginx state change",async()=>{
  renderToStaticMarkup(<RollbackButton snapshotId="snap-id" confirmLabel="saved"/>);mocks.fetch.mockRejectedValue(new Error("offline"));mocks.result=await mocks.actions[0]!(null,new FormData());
  const html=renderToStaticMarkup(<RollbackButton snapshotId="snap-id" confirmLabel="saved"/>);expect(html).toContain("롤백 요청 실패");expect(html).toContain("API 서버의 응답을 받지 못했습니다. 이미 처리됐을 수 있으니 적용 기록에서 결과를 먼저 확인하세요.");expect(html).not.toContain("이전 설정을 유지합니다");expect(mocks.refresh).not.toHaveBeenCalled();
});
it("reads the page again after a rollback whose end is unknown and keeps what the API said",async()=>{
  const message="설정 적용 결과를 아직 확인하지 못했습니다. 적용 기록에서 결과를 확인한 뒤 필요하면 다시 시도하세요.";
  renderToStaticMarkup(<RollbackButton snapshotId="snap-id" confirmLabel="saved"/>);
  mocks.fetch.mockResolvedValue(Response.json({error:{code:"apply_unconfirmed",message}},{status:503}));
  mocks.result=await mocks.actions[0]!(null,new FormData());
  expect(mocks.refresh).toHaveBeenCalledOnce();
  const html=renderToStaticMarkup(<RollbackButton snapshotId="snap-id" confirmLabel="saved"/>);
  expect(html).toContain("롤백 요청 실패");expect(html).toContain(message);
});
it("announces a failed rollback as an alert and a finished one as a status (B-02)",()=>{
  mocks.result={ok:false,output:"nginx -t failed"};
  expect(renderToStaticMarkup(<RollbackButton snapshotId="snap-id" confirmLabel="saved"/>)).toMatch(/data-tone="error"[^>]*role="alert"/);
  mocks.result={ok:true,output:"reload passed"};
  expect(renderToStaticMarkup(<RollbackButton snapshotId="snap-id" confirmLabel="saved"/>)).toMatch(/data-tone="success"[^>]*role="status"/);
});
it("says that a rollback which ran out of time changed nothing",()=>{
  const output="30초 안에 적용 준비를 마치지 못했습니다. nginx 설정은 그대로입니다.\n잠시 후 다시 시도하세요.";
  mocks.result={ok:false,output,notStarted:"timeout"};
  const html=renderToStaticMarkup(<RollbackButton snapshotId="snap-id" confirmLabel="saved"/>);
  expect(html).toMatch(/data-tone="error"[^>]*role="alert"/);
  expect(html).toContain("롤백 실패 — 이전 설정을 유지합니다.");
  expect(html).toContain(output);
  expect(html).not.toContain("롤백 요청 실패");
});

it.each([undefined, null, 0, 3])("uses the pending count %s to show the rollback warning", (count) => {
  const html = renderToStaticMarkup(
    <RollbackButton snapshotId="snap-id" confirmLabel="saved" pendingCount={count} />,
  );
  expect(html).toContain("현재 설정을 이 스냅샷으로 덮어씁니다.");
  expect(html.includes("마지막으로 적용에 성공한 뒤 저장한 변경은 사라집니다.")).toBe(count !== 0);
});
