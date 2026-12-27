//! Certificate mutations. Secret values never enter audit projections.
use super::{restore_holds, validation::validate_domains};
use super::{
    cloudflare::{CloudflareClient, FailureKind as CloudflareFailure},
    pem::parse_certificate_pem,
    protocol::{DnsTxtStatus, DnsVerifier},
    store::{self, DnsCheckOptions, Trigger},
};
use crate::{auth::principal::db_unavailable, contracts::Actor, state::AppState};
use crate::{
    contracts::{FormInput, Patch},
    error::{ApiError, OTHER_CONFIG_WORK},
};
use axum::http::{HeaderValue, StatusCode};
use chrono::{DateTime, Utc};
use crate::notifications::queue::{manual_due, retire_manual};
use serde_json::{Value, json};
use std::{collections::BTreeMap, time::Duration};
use tokio::time::{Instant, timeout_at};

pub fn conflict(message: &str) -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "conflict", message)
}
fn invalid(message: impl Into<String>) -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, "validation_failed", message)
}
/// The sentence stays the message as well, for a client that reads no field errors.
fn token_invalid(message: &str) -> ApiError {
    invalid(message).with_field("dnsToken", message)
}
fn alias_value(alias: &Patch<String>, existing: Option<String>) -> Option<String> {
    match alias {
        Patch::Missing => existing,
        Patch::Null => None,
        Patch::Value(v) => Some(v.clone()),
    }
}
const NO_TOKEN: &str = "Cloudflare API 토큰을 입력하세요.";
const BAD_TOKEN: &str = "올바른 토큰을 입력하세요.";
const REFUSED: &str = "Cloudflare가 요청을 거부했습니다. 토큰과 권한을 확인하세요.";
const UNREACHABLE: &str = "Cloudflare에 연결하지 못해 토큰을 확인하지 못했습니다. 잠시 후 다시 시도하세요.";
const UNEXPECTED: &str = "Cloudflare가 예상과 다르게 답해 토큰을 확인하지 못했습니다. 잠시 후 다시 시도하세요.";
const BAD_ADDRESS: &str = "Cloudflare API 주소가 올바르지 않습니다.";
fn zone_missing(domain: &str) -> String {
    format!("Cloudflare에서 도메인을 찾지 못했습니다: {domain}. 이 도메인이 Cloudflare 네임서버를 쓰는지, 토큰이 이 도메인에 접근할 수 있는지 확인하세요.")
}
/// Only the exact marker means «keep the stored token». Spaces alone, or around it, were typed.
/// A token that no header can carry (a line break inside) would read as «Cloudflare not reached».
fn check_typed_token(raw: &str) -> Result<(), ApiError> {
    let unusable = || matches!(raw.trim(), "" | "__keep__") || HeaderValue::from_bytes(raw.as_bytes()).is_err();
    if raw != "__keep__" && !raw.is_empty() && unusable() {
        return Err(token_invalid(BAD_TOKEN));
    }
    Ok(())
}
/// Whether a save sends a Cloudflare token to a node, and that this token is one to try.
pub(crate) fn node_automation(body: &Value) -> Result<bool, ApiError> {
    let automated = body["challengeType"] == "dns-01" && body["dnsProvider"] == "cloudflare";
    if automated {
        check_typed_token(body["dnsToken"].as_str().unwrap_or(""))?;
    }
    Ok(automated)
}
/// A provider's text for the server log: one line, without the token it may echo.
pub(crate) fn log_text(text: &str, token: &str) -> String {
    let text = if token.is_empty() { text.to_owned() } else { text.replace(token, "[redacted]") };
    text.replace(char::is_control, " ")
}
const NODE_REFUSED: &str = "노드가 저장을 거부했습니다. 입력한 값과 토큰 권한, 도메인을 확인하세요.";
/// What a person reads when a node refuses (400) a save with a Cloudflare token. Nodes before this
/// version put Cloudflare's own text into the sentence, so a node's text is recognised, never copied.
pub(crate) fn node_refusal(text: &str, domains: &[&str]) -> String {
    const KNOWN: [&str; 10] = [
        NO_TOKEN, BAD_TOKEN, NODE_REFUSED, REFUSED, UNREACHABLE, UNEXPECTED, BAD_ADDRESS,
        "입력값이 올바르지 않습니다.", "본문이 객체가 아닙니다.", "JSON 객체가 필요합니다.",
    ];
    if let Some(known) = KNOWN.iter().find(|known| **known == text) {
        return (*known).into();
    }
    let names = domains.iter().map(|domain| domain.trim_start_matches("*."));
    if let Some(name) = names.clone().find(|name| zone_missing(name) == text) {
        return zone_missing(name);
    }
    let Some(old) = text.strip_prefix("Cloudflare 토큰 확인 실패 — ") else {
        return NODE_REFUSED.into();
    };
    if old.contains("에 해당하는 Cloudflare zone") {
        return names
            .clone()
            .find(|name| {
                old.strip_prefix("_acme-challenge.")
                    .and_then(|rest| rest.strip_prefix(*name))
                    .is_some_and(|rest| rest.trim_start().starts_with("에 해당하는"))
            })
            .map_or_else(|| NODE_REFUSED.into(), zone_missing);
    }
    if old.starts_with("Cloudflare API에 연결하지 못했습니다") {
        return UNREACHABLE.into();
    }
    // The old sentence added this hint to every 401 and 403; a code says that Cloudflare itself answered.
    let refused = old.contains("(code ") && old.contains("(토큰이 유효한지, ");
    let refused = refused || old.contains("(code 6003)");
    (if refused { REFUSED } else { UNEXPECTED }).into()
}
async fn automation(
    state: &AppState,
    input: &CertificateInput,
    existing: Option<&str>,
) -> Result<(Option<String>, Option<String>), ApiError> {
    if input.challenge_type != "dns-01" || input.dns_provider.as_deref() != Some("cloudflare") {
        return Ok((None, None));
    }
    let raw = input.dns_token.as_deref().unwrap_or("");
    check_typed_token(raw)?;
    let token = if raw == "__keep__" {
        state.secrets.open(existing)
    } else {
        Some(raw.to_string()).filter(|s| !s.is_empty())
    }
    .ok_or_else(|| token_invalid(NO_TOKEN))?;
    let client = CloudflareClient::new(
        &state.config.cloudflare_api_base,
        &token,
        state.config.acme_timeout,
    )
    .map_err(|e| invalid(e.to_string()))?;
    for domain in &input.domains {
        client
            .find_zone(&format!(
                "_acme-challenge.{}",
                domain.trim_start_matches("*.")
            ))
            .await
            .map_err(|e| {
                eprintln!("[certificates] Cloudflare token check failed: domain={domain} {}", log_text(&e.message, &token));
                match e.kind {
                    CloudflareFailure::Refused => token_invalid(REFUSED),
                    CloudflareFailure::NoZone => invalid(zone_missing(domain.trim_start_matches("*."))),
                    CloudflareFailure::Unreachable => invalid(UNREACHABLE),
                    CloudflareFailure::Unexpected => invalid(UNEXPECTED),
                }
            })?;
    }
    // Zone visibility proves only read access; DNS writes are checked when publishing.
    Ok((
        Some("cloudflare".into()),
        Some(
            state
                .secrets
                .seal(&token)
                .map_err(|_| ApiError::internal())?,
        ),
    ))
}
pub async fn create(
    state: &AppState,
    input: &CertificateInput,
    actor: &Actor,
) -> Result<String, ApiError> {
    let (provider, token) = automation(state, input, None).await?;
    let mut client = state.db.get().await.map_err(|_| db_unavailable())?;
    let tx = client.transaction().await.map_err(|_| db_unavailable())?;
    store::account(&*tx, state, input.staging, &input.email).await?;
    let id = uuid::Uuid::new_v4().to_string();
    let alias = alias_value(&input.alias, None);
    tx.execute("INSERT INTO certificates(id,domains,alias,staging,challenge_type,dns_provider,dns_provider_token_enc,status,actor_id) VALUES($1,$2,$3,$4,$5::text::challenge_type,$6,$7,'issuing',$8)",&[&id,&json!(input.domains),&alias,&input.staging,&input.challenge_type,&provider,&token,&actor.id]).await.map_err(|_|db_unavailable())?;
    let cert = store::get(&*tx, &id, false).await?;
    store::enqueue(&*tx, state, &cert, store::job_kind(input), "initial", actor,
        DnsCheckOptions { trigger: Trigger::Manual, skip_dns_check: input.skip_dns_check }).await?;
    store::audit(&*tx,actor,"cert:create",&id,json!({"domains":input.domains,"alias":alias,"staging":input.staging,"challengeType":input.challenge_type,"dnsProvider":provider})).await?;
    tx.commit().await.map_err(|_| db_unavailable())?;
    state.runtime.certificate_jobs.wake.notify_one();
    Ok(id)
}
pub async fn update(
    state: &AppState,
    id: &str,
    input: &CertificateInput,
    actor: &Actor,
) -> Result<(), ApiError> {
    let old = {
        let client = state.db.get().await.map_err(|_| db_unavailable())?;
        restore_holds::guarded(&**client, id).await?;
        store::get(&**client, id, false).await?
    };
    if old.source != "acme" {
        return Err(conflict("수동 등록 인증서는 교체를 사용하세요."));
    }
    let (provider, token) = automation(state, input, old.dns_provider_token_enc.as_deref()).await?;
    let mut client = state.db.get().await.map_err(|_| db_unavailable())?;
    let tx = client.transaction().await.map_err(|_| db_unavailable())?;
    let current = store::get(&*tx, id, true).await?;
    restore_holds::guarded(&*tx, id).await?;
    if current.status == "issuing" || store::active(&*tx, id).await? {
        return Err(conflict(
            "발급이 진행 중입니다. 완료되거나 중단한 뒤 수정하세요.",
        ));
    }
    if current.dns_provider_token_enc != old.dns_provider_token_enc {
        return Err(conflict("인증서 설정이 변경됐습니다. 새로고침한 뒤 다시 시도하세요."));
    }
    store::account(&*tx, state, input.staging, &input.email).await?;
    let changed = current.names() != input.domains
        || current.staging != input.staging
        || current.challenge_type != input.challenge_type
        || current.dns_provider != provider;
    let alias = alias_value(&input.alias, current.alias.clone());
    tx.execute("UPDATE certificates SET domains=$2,alias=$3,staging=$4,challenge_type=$5::text::challenge_type,dns_provider=$6,dns_provider_token_enc=$7,dns_order=CASE WHEN $8 THEN NULL ELSE dns_order END,status=CASE WHEN $8 AND status='awaiting-dns' THEN 'failed'::cert_status ELSE status END,last_error=CASE WHEN $8 AND status='awaiting-dns' THEN '설정이 바뀌어 다시 발급해야 합니다.' WHEN $8 THEN NULL ELSE last_error END,renewal_notice_sent_at=CASE WHEN challenge_type::text<>$5 OR (dns_provider IS NULL)<>($6::text IS NULL) THEN NULL ELSE renewal_notice_sent_at END WHERE id=$1",&[&id,&json!(input.domains),&alias,&input.staging,&input.challenge_type,&provider,&token,&changed]).await.map_err(|_|db_unavailable())?;
    store::audit(&*tx,actor,"cert:update",id,json!({"domains":input.domains,"alias":alias,"staging":input.staging,"challengeType":input.challenge_type,"dnsProvider":provider})).await?;
    tx.commit().await.map_err(|_| db_unavailable())?;
    if changed {
        super::jobs::log_stopped_dns_wait(&current, "설정이 바뀌어 다시 발급해야 합니다.");
    }
    Ok(())
}
pub async fn import(
    state: &AppState,
    input: &CertificatePemInput,
    actor: &Actor,
) -> Result<String, ApiError> {
    let parsed = parse_certificate_pem(&input.cert_pem, &input.key_pem)
        .map_err(|e| invalid(e.to_string()))?;
    let key = state
        .secrets
        .seal(&input.key_pem)
        .map_err(|_| ApiError::internal())?;
    let id = uuid::Uuid::new_v4().to_string();
    let mut client = state.db.get().await.map_err(|_| db_unavailable())?;
    let tx = client.transaction().await.map_err(|_| db_unavailable())?;
    tx.execute("INSERT INTO certificates(id,domains,status,source,cert_pem,key_pem,issued_at,expires_at,actor_id) VALUES($1,$2,'issued','manual',$3,$4,$5,$6,$7)",&[&id,&json!(parsed.domains),&input.cert_pem,&key,&parsed.not_before,&parsed.not_after,&actor.id]).await.map_err(|_|db_unavailable())?;
    manual_due(&tx, &id, &json!(parsed.domains), parsed.not_after, None, Utc::now())
        .await.map_err(|_| db_unavailable())?;
    store::audit(
        &*tx,
        actor,
        "cert:import",
        &id,
        json!({"domains":parsed.domains,"expiresAt":parsed.not_after}),
    )
    .await?;
    tx.commit().await.map_err(|_| db_unavailable())?;
    Ok(id)
}
pub async fn replace(
    state: &AppState,
    id: &str,
    input: &CertificatePemInput,
    actor: &Actor,
) -> Result<Value, ApiError> {
    let parsed = parse_certificate_pem(&input.cert_pem, &input.key_pem)
        .map_err(|e| invalid(e.to_string()))?;
    let key = state
        .secrets
        .seal(&input.key_pem)
        .map_err(|_| ApiError::internal())?;
    let mut client = state.db.get().await.map_err(|_| db_unavailable())?;
    let tx = client.transaction().await.map_err(|_| db_unavailable())?;
    let cert = store::get_to_change(&*tx, id).await?;
    if cert.source != "manual" {
        return Err(conflict("ACME 인증서는 갱신을 사용하세요."));
    }
    let linked = tx
        .query(
            "SELECT server_name FROM nginx_servers WHERE certificate_id=$1",
            &[&id],
        )
        .await
        .map_err(|_| db_unavailable())?;
    let mut uncovered = Vec::new();
    for row in &linked {
        let names: String = row.get(0);
        for name in names.split_whitespace() {
            if !parsed.domains.iter().any(|d| covers(d, name))
                && !uncovered.contains(&name.to_string())
            {
                uncovered.push(name.to_string());
            }
        }
    }
    let changed = cert.cert_pem.as_deref() != Some(input.cert_pem.as_str());
    let now = Utc::now();
    // People were told of this failure. It stays until nginx takes the new file, so that they
    // hear of the success as well.
    let waiting = store::close_deployment(&*tx, id).await?
        .filter(|error| error.starts_with(super::jobs::NOT_APPLIED));
    let previous = tx.query_one("UPDATE certificates SET domains=$2,cert_pem=$3,key_pem=$4,issued_at=$5,expires_at=$6,last_error=$8,failure_count=0,renewal_notice_sent_at=CASE WHEN $7 THEN NULL ELSE renewal_notice_sent_at END WHERE id=$1 RETURNING renewal_notice_sent_at",&[&id,&json!(parsed.domains),&input.cert_pem,&key,&parsed.not_before,&parsed.not_after,&changed,&waiting]).await.map_err(|_|db_unavailable())?.get(0);
    let job = store::open_deployment(&*tx, state, &cert, &parsed.domains, actor, waiting.as_deref()).await?;
    if changed {
        retire_manual(&tx, id, now).await.map_err(|_| db_unavailable())?;
    }
    if cert.status == "issued" {
        manual_due(&tx, id, &json!(parsed.domains), parsed.not_after, previous, now)
            .await.map_err(|_| db_unavailable())?;
    }
    store::audit(
        &*tx,
        actor,
        "cert:replace",
        id,
        json!({"domains":parsed.domains,"expiresAt":parsed.not_after}),
    )
    .await?;
    tx.commit().await.map_err(|_| db_unavailable())?;
    drop(client);
    let digest = crate::control::model::certificate_content_digest(&input.cert_pem, &key);
    let apply_error = deploy_saved(state, id, &job, &digest, actor)
        .await
        .map(|mut error| {
            if let Some(warning) = saved_validity_warning(parsed.not_before, parsed.not_after, Utc::now()) {
                error.push(' ');
                error.push_str(&warning);
            }
            error
        });
    Ok(json!({"id":id,"uncovered":uncovered,"applyError":apply_error}))
}
fn saved_validity_warning(start: DateTime<Utc>, end: DateTime<Utc>, now: DateTime<Utc>) -> Option<String> {
    if end <= now {
        Some("만료된 인증서가 저장되었습니다. 새 인증서로 교체하세요.".into())
    } else if start > now {
        let start = crate::notifications::mail::iso_display(&start.to_rfc3339());
        Some(format!("저장된 인증서는 {start}부터 유효합니다."))
    } else {
        None
    }
}
fn covers(pattern: &str, name: &str) -> bool {
    // ASCII DNS-name coverage only (RFC 9525 section 6.3), matching the UI warning.
    // No Unicode/IDNA conversion, IP-ID matching, trust/expiry or public-suffix policy.
    fn ascii_dns_name(value: &str) -> Option<String> {
        let name = value.strip_suffix('.').unwrap_or(value);
        if name.is_empty() || name.len() > 253 || !name.is_ascii()
            || name.bytes().all(|b| b.is_ascii_digit() || b == b'.')
            || !name.split('.').all(|label| {
                !label.is_empty() && label.len() <= 63
                    && label.as_bytes()[0].is_ascii_alphanumeric()
                    && label.as_bytes()[label.len() - 1].is_ascii_alphanumeric()
                    && label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            }) {
            return None;
        }
        Some(name.to_ascii_lowercase())
    }
    let wildcard = pattern.starts_with("*.");
    let Some(pattern) = ascii_dns_name(if wildcard { &pattern[2..] } else { pattern }) else { return false };
    let Some(name) = ascii_dns_name(name) else { return false };
    if wildcard {
        pattern.len() + 2 <= 253 && name.split_once('.').is_some_and(|(_, suffix)| suffix == pattern)
    } else {
        pattern == name
    }
}

