//! Notification text/HTML alternatives. Values are escaped before entering HTML.
use crate::notify::{CERT_EVENTS, NotificationEvent, RenderContext, SYSTEM_EVENTS, resolve_link};
use serde_json::Value;

pub struct MailContent {
    pub subject: String,
    pub text: String,
    pub html: String,
}
pub fn escape_html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}
/// The instant's UTC offset as the screens write it: `UTC`, `UTC+9`, `UTC+5:30`, `UTC-3:30`.
fn zone_label(offset_seconds: i32) -> String {
    let minutes = offset_seconds / 60;
    let (sign, abs) = if minutes < 0 {
        ('-', -minutes)
    } else {
        ('+', minutes)
    };
    match (abs / 60, abs % 60) {
        (0, 0) => "UTC".into(),
        (hours, 0) => format!("UTC{sign}{hours}"),
        (hours, rest) => format!("UTC{sign}{hours}:{rest:02}"),
    }
}
fn display_in<Tz: chrono::TimeZone>(value: &str, zone: &Tz) -> String {
    use chrono::Offset;
    chrono::DateTime::parse_from_rfc3339(value)
        .map(|d| {
            let local = d.with_timezone(zone);
            let label = zone_label(local.offset().fix().local_minus_utc());
            format!("{} {label}", local.naive_local().format("%Y-%m-%d %H:%M"))
        })
        .unwrap_or_else(|_| value.into())
}
/// Mail follows the screens: the installation's zone (the container `TZ`, as the backup schedule uses it) and its offset.
pub(crate) fn iso_display(value: &str) -> String {
    display_in(value, &chrono::Local)
}
/// A state as shape and word, with its text colour in Light and Dark. The severity of the event decides it,
/// except after the end of a certificate.
struct Tone {
    mark: &'static str,
    word: &'static str,
    light: &'static str,
    dark: &'static str,
}
const SUCCESS: Tone = Tone {
    mark: "●",
    word: "완료",
    light: "#157a3e",
    dark: "#4cc37a",
};
const WARNING: Tone = Tone {
    mark: "◆",
    word: "주의",
    light: "#935600",
    dark: "#e3ae4a",
};
const FAILURE: Tone = Tone {
    mark: "■",
    word: "실패",
    light: "#c22a20",
    dark: "#f07b71",
};
const ENDED: Tone = Tone {
    word: "만료",
    ..FAILURE
};
const NOTICE: Tone = Tone {
    mark: "●",
    word: "안내",
    light: "#0a6b85",
    dark: "#56bdd8",
};

#[derive(Clone, Copy, PartialEq)]
enum FactKind {
    /// A figure that is looked for first.
    Figure,
    Time,
    Sentence,
    /// Names without spaces: they may break anywhere.
    Names,
}
struct Fact {
    label: &'static str,
    values: Vec<String>,
    /// Said after the value, quieter in HTML.
    note: Option<String>,
    kind: FactKind,
    /// The HTML part already names it under the title.
    text_only: bool,
}
impl Fact {
    fn new(label: &'static str, values: Vec<String>, kind: FactKind) -> Self {
        Self {
            label,
            values,
            note: None,
            kind,
            text_only: false,
        }
    }
}

/// What a mail says, once, for the HTML part, the text part, the subject and the preview.
struct Letter {
    tone: &'static Tone,
    title: String,
    name: String,
    lead: String,
    facts: Vec<Fact>,
    body: Vec<String>,
    action: Option<(&'static str, String)>,
    host: Option<String>,
    foot: Vec<String>,
    subject: String,
    preview: String,
}

/// More names than this: the first five and 「외 N개」. The text part always has all of them.
const NAMES_SHOWN: usize = 6;
/// A longer sentence stands as paragraphs under the facts.
const LEAD_MAX: usize = 140;
const RENEWAL_HOWTO: [&str; 2] = [
    "DNS-01 인증서는 TXT 레코드를 다시 등록해야 하므로 자동으로 갱신되지 않습니다.",
    "관리 화면의 인증서 → 해당 인증서 → 갱신에서 안내되는 TXT 레코드를 DNS에 추가한 뒤 검증을 진행하세요.",
];

/// Characters without a shape of their own that `char::is_control` does not know: marks that turn the
/// direction of the text after them, joiners and spaces of no width, tags.
fn is_invisible(c: char) -> bool {
    matches!(
        c,
        '\u{ad}'
            | '\u{61c}'
            | '\u{180e}'
            | '\u{200b}'..='\u{200f}'
            | '\u{202a}'..='\u{202e}'
            | '\u{2060}'..='\u{206f}'
            | '\u{feff}'
            | '\u{fff9}'..='\u{fffb}'
            | '\u{e0000}'..='\u{e007f}'
    )
}
/// Subject, text rows and preview are lines: a value from outside must not start another one, nor turn
/// round or hide a part of its own.
fn one_line(value: &str) -> String {
    value
        .chars()
        .filter(|c| !is_invisible(*c))
        .map(|c| {
            if c.is_control() || matches!(c, '\u{2028}' | '\u{2029}') {
                ' '
            } else {
                c
            }
        })
        .collect()
}
fn sentences(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(end) = ["다. ", "요. "]
        .iter()
        .filter_map(|end| rest.find(end).map(|at| at + end.len()))
        .min()
    {
        out.push(rest[..end].trim_end().to_owned());
        rest = &rest[end..];
    }
    if !rest.is_empty() {
        out.push(rest.to_owned());
    }
    out
}
fn web_link(path: Option<&str>, ctx: RenderContext<'_>) -> Option<String> {
    resolve_link(path, ctx.base_url)
        .filter(|s| url::Url::parse(s).is_ok_and(|u| matches!(u.scheme(), "http" | "https")))
}
/// The installation's own address as the head row shows it.
fn host_of(ctx: RenderContext<'_>) -> Option<String> {
    let url = url::Url::parse(ctx.base_url?)
        .ok()
        .filter(|u| matches!(u.scheme(), "http" | "https"))?;
    let host = url.host_str()?;
    Some(match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_owned(),
    })
}
fn texts(data: &serde_json::Map<String, Value>, key: &str) -> Vec<String> {
    data.get(key)
        .and_then(Value::as_array)
        .map(|v| v.iter().filter_map(Value::as_str).map(one_line).collect())
        .unwrap_or_default()
}

