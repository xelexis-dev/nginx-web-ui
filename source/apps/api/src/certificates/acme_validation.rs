use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::Url;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    net::IpAddr,
    sync::{Arc, Mutex},
};

const MAX_AUTHORIZATIONS: usize = 5;
const MAX_RECORDS: usize = 4;
const MAX_ADDRESSES: usize = 8;
const MAX_CHARS: usize = 300;
const MAX_BYTES: usize = 16 * 1024;
const CHALLENGE_PATH: &str = "/.well-known/acme-challenge/";

#[derive(Clone, Default)]
pub(super) struct Capture(Arc<Mutex<Captured>>);

#[derive(Default)]
struct Captured {
    order_url: Option<String>,
    expected: BTreeSet<String>,
    origin: Option<Url>,
    authorizations: BTreeMap<String, Value>,
    redaction_values: Vec<String>,
    truncated: bool,
}

impl Capture {
    pub(super) fn track(&self, order: &mut instant_acme::Order, directory: &str) {
        if let Ok(mut capture) = self.0.lock() {
            capture.order_url = Some(order.url().to_owned());
            capture.origin = Url::parse(directory).ok();
            capture.expected = order.state().authorizations.iter().map(|auth| auth.url.clone()).collect();
        }
    }

    pub(super) fn observe(&self, url: &str, body: &[u8], request: &[u8], replay_nonce: Option<&str>) {
        let Ok(mut capture) = self.0.lock() else { return };
        if !capture.expected.contains(url) || capture.authorizations.contains_key(url) {
            return;
        }
        let Ok(body) = serde_json::from_slice::<Value>(body) else { return };
        if body["identifier"]["type"] != "dns" {
            return;
        }
        let Some(name) = body["identifier"]["value"].as_str() else { return };
        let Some(challenges) = body["challenges"].as_array() else { return };
        if body["status"] != "invalid" && !challenges.iter().any(challenge_failed) {
            return;
        }
        if capture.authorizations.len() == MAX_AUTHORIZATIONS {
            capture.truncated = true;
            return;
        }
        let name = if body["wildcard"] == true { format!("*.{name}") } else { name.to_owned() };
        let jws: Value = serde_json::from_slice(request).unwrap_or_default();
        let protected: Value = jws["protected"].as_str()
            .and_then(|raw| URL_SAFE_NO_PAD.decode(raw).ok())
            .and_then(|raw| serde_json::from_slice(&raw).ok()).unwrap_or_default();
        let secrets = [jws["protected"].as_str(), jws["payload"].as_str(), jws["signature"].as_str(),
            protected["nonce"].as_str(), replay_nonce]
            .into_iter().flatten().chain(challenges.iter().take(4).filter_map(|challenge| challenge["token"].as_str()))
            .filter(|secret| !secret.is_empty()).collect::<Vec<_>>();
        let redact = |text: &str| secrets.iter().fold(text.to_owned(), |text, secret| text.replace(*secret, "[redacted]"));
        let mut truncated = capture.truncated;
        if let Some(safe) = authorization(Some(url), &name, challenges, true, capture.origin.as_ref(), &redact, &mut truncated) {
            capture.authorizations.insert(url.to_owned(), safe);
            capture.redaction_values.extend(secrets.into_iter().map(str::to_owned));
            capture.truncated = truncated;
        }
    }

    pub(super) fn take_redaction_values(&self) -> Vec<String> {
        self.0.lock().map(|mut capture| std::mem::take(&mut capture.redaction_values)).unwrap_or_default()
    }

    pub(super) fn detail(&self, directory: &str, redact: impl Fn(&str) -> String) -> Value {
        let Ok(capture) = self.0.lock() else {
            return build(None, [], directory, true, &redact);
        };
        build(capture.order_url.as_deref(),
            capture.authorizations.values(),
            directory, capture.truncated, &redact)
    }
}

fn challenge_failed(challenge: &Value) -> bool {
    challenge["status"] == "invalid" || challenge["error"].is_object()
}

fn bounded(text: &str, truncated: &mut bool) -> String {
    let mut characters = text.chars().filter(|ch| !ch.is_control());
    let clean = characters.by_ref().take(MAX_CHARS).collect();
    *truncated |= characters.next().is_some();
    clean
}