#[cfg(test)]
mod hostname_coverage_tests {
    use super::covers;

    #[test]
    fn matches_shared_ascii_dns_coverage_cases() {
        let cases: serde_json::Value = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../packages/presentation/src/certificate-hostname.cases.json"
        ))).unwrap();
        for case in cases.as_array().unwrap() {
            let pattern = case["pattern"].as_str().unwrap();
            let hostname = case["hostname"].as_str().unwrap();
            assert_eq!(covers(pattern, hostname), case["expected"].as_bool().unwrap(),
                "{pattern:?} covering {hostname:?}");
        }
        let long_label = format!("{}.example.test", "a".repeat(64));
        assert!(!covers(&long_label, &long_label));
        let long_name = vec!["a".repeat(63); 5].join(".");
        assert!(!covers(&long_name, &long_name));
    }
}
/// The answer of the publisher about one certificate.
pub(crate) struct Applied {
    /// Why nginx does not have it.
    pub error: Option<String>,
    /// nginx took it. Without a live server that uses it, the publisher has nothing to do and
    /// answers `ok` with an empty output.
    pub used: bool,
}
pub(crate) async fn apply(state: &AppState, id: &str, digest: &str, actor: Option<&Actor>) -> anyhow::Result<Applied> {
    let system = Actor {
        via: None,
        id: None,
        label: Some("system:certificate".into()),
        ip: None,
    };
    let actor = actor.unwrap_or(&system);
    let result = match crate::publisher_client::deploy_certificate(state, id, digest, actor).await {
        Ok(result) => result,
        // The publisher answered that it tried and that nginx does not have the file: as much a
        // refusal as `ok: false`. A `ClientError` means that it did not start or that nobody knows
        // the outcome, and a newer file is no failure of this one: those stay errors.
        Err(error) if !error.is::<crate::publisher_client::ClientError>() && error.to_string() != "stale_material" =>
            return Ok(Applied { error: Some(error.to_string()), used: false }),
        Err(error) => return Err(error),
    };
    Ok(Applied {
        used: result.ok && !result.output.is_empty(),
        error: (!result.ok).then_some(result.output),
    })
}