fn letter(event: &NotificationEvent, ctx: RenderContext<'_>) -> Letter {
    let empty = serde_json::Map::new();
    let data = event.data.as_ref().unwrap_or(&empty);
    let flag = |key: &str| data.get(key).and_then(Value::as_bool).unwrap_or(false);
    let domains = texts(data, "domains");
    let volumes = texts(data, "volumes");
    let expires = data
        .get("expiresAt")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(|s| one_line(&iso_display(s)));
    let days = data.get("daysLeft").and_then(Value::as_i64);
    let ended = crate::notify::has_ended(event);
    let countdown = days.filter(|_| !ended).map(|days| format!("{days}일"));
    // A held certificate comes as `cert.renewal_due` too, but its sentences say all there is to do.
    let held = flag("held");
    let due = event.event == "cert.renewal_due" && !held;
    let reminder = due || held || event.event == "cert.replacement_due";
    let title = one_line(&event.title);
    let said = one_line(event.message.as_deref().unwrap_or(""));
    let name = match domains.as_slice() {
        [] => String::new(),
        [only] => only.clone(),
        [first, others @ ..] => format!("{first} 외 {}개", others.len()),
    };

    // The names have their own place, so the sentence starts after them.
    let names = if domains.is_empty() {
        volumes.join(", ")
    } else {
        domains.join(", ")
    };
    let rest = said.strip_prefix(names.as_str()).unwrap_or(&said);
    let rest = rest.strip_prefix(" — ").unwrap_or(rest).trim();
    let failed = data
        .get("error")
        .and_then(Value::as_str)
        .is_some_and(|e| !e.is_empty());
    let why = if failed { rest } else { "" };
    let rest = if failed || (due && !ended) { "" } else { rest };
    let long = rest.chars().count() > LEAD_MAX;

    let mut facts = Vec::new();
    if let Some(countdown) = &countdown {
        facts.push(Fact::new(
            "남은 기간",
            vec![countdown.clone()],
            FactKind::Figure,
        ));
    }
    if let Some(expires) = &expires {
        let (day, clock) = match expires.split_once(' ') {
            Some((day, clock)) => (day, Some(clock.to_owned())),
            None => (expires.as_str(), None),
        };
        let label = if ended { "만료됨" } else { "만료" };
        let fact = Fact::new(label, vec![day.to_owned()], FactKind::Figure);
        facts.push(Fact {
            note: clock,
            ..fact
        });
    }
    if let Some(mib) = data.get("availableMiB").and_then(Value::as_u64) {
        facts.push(Fact::new(
            "여유 공간",
            vec![format!("{mib}MiB")],
            FactKind::Figure,
        ));
    }
    if let Some(bytes) = data.get("bytes").and_then(Value::as_u64) {
        facts.push(Fact::new(
            "백업 크기",
            vec![mib_display(bytes)],
            FactKind::Figure,
        ));
    }
    if !domains.is_empty() {
        let text_only = domains.len() == 1;
        facts.push(Fact {
            text_only,
            ..Fact::new("도메인", domains.clone(), FactKind::Names)
        });
    }
    if !volumes.is_empty() {
        facts.push(Fact::new("위치", volumes, FactKind::Names));
    }
    if flag("staging") {
        facts.push(Fact::new(
            "구분",
            vec!["STAGING (테스트 발급)".into()],
            FactKind::Sentence,
        ));
    }
    if !why.is_empty() {
        facts.push(Fact::new("이유", vec![why.to_owned()], FactKind::Sentence));
    }
    if !reminder {
        let at = chrono::DateTime::from_timestamp_millis(event.occurred_at_ms).unwrap_or_default();
        facts.push(Fact::new(
            "시각",
            vec![iso_display(&at.to_rfc3339())],
            FactKind::Time,
        ));
    }

    let action = if event.path.as_deref().is_some_and(|path| !path.is_empty()) {
        let label = match event.event.as_str() {
            kind if kind.starts_with("cert.") => "인증서 열기",
            "system.backup_failed" => "백업 열기",
            _ => "자세히 보기",
        };
        web_link(event.path.as_deref(), ctx).map(|link| (label, link))
    } else {
        web_link(Some("/"), ctx).map(|link| ("관리 화면 열기", link))
    };

    let mut foot = Vec::new();
    if flag("test") {
        foot.push("메일 수신처 화면에서 테스트로 보낸 메일입니다.".into());
    } else {
        if due {
            foot.push("갱신을 마치면 이 안내는 자동으로 멈춥니다.".into());
        }
        let label = CERT_EVENTS
            .iter()
            .chain(&SYSTEM_EVENTS)
            .find(|(kind, _)| *kind == event.event)
            .map_or(event.event.as_str(), |(_, label)| *label);
        foot.push(format!(
            "「{label}」 알림을 받도록 등록된 주소로 보낸 메일입니다."
        ));
    }

    let head = if due {
        title.trim_end_matches(" (DNS-01)")
    } else {
        title.strip_suffix('.').unwrap_or(&title)
    };
    let subject = if name.is_empty() {
        format!("[nginx-web-ui] {head}")
    } else {
        format!("[nginx-web-ui] {head}: {name}")
    };
    let mut preview = vec![name.clone(), why.to_owned()];
    if ended || name.is_empty() {
        preview.push(rest.to_owned());
    }
    if reminder || (why.is_empty() && rest.is_empty()) {
        preview.extend(countdown.map(|days| format!("{days} 남음")));
        // Without a sentence before it that says the end, the date says it, like the row in the mail.
        let label = if ended && rest.is_empty() {
            "만료됨"
        } else {
            "만료"
        };
        preview.extend(expires.as_ref().map(|expires| format!("{label} {expires}")));
    }
    preview.retain(|part| !part.is_empty());
    if preview.is_empty() {
        preview.push(title.clone());
    }

    Letter {
        tone: match event.severity.as_str() {
            _ if ended => &ENDED,
            "success" => &SUCCESS,
            "warning" => &WARNING,
            "error" => &FAILURE,
            _ => &NOTICE,
        },
        name,
        lead: if long { String::new() } else { rest.to_owned() },
        body: if due {
            RENEWAL_HOWTO.map(str::to_owned).to_vec()
        } else if long {
            sentences(rest)
        } else {
            Vec::new()
        },
        facts,
        action,
        host: host_of(ctx),
        foot,
        subject,
        preview: preview.join(" · "),
        title,
    }
}