fn clean_url(raw: &str, origin: Option<&Url>, redact: &impl Fn(&str) -> String, truncated: &mut bool) -> Option<String> {
    let mut url = Url::parse(raw).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || origin.is_some_and(|origin| origin.origin() != url.origin())
    {
        return None;
    }
    url.set_username("").ok()?;
    url.set_password(None).ok()?;
    url.set_query(None);
    url.set_fragment(None);
    let path = url.path();
    let base = &url.as_str()[..url.as_str().len() - path.len()];
    if let Some((prefix, _)) = path.split_once(CHALLENGE_PATH) {
        return Some(bounded(&format!("{}{CHALLENGE_PATH}…", redact(&format!("{base}{prefix}"))), truncated));
    }
    if percent_encoding::percent_decode_str(path).decode_utf8_lossy().contains(CHALLENGE_PATH) {
        return Some(bounded(&format!("{}{CHALLENGE_PATH}…", redact(base)), truncated));
    }
    Some(bounded(&redact(url.as_str()), truncated))
}

fn port(value: &Value) -> Option<u16> {
    value.as_u64().and_then(|n| u16::try_from(n).ok())
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|port| *port != 0)
}

fn record(value: &Value, redact: &impl Fn(&str) -> String, truncated: &mut bool) -> Option<Value> {
    value.as_object()?;
    let mut record = json!({});
    if let Some(url) = value["url"].as_str().and_then(|url| clean_url(url, None, redact, truncated)) {
        record["url"] = json!(url);
    }
    if let Some(hostname) = value["hostname"].as_str().map(redact) {
        let hostname = bounded(&hostname, truncated);
        if super::validation::validate_domain(&hostname, false).is_ok() || hostname.parse::<IpAddr>().is_ok() {
            record["hostname"] = json!(hostname);
        }
    }
    if let Some(port) = port(&value["port"]) {
        record["port"] = json!(port);
    }
    if let Some(address) = value["addressUsed"].as_str().map(redact).and_then(|s| s.parse::<IpAddr>().ok()) {
        record["addressUsed"] = json!(address);
    }
    if let Some(values) = value["addressesResolved"].as_array() {
        *truncated |= values.len() > MAX_ADDRESSES;
        let addresses: Vec<IpAddr> = values.iter().take(MAX_ADDRESSES).filter_map(|v| redact(v.as_str()?).parse().ok()).collect();
        if !addresses.is_empty() {
            record["addressesResolved"] = json!(addresses);
        }
    }
    (!record.as_object()?.is_empty()).then_some(record)
}

fn authorization(
    url: Option<&str>,
    name: &str,
    challenges: &[Value],
    source: bool,
    origin: Option<&Url>,
    redact_secret: &impl Fn(&str) -> String,
    truncated: &mut bool,
) -> Option<Value> {
    let redact = |text: &str| {
        let mut text = redact_secret(text);
        if source {
            for token in challenges.iter().filter_map(|challenge| challenge["token"].as_str()).filter(|token| !token.is_empty()) {
                text = text.replace(token, "[redacted]");
            }
        }
        text
    };
    let name = redact(name);
    super::validation::validate_domain(&name, true).ok()?;
    let mut projected = Vec::new();
    let mut record_budget = MAX_RECORDS;
    for item in challenges.iter().filter(|item| !source || challenge_failed(item)) {
        if projected.len() == MAX_RECORDS {
            *truncated = true;
            break;
        }
        let Some(kind) = item["type"].as_str().map(&redact) else { continue };
        let Some(status) = item["status"].as_str().map(&redact) else { continue };
        if !matches!(kind.as_str(), "http-01" | "dns-01" | "tls-alpn-01") ||
            !matches!(status.as_str(), "pending" | "processing" | "valid" | "invalid")
        {
            continue;
        }
        let mut challenge = json!({"type":kind,"status":status});
        for (raw, target, key) in [
            (&item["error"], "errorType", "type"),
            (&item["error"], "errorDetail", "detail"),
        ] {
            if let Some(text) = (if source { &raw[key] } else { &item[target] }).as_str() {
                challenge[target] = json!(bounded(&redact(text), truncated));
            }
        }
        if let Some(records) = item["validationRecord"].as_array()
            .or_else(|| source.then(|| item["error"]["validationRecord"].as_array()).flatten())
        {
            *truncated |= records.len() > record_budget;
            let retained: Vec<_> = records.iter().take(record_budget)
                .filter_map(|value| record(value, &redact, truncated)).collect();
            record_budget = record_budget.saturating_sub(records.len());
            challenge["validationRecord"] = json!(retained);
        }
        projected.push(challenge);
    }
    let mut result = json!({"name":name,"challenges":projected});
    if let (Some(url), Some(origin)) = (url, origin)
        && let Some(url) = clean_url(url, Some(origin), &redact, truncated)
    {
        result["url"] = json!(url);
    }
    Some(result)
}