const SAVED_NOT_APPLIED: &str = "인증서는 저장됐지만 아직 nginx에 적용되지 않았습니다. 자동으로 다시 적용합니다.";
const SAVED_UNCONFIRMED: &str = "인증서는 저장됐지만 적용 결과를 확인하지 못했습니다. 자동으로 다시 확인합니다.";

/// Whether the answer of a replacement is one of those two. A gateway asks this about its nodes:
/// only an API that tries a replacement again by itself says so.
pub(crate) fn goes_on_by_itself(answer: &str) -> bool {
    [SAVED_NOT_APPLIED, SAVED_UNCONFIRMED].iter().any(|saved| answer.starts_with(saved))
}

/// Hands a replaced certificate to nginx and settles its job. Returns what the person is told.
async fn deploy_saved(state: &AppState, id: &str, job: &str, digest: &str, actor: &Actor) -> Option<String> {
    let applied = apply(state, id, digest, Some(actor)).await;
    let settled = match &applied {
        Ok(applied) => settle_saved(state, id, job, applied).await,
        // The publisher did not start or did not answer: nobody knows of a failure yet, so the
        // worker tries soon and what it meets counts.
        Err(_) => retry_soon(state, job).await,
    };
    if let Err(error) = &settled {
        eprintln!("[certificates] deployment of replaced certificate {id} left to the worker: {error:#}");
    }
    match applied {
        // The job is still open, so the worker asks nginx again.
        Ok(Applied { error: None, .. }) if settled.is_err() => Some(SAVED_UNCONFIRMED.into()),
        applied => saved_apply_error(applied.map(|applied| applied.error)),
    }
}
/// An 「적용」 that starts right after the deployment keeps the certificate locked until it ends.
/// The answer of a finished save does not wait for that.
async fn settle_saved(state: &AppState, id: &str, job: &str, applied: &Applied) -> anyhow::Result<()> {
    let mut client = state.db.get().await?;
    let tx = client.transaction().await?;
    tx.batch_execute("SET LOCAL lock_timeout='3s'").await?;
    super::jobs::settle(&tx, job, id, applied).await?;
    tx.commit().await?;
    Ok(())
}
async fn retry_soon(state: &AppState, job: &str) -> anyhow::Result<()> {
    state.db.get().await?.execute("UPDATE certificate_jobs SET updated_at=now() WHERE id=$1 AND state='cleanup' AND deploy_pending", &[&job]).await?;
    Ok(())
}

/// A manual replacement is committed before deployment, so every failure must say that it was saved.
fn saved_apply_error(applied: anyhow::Result<Option<String>>) -> Option<String> {
    match applied {
        Ok(refusal) => refusal.map(|detail| saved_not_applied(&detail)),
        Err(error) => Some(deployment_failure(error, true)),
    }
}

fn saved_not_applied(detail: &str) -> String {
    match detail.trim_end() {
        // An internal code for a newer replacement; it tells the operator nothing.
        "" | "stale_material" => SAVED_NOT_APPLIED.into(),
        detail => format!("{SAVED_NOT_APPLIED}\n{detail}"),
    }
}

/// Endings of a failure that is tried again by itself. After a stop they are untrue.
const TRIES_AGAIN: &str = "자동으로 다시 시도합니다.";
const CHECKS_AGAIN: &str = "자동으로 다시 확인합니다.";

pub(super) fn deployment_failure(error: anyhow::Error, manual: bool) -> String {
    use crate::publisher_client::ClientError;
    match (error.downcast_ref::<ClientError>(), manual) {
        (Some(ClientError::Busy | ClientError::Unavailable { .. }), true) => SAVED_NOT_APPLIED.into(),
        // An answer that cannot be read does not prove that nothing was applied.
        (Some(ClientError::Unconfirmed { .. } | ClientError::Protocol { .. }), true) =>
            SAVED_UNCONFIRMED.into(),
        (None, true) => saved_not_applied(&error.to_string()),
        (Some(ClientError::Unavailable { .. }), false) =>
            format!("설정 적용 서비스가 아직 준비되지 않아 인증서를 적용하지 못했습니다. {TRIES_AGAIN}"),
        (Some(ClientError::Unconfirmed { .. }), false) =>
            format!("인증서 적용 결과를 아직 확인하지 못했습니다. {CHECKS_AGAIN}"),
        _ => error.to_string(),
    }
}

/// Why nginx does not have a certificate whose retry was stopped, from the stored text of that failure:
/// without the words that say it is still waiting or tried again. Never empty, or the page would show nothing.
pub(super) fn stopped_reason(stored: &str) -> &str {
    let reason = stored.strip_prefix(super::jobs::NOT_APPLIED).unwrap_or(stored);
    let reason = reason.strip_suffix(TRIES_AGAIN).or_else(|| reason.strip_suffix(CHECKS_AGAIN))
        .map_or(reason, str::trim_end);
    if reason.is_empty() { stored } else { reason }
}

pub async fn cancel(state: &AppState, id: &str, actor: &Actor) -> Result<(), ApiError> {
    let mut client = state.db.get().await.map_err(|_| db_unavailable())?;
    let tx = client.transaction().await.map_err(|_| db_unavailable())?;
    let cert = store::get_to_change(&*tx, id).await?;
    restore_holds::guarded(&*tx, id).await?;
    // A stop also ends the retry of an issued certificate that nginx has not taken. The due deployment
    // of an uploaded one (`store::open_deployment`) stays: a replaced file is applied again by itself.
    let uploaded = cert.source == "manual";
    tx.execute("UPDATE certificate_jobs SET cancel_requested=true,updated_at=now() WHERE certificate_id=$1 AND state IN ('queued','active','cleanup') AND NOT ($2 AND deploy_pending)",&[&id,&uploaded]).await.map_err(|_|db_unavailable())?;
    tx.execute("UPDATE certificates SET status=CASE WHEN status IN ('issuing','awaiting-dns') THEN 'failed'::cert_status ELSE status END,dns_order=NULL,last_error=CASE WHEN status IN ('issuing','awaiting-dns') THEN '사용자가 발급을 중단했습니다.' ELSE last_error END,last_attempt_at=now() WHERE id=$1",&[&id]).await.map_err(|_|db_unavailable())?;
    store::audit(&*tx, actor, "cert:cancel", id, json!({"cancelled":true})).await?;
    tx.commit().await.map_err(|_| db_unavailable())?;
    super::jobs::log_stopped_dns_wait(&cert, "사용자가 발급을 중단했습니다.");
    if let Some((active_id, cancel)) = &*state.runtime.certificate_jobs.active.lock().await {
        if active_id == id {
            cancel.cancel();
        }
    }
    state.runtime.certificate_jobs.wake.notify_one();
    Ok(())
}
pub(super) fn stop_target(kind: &str, identity: &str) -> String {
    format!("{kind}:{}", crate::auth::token_digest(identity))
}

