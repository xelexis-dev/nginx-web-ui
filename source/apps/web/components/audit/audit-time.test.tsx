import { expect,it,vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
it("writes audit times in the installation zone with the label once in the column head", () => {
  // vitest runs with TZ=Asia/Seoul: the installation zone of this render.
  const actor = { actorEmail: null, actorLabel: "관리자", via: null };
  const list = renderToStaticMarkup(<AuditList basePath="/audit" data={{ items: [{ id: "log", at: "2026-10-25T01:00:00Z", action: "login", target: null, ...actor }], total: 1, page: 1, totalPages: 1, actions: [], actionFilter: "" }} />);
  expect(list).toMatch(/시간<span[^>]*> UTC\+9<\/span>/);
  expect(list).toContain(">2026-10-25 10:00:00<");
  expect(list).toContain('aria-label="2026-10-25 10:00:00 · login"');
  const detail = renderToStaticMarkup(<AuditDetail basePath="/audit" data={{ action: "login", at: "2026-10-25T01:00:00Z", target: null, ip: null, beforeJson: null, afterJson: null, ...actor }} />);
  expect(detail).toContain('title="2026-10-25 10:00:00 UTC+9">2026-10-25 10:00:00<');
});

import { renderToStaticMarkup } from "react-dom/server";
import { AuditList, formatAuditActor } from "./audit-list";
import { AuditDetail } from "./audit-detail";
it("renders escaped token provenance in local and node audit views", () => {
  const actor = { actorEmail: "owner@example.test", actorLabel: "unchanged", via: {kind:"token" as const,id:"id",name:'<script>alert("x")</script>'} };
  expect(formatAuditActor(actor)).toBe('owner@example.test · 토큰 <script>alert("x")</script>');
  expect(formatAuditActor({...actor,via:null})).toBe("owner@example.test");
  for (const basePath of ["/audit", "/nodes/n/audit"]) {
    const list=renderToStaticMarkup(<AuditList basePath={basePath} data={{items:[{id:"log",at:"2026-10-25T01:00:00Z",action:"config:write",target:null,...actor}],total:1,page:1,totalPages:1,actions:[],actionFilter:""}}/>);
    const detail=renderToStaticMarkup(<AuditDetail basePath={basePath} data={{action:"config:write",at:"2026-10-25T01:00:00Z",target:null,ip:null,beforeJson:null,afterJson:null,...actor}}/>);
    for (const html of [list,detail]) {
      expect(html).toContain("owner@example.test · 토큰 &lt;script&gt;");
      expect(html).not.toContain("<script>");
    }
  }
});