pub(crate) fn mib_display(bytes: u64) -> String {
    const MIB: u64 = 1024 * 1024;
    format!("{}MiB", bytes / MIB + u64::from(bytes % MIB >= MIB / 2))
}

fn text_part(letter: &Letter) -> String {
    let mut lines = vec![letter.title.clone()];
    if !letter.lead.is_empty() {
        lines.push(letter.lead.clone());
    }
    if !letter.facts.is_empty() {
        lines.push(String::new());
    }
    for fact in &letter.facts {
        // Two columns for each Korean letter: labels of two to four letters end at the same place.
        let pad = " ".repeat(8usize.saturating_sub(2 * fact.label.chars().count()));
        let note = fact
            .note
            .as_ref()
            .map(|note| format!(" {note}"))
            .unwrap_or_default();
        lines.push(format!(
            "  {}{pad} : {}{note}",
            fact.label,
            fact.values.join(", ")
        ));
    }
    if !letter.body.is_empty() {
        lines.push(String::new());
        lines.extend(letter.body.iter().cloned());
    }
    if let Some((label, link)) = &letter.action {
        lines.extend([String::new(), format!("  {label} : {link}")]);
    }
    lines.push(String::new());
    lines.extend(letter.foot.iter().cloned());
    lines.join("\n")
}

// The look: DESIGN.md «메일». Fixed values, since a mail has no variables; inline for Light, one style block for Dark.
const LINE: &str = "#e2e2e6";
const INK: &str = "#18181c";
const INK_2: &str = "#52525c";
const INK_3: &str = "#6b6b76";
const TABLE: &str = r#"role="presentation" cellpadding="0" cellspacing="0" border="0""#;
/// Whole Korean words where the program knows it; a too long one still breaks.
const WORDS: &str = "word-break:keep-all;word-wrap:break-word;";
const ANYWHERE: &str = "word-break:break-all;word-break:break-word;";
const DIGITS: &str = "font-variant-numeric:tabular-nums;";
const NARROW: &str = ".edge{padding:28px 20px 32px !important}.h{font-size:24px !important;line-height:32px !important}.o{font-size:16px !important;line-height:24px !important}.wide{width:100% !important}.btn-a{display:block !important}.gap{height:28px !important;line-height:28px !important}.k{width:64px !important}";
const DARK: &str = ".page{background-color:#111114 !important}.t1{color:#ebebee !important}.t2{color:#a4a4ae !important}.t3{color:#82828d !important}.ln{border-color:#2e2e35 !important}.btn{background-color:#3462e0 !important}";

/// Pretendard is the product's face; a mail cannot load it, so it shows only where it is installed.
fn font(size: u32, line: u32, weight: u32, color: &str) -> String {
    format!(
        "font-family:Pretendard,-apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo','Malgun Gothic','Segoe UI',Roboto,'Noto Sans KR',sans-serif;font-size:{size}px;line-height:{line}px;mso-line-height-rule:exactly;font-weight:{weight};color:{color};"
    )
}
fn space(height: u32) -> String {
    format!(
        r#"<table {TABLE} width="100%"><tr><td height="{height}" style="height:{height}px;font-size:0;line-height:{height}px;">&nbsp;</td></tr></table>"#
    )
}
fn fact_row(fact: &Fact, last: bool) -> String {
    let shown = if fact.values.len() > NAMES_SHOWN {
        NAMES_SHOWN - 1
    } else {
        fact.values.len()
    };
    let mut value: Vec<String> = fact.values[..shown]
        .iter()
        .map(|v| escape_html(v))
        .collect();
    if shown < fact.values.len() {
        value.push(format!(
            r#"<span class="t2" style="color:{INK_2};">외 {}개</span>"#,
            fact.values.len() - shown
        ));
    }
    let mut value = value.join("<br>");
    if let Some(note) = &fact.note {
        value.push_str(&format!(
            r#" <span class="t2" style="font-weight:400;color:{INK_2};">{}</span>"#,
            escape_html(note)
        ));
    }
    let bottom = if last {
        format!("border-bottom:1px solid {LINE};")
    } else {
        String::new()
    };
    let line = format!("border-top:1px solid {LINE};{bottom}");
    let weight = if fact.kind == FactKind::Figure {
        600
    } else {
        400
    };
    let breaks = match fact.kind {
        FactKind::Figure | FactKind::Time => DIGITS,
        FactKind::Sentence => WORDS,
        FactKind::Names => ANYWHERE,
    };
    format!(
        r#"<tr><td class="t3 ln k" width="88" valign="top" style="width:88px;padding:12px 12px 12px 0;{line}{}">{}</td><td class="t1 v ln" valign="top" style="padding:12px 0;{line}{}{breaks}">{value}</td></tr>"#,
        font(13, 24, 400, INK_3),
        escape_html(fact.label),
        font(15, 24, weight, INK),
    )
}

