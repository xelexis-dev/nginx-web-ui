import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SERVER_TEMPLATES, templateFacts } from "@/app/(app)/reverse-proxy/server-templates";
import { ServerTemplates } from "./server-templates";

it.each([
  [true, "/reverse-proxy/new/choose", "새 서버"],
  [false, "/reverse-proxy", "리버스 프록시"],
])("heads the pick list with a way back and no tabs or buttons (write=%s)", (canWrite, href, label) => {
  const html = renderToStaticMarkup(<ServerTemplates items={[]} canWrite={canWrite} />);
  const header = html.match(/<header\b[^>]*>([\s\S]*?)<\/header>/)![1]!;
  expect(header).toMatch(/<h1[^>]*>템플릿 선택<\/h1>/);
  expect(header).toContain(`href="${href}"`);
  expect(header).toContain(`${label}</a>`);
  expect(html).not.toContain("<nav");
  expect(html).not.toContain("빈 폼으로 생성");
});

const items = SERVER_TEMPLATES.slice(0, 3).map((t) => ({
  id: t.id,
  name: t.name,
  summary: t.summary,
  facts: templateFacts(t),
  preview: { config: `# ${t.id} config`, error: null },
}));
const section = (html: string, label: string) =>
  html.match(new RegExp(`<section[^>]*aria-label="${label}"[^>]*>([\\s\\S]*?)</section>`))![1]!;

it("lists every template as a button row and selects the first one", () => {
  const html = renderToStaticMarkup(<ServerTemplates items={items} canWrite />);
  const list = html.match(/<ul[^>]*aria-label="템플릿"[^>]*>([\s\S]*?)<\/ul>/)![1]!;
  const rows = list.match(/<button\b[^>]*>[\s\S]*?<\/button>/g)!;
  expect(rows).toHaveLength(3);
  rows.forEach((row, i) => {
    expect(row).toMatch(/^<button type="button"/);
    expect(row).toContain(`>${items[i]!.name}<`);
    expect(row).toContain(`>${items[i]!.summary}<`);
  });
  expect(rows.map((row) => row.includes('aria-current="true"'))).toEqual([true, false, false]);
  expect(html).not.toContain("aria-haspopup");
});

it("previews the selected template beside the list with its values, config and one create link", () => {
  const html = renderToStaticMarkup(<ServerTemplates items={items} canWrite />);
  const pane = section(html, "미리보기");
  expect(pane).toMatch(/<h2[^>]*>Nexus Repository<\/h2>/);
  expect(pane).toContain(">웹 UI + 저장소<");
  expect(pane).toContain("proxy_pass 주소");
  expect(pane).toContain("http://127.0.0.1:8081");
  expect(pane).toContain("client_max_body_size");
  expect(pane).not.toContain("proxy_http_version");
  expect(pane).toContain("생성될 nginx 설정");
  expect(pane).toContain("# nexus config");
  expect(pane).toContain('href="/reverse-proxy/new?template=nexus"');
  // The closed dialog carries no second preview or create link.
  expect(html.match(/생성될 nginx 설정/g)).toHaveLength(1);
  expect(html.match(/이 템플릿으로 생성/g)).toHaveLength(1);
});

it("shows each target of a multi-location template on its own line in the row", () => {
  const html = renderToStaticMarkup(<ServerTemplates items={items} canWrite />);
  const combined = html.match(/<button\b[^>]*>(?:(?!<\/button>)[\s\S])*Nexus 통합[\s\S]*?<\/button>/)![0];
  expect(combined).toContain("<span>/ → http://127.0.0.1:8081</span><span>/v2/ → http://127.0.0.1:8082</span>");
});

it("gives viewers the preview without a create link", () => {
  const html = renderToStaticMarkup(<ServerTemplates items={items} canWrite={false} />);
  expect(section(html, "미리보기")).toContain("# nexus config");
  expect(html).not.toContain("이 템플릿으로 생성");
  expect(html).not.toContain("nwui-btn-primary");
});