/// A job in `cleanup` that a person may still stop: nginx refused a renewed certificate and it is tried
/// again. The page names a target by this condition and `stop_observed` takes the job by it. Without a
/// failed try the job has no reason yet: a stop would end it before nginx was asked, and nothing would
/// say that the old certificate is still in use.
pub(super) fn stoppable_retry(
    uploaded: bool,
    mode: &str,
    deploy_pending: bool,
    failed: bool,
) -> bool {
    !uploaded && mode == "renew" && deploy_pending && failed
}

pub(super) fn waiting_order_target(order: &Value) -> Option<String> {
    if order.get("submittedAt").is_some() {
        return None;
    }
    if let Some(job_id) = order["jobId"].as_str().filter(|id| !id.is_empty()) {
        return Some(stop_target("order", &format!("job:{job_id}")));
    }
    let url = order["order"]["url"].as_str().filter(|url| !url.is_empty())?;
    Some(stop_target("order", &format!("url:{url}")))
}

pub(super) async fn stop_observed(
    state: &AppState,
    id: &str,
    actor: &Actor,
    expected: &str,
) -> Result<(), ApiError> {
    let mut client = state.db.get().await.map_err(|_| db_unavailable())?;
    let tx = client.transaction().await.map_err(|_| db_unavailable())?;
    let cert = store::get_to_change(&*tx, id).await?;
    restore_holds::guarded(&*tx, id).await?;
    let stale = || conflict("그 사이 작업 상태가 바뀌어 중단 요청을 처리하지 않았습니다. 지금 상태를 확인하세요.");
    let job = tx.query_opt(
        "SELECT id, state, cancel_requested, mode, deploy_pending, error IS NOT NULL FROM certificate_jobs WHERE certificate_id=$1 AND state IN ('queued','active','cleanup') FOR UPDATE",
        &[&id],
    ).await.map_err(|_| db_unavailable())?;
    let stopped_order = job.is_none();
    let reason = if cert.status == "issued" {
        "사용자가 갱신을 중단했습니다."
    } else {
        "사용자가 발급을 중단했습니다."
    };
    if let Some(job) = job {
        let job_id: &str = job.get(0);
        let phase: &str = job.get(1);
        let retry = phase == "cleanup"
            && stoppable_retry(cert.source == "manual", job.get(3), job.get(4), job.get(5));
        if !(matches!(phase, "queued" | "active") || retry)
            || job.get::<_, bool>(2)
            || stop_target("job", job_id) != expected
        {
            return Err(stale());
        }
        tx.execute(
            "UPDATE certificate_jobs SET cancel_requested=true,updated_at=now() WHERE id=$1",
            &[&job_id],
        ).await.map_err(|_| db_unavailable())?;
    } else if cert.dns_provider.is_none()
        && matches!(cert.status.as_str(), "issued" | "awaiting-dns")
        && cert.dns_order.as_ref().and_then(waiting_order_target).as_deref() == Some(expected)
    {
        tx.execute(
            "UPDATE certificates SET status=CASE WHEN status='awaiting-dns' THEN 'failed'::cert_status ELSE status END,dns_order=NULL,last_error=CASE WHEN status='awaiting-dns' THEN $2 ELSE last_error END,last_attempt_at=now(),issue_log=issue_log || $3::jsonb WHERE id=$1",
            &[&id, &reason, &super::jobs::issue_entry("info", reason)],
        ).await.map_err(|_| db_unavailable())?;
    } else {
        return Err(stale());
    }
    store::audit(&*tx, actor, "cert:cancel", id, json!({"cancelled":true})).await?;
    tx.commit().await.map_err(|_| db_unavailable())?;
    if stopped_order {
        super::jobs::log_stopped_dns_wait(&cert, reason);
    }
    // The worker monitors cancellation by job id. There is no certificate-wide signal here.
    state.runtime.certificate_jobs.wake.notify_one();
    Ok(())
}

pub async fn remove(state: &AppState, id: &str, actor: &Actor) -> Result<(), ApiError> {
    let mut client = state.db.get().await.map_err(|_| db_unavailable())?;
    let tx = client.transaction().await.map_err(|_| db_unavailable())?;
    // The table first (see `store::get_to_change`): a deletion needs the whole row, which a running
    // rollback may still refer to. Behind it, the servers below are the ones it has written.
    tx.batch_execute("LOCK TABLE certificates IN ROW EXCLUSIVE MODE").await.map_err(|_| db_unavailable())?;
    let cert = store::get(&*tx, id, true).await?;
    let held = restore_holds::held(&*tx, id).await?;
    if tx
        .query_opt(
            "SELECT id FROM nginx_servers WHERE certificate_id=$1 LIMIT 1",
            &[&id],
        )
        .await
        .map_err(|_| db_unavailable())?
        .is_some()
    {
        return Err(conflict("서버에 연결된 인증서는 삭제할 수 없습니다."));
    }
    if cert.source == "manual" {
        store::close_deployment(&*tx, id).await?;
        retire_manual(&tx, id, Utc::now()).await.map_err(|_| db_unavailable())?;
    } else {
        tx.execute("UPDATE certificate_jobs SET cancel_requested=true,updated_at=now() WHERE certificate_id=$1 AND state IN ('queued','active','cleanup')",&[&id]).await.map_err(|_|db_unavailable())?;
    }
    tx.execute("DELETE FROM certificates WHERE id=$1", &[&id])
        .await
        .map_err(|_| db_unavailable())?;
    store::audit(
        &*tx,
        actor,
        "cert:delete",
        id,
        json!({"domains":cert.domains}),
    )
    .await?;
    tx.commit().await.map_err(|_| db_unavailable())?;
    if !held { super::jobs::log_stopped_dns_wait(&cert, "인증서가 삭제되어 발급이 중단되었습니다."); }
    if let Some((active_id, cancel)) = &*state.runtime.certificate_jobs.active.lock().await {
        if active_id == id {
            cancel.cancel();
        }
    }
    state.runtime.certificate_jobs.wake.notify_one();
    Ok(())
}
pub(crate) async fn queue(
    state: &AppState,
    id: &str,
    actor: &Actor,
    mode: &str,
    dns_only: bool,
    dns_check: DnsCheckOptions,
) -> Result<String, ApiError> {
    let mut client = state.db.get().await.map_err(|_| db_unavailable())?;
    let tx = client.transaction().await.map_err(|_| db_unavailable())?;
    let job = prepare_queue(&tx, state, id, actor, mode, dns_only, dns_check).await?;
    tx.commit().await.map_err(|_| db_unavailable())?;
    state.runtime.certificate_jobs.wake.notify_one();
    Ok(job)
}

async fn prepare_queue(
    tx: &tokio_postgres::Transaction<'_>,
    state: &AppState,
    id: &str,
    actor: &Actor,
    mode: &str,
    dns_only: bool,
    dns_check: DnsCheckOptions,
) -> Result<String, ApiError> {
    let cert = store::get(tx, id, true).await?;
    if cert.source != "acme" || cert.status != if mode == "renew" { "issued" } else { "failed" } {
        return Err(conflict("현재 상태에서는 발급을 시작할 수 없습니다."));
    }
    if mode == "renew"
        && (dns_only != (cert.challenge_type == "dns-01") || cert.dns_order.is_some())
    {
        return Err(conflict("갱신 방식이나 DNS 주문 상태를 확인하세요."));
    }
    queue_locked(tx, state, &cert, actor, mode, dns_check).await
}
pub(super) async fn queue_locked(
    tx: &tokio_postgres::Transaction<'_>, state: &AppState, cert: &store::Certificate,
    actor: &Actor, mode: &str, dns_check: DnsCheckOptions,
) -> Result<String, ApiError> {
    if cert.source != "acme" {
        return Err(conflict("현재 상태에서는 발급을 시작할 수 없습니다."));
    }
    let id = &cert.id;
    let job = store::enqueue(tx, state, cert, store::cert_kind(cert), mode, actor, dns_check).await?;
    tx.execute("UPDATE certificates SET status=CASE WHEN $2='initial' THEN 'issuing'::cert_status ELSE status END,last_error=NULL,last_attempt_at=now(),issue_log='[]',dns_order=NULL WHERE id=$1",&[id,&mode]).await.map_err(|_|db_unavailable())?;
    store::audit(
        tx,
        actor,
        if mode == "renew" {
            "cert:renew"
        } else {
            "cert:retry"
        },
        id,
        json!({"queued":true}),
    )
    .await?;
    Ok(job)
}
pub async fn retry(state: &AppState, id: &str, actor: &Actor, skip_dns_check: bool) -> Result<(), ApiError> {
    queue(state, id, actor, "initial", false, DnsCheckOptions { trigger: Trigger::Manual, skip_dns_check }).await.map(|_| ())
}
pub async fn renew_dns(state: &AppState, id: &str, actor: &Actor) -> Result<(), ApiError> {
    queue(state, id, actor, "renew", true, DnsCheckOptions { trigger: Trigger::Manual, skip_dns_check: false }).await.map(|_| ())
}
pub(super) const UNKNOWN_RENEWAL_SUBMISSION: &str = "renewal_submission_unknown";

