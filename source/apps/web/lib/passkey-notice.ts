export type BrowserAddress = Pick<
  URL,
  "protocol" | "host" | "hostname" | "origin"
>;
export type Remedy = "D" | "E" | "F" | "G" | "UX" | "U0";
export interface PasskeyNotice {
  title: string;
  rows: { label: string; value: string; tone?: "success" | "warning" }[];
  cause: string;
  remedy: Remedy | null;
  remedyLabel: string;
  items: string[];
  footer: boolean;
  pending: boolean;
}

export function selectPasskeyNotice(
  reason: string | null,
  browser: BrowserAddress | null,
  role: string,
): PasskeyNotice {
  const admin = role === "admin";
  const rows: PasskeyNotice["rows"] = [];
  let cause = "";
  let remedy: Remedy | null = "U0";
  if (reason === "insecure_origin") {
    rows.push({
      label: "서버가 확인한 연결",
      value: "패스키 접속 조건 확인 실패",
      tone: "warning",
    });
    cause = "서버가 이 접속을 HTTPS로 확인하지 못했습니다.";
    remedy = null;
    if (browser) {
      rows.push({
        label: "브라우저 연결",
        value: `${browser.protocol === "https:" ? "HTTPS" : "HTTP"} ${browser.origin}`,
        tone: browser.protocol === "https:" ? "success" : "warning",
      });
      if (browser.protocol === "https:") {
        remedy = "D";
      } else if (
        browser.protocol === "http:" &&
        browser.hostname !== "localhost"
      ) {
        cause = "패스키는 HTTPS 주소에서만 쓸 수 있습니다.";
        remedy = "E";
      } else {
        cause = "브라우저 주소와 서버가 확인한 주소가 다릅니다.";
        remedy = "UX";
      }
    }
  } else if (reason === "ip_host") {
    rows.push({
      label: "서버가 확인한 주소",
      value: "IP 주소",
      tone: "warning",
    });
    cause = "패스키는 IP 주소에서 쓸 수 없습니다.";
    remedy = null;
    if (browser) {
      rows.push({ label: "브라우저 주소", value: browser.host });
      remedy =
        /^\d{1,3}(\.\d{1,3}){3}$/.test(browser.hostname) ||
        browser.hostname.startsWith("[")
          ? "F"
          : "UX";
      if (remedy === "UX")
        cause +=
          " 브라우저 주소와 서버가 확인한 주소가 다릅니다.";
    }
  } else if (reason === "auth_url_http") {
    rows.push({
      label: admin ? "관리 주소 설정" : "서버의 관리 주소",
      value: admin ? "HTTP 주소 AUTH_URL" : "HTTP 주소",
      tone: "warning",
    });
    cause = `${admin ? "관리 주소 설정 AUTH_URL이" : "서버의 관리 주소 설정이"} HTTP 주소입니다.`;
    remedy = "G";
  }
  const fixes: Record<Remedy, string[]> = admin
    ? {
        D: [
          "이 제품의 리버스 프록시가 443 포트와 인증서로 관리 화면(대상 http://127.0.0.1:8080)을 제공하게 합니다.",
          "앞에서 TLS를 끝내야 한다면 AUTH_URL을 그 HTTPS 주소로 설정하고 컨테이너를 다시 시작합니다.",
        ],
        E: [
          "이 제품의 리버스 프록시로 HTTPS 도메인을 만들고, 관리 화면을 그 주소로 엽니다.",
        ],
        F: [
          "HTTPS 도메인 이름으로 관리 화면을 엽니다.",
        ],
        G: ["AUTH_URL을 HTTPS 주소로 바꾸고 컨테이너를 다시 시작합니다."],
        UX: [
          "앞단 프록시가 원래 주소를 그대로 넘기게 합니다.",
          "또는 AUTH_URL을 실제로 접속하는 HTTPS 주소로 설정하고 컨테이너를 다시 시작합니다.",
        ],
        U0: [
          "설치 안내의 「패스키로 로그인」에서 패스키를 쓸 수 있는 접속 조건을 확인하세요.",
        ],
      }
    : {
        D: [
          "관리자에게 이 내용을 알려 주세요.",
        ],
        E: [
          "이 서버의 HTTPS 주소를 알고 있다면 그 주소로 접속하세요. 모르면 관리자에게 문의하세요.",
        ],
        F: [
          "이 서버의 도메인 주소를 알고 있다면 그 주소로 접속하세요. 모르면 관리자에게 문의하세요.",
        ],
        G: [
          "관리자에게 이 내용을 알려 주세요.",
        ],
        UX: ["관리자에게 이 내용을 알려 주세요."],
        U0: ["관리자에게 이 내용을 알려 주세요."],
      };
  const items = remedy ? fixes[remedy] : [];
  return {
    title: "이 접속에서는 패스키를 사용할 수 없습니다",
    rows,
    cause,
    remedy,
    remedyLabel: admin
      ? items.length > 1
        ? "해결 방법 · 둘 중 하나"
        : "해결 방법"
      : "할 수 있는 일",
    items,
    footer: admin && remedy !== "U0" && remedy !== null,
    pending: remedy === null,
  };
}
