import { expect, it } from "vitest";
import { SERVER_TEMPLATES, templateFacts } from "./server-templates";

it("gives every template a short name and a purpose line", () => {
  expect(SERVER_TEMPLATES.map((t) => [t.name, t.summary])).toEqual([
    ["Nexus Repository", "웹 UI + 저장소"],
    ["Nexus Docker 레지스트리", "별도 도메인"],
    ["Nexus 통합", "웹 + Docker, 한 도메인"],
    ["GitLab", "웹 + Git over HTTP"],
    ["GitLab Container Registry", "별도 도메인"],
  ]);
});

it("lists the values each template sets under the form's field names", () => {
  expect(Object.fromEntries(SERVER_TEMPLATES.map((t) => [t.id, templateFacts(t)]))).toEqual({
    nexus: [
      { term: "proxy_pass 주소", lines: ["http://127.0.0.1:8081"] },
      { term: "client_max_body_size", lines: ["1g"] },
    ],
    "nexus-docker": [
      { term: "proxy_pass 주소", lines: ["http://127.0.0.1:8082"] },
      { term: "client_max_body_size", lines: ["0"] },
      { term: "proxy_http_version", lines: ["1.1"] },
    ],
    "nexus-combined": [
      { term: "proxy_pass 주소", lines: ["/ → http://127.0.0.1:8081", "/v2/ → http://127.0.0.1:8082"] },
      { term: "client_max_body_size", lines: ["0"] },
      { term: "proxy_http_version", lines: ["/v2/ → 1.1"] },
    ],
    gitlab: [
      { term: "proxy_pass 주소", lines: ["http://127.0.0.1:8181"] },
      { term: "client_max_body_size", lines: ["0"] },
    ],
    "gitlab-registry": [
      { term: "proxy_pass 주소", lines: ["http://127.0.0.1:5050"] },
      { term: "client_max_body_size", lines: ["0"] },
      { term: "proxy_http_version", lines: ["1.1"] },
    ],
  });
});
