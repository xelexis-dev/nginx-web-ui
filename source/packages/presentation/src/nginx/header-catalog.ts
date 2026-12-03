/**
 * 리버스 프록시 헤더 편집기(요청 `proxy_set_header` / 응답 `add_header`)의
 * 자동완성 카탈로그. **순수 데이터 + 순수 함수**다 — `directive-state.ts` 와
 * 같은 이유로 node 의존이 하나도 없어야 클라이언트 컴포넌트가
 * `@repo/presentation/nginx/header-catalog` 서브패스로 직접 import 할 수 있다(패키지 index 는
 * apply.ts/control.ts 를 통해 node:fs·child_process 를 끌고 온다).
 *
 * 입력 보조일 뿐이라 **저장·검증 경로가 아니다.** 목록 밖의 헤더도 사용자가
 * 그대로 입력할 수 있고, 실제 관문은 지금처럼 `assertValidDirective` 하나다.
 * 다만 우리가 제안한 값이 그 관문에서 튕기면 UI 가 사용자를 함정에 빠뜨리는
 * 셈이라, `header-catalog.test.ts` 가 모든 이름·제안값을 실제 검증기에 통과시킨다.
 *
 * IANA 전체 목록(수백 개)을 담지 않는다 — 리버스 프록시에서 실제로 쓰는 것만
 * 있어야 제안 목록이 쓸모 있다.
 */

export interface HeaderSpec {
  /** 정규 표기(제안·비교 모두 이 문자열). 조회는 대소문자를 무시한다. */
  name: string;
  /** 값 칸 제안. 비면 카탈로그의 `valueFallback` 으로 내려간다. */
  values?: string[];
}

export interface HeaderCatalog {
  headers: readonly HeaderSpec[];
  /**
   * 헤더 이름을 모를 때(=커스텀 헤더) 값 칸에 제안할 목록.
   * 요청 헤더는 값이 거의 항상 nginx 변수라 변수 목록을 주고, 응답 헤더는
   * 값이 헤더마다 완전히 달라서 아무것도 제안하지 않는다.
   */
  valueFallback: readonly string[];
}

/** 헤더 값으로 자주 쓰는 nginx 변수 — 커스텀 요청 헤더의 값 폴백. */
export const NGINX_VALUE_VARIABLES: readonly string[] = [
  "$host",
  "$http_host",
  "$remote_addr",
  "$proxy_add_x_forwarded_for",
  "$scheme",
  "$server_port",
  "$server_name",
  "$request_uri",
  "$request_id",
  "$http_upgrade",
  "$ssl_client_verify",
  "$ssl_protocol",
];

const REQUEST_HEADERS: readonly HeaderSpec[] = [
  { name: "Host", values: ["$host", "$http_host", "$proxy_host"] },
  { name: "X-Real-IP", values: ["$remote_addr"] },
  {
    name: "X-Forwarded-For",
    values: ["$proxy_add_x_forwarded_for", "$remote_addr"],
  },
  { name: "X-Forwarded-Proto", values: ["$scheme"] },
  { name: "X-Forwarded-Host", values: ["$host", "$http_host"] },
  { name: "X-Forwarded-Port", values: ["$server_port"] },
  { name: "X-Forwarded-Prefix" },
  { name: "Upgrade", values: ["$http_upgrade"] },
  { name: "Connection", values: ["upgrade", "", "close"] },
  { name: "X-Request-ID", values: ["$request_id"] },
  { name: "Authorization", values: ["$http_authorization"] },
  { name: "Accept-Encoding", values: ["", "gzip"] },
  { name: "Cookie", values: ["$http_cookie"] },
  { name: "Referer", values: ["$http_referer"] },
  { name: "User-Agent", values: ["$http_user_agent"] },
  { name: "Early-Data", values: ["$ssl_early_data"] },
  { name: "X-SSL-Client-Verify", values: ["$ssl_client_verify"] },
  { name: "X-SSL-Client-DN", values: ["$ssl_client_s_dn"] },
];

const RESPONSE_HEADERS: readonly HeaderSpec[] = [
  {
    name: "Strict-Transport-Security",
    values: [
      "max-age=31536000",
      "max-age=31536000; includeSubDomains",
      "max-age=63072000; includeSubDomains; preload",
    ],
  },
  { name: "X-Frame-Options", values: ["SAMEORIGIN", "DENY"] },
  { name: "X-Content-Type-Options", values: ["nosniff"] },
  {
    name: "Referrer-Policy",
    values: ["no-referrer", "strict-origin-when-cross-origin", "same-origin", "no-referrer-when-downgrade"],
  },
  {
    name: "Content-Security-Policy",
    values: ["default-src 'self'", "frame-ancestors 'self'", "upgrade-insecure-requests"],
  },
  {
    name: "Content-Security-Policy-Report-Only",
    values: ["default-src 'self'"],
  },
  {
    name: "Permissions-Policy",
    values: ["geolocation=(), microphone=(), camera=()", "interest-cohort=()"],
  },
  { name: "Access-Control-Allow-Origin", values: ["*", "$http_origin"] },
  {
    name: "Access-Control-Allow-Methods",
    values: ["GET, POST, OPTIONS", "GET, POST, PUT, PATCH, DELETE, OPTIONS"],
  },
  { name: "Access-Control-Allow-Headers", values: ["Authorization, Content-Type"] },
  { name: "Access-Control-Allow-Credentials", values: ["true"] },
  { name: "Access-Control-Expose-Headers", values: ["Content-Length, Content-Range"] },
  { name: "Access-Control-Max-Age", values: ["600", "86400"] },
  {
    name: "Cache-Control",
    values: ["no-store", "no-cache", "private, no-cache", "public, max-age=31536000, immutable"],
  },
  { name: "Cross-Origin-Opener-Policy", values: ["same-origin", "same-origin-allow-popups"] },
  { name: "Cross-Origin-Embedder-Policy", values: ["require-corp", "credentialless"] },
  { name: "Cross-Origin-Resource-Policy", values: ["same-origin", "same-site", "cross-origin"] },
  { name: "X-XSS-Protection", values: ["0"] },
  { name: "X-Robots-Tag", values: ["noindex, nofollow", "noindex"] },
  { name: "Vary", values: ["Accept-Encoding", "Origin", "Accept-Encoding, Origin"] },
];

/** 요청 헤더(`proxy_set_header`) 카탈로그. */
export const REQUEST_HEADER_CATALOG: HeaderCatalog = {
  headers: REQUEST_HEADERS,
  valueFallback: NGINX_VALUE_VARIABLES,
};

/** 응답 헤더(`add_header`) 카탈로그. */
export const RESPONSE_HEADER_CATALOG: HeaderCatalog = {
  headers: RESPONSE_HEADERS,
  valueFallback: [],
};

/** 헤더 이름으로 스펙을 찾는다. 대소문자·앞뒤 공백 무시. 없으면 undefined. */
export function lookupHeader(catalog: HeaderCatalog, name: string): HeaderSpec | undefined {
  const key = name.trim().toLowerCase();
  if (key.length === 0) return undefined;
  return catalog.headers.find((h) => h.name.toLowerCase() === key);
}

/**
 * 값 칸에 제안할 목록. 아는 헤더면 그 헤더의 값들, 모르거나 값이 없으면
 * 카탈로그의 폴백(요청=nginx 변수, 응답=없음).
 */
export function suggestedValues(catalog: HeaderCatalog, name: string): string[] {
  const spec = lookupHeader(catalog, name);
  if (spec?.values && spec.values.length > 0) return [...spec.values];
  return [...catalog.valueFallback];
}