fn build<'a>(
    order_url: Option<&str>,
    rows: impl IntoIterator<Item = &'a Value>,
    directory: &str,
    mut truncated: bool,
    redact: &impl Fn(&str) -> String,
) -> Value {
    let origin = Url::parse(directory).ok();
    let order_url = order_url.zip(origin.as_ref())
        .and_then(|(url, origin)| clean_url(url, Some(origin), redact, &mut truncated));
    let mut result = json!({"schemaVersion":1,"kind":"acmeValidation","authorizations":[],"truncated":false});
    if let Some(url) = order_url {
        result["orderUrl"] = json!(url);
    }
    let mut authorizations = Vec::new();
    for row in rows {
        if authorizations.len() == MAX_AUTHORIZATIONS {
            truncated = true;
            break;
        }
        let Some(challenges) = row["challenges"].as_array() else { continue };
        let Some(name) = row["name"].as_str() else { continue };
        let url = row["url"].as_str();
        if let Some(projected) = authorization(url, name, challenges, false, origin.as_ref(), redact, &mut truncated) {
            authorizations.push(projected);
        }
    }
    result["authorizations"] = json!(authorizations);
    // Drop whole records after the last one that fits, preserving valid JSON.
    while result.to_string().len() > MAX_BYTES - 1 {
        truncated = true;
        let rows = result["authorizations"].as_array_mut().unwrap();
        let Some(last) = rows.last_mut() else { break };
        let challenges = last["challenges"].as_array_mut().unwrap();
        let removed = challenges.last_mut()
            .and_then(|challenge| challenge["validationRecord"].as_array_mut()).and_then(Vec::pop).is_some();
        if !removed && challenges.pop().is_none() {
            rows.pop();
        }
    }
    result["truncated"] = json!(truncated);
    result
}

pub(super) fn project(detail: &Value, directory: &str) -> Option<Value> {
    let rows = detail["authorizations"].as_array()?;
    Some(build(detail["orderUrl"].as_str(), rows.iter(),
        directory, detail["truncated"].as_bool()?, &str::to_owned))
}