/// The commit gave no answer. It may have landed, so this must not read as «nothing was queued».
fn unknown_submission() -> ApiError {
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        UNKNOWN_RENEWAL_SUBMISSION,
        "접수 여부를 확인하지 못했습니다. 다시 요청하기 전에 인증서 상세를 확인하세요.",
    )
}

/// Why a renewal could not be queued. An apply, a rollback and the deployment of a certificate keep the table
/// of the certificates locked until they end (`store::get_to_change`), so the write behind them runs out of time
/// although the database is there. The API holds `apply_lock` for all three. The lock is only looked at. It is
/// free when the API has started again, or has given up waiting, while the publisher still works: then the
/// error stays as it is.
fn start_refused(state: &AppState, error: ApiError) -> ApiError {
    if error.code == db_unavailable().code && state.runtime.apply_lock.try_lock().is_err() {
        return ApiError::config_busy(OTHER_CONFIG_WORK);
    }
    error
}

pub(super) async fn start_local_renewal(
    state: &AppState,
    id: &str,
    actor: &Actor,
    dns_only: bool,
    skip_dns_check: bool,
) -> Result<(), ApiError> {
    let deadline = Instant::now() + Duration::from_secs(3);
    let dns_check = DnsCheckOptions { trigger: Trigger::Manual, skip_dns_check };
    let mut shutdown = state.runtime.shutdown.subscribe();
    let mut client = timeout_at(deadline, state.db.get()).await
        .map_err(|_| start_refused(state, db_unavailable()))?
        .map_err(|_| start_refused(state, db_unavailable()))?;
    let mut tx = None;
    let prepared = tokio::select! {
        biased;
        _ = shutdown.wait_for(|stop| *stop) => Err(db_unavailable()),
        result = timeout_at(deadline, async {
            tx = Some(client.transaction().await.map_err(|_| db_unavailable())?);
            let tx = tx.as_ref().expect("transaction started");
            tx.batch_execute("SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '3s'")
                .await.map_err(|_| db_unavailable())?;
            prepare_queue(tx, state, id, actor, "renew", dns_only, dns_check).await
        }) => result.unwrap_or_else(|_| Err(db_unavailable())).map_err(|error| start_refused(state, error)),
    };
    if let Err(error) = prepared {
        drop(tx);
        drop(deadpool_postgres::Client::take(client));
        return Err(error);
    }
    let commit = tokio::time::timeout(Duration::from_secs(1), tx.take().expect("transaction prepared").commit()).await;
    drop(tx);
    state.runtime.certificate_jobs.wake.notify_one();
    if !matches!(commit, Ok(Ok(()))) {
        drop(deadpool_postgres::Client::take(client));
        return Err(unknown_submission());
    }
    Ok(())
}

/// How long a renewal may keep its caller waiting. This answer has to reach its readers before they give up: the
/// request of a gateway after 300 seconds (`RENEW_TIMEOUT`), nginx after 305 and the browser after 310.
const RENEWAL_WAIT: Duration = Duration::from_secs(285);

pub async fn renew(state: &AppState, id: &str, actor: &Actor, skip_dns_check: bool) -> Result<Value, ApiError> {
    renewal_outcome(
        state.runtime.shutdown.subscribe(),
        queue(
            state,
            id,
            actor,
            "renew",
            false,
            DnsCheckOptions {
                trigger: Trigger::Manual,
                skip_dns_check,
            },
        ),
        |job| async move { observe_renewal(state, &job).await },
    )
    .await
}

async fn renewal_outcome<F>(
    mut shutdown: tokio::sync::watch::Receiver<bool>,
    queued: impl Future<Output = Result<String, ApiError>>,
    observe: impl FnOnce(String) -> F,
) -> Result<Value, ApiError>
where
    F: Future<Output = Result<Value, ApiError>>,
{
    // The queue waits for a running apply, which holds the certificates, and the caller waits with it.
    let deadline = Instant::now() + RENEWAL_WAIT;
    // Not cut off itself: a commit without an answer would not say whether the renewal was queued.
    let observed = observe(queued.await?);
    let unresolved = || conflict("갱신 결과를 확인하지 못했습니다. 인증서 상세에서 상태를 확인하세요.");
    tokio::select! {
        biased;
        _ = shutdown.wait_for(|stop| *stop) => Err(unresolved()),
        result = timeout_at(deadline, observed) => result.unwrap_or_else(|_| Err(unresolved())),
    }
}

async fn observe_renewal(state: &AppState, job: &str) -> Result<Value, ApiError> {
    loop {
        let client = state.db.get().await.map_err(|_| db_unavailable())?;
        let row = client
            .query_one(
                "SELECT state,error FROM certificate_jobs WHERE id=$1",
                &[&job],
            )
            .await
            .map_err(|_| db_unavailable())?;
        let status: String = row.get(0);
        if status == "succeeded" {
            return Ok(json!({"renewed":true}));
        }
        if matches!(status.as_str(), "failed" | "cancelled") {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "apply_failed",
                row.get::<_, Option<String>>(1)
                    .unwrap_or_else(|| "갱신에 실패했습니다.".into()),
            ));
        }
        drop(client);
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    }
}
/// For the node route and user tokens, which keep their answer to a failed commit.
pub async fn submit_dns(state: &AppState, id: &str, actor: &Actor) -> Result<Value, ApiError> {
    submit_local_dns(state, id, actor).await.map_err(|error| {
        if error.code == UNKNOWN_RENEWAL_SUBMISSION { db_unavailable() } else { error }
    })
}

/// For the browser form: a failed commit answers with `UNKNOWN_RENEWAL_SUBMISSION`.
pub(super) async fn submit_local_dns(state: &AppState, id: &str, actor: &Actor) -> Result<Value, ApiError> {
    let old = {
        let client = state.db.get().await.map_err(|_| db_unavailable())?;
        restore_holds::guarded(&**client, id).await?;
        store::get(&**client, id, false).await?
    };
    let mut order = old
        .dns_order
        .clone()
        .filter(|o| o.get("submittedAt").is_none())
        .ok_or_else(|| conflict("제출할 DNS 주문이 없습니다."))?;
    if old.challenge_type != "dns-01" || old.dns_provider.is_some() {
        return Err(conflict("수동 DNS 인증서가 아닙니다."));
    }
    let verifier = DnsVerifier::system(std::time::Duration::from_secs(5))
        .map_err(|e| invalid(e.to_string()))?;
    let mut pending = Vec::new();
    for record in order["records"].as_array().into_iter().flatten() {
        if verifier
            .verify(
                record["recordName"].as_str().unwrap_or(""),
                record["recordValue"].as_str().unwrap_or(""),
            )
            .await
            == DnsTxtStatus::Missing
        {
            pending.push(record["domain"].clone());
        }
    }
    if !pending.is_empty() {
        return Ok(json!({"submitted":false,"notPropagated":true,"pending":pending}));
    }
    let mut client = state.db.get().await.map_err(|_| db_unavailable())?;
    let tx = client.transaction().await.map_err(|_| db_unavailable())?;
    let mut cert = store::get(&*tx, id, true).await?;
    restore_holds::guarded(&*tx, id).await?;
    if cert.dns_order != old.dns_order {
        return Err(conflict("DNS 주문이 변경되었습니다."));
    }
    order["submittedAt"] = json!(chrono::Utc::now());
    cert.dns_order = Some(order.clone());
    store::enqueue(
        &*tx,
        state,
        &cert,
        "dns_complete",
        if cert.status == "issued" {
            "renew"
        } else {
            "initial"
        },
        actor,
        DnsCheckOptions { trigger: Trigger::Manual, skip_dns_check: false },
    )
    .await?;
    tx.execute("UPDATE certificates SET dns_order=$2,status=CASE WHEN status='issued' THEN status ELSE 'issuing'::cert_status END WHERE id=$1",&[&id,&order]).await.map_err(|_|db_unavailable())?;
    store::audit(
        &*tx,
        actor,
        "cert:dns-submit",
        id,
        json!({"submitted":true}),
    )
    .await?;
    let commit = tx.commit().await;
    state.runtime.certificate_jobs.wake.notify_one();
    commit.map_err(|_| unknown_submission())?;
    Ok(json!({"submitted":true}))
}