/// One column on the program's own background: head row, state, title, name, facts, instruction, one button, foot.
/// Every text of a [`Letter`] is escaped here and nowhere else.
fn html_part(letter: &Letter) -> String {
    let title = escape_html(&letter.title);
    let tone = letter.tone;
    let mut parts = Vec::new();
    let host = letter
        .host
        .as_ref()
        .map(|host| {
            format!(
                r#"<td class="t3 v" align="right" style="padding-left:12px;{}{ANYWHERE}">{}</td>"#,
                font(13, 20, 400, INK_3),
                escape_html(host),
            )
        })
        .unwrap_or_default();
    parts.push(format!(
        r#"<table {TABLE} width="100%"><tr><td class="t1" style="{}">nginx-web-ui</td>{host}</tr></table>"#,
        font(13, 20, 600, INK),
    ));
    parts.push(format!(
        r#"<table {TABLE} width="100%"><tr><td class="gap" height="44" style="height:44px;font-size:0;line-height:44px;">&nbsp;</td></tr></table>"#
    ));
    parts.push(format!(
        r#"<p class="tone" style="margin:0 0 8px;{}"><span style="font-size:10px;">{}</span>&nbsp; {}</p>
<h1 class="h t1" style="margin:0;{}letter-spacing:-0.5px;{WORDS}">{title}</h1>"#,
        font(13, 20, 600, tone.light),
        tone.mark,
        tone.word,
        font(28, 36, 600, INK),
    ));
    if !letter.name.is_empty() {
        parts.push(format!(
            r#"<p class="o t1 v" style="margin:8px 0 0;{}{ANYWHERE}">{}</p>"#,
            font(18, 28, 500, INK),
            escape_html(&letter.name),
        ));
    }
    if !letter.lead.is_empty() {
        parts.push(format!(
            r#"<p class="t2 v" style="margin:12px 0 0;{}{WORDS}">{}</p>"#,
            font(15, 24, 400, INK_2),
            escape_html(&letter.lead),
        ));
    }
    let facts: Vec<&Fact> = letter.facts.iter().filter(|fact| !fact.text_only).collect();
    // The last line belongs to what follows; before the foot it would be a second one.
    let followed = !letter.body.is_empty() || letter.action.is_some();
    if !facts.is_empty() {
        let rows: Vec<String> = facts
            .iter()
            .enumerate()
            .map(|(i, fact)| fact_row(fact, followed && i + 1 == facts.len()))
            .collect();
        parts.push(space(24));
        parts.push(format!(
            "<table {TABLE} width=\"100%\" style=\"table-layout:fixed;\">\n{}\n</table>",
            rows.join("\n")
        ));
    }
    if !letter.body.is_empty() {
        parts.push(space(24));
        for (i, paragraph) in letter.body.iter().enumerate() {
            let (class, margin, color) = if i == 0 {
                ("t1", 0, INK)
            } else {
                ("t2", 8, INK_2)
            };
            parts.push(format!(
                r#"<p class="{class} v" style="margin:{margin}px 0 0;{}{WORDS}">{}</p>"#,
                font(15, 24, 400, color),
                escape_html(paragraph),
            ));
        }
    }
    if let Some((label, link)) = &letter.action {
        parts.push(space(28));
        parts.push(format!(
            r##"<table {TABLE} class="wide"><tr><td class="btn" align="center" bgcolor="#2552cc" style="background-color:#2552cc;border-radius:6px;mso-padding-alt:12px 24px;"><a class="btn-a" href="{}" style="display:inline-block;padding:12px 24px;{}text-decoration:none;">{label}</a></td></tr></table>"##,
            escape_html(link),
            font(15, 20, 500, "#ffffff"),
        ));
    }
    parts.push(space(40));
    parts.push(format!(
        r#"<table {TABLE} width="100%"><tr><td class="t3 ln" align="left" style="border-top:1px solid {LINE};padding:16px 0 0;{}{WORDS}">{}</td></tr></table>"#,
        font(12, 20, 400, INK_3),
        letter.foot.iter().map(|line| escape_html(line)).collect::<Vec<_>>().join("<br>"),
    ));
    let column = parts.join("\n");
    let preview = escape_html(&letter.preview);
    // Keeps the program from filling the preview with the text of the mail.
    let filler = "&#847;&zwnj;&nbsp;".repeat(40);
    let dark_tone = format!(".tone{{color:{} !important}}", tone.dark);
    // Word ignores max-width except on tables, so it gets a fixed table around the column.
    format!(
        r##"<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no">
<title>{title}</title>
<!--[if mso]><style>td,h1,p,a{{font-family:"Malgun Gothic",sans-serif !important}}</style><![endif]-->
<style>.v a{{color:inherit !important;text-decoration:none !important}}</style>
<style>@media (max-width:620px){{{NARROW}}}</style>
<style>@media (prefers-color-scheme:dark){{{DARK}{dark_tone}}}</style>
</head>
<body class="page" style="margin:0;padding:0;background-color:#ffffff;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">{preview}{filler}</div>
<table {TABLE} width="100%" class="page" bgcolor="#ffffff" style="background-color:#ffffff;"><tr><td align="center">
<!--[if mso]><table {TABLE} width="600"><tr><td><![endif]-->
<table {TABLE} width="100%" style="max-width:600px;margin:0 auto;"><tr><td class="edge" style="padding:40px 40px 48px;">
{column}
</td></tr></table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body></html>
"##
    )
}