pub(super) fn lines(detail: &Value, domains: &[String]) -> Vec<String> {
    let mut lines = Vec::new();
    for row in detail["authorizations"].as_array().into_iter().flatten() {
        let Some(name) = row["name"].as_str() else { continue };
        let start = lines.len();
        for challenge in row["challenges"].as_array().into_iter().flatten() {
            let records = challenge["validationRecord"].as_array().map(Vec::as_slice).unwrap_or_default();
            if challenge["type"] == "dns-01" && !records.is_empty() {
                lines.push(format!("인증기관이 조회한 이름 — _acme-challenge.{}", name.trim_start_matches("*.")));
            }
            if challenge["type"] == "http-01" {
                for (index, record) in records.iter().enumerate() {
                    let order = if records.len() > 1 { format!(" ({}/{})", index + 1, records.len()) } else { String::new() };
                    let target = record["url"].as_str().or_else(|| record["hostname"].as_str()).unwrap_or(name);
                    let address = record["addressUsed"].as_str().and_then(|s| s.parse::<IpAddr>().ok()).map(|ip| {
                        match port(&record["port"]) {
                            Some(port) => std::net::SocketAddr::new(ip, port).to_string(),
                            None => ip.to_string(),
                        }
                    });
                    let used = address.map_or_else(String::new, |address| format!(" → {address}"));
                    let resolved = record["addressesResolved"].as_array().map(|addresses| {
                        addresses.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", ")
                    }).map_or_else(String::new, |addresses| format!(" (인증기관이 조회한 주소: {addresses})"));
                    lines.push(format!("인증기관이 접속한 곳{order} — {name}: {target}{used}{resolved}"));
                }
            }
        }
        if lines.len() == start {
            lines.push(format!("인증기관이 확인 기록을 보내지 않았습니다 — {name}"));
        }
    }
    if lines.is_empty() {
        lines.push(format!("인증기관이 확인 기록을 보내지 않았습니다 — {}", domains.join(", ")));
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;
    const DIRECTORY: &str = "https://ca.example/directory";
    const AUTH: &str = "https://ca.example/auth/1";

    fn authorization_fixture() -> Value {
        json!({"identifier":{"type":"dns","value":"test.example"},"status":"invalid","challenges":[
            {"type":"http-01","status":"invalid","token":"fixture-challenge",
              "error":{"type":"urn:problem","detail":"fixture-challenge echoed wire-nonce and wire-signature", "validationRecord":[
                {"url":"https://u:p@test.example/.well-known/acme-challenge/fixture-challenge?query=secret#fragment","hostname":"test.example","port":"443",
                 "addressesResolved":["192.0.2.21", "2001:db8::1", "invalid"],"addressUsed":"2001:db8::1","resolverAddrs":["192.0.2.22"]},
                {"url":"https://test.example/redirect/fixture-challenge"},
                {"url":"http://other.example/path","port":80}
            ]}},
            {"type":"dns-01","status":"invalid","token":"other-challenge","error":{"detail":"extra\u{0007}","validationRecord":[{"hostname":"test.example"}]}}
        ]})
    }

    #[test]
    fn bound_authorization_projection_redacts_and_does_not_keep_unmatched_bodies() {
        let capture = Capture::default();
        {
            let mut state = capture.0.lock().unwrap();
            state.expected.insert(AUTH.into());
            state.order_url = Some("https://foreign.example/order/1".into());
            state.origin = Url::parse(DIRECTORY).ok();
        }
        let body = authorization_fixture();
        capture.observe("https://foreign.example/auth/1", body.to_string().as_bytes(), b"{}", None);
        capture.observe(AUTH, b"{\"challenges\":[]}", b"{}", None);
        assert_eq!(capture.detail(DIRECTORY, str::to_owned)["authorizations"], json!([]));
        let jws = json!({"protected":URL_SAFE_NO_PAD.encode(br#"{"nonce":"wire-nonce"}"#),"signature":"wire-signature"});
        capture.observe(AUTH, body.to_string().as_bytes(), jws.to_string().as_bytes(), None);
        let detail = capture.detail(DIRECTORY, str::to_owned);
        let auth = &detail["authorizations"][0];
        assert_eq!(auth["url"], AUTH);
        assert!(detail.get("orderUrl").is_none());
        assert_eq!(auth["challenges"][0]["validationRecord"][0]["url"], "https://test.example/.well-known/acme-challenge/…");
        assert_eq!(auth["challenges"][0]["validationRecord"][0]["addressesResolved"], json!(["192.0.2.21", "2001:db8::1"]));
        assert_eq!(auth["challenges"][0]["validationRecord"][0]["port"], 443);
        let serialized = detail.to_string();
        for secret in ["fixture-challenge", "other-challenge", "wire-nonce", "wire-signature", "u:p@", "query=", "fragment", "resolverAddrs", "192.0.2.22"] {
            assert!(!serialized.contains(secret), "{secret} in {serialized}");
        }
        let rendered = lines(&detail, &["test.example".into()]);
        assert!(rendered[0].contains("(1/3)") && rendered[0].contains("[2001:db8::1]:443"));
        assert!(rendered[3].contains("_acme-challenge.test.example"));
    }

    #[test]
    fn malformed_or_oversized_details_are_rebuilt_with_bounds() {
        let challenge = json!({"type":"http-01","status":"invalid",
            "errorDetail":"한".repeat(600),"errorType":"글".repeat(600),
            "validationRecord":vec![json!({"url":format!("http://example.com/{}", "x".repeat(600)),
                "addressesResolved":vec!["192.0.2.3";20],"resolverAddrs":["private"]});4]});
        let authorization = json!({"url":"not-a-url", "name":"test.example", "challenges":vec![challenge;4]});
        let detail = json!({"authorizations":vec![authorization;10],"truncated":false});
        let safe = project(&detail, DIRECTORY).unwrap();
        assert_eq!(safe["truncated"], true);
        assert!(safe.to_string().len() <= MAX_BYTES);
        assert!(safe["authorizations"].as_array().unwrap().len() <= MAX_AUTHORIZATIONS);
        assert!(safe["authorizations"][0].get("url").is_none());
        assert!(!safe.to_string().contains("resolverAddrs"));
        assert!(project(&json!({"authorizations":false}), DIRECTORY).is_none());
    }
}