pub struct CertificateInput {
    pub domains: Vec<String>,
    pub email: String,
    pub staging: bool,
    pub challenge_type: String,
    pub dns_provider: Option<String>,
    pub dns_token: Option<String>,
    pub alias: Patch<String>,
    pub skip_dns_check: bool,
}
impl std::fmt::Debug for CertificateInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CertificateInput")
            .field("domains", &self.domains)
            .field("challenge_type", &self.challenge_type)
            .field("dns_token", &"[REDACTED]")
            .finish_non_exhaustive()
    }
}
pub struct CertificatePemInput {
    pub cert_pem: String,
    pub key_pem: String,
}
fn fields_error(fields: BTreeMap<String, String>) -> ApiError {
    let mut e = ApiError::new(
        StatusCode::BAD_REQUEST,
        "validation_failed",
        "입력값이 올바르지 않습니다.",
    );
    e.field_errors = Some(fields);
    e
}
pub fn parse_input(raw: &Value) -> Result<CertificateInput, ApiError> {
    let obj = raw.as_object().ok_or_else(|| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "bad_request",
            "본문이 객체가 아닙니다.",
        )
    })?;
    let mut errors = BTreeMap::new();
    let challenge = obj
        .get("challengeType")
        .and_then(Value::as_str)
        .filter(|v| !v.is_empty())
        .unwrap_or("http-01")
        .to_string();
    let challenge_valid = matches!(obj.get("challengeType"), None | Some(Value::Null))
        || obj
            .get("challengeType")
            .and_then(Value::as_str)
            .is_some_and(|v| matches!(v, "" | "http-01" | "dns-01"));
    if !challenge_valid {
        errors.insert(
            "challengeType".into(),
            "검증 방식이 올바르지 않습니다.".into(),
        );
    }
    let domains: Vec<String> = obj
        .get("domains")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .map(|v| {
                    v.as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| v.to_string())
                        .trim()
                        .to_lowercase()
                })
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    if domains.is_empty() {
        errors.insert(
            "domains".into(),
            "도메인을 1개 이상 입력하세요. (줄당 1개)".into(),
        );
    } else if challenge_valid {
        if let Err(e) = validate_domains(&domains, challenge == "dns-01") {
            errors.insert("domains".into(), e.to_string());
        }
    }
    let email = obj
        .get("email")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_lowercase();
    let email_ok = email.split_once('@').is_some_and(|(local, host)| {
        !local.is_empty()
            && !host.contains('@')
            && host
                .split_once('.')
                .is_some_and(|(a, b)| !a.is_empty() && !b.is_empty())
    }) && !email.chars().any(char::is_whitespace);
    if !email_ok {
        errors.insert("email".into(), "올바른 이메일을 입력하세요.".into());
    }
    let dns_provider = obj
        .get("dnsProvider")
        .and_then(Value::as_str)
        .filter(|v| !v.is_empty())
        .map(str::to_owned);
    if !(matches!(obj.get("dnsProvider"), None | Some(Value::Null))
        || obj
            .get("dnsProvider")
            .and_then(Value::as_str)
            .is_some_and(|v| matches!(v, "" | "cloudflare")))
    {
        errors.insert(
            "dnsProvider".into(),
            "DNS 제공자가 올바르지 않습니다.".into(),
        );
    }
    let alias = match obj.get("alias") {
        None => Patch::Missing,
        Some(Value::Null) => Patch::Null,
        Some(Value::String(s)) => {
            let s = s.trim();
            if s.encode_utf16().count() > 100 {
                errors.insert("alias".into(), "별칭은 100자 이하여야 합니다.".into());
            }
            if s.is_empty() {
                Patch::Null
            } else {
                Patch::Value(s.to_owned())
            }
        }
        _ => {
            errors.insert("alias".into(), "별칭은 문자열이어야 합니다.".into());
            Patch::Missing
        }
    };
    if !errors.is_empty() {
        return Err(fields_error(errors));
    }
    let skip_dns_check = parse_dns_skip(raw)?;
    Ok(CertificateInput {
        domains,
        email,
        staging: obj.get("staging") == Some(&Value::Bool(true)),
        challenge_type: challenge,
        dns_provider,
        dns_token: obj
            .get("dnsToken")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned),
        alias,
        skip_dns_check,
    })
}
pub fn parse_pem_input(raw: &Value) -> Result<CertificatePemInput, ApiError> {
    if !raw.is_object() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "bad_request",
            "본문이 객체가 아닙니다.",
        ));
    }
    let mut errors = BTreeMap::new();
    let mut values = Vec::new();
    for field in ["certPem", "keyPem"] {
        let s = raw
            .get(field)
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if s.is_empty() {
            errors.insert(field.into(), "PEM 내용을 입력하세요.".into());
        } else if s.len() > 65536 {
            errors.insert(field.into(), "PEM은 64 KiB 이하여야 합니다.".into());
        }
        values.push(s);
    }
    if !errors.is_empty() {
        return Err(fields_error(errors));
    }
    Ok(CertificatePemInput {
        cert_pem: values.remove(0),
        key_pem: values.remove(0),
    })
}
fn dns_skip_error() -> ApiError {
    fields_error(BTreeMap::from([("skipDnsCheck".into(), "DNS 확인 건너뛰기는 true 또는 false여야 합니다.".into())]))
}

pub fn parse_dns_skip(body: &Value) -> Result<bool, ApiError> {
    match body.get("skipDnsCheck") {
        None | Some(Value::Bool(false)) => Ok(false),
        Some(Value::Bool(true)) => Ok(true),
        _ => Err(dns_skip_error()),
    }
}

pub fn form_dns_skip(form: &FormInput) -> Result<bool, ApiError> {
    match form.get("skipDnsCheck") {
        None | Some("" | "false") => Ok(false),
        Some("true") => Ok(true),
        _ => Err(dns_skip_error()),
    }
}

pub fn form_input(form: &FormInput) -> Value {
    let mut raw = json!({"domains":form.get("domains").unwrap_or("").lines().collect::<Vec<_>>(),"email":form.get("email").unwrap_or(""),"staging":form.get("staging")==Some("true"),"challengeType":form.get("challengeType"),"dnsProvider":form.get("dnsProvider"),"dnsToken":form.get("dnsToken")});
    if let Some(alias) = form.get("alias") {
        raw["alias"] = json!(alias);
    }
    raw
}

#[cfg(test)]
mod renewal_wait_tests {
    use super::*;
    use crate::nodes::client::{CONFIG_APPLY_TIMEOUT, RENEW_TIMEOUT};
    use crate::publisher_client::Bounds;

    #[tokio::test(start_paused = true)]
    async fn an_unfinished_renewal_answers_before_its_readers_stop_waiting() {
        // The second one waits as long as an apply may hold the certificates.
        for queue_wait in [Duration::ZERO, Duration::from_secs(190)] {
            let (_running, shutdown) = tokio::sync::watch::channel(false);
            let start = Instant::now();
            let queued = async {
                tokio::time::sleep(queue_wait).await;
                Ok::<_, ApiError>("job".to_owned())
            };
            let error = renewal_outcome(shutdown, queued, |_| std::future::pending())
                .await
                .unwrap_err();
            assert_eq!(
                (error.status, error.message.as_str()),
                (
                    StatusCode::CONFLICT,
                    "갱신 결과를 확인하지 못했습니다. 인증서 상세에서 상태를 확인하세요."
                ),
            );
            assert!(start.elapsed() >= RENEWAL_WAIT);
            assert!(
                start.elapsed() + Duration::from_secs(10) < RENEW_TIMEOUT,
                "{queue_wait:?}: {:?}",
                start.elapsed()
            );
        }
    }

    /// The node answers first, then its gateway, then the nginx in front of either machine; that the browser waits
    /// longer than this nginx is asserted in `submit-timeout.test.ts`. With equal limits nginx would be first, as it
    /// starts to count before the gateway does, and its 504 says nothing about the result.
    #[test]
    fn each_reader_waits_longer_than_the_one_behind_it() {
        let conf = include_str!("../../../../docker/nginx.conf");
        let (_, rest) = conf.split_once("proxy_read_timeout ").unwrap();
        let (seconds, rest) = rest.split_once("s;").unwrap();
        assert!(
            !rest.contains("proxy_read_timeout "),
            "one limit for the whole API"
        );
        let nginx = Duration::from_secs(seconds.parse::<u64>().unwrap());
        assert!(RENEWAL_WAIT < RENEW_TIMEOUT);
        for gateway in [RENEW_TIMEOUT, CONFIG_APPLY_TIMEOUT] {
            assert!(gateway + Duration::from_secs(5) <= nginx, "{gateway:?} {nginx:?}");
        }
        // An apply on this server: the operation with its admission, the rest of its answer, then the question how it
        // ended. Connecting and writing are inside these limits.
        let bounds = Bounds::default();
        let local = bounds.operation + bounds.slack + bounds.status;
        assert!(local + Duration::from_secs(5) <= nginx, "{local:?} {nginx:?}");
    }
}