fn compose(letter: Letter) -> MailContent {
    MailContent {
        text: text_part(&letter),
        html: html_part(&letter),
        subject: letter.subject,
    }
}
pub fn mail_content(event: &NotificationEvent, ctx: RenderContext<'_>) -> MailContent {
    compose(letter(event, ctx))
}
/// The test of 「SMTP 설정」. It has no event, so nothing but the address of the installation is said.
pub fn smtp_test_content(ctx: RenderContext<'_>) -> MailContent {
    let said = "이 메일이 보이면 nginx-web-ui의 SMTP 설정이 정상입니다.";
    compose(Letter {
        tone: &SUCCESS,
        title: "SMTP 테스트".into(),
        name: String::new(),
        lead: said.into(),
        facts: Vec::new(),
        body: Vec::new(),
        action: None,
        host: host_of(ctx),
        foot: vec!["「SMTP 설정」 화면에서 테스트로 보낸 메일입니다.".into()],
        subject: "[nginx-web-ui] SMTP 테스트".into(),
        preview: said.into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::FixedOffset;

    #[test]
    fn replacement_mail_formats_expiry_and_escapes_domains() {
        let expires = "2026-12-02T02:04:23Z";
        let event = NotificationEvent {
            event: "cert.replacement_due".into(), severity: "warning".into(), title: "인증서 교체 필요".into(),
            message: Some("<fixture.example> 인증서 만료까지 3일 남았습니다.".into()),
            path: Some("/certificates/c".into()), occurred_at_ms: 0,
            data: serde_json::json!({"domains":["<fixture.example>"],"expiresAt":expires,"daysLeft":3}).as_object().cloned(),
        };
        let content = mail_content(&event, RenderContext { base_url: Some("https://example.test") });
        let formatted = iso_display(expires);
        assert!(content.text.contains(&formatted));
        let (day, clock) = formatted.split_once(' ').unwrap();
        assert!(content.html.contains(day) && content.html.contains(clock));
        assert!(content.text.contains("https://example.test/certificates/c"));
        assert!(!content.text.contains("TXT 레코드"));
        assert!(content.html.contains("&lt;fixture.example&gt;"));
        assert!(!content.html.contains("<fixture.example>"));
    }

    #[test]
    fn every_certificate_mail_shows_the_expiry_like_the_screens() {
        // As PostgreSQL writes it into the event data.
        let expires = "2026-12-02T02:04:23.5+00:00";
        for kind in ["cert.issued", "cert.renewed", "cert.renew_failed", "cert.failed", "cert.replacement_due"] {
            let event = NotificationEvent {
                event: kind.into(), severity: "info".into(), title: "인증서".into(), message: None, path: None, occurred_at_ms: 0,
                data: serde_json::json!({"domains":["shop.example.com"],"expiresAt":expires}).as_object().cloned(),
            };
            let content = mail_content(&event, RenderContext { base_url: None });
            assert!(content.text.contains(&format!("  만료     : {}", iso_display(expires))), "{kind}");
            assert!(!content.text.contains(expires) && !content.html.contains(expires), "{kind}");
        }
    }

    #[test]
    fn renewal_mail_counts_down_and_then_says_the_certificate_has_ended() {
        let expires = "2026-12-02T02:04:23Z";
        let text = |message: &str, days: i64| {
            let event = NotificationEvent {
                event: "cert.renewal_due".into(), severity: "warning".into(), title: "인증서 갱신 필요 (DNS-01)".into(),
                message: Some(message.into()), path: None, occurred_at_ms: 0,
                data: serde_json::json!({"domains":["shop.example.com"],"expiresAt":expires,"daysLeft":days}).as_object().cloned(),
            };
            mail_content(&event, RenderContext { base_url: None }).text
        };
        let before = text("shop.example.com — 약 3일 남음", 3);
        assert!(before.contains(&format!("  남은 기간 : 3일\n  만료     : {}\n", iso_display(expires))));
        let after = text("shop.example.com 인증서가 만료됐습니다.", 0);
        assert!(after.contains("\n인증서가 만료됐습니다.\n"));
        assert!(after.contains(&format!("  만료됨   : {}\n", iso_display(expires))));
        assert!(!after.contains("남은 기간"));
    }

    /// The approved sentences stand alone: no steps of DNS-01, and no line that waits for a renewal by hand.
    #[test]
    fn the_mail_of_a_held_certificate_says_its_sentences_and_opens_the_certificate() {
        let expires = "2026-12-02T02:04:23Z";
        let hold = "백업을 복원한 뒤 자동 갱신이 멈춰 있습니다. 인증서 상세에서 「보류 풀기」를 누르세요.";
        for (sentence, days, left) in [
            ("인증서 만료까지 21일 남았습니다.", 21, true),
            ("인증서가 만료됐습니다.", 0, false),
        ] {
            let event = NotificationEvent {
                event: "cert.renewal_due".into(), severity: "warning".into(), title: "인증서 갱신 보류 중".into(),
                message: Some(format!("shop.example.com {sentence} {hold}")), path: Some("/certificates/c".into()), occurred_at_ms: 0,
                data: serde_json::json!({"domains":["shop.example.com"],"expiresAt":expires,"daysLeft":days,"held":true}).as_object().cloned(),
            };
            let mail = mail_content(&event, RenderContext { base_url: Some("https://nginx.example.com") });
            assert_eq!(mail.subject, "[nginx-web-ui] 인증서 갱신 보류 중: shop.example.com");
            assert!(mail.text.starts_with(&format!("인증서 갱신 보류 중\n{sentence} {hold}\n")), "{}", mail.text);
            assert_eq!(mail.text.contains("  남은 기간 : 21일\n"), left);
            assert_eq!(mail.text.contains("  만료됨   : "), !left);
            assert_eq!(mail.text.matches("https://nginx.example.com/certificates/c").count(), 1);
            assert!(mail.text.contains("  인증서 열기 : https://nginx.example.com/certificates/c\n"));
            for other in ["DNS-01", "TXT", "갱신을 마치면"] {
                assert!(!mail.text.contains(other) && !mail.html.contains(other), "{other}");
            }
        }
    }

    #[test]
    fn after_the_end_the_state_is_a_red_end_whatever_the_severity() {
        for severity in ["warning", "info"] {
            let html = |days: i64| {
                let event = NotificationEvent {
                    event: "cert.renewal_due".into(), severity: severity.into(), title: "인증서 갱신 필요 (DNS-01)".into(),
                    message: Some("shop.example.com 인증서가 만료됐습니다.".into()), path: None, occurred_at_ms: 0,
                    data: serde_json::json!({"domains":["shop.example.com"],"expiresAt":"2026-12-02T02:04:23Z","daysLeft":days}).as_object().cloned(),
                };
                mail_content(&event, RenderContext { base_url: None }).html
            };
            let ended = html(0);
            assert!(ended.contains(">■</span>&nbsp; 만료</p>") && ended.contains("color:#c22a20;") && ended.contains(".tone{color:#f07b71 !important}"), "{severity}");
            assert!(ended.contains(">만료됨</td>") && !ended.contains("주의") && !ended.contains("남은 기간") && !ended.contains(">0일<"), "{severity}");
            assert!(!html(1).contains("&nbsp; 만료</p>") && html(1).contains(">1일</td>"), "{severity}");
            // The sentence says the end in the preview, so the date stays as approved.
            let date = iso_display("2026-12-02T02:04:23Z");
            assert!(ended.contains(&format!(">shop.example.com · 인증서가 만료됐습니다. · 만료 {date}")), "{severity}");
        }
    }

    #[test]
    fn a_renewal_that_fails_after_the_end_is_a_red_end_by_the_date() {
        // As `finish` and `record_renewal_error` write it: the date of the certificate, no `daysLeft`.
        let end = "2026-12-02T02:04:23.5+00:00";
        let end_ms = chrono::DateTime::parse_from_rfc3339(end).unwrap().timestamp_millis();
        for (kind, severity, word, error) in [
            ("cert.renew_failed", "warning", "주의", Some("이유입니다.")),
            // A new issue of a certificate that has ended keeps the date of the old one.
            ("cert.failed", "error", "실패", Some("이유입니다.")),
            ("cert.dns_awaiting", "info", "안내", None),
        ] {
            let mail = |occurred_at_ms: i64| {
                let mut data = serde_json::json!({"certificateId":"c","domains":["shop.example.com"],"expiresAt":end,"staging":false});
                if let Some(error) = error {
                    data["error"] = error.into();
                }
                let message = error.map_or("shop.example.com".into(), |error| format!("shop.example.com — {error}"));
                mail_content(&NotificationEvent {
                    event: kind.into(), severity: severity.into(), title: "제목".into(), message: Some(message),
                    path: Some("/certificates/c".into()), occurred_at_ms, data: data.as_object().cloned(),
                }, RenderContext { base_url: None })
            };
            let state = |word: &str| format!("</span>&nbsp; {word}</p>");
            let before = mail(end_ms - 1);
            assert!(before.html.contains(&state(word)) && !before.html.contains(&state("만료")), "{kind}");
            assert!(before.text.contains(&format!("  만료     : {}\n", iso_display(end))), "{kind}");
            // The preview of a failure is its reason; a wait has no sentence, so its date says the end.
            let preview = |label: &str| match error {
                Some(error) => format!(">shop.example.com · {error}"),
                None => format!(">shop.example.com · {label} {}", iso_display(end)),
            };
            assert!(before.html.contains(&preview("만료")), "{kind}");
            for at in [end_ms, end_ms + 86_400_000] {
                let after = mail(at);
                assert!(after.html.contains(">■</span>&nbsp; 만료</p>") && after.html.contains("color:#c22a20;"), "{kind}");
                assert!(!after.html.contains(&state(word)) && after.html.contains(">만료됨</td>"), "{kind}");
                assert!(after.text.contains(&format!("  만료됨   : {}\n", iso_display(end))), "{kind}");
                assert!(!after.text.contains("남은 기간") && !after.html.contains("남은 기간"), "{kind}");
                assert!(after.html.contains(&preview("만료됨")), "{kind}");
                assert_eq!(after.text.contains("  이유     : 이유입니다.\n"), error.is_some(), "{kind}");
            }
        }
    }

    fn full_event(kind: &str, value: &str) -> NotificationEvent {
        NotificationEvent {
            event: kind.into(), severity: "warning".into(), title: value.into(),
            message: Some(format!("{value} — {value}")), path: Some("/certificates/c".into()), occurred_at_ms: 0,
            data: serde_json::json!({"domains":[value, "b.example.com"],"error":value,"expiresAt":"2026-12-02T02:04:23Z"}).as_object().cloned(),
        }
    }

    #[test]
    fn values_from_outside_stay_text_and_stay_on_their_line() {
        let content = mail_content(&full_event("cert.renew_failed", "<b>\"&\r\nBcc: x"), RenderContext { base_url: Some("https://example.test/?a=\"<b>&") });
        assert!(!content.subject.contains(['\r', '\n']) && content.subject.contains("Bcc: x 외 1개"));
        assert!(!content.html.contains("<b>") && content.html.contains("&lt;b&gt;&quot;&amp;  Bcc: x"));
        assert!(!content.text.lines().any(|line| line.starts_with("Bcc")));
    }

    #[test]
    fn invisible_marks_from_outside_leave_every_line() {
        let marks = "\u{ad}\u{61c}\u{180e}\u{200b}\u{200f}\u{202a}\u{202e}\u{2060}\u{2066}\u{2069}\u{206f}\u{feff}\u{fff9}\u{fffb}\u{e0001}\u{e007f}";
        let value = format!("a{marks}b.example.com");
        let mut event = full_event("cert.renew_failed", &value);
        let ctx = RenderContext { base_url: Some("https://example.test") };
        let reason = mail_content(&event, ctx);
        // The names still come off the front of the sentence, and the lead is a line as well.
        event.message = Some(format!("{value}, b.example.com — 이유 {marks}입니다."));
        event.data.as_mut().unwrap().remove("error");
        let lead = mail_content(&event, ctx);
        assert!(lead.text.contains("\n이유 입니다.\n"));
        for mail in [&reason, &lead] {
            for part in [&mail.subject, &mail.text, &mail.html] {
                assert!(!part.contains(is_invisible) && part.contains("ab.example.com"));
            }
        }
        assert_eq!(one_line("가 나\tb\u{2028}c 👍"), "가 나 b c 👍");
    }

    #[test]
    fn a_sentence_from_outside_stays_text_as_lead_and_as_paragraphs() {
        // Without `error` the sentence is no reason row: a short one is the lead, a long one stands as paragraphs.
        for (repeat, paragraphs) in [(1, 0), (20, 2)] {
            let second = ["<i>둘째</i>"; 20][..repeat].join(" ");
            let event = NotificationEvent {
                event: "cert.issued".into(), severity: "success".into(), title: "제목".into(),
                message: Some(format!("shop.example.com — <b>\"첫\" 문장입니다. {second}")), path: None, occurred_at_ms: 0,
                data: serde_json::json!({"domains":["shop.example.com"]}).as_object().cloned(),
            };
            let ctx = RenderContext { base_url: None };
            let made = letter(&event, ctx);
            assert_eq!((made.lead.is_empty(), made.body.len()), (paragraphs > 0, paragraphs));
            assert!(!made.preview.contains("<b>"), "the preview must not hide a missing lead");
            let html = mail_content(&event, ctx).html;
            assert!(!html.contains("<b>") && !html.contains("<i>"), "{paragraphs}");
            assert!(html.contains("&lt;b&gt;&quot;첫&quot; 문장입니다.") && html.contains("&lt;i&gt;둘째&lt;/i&gt;"), "{paragraphs}");
        }
    }

    #[test]
    fn parts_stand_in_order_and_a_mail_stays_small() {
        let mut event = full_event("cert.renew_failed", "a.example.com");
        event.data.as_mut().unwrap()["domains"] = (0..100).map(|i| format!("d{i}.example.com")).collect::<Vec<_>>().into();
        let MailContent { html, text, .. } = mail_content(&event, RenderContext { base_url: Some("https://example.test:8443") });
        let places: Vec<usize> = [">example.test:8443<", "&nbsp; 주의<", "<h1 ", ">d0.example.com 외 99개</p>", ">만료</td>", ">도메인</td>", ">외 95개<", ">이유</td>", ">시각</td>", ">인증서 열기</a>", "「갱신 실패」 알림을"]
            .iter().map(|part| html.find(part).unwrap_or_else(|| panic!("{part}"))).collect();
        assert!(places.is_sorted(), "{places:?}");
        assert!(html.len() < 102 * 1024 && text.contains("d99.example.com"));
        for outside in ["<img", "<script", "<link", "@import", "url("] {
            assert!(!html.contains(outside), "{outside}");
        }
    }

    #[test]
    fn a_mail_without_its_own_page_opens_the_first_one_only_with_an_address() {
        let mut event = full_event("system.disk_low", "a.example.com");
        event.path = None;
        let html = |base_url| mail_content(&event, RenderContext { base_url }).html;
        assert!(html(Some("https://example.test")).contains("href=\"https://example.test/\"") && html(Some("https://example.test")).contains(">관리 화면 열기</a>"));
        assert!(!html(None).contains("href="));
    }

    #[test]
    fn the_smtp_test_has_both_parts() {
        let content = smtp_test_content(RenderContext::default());
        for part in [&content.text, &content.html] {
            assert!(part.contains("이 메일이 보이면 nginx-web-ui의 SMTP 설정이 정상입니다.") && part.contains("「SMTP 설정」 화면에서"));
        }
    }

    #[test]
    fn mail_times_use_the_zone_and_its_offset_label() {
        let at = "2026-12-02T02:04:23Z";
        let zone = |seconds| FixedOffset::east_opt(seconds).unwrap();
        assert_eq!(display_in(at, &zone(9 * 3600)), "2026-12-02 11:04 UTC+9");
        assert_eq!(display_in(at, &chrono::Utc), "2026-12-02 02:04 UTC");
        assert_eq!(display_in(at, &zone(0)), "2026-12-02 02:04 UTC");
        assert_eq!(display_in(at, &zone(5 * 3600 + 1800)), "2026-12-02 07:34 UTC+5:30");
        assert_eq!(display_in(at, &zone(-(3 * 3600 + 1800))), "2026-12-01 22:34 UTC-3:30");
        assert_eq!(display_in("not a time", &chrono::Utc), "not a time");
    }

    /// The real output beside the approved drawings, one file per kind and state; nothing is sent:
    ///
    ///     NWUI_MAIL_RENDER_DIR=<empty dir> cargo test --lib -- --ignored notifications::mail::tests::render
    #[test]
    #[ignore = "writes files: set NWUI_MAIL_RENDER_DIR"]
    fn render_every_mail_into_a_folder() {
        use crate::certificates::jobs::{DNS_AWAITING_TITLE, RENEWAL_NOT_STARTED_TITLE, apply_failed_title, result_title};
        use crate::notifications::queue::{DNS_TITLE, HELD_TITLE};
        use serde_json::json;
        let dir = std::path::PathBuf::from(std::env::var("NWUI_MAIL_RENDER_DIR").expect("set NWUI_MAIL_RENDER_DIR"));
        let base = Some("https://nginx.example.com");
        let now = chrono::Utc::now();
        let ends = |days: i64| (now + chrono::Duration::days(days)).to_rfc3339();
        let reason = "인증기관이 이 도메인의 DNS 레코드를 찾지 못했습니다. ACME 주문 상태가 유효하지 않습니다: Invalid.";
        let refused = "nginx: [emerg] cannot load certificate";
        let (one, two) = (json!(["shop.example.com"]), json!(["example.com", "*.example.com"]));
        let many: Value = (1..=12).map(|i| format!("shop{i}.example.com")).collect::<Vec<_>>().into();
        let long = json!([format!("{}.example.com", ["a-very-long-label-of-a-name"; 6].join("."))]);
        let done = result_title(false, true, false);
        let due = DNS_TITLE;
        // These stand as literals in their writers, two of them inside SQL: a changed one stops the test here.
        let (replace, disk) = ("인증서 교체 필요", "디스크 공간 부족");
        let (backup, stale) = ("백업에 실패했습니다", "48시간 넘게 백업에 성공하지 못했습니다");
        let (queue_rs, disk_rs, backup_rs) = (include_str!("queue.rs"), include_str!("disk.rs"), include_str!("../backup/service.rs"));
        for (writer, written) in [
            (queue_rs, format!("'cert.replacement_due','warning','{replace}'")),
            (disk_rs, format!("'system.disk_low','warning','{disk}'")),
            (backup_rs, format!("(\"error\", \"{backup}\")")),
            (backup_rs, format!("(\"warning\", \"{stale}\")")),
        ] {
            assert!(writer.contains(&written), "no longer the title in the code: {written}");
        }
        // file, event, severity, title, what follows the names, data
        let certificates = [
            ("cert-renewal-due", "cert.renewal_due", "warning", due, " — 약 12일 남음", json!({"domains":two,"expiresAt":ends(12),"daysLeft":12})),
            ("cert-renewal-due-ended", "cert.renewal_due", "warning", due, " 인증서가 만료됐습니다.", json!({"domains":two,"expiresAt":ends(-2),"daysLeft":0})),
            ("cert-renewal-held", "cert.renewal_due", "warning", HELD_TITLE, " 인증서 만료까지 21일 남았습니다. 백업을 복원한 뒤 자동 갱신이 멈춰 있습니다. 인증서 상세에서 「보류 풀기」를 누르세요.", json!({"domains":one,"expiresAt":ends(21),"daysLeft":21,"held":true})),
            ("cert-renewal-held-ended", "cert.renewal_due", "warning", HELD_TITLE, " 인증서가 만료됐습니다. 백업을 복원한 뒤 자동 갱신이 멈춰 있습니다. 인증서 상세에서 「보류 풀기」를 누르세요.", json!({"domains":one,"expiresAt":ends(-2),"daysLeft":0,"held":true})),
            ("cert-replacement-due", "cert.replacement_due", "warning", replace, " 인증서 만료까지 14일 남았습니다. 새 인증서 파일로 교체하세요.", json!({"domains":one,"expiresAt":ends(14),"daysLeft":14})),
            ("cert-dns-awaiting", "cert.dns_awaiting", "info", DNS_AWAITING_TITLE, "", json!({"domains":two})),
            ("cert-issued", "cert.issued", "success", done, "", json!({"domains":one,"expiresAt":ends(90)})),
            ("cert-renewed", "cert.renewed", "success", result_title(true, true, false), "", json!({"domains":one,"expiresAt":ends(90)})),
            ("cert-failed", "cert.failed", "error", result_title(false, false, false), reason, json!({"domains":one,"error":reason})),
            ("cert-renew-failed", "cert.renew_failed", "warning", result_title(true, false, false), reason, json!({"domains":one,"expiresAt":ends(20),"error":reason})),
            ("cert-renew-failed-ended", "cert.renew_failed", "warning", result_title(true, false, true), reason, json!({"domains":one,"expiresAt":ends(-2),"error":reason})),
            ("cert-renew-failed-start", "cert.renew_failed", "warning", RENEWAL_NOT_STARTED_TITLE, reason, json!({"domains":one,"expiresAt":ends(20),"error":reason})),
            ("cert-renew-failed-apply", "cert.renew_failed", "warning", apply_failed_title(true, true), refused, json!({"domains":one,"expiresAt":ends(90),"error":refused})),
            ("cert-failed-apply", "cert.failed", "warning", apply_failed_title(false, true), refused, json!({"domains":one,"expiresAt":ends(90),"error":refused})),
            ("state-many-domains", "cert.renewal_due", "warning", due, " — 약 12일 남음", json!({"domains":many,"expiresAt":ends(12),"daysLeft":12})),
            ("state-long-domain", "cert.issued", "success", done, "", json!({"domains":long,"expiresAt":ends(90)})),
            ("state-staging", "cert.issued", "success", done, "", json!({"domains":one,"expiresAt":ends(90),"staging":true})),
            ("state-no-link", "cert.issued", "success", done, "", json!({"domains":one,"expiresAt":ends(90)})),
        ];
        let kept = crate::upgrade::backup_kept_notification(&crate::upgrade::types::RetainedCopy {
            id: "kept".into(), bytes: 68_157_440, remove_command: "nwui-db-upgrade remove-pg15-backup --confirm kept".into(),
        }, "/var/lib/postgresql/data/.nwui-pg15-backup/kept");
        let started = crate::upgrade::activation_failed_notification("attempt", "api_not_ready");
        let at = iso_display(&now.to_rfc3339());
        let system = [
            ("backup-failed", "system.backup_failed", "error", backup, format!("{at} 예약 백업 — 저장 공간이 부족합니다. 다시 시도합니다."), json!({"stale":false})),
            ("backup-stale", "system.backup_failed", "warning", stale, format!("마지막 성공 {at}. 마지막 실패 이유: 저장 공간이 부족합니다."), json!({"stale":true})),
            ("config-apply-skipped", "config.apply-skipped", "warning", "", String::new(), json!({"skipped":[{},{}]})),
            ("config-apply-notice", "config.apply-notice", "warning", "", String::new(), json!({})),
            ("disk-low", "system.disk_low", "warning", disk, "/data 여유 공간이 512MiB입니다. 공간을 확보하세요.".into(), json!({"volumes":["/data"],"availableMiB":512})),
            ("db-upgrade-backup-kept", kept.kind, kept.severity, kept.title, kept.body.clone(), kept.data.clone()),
            ("db-upgrade-activation-failed", started.kind, started.severity, started.title, started.body.clone(), started.data.clone()),
        ];
        let event = |kind: &str, severity: &str, title: &str, message: String, path: Option<&str>, data: Value| NotificationEvent {
            event: kind.into(), severity: severity.into(), title: title.into(), message: Some(message),
            path: path.map(Into::into), occurred_at_ms: now.timestamp_millis(), data: data.as_object().cloned(),
        };
        let mut mails = Vec::new();
        for (file, kind, severity, title, rest, data) in certificates {
            let names = texts(data.as_object().unwrap(), "domains").join(", ");
            let between = if data.get("error").is_some() { " — " } else { "" };
            let event = event(kind, severity, title, format!("{names}{between}{rest}"), Some("/certificates/c"), data);
            mails.push((file, mail_content(&event, RenderContext { base_url: base.filter(|_| file != "state-no-link") })));
        }
        for (file, kind, severity, title, message, data) in system {
            let path = (kind == "system.backup_failed").then_some("/admin/backups");
            let mut event = event(kind, severity, title, message, path, data);
            // Writes title and sentence of the two `config.apply-*`, as before every sending.
            crate::notifications::queue::external_summary(&mut event);
            assert!(!event.title.is_empty(), "{file}");
            mails.push((file, mail_content(&event, RenderContext { base_url: base })));
        }
        let mut sample = crate::notify::sample_event(now.timestamp_millis());
        sample.title.insert_str(0, "테스트 메일: ");
        mails.push(("test-recipient", mail_content(&sample, RenderContext { base_url: base })));
        mails.push(("test-smtp", smtp_test_content(RenderContext { base_url: base })));
        let mut text = String::new();
        for (file, mail) in mails {
            std::fs::write(dir.join(format!("{file}.html")), &mail.html).unwrap();
            text.push_str(&format!("===== {file}\n{}\n\n{}\n\n", mail.subject, mail.text));
        }
        std::fs::write(dir.join("text-parts.txt"), text).unwrap();
    }
}