#[cfg(test)]
mod token_error_tests {
    use super::*;
    use crate::control::operations::publisher_caller_tests::state_with_client;
    use crate::publisher_client::{Bounds, Client};

    /// What `automation` answers when Cloudflare replies like this. No database is reached.
    async fn refusal(token: &str, status: u16, reply: &'static str) -> ApiError {
        let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", socket.local_addr().unwrap());
        let app = axum::Router::new().fallback(move || async move { (StatusCode::from_u16(status).unwrap(), reply) });
        let server = tokio::spawn(async move {
            // Status 0: nobody listens.
            if status != 0 { axum::serve(socket, app).await.unwrap() }
        });
        let root = tempfile::tempdir().unwrap();
        let client = Client::socket_for_tests(root.path().join("missing.sock"), Bounds::default());
        let (_root, mut state) = state_with_client(client, "postgres://fixture@127.0.0.1:1/unused");
        std::sync::Arc::make_mut(&mut state.config).cloudflare_api_base = base;
        let input = parse_input(&json!({"domains":["example.com"],"email":"admin@example.com",
            "challengeType":"dns-01","dnsProvider":"cloudflare","dnsToken":token})).unwrap();
        let error = automation(&state, &input, None).await.unwrap_err();
        server.abort();
        assert_eq!((error.status, error.code), (StatusCode::BAD_REQUEST, "validation_failed"));
        error
    }

    #[tokio::test]
    async fn missing_and_refused_tokens_name_their_field_and_keep_the_message() {
        let refused = r#"{"success":false,"errors":[{"code":9109,"message":"Invalid access token"}]}"#;
        let malformed = r#"{"success":false,"errors":[{"code":6003,"message":"Invalid request headers"}]}"#;
        for (token, status, reply, start) in [
            ("", 200, "{}", "Cloudflare API 토큰을 입력하세요."),
            ("__keep__", 200, "{}", "Cloudflare API 토큰을 입력하세요."),
            ("wrong", 403, refused, REFUSED),
            ("wrong", 401, refused, REFUSED),
            ("wrong", 400, malformed, REFUSED),
            ("  ", 200, "{}", "올바른 토큰을 입력하세요."),
            (" __keep__ ", 200, "{}", "올바른 토큰을 입력하세요."),
            ("to\nken", 200, "{}", "올바른 토큰을 입력하세요."),
            ("token\r\n", 200, "{}", "올바른 토큰을 입력하세요."),
        ] {
            let error = refusal(token, status, reply).await;
            assert_eq!(error.message, start);
            assert_eq!(error.field_errors, Some(BTreeMap::from([("dnsToken".to_owned(), error.message.clone())])));
        }
    }

    #[tokio::test]
    async fn answers_that_do_not_refuse_the_token_stay_general() {
        let zone = refusal("token", 200, r#"{"success":true,"result":[]}"#).await;
        assert_eq!(zone.message, "Cloudflare에서 도메인을 찾지 못했습니다: example.com. 이 도메인이 Cloudflare 네임서버를 쓰는지, 토큰이 이 도메인에 접근할 수 있는지 확인하세요.");
        assert_eq!(zone.field_errors, None);
        let away = refusal("token", 0, "").await;
        assert_eq!(away.message, "Cloudflare에 연결하지 못해 토큰을 확인하지 못했습니다. 잠시 후 다시 시도하세요.");
        assert_eq!(away.field_errors, None);
        for (status, reply) in [
            (400, r#"{"success":false,"errors":[{"code":1004,"message":"bad query"}]}"#),
            (403, r#"{"success":false}"#),
            (403, "<html>blocked</html>"),
            (429, r#"{"success":false,"errors":[{"code":10429,"message":"slow down"}]}"#),
            (503, r#"{"success":false,"errors":[{"code":1,"message":"later"}]}"#),
        ] {
            let error = refusal("token", status, reply).await;
            assert_eq!(error.message, "Cloudflare가 예상과 다르게 답해 토큰을 확인하지 못했습니다. 잠시 후 다시 시도하세요.");
            assert_eq!(error.field_errors, None, "{status} {reply}");
        }
    }
}

#[cfg(test)]
mod node_refusal_tests {
    use super::{log_text, node_automation, node_refusal};
    use serde_json::json;

    #[test]
    fn a_token_of_spaces_a_padded_marker_or_a_line_break_never_reaches_a_node() {
        let body = |provider: &str, token: &str| json!({"challengeType":"dns-01","dnsProvider":provider,"dnsToken":token});
        for token in ["  ", " __keep__", "__keep__ ", "to\nken", "token\r\n", "\u{7f}token"] {
            let error = node_automation(&body("cloudflare", token)).unwrap_err();
            assert_eq!(error.field_errors.unwrap()["dnsToken"], "올바른 토큰을 입력하세요.");
            assert!(!node_automation(&body("", token)).unwrap());
        }
        for token in ["", "__keep__", "token"] {
            assert!(node_automation(&body("cloudflare", token)).unwrap());
        }
    }

    #[test]
    fn the_log_keeps_the_cause_without_the_token() {
        assert_eq!(log_text("bad key secret\n(code 9109)", "secret"), "bad key [redacted] (code 9109)");
    }

    #[test]
    fn a_node_refusal_is_recognised_and_never_copied() {
        const REFUSED: &str = "Cloudflare가 요청을 거부했습니다. 토큰과 권한을 확인하세요.";
        const UNREACHABLE: &str = "Cloudflare에 연결하지 못해 토큰을 확인하지 못했습니다. 잠시 후 다시 시도하세요.";
        const UNEXPECTED: &str = "Cloudflare가 예상과 다르게 답해 토큰을 확인하지 못했습니다. 잠시 후 다시 시도하세요.";
        const ZONE: &str = "Cloudflare에서 도메인을 찾지 못했습니다: shop.example.com. 이 도메인이 Cloudflare 네임서버를 쓰는지, 토큰이 이 도메인에 접근할 수 있는지 확인하세요.";
        const UNKNOWN: &str = "노드가 저장을 거부했습니다. 입력한 값과 토큰 권한, 도메인을 확인하세요.";
        for (text, shown) in [
            ("Cloudflare 토큰 확인 실패 — Authentication error (code 10000) (토큰이 유효한지, Zone:DNS:Edit + Zone:Zone:Read 권한이 있는지 확인하세요)", REFUSED),
            ("Cloudflare 토큰 확인 실패 — Invalid request headers (code 6003)", REFUSED),
            // Something on the way answered, not Cloudflare.
            ("Cloudflare 토큰 확인 실패 — HTTP 403 Forbidden (토큰이 유효한지, Zone:DNS:Edit + Zone:Zone:Read 권한이 있는지 확인하세요)", UNEXPECTED),
            ("Cloudflare 토큰 확인 실패 — slow down (code 10429)", UNEXPECTED),
            ("Cloudflare 토큰 확인 실패 — Cloudflare API 응답을 해석할 수 없습니다 (HTTP 502 Bad Gateway).", UNEXPECTED),
            ("Cloudflare 토큰 확인 실패 — Cloudflare API에 연결하지 못했습니다: error sending request for url (https://api.example.test)", UNREACHABLE),
            ("Cloudflare 토큰 확인 실패 — _acme-challenge.shop.example.com에 해당하는 Cloudflare zone을 찾지 못했습니다.", ZONE),
            ("Cloudflare 토큰 확인 실패 — _acme-challenge.shop.example.com 에 해당하는 Cloudflare zone 을 찾지 못했습니다.", ZONE),
            ("Cloudflare 토큰 확인 실패 — _acme-challenge.other.example.net에 해당하는 Cloudflare zone을 찾지 못했습니다.", UNKNOWN),
            ("some text of a node", UNKNOWN),
            (REFUSED, REFUSED),
            (UNREACHABLE, UNREACHABLE),
            (UNEXPECTED, UNEXPECTED),
            (ZONE, ZONE),
            ("올바른 토큰을 입력하세요.", "올바른 토큰을 입력하세요."),
            ("Cloudflare API 토큰을 입력하세요.", "Cloudflare API 토큰을 입력하세요."),
            ("입력값이 올바르지 않습니다.", "입력값이 올바르지 않습니다."),
        ] {
            assert_eq!(node_refusal(text, &["example.com", "*.shop.example.com"]), shown, "{text}");
        }
    }
}

#[cfg(test)]
mod publisher_caller_tests {
    use super::*;
    use crate::publisher_client::{Bounds,Client,fake::{Server,Script}};
    use crate::publisher::protocol::{Op,OpResult};
    use crate::control::operations::publisher_caller_tests::state_with_client;
    use std::time::Duration;

    #[tokio::test]
    async fn unavailable_publisher_keeps_certificate_deployment_pending_with_retry_guidance() {
        let socket_root=tempfile::tempdir().unwrap();
        let(_root,state)=state_with_client(Client::socket_for_tests(socket_root.path().join("missing.sock"),Bounds::default()),"postgres://fixture@127.0.0.1:1/unused");
        let result=tokio::time::timeout(Duration::from_secs(2),apply(&state,"fixture-certificate",&"0".repeat(64),None)).await.expect("publisher refusal must not fall back to the DB/writer").map(|applied| applied.error).unwrap_or_else(|error| Some(deployment_failure(error, false)));
        assert_eq!(result.as_deref(),Some("설정 적용 서비스가 아직 준비되지 않아 인증서를 적용하지 못했습니다. 자동으로 다시 시도합니다."));
        assert!(!state.config.nginx_conf_dir.exists());assert!(!state.config.nginx_stream_dir.exists());
    }
    #[test]
    fn a_stopped_retry_keeps_the_reason_without_the_promise_of_another_try() {
        use crate::publisher_client::ClientError;
        let stored = |failure: &str| format!("{}{failure}", crate::certificates::jobs::NOT_APPLIED);
        for (error, reason) in [
            (ClientError::Unavailable { detail: "fixture".into() }, "설정 적용 서비스가 아직 준비되지 않아 인증서를 적용하지 못했습니다."),
            (ClientError::Unconfirmed { operation_id: "fixture".into() }, "인증서 적용 결과를 아직 확인하지 못했습니다."),
        ] {
            assert_eq!(stopped_reason(&stored(&deployment_failure(error.into(), false))), reason);
        }
        // What nginx or the publisher said stays as it is, line breaks included.
        let output = "nginx: [emerg] fixture\n자동으로 다시 시도합니다. fixture\n";
        assert_eq!(stopped_reason(&stored(output)), output);
        let output = "서버 blog.example.com의 대상 이름 blog-app의 주소를 찾지 못했습니다. 대상이 켜져 있는지 확인하세요.";
        assert_eq!(stopped_reason(&stored(output)), output);
        // A failure without a word of its own.
        assert_eq!(stopped_reason(&stored("")), stored(""));
    }
    #[tokio::test]
    async fn busy_publisher_keeps_distinct_manual_and_queued_deployment_messages() {
        let server = Server::start([Script::Reply(OpResult::Busy)]).await.unwrap();
        let (_root, state) = state_with_client(
            Client::socket_for_tests(server.path().to_owned(), Bounds::default()),
            "postgres://fixture@127.0.0.1:1/unused",
        );
        let Err(error) = apply(&state, "fixture-certificate", &"0".repeat(64), None).await else { panic!("a busy publisher is a failure") };
        use crate::publisher_client::ClientError;
        assert!(matches!(error.downcast_ref::<ClientError>(), Some(ClientError::Busy)));
        assert_eq!(deployment_failure(error, false), "설정 적용 대기가 30초를 넘었습니다. 잠시 후 다시 시도하세요.");
        assert_eq!(deployment_failure(ClientError::Busy.into(), true), "인증서는 저장됐지만 아직 nginx에 적용되지 않았습니다. 자동으로 다시 적용합니다.");
        assert_eq!(deployment_failure(ClientError::Unavailable { detail: "fixture".into() }.into(), true), "인증서는 저장됐지만 아직 nginx에 적용되지 않았습니다. 자동으로 다시 적용합니다.");
        assert_eq!(deployment_failure(ClientError::Unconfirmed { operation_id: "fixture".into() }.into(), true), "인증서는 저장됐지만 적용 결과를 확인하지 못했습니다. 자동으로 다시 확인합니다.");
    }

    #[tokio::test]
    async fn every_failed_manual_deployment_says_that_the_certificate_was_saved() {
        const NOT_APPLIED: &str = "인증서는 저장됐지만 아직 nginx에 적용되지 않았습니다. 자동으로 다시 적용합니다.";
        const UNCONFIRMED: &str = "인증서는 저장됐지만 적용 결과를 확인하지 못했습니다. 자동으로 다시 확인합니다.";
        let failed = |code: &str, output: &str| OpResult::Failed { code: code.into(), output: output.into() };
        // `known`: the publisher tried, so its answer is recorded and told. The others prove no
        // failure of this file; the save records nothing and the worker asks soon.
        let cases = [
            (reply(true), None, true),
            (reply(false), Some(format!("{NOT_APPLIED}\ndeploy-fixture")), true),
            (failed("publish_failed", "nginx: [emerg] fixture\n"), Some(format!("{NOT_APPLIED}\nnginx: [emerg] fixture")), true),
            (failed("publisher_storage_full", "storage-fixture"), Some(format!("{NOT_APPLIED}\nstorage-fixture")), true),
            (OpResult::StaleMaterial, Some(NOT_APPLIED.into()), false),
            (OpResult::Busy, Some(NOT_APPLIED.into()), false),
            (OpResult::Unavailable, Some(NOT_APPLIED.into()), false),
            (failed("unconfirmed", "private diagnostics"), Some(UNCONFIRMED.into()), false),
            (OpResult::Conflict, Some(UNCONFIRMED.into()), false),
        ];
        for (result, expected, known) in cases {
            let server = Server::start([Script::Reply(result)]).await.unwrap();
            let (_root, state) = state_with_client(
                Client::socket_for_tests(server.path().to_owned(), Bounds::default()),
                "postgres://fixture@127.0.0.1:1/unused",
            );
            let applied = apply(&state, "fixture-certificate", &"0".repeat(64), None).await;
            assert_eq!(applied.is_ok(), known, "{expected:?}");
            assert_eq!(saved_apply_error(applied.map(|applied| applied.error)), expected);
        }
    }

    fn reply(ok:bool)->OpResult {
        OpResult::Ok{apply:Some(crate::control::model::ApplyResult{ok,output:"deploy-fixture".into(),rolled_back_to:None,not_started:None}),skipped:vec![],uncertain:false,phase:"done".into()}
    }
    #[tokio::test] #[ignore="socket client implementation required"]
    async fn certificate_socket_outcomes_preserve_retry_text_and_actor_digest() {
        let cases=vec![
            (vec![Script::Reply(reply(true))],None,false),
            (vec![Script::Reply(reply(false))],Some("deploy-fixture"),true),
            (vec![Script::Reply(OpResult::Unavailable)],Some("설정 적용 서비스가 아직 준비되지 않아 인증서를 적용하지 못했습니다. 자동으로 다시 시도합니다."),false),
            (vec![Script::CloseAfterRead,Script::Reply(OpResult::Unknown)],Some("인증서 적용 결과를 아직 확인하지 못했습니다. 자동으로 다시 확인합니다."),false),
            (vec![Script::Reply(OpResult::Conflict)],Some("설정 적용 서비스 응답을 해석하지 못했습니다."),false),
            (vec![Script::Reply(OpResult::Failed{code:"writer_failed".into(),output:"writer-fixture".into()})],Some("writer-fixture"),false),
            (vec![Script::Reply(OpResult::StaleMaterial)],Some("stale_material"),false),
        ];
        for(script,expected,explicit_actor)in cases {
            let server=Server::start(script).await.unwrap();let(_root,state)=state_with_client(Client::socket_for_tests(server.path().to_owned(),Bounds::default()),"postgres://fixture@127.0.0.1:1/unused");
            let actor=Actor{via: None,id:Some("operator".into()),label:Some("operator-label".into()),ip:Some("198.51.100.8".into())};let id="3d521ab4-34ad-44e8-b7eb-882c0feff693";let digest="1".repeat(64);
            let result=tokio::time::timeout(Duration::from_secs(5),apply(&state,id,&digest,explicit_actor.then_some(&actor))).await.unwrap().map(|applied| applied.error).unwrap_or_else(|error| Some(deployment_failure(error, explicit_actor)));assert_eq!(result.as_deref(),expected);
            let requests=server.requests.lock().await;assert!(!requests.is_empty());
            assert!(matches!(&requests[0].op,Op::DeployCertificate{certificate_id,content_digest} if certificate_id==id&&content_digest==&digest));
            if explicit_actor {assert_eq!(requests[0].actor.user_id,actor.id);assert_eq!(requests[0].actor.label,actor.label);assert_eq!(requests[0].actor.ip,actor.ip);}
            else {assert_eq!(requests[0].actor.user_id,None);assert_eq!(requests[0].actor.label.as_deref(),Some("system:certificate"));assert_eq!(requests[0].actor.ip,None);}
            if expected==Some("인증서 적용 결과를 아직 확인하지 못했습니다. 자동으로 다시 확인합니다.") {
                assert_eq!(requests.len(),2);assert!(matches!(&requests[1].op,Op::OperationStatus{operation_id} if operation_id==&requests[0].id));
            } else {assert_eq!(requests.len(),1);}
            assert!(server.errors.lock().await.is_empty());assert!(!state.config.nginx_conf_dir.exists());
        }
    }
}
