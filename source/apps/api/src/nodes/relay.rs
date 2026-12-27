//! Explicit remote operations. No request can supply an arbitrary method or API path.
use super::{
    client::{
        APPLY_TIMEOUT, CONFIG_APPLY_TIMEOUT, DEFAULT_TIMEOUT, FailureKind, LOG_STREAM_HANDSHAKE,
        NodeResult, RENEW_TIMEOUT,
    },
    service, views,
};
use crate::{
    auth::{
        principal::{self, TwoFactorGate},
        rbac::Action,
    },
    certificates::service::goes_on_by_itself,
    contracts::{FormInput, FormResult},
    control::{model::PREPARATION_TIME_OVER, resources::patch_server_form, server_patch},
    error::ApiError,
    http_policy::{form_arity_error, read_control_form},
    request_context::RequestContext,
    state::AppState,
};
use axum::{
    Extension, Json, Router,
    body::{Body, Bytes},
    extract::{Path, Query, Request, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use reqwest::Method;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    pin::Pin,
    task::{Context, Poll},
    time::Duration,
};

const NODE_REPLACE_AGAIN: &str = "인증서는 저장됐지만 적용되지 않았습니다. 같은 파일로 「교체」를 한 번 더 누르세요.";
/// Answers of the releases up to 2.3.3, kept as those send them. The first two promise another try,
/// which these releases never make after a replacement.
const OLD_NODE_NOT_READY: &str = "설정 적용 서비스가 아직 준비되지 않아 인증서를 적용하지 못했습니다. 자동으로 다시 시도합니다.";
const OLD_NODE_UNCONFIRMED: &str = "인증서 적용 결과를 아직 확인하지 못했습니다. 자동으로 다시 확인합니다.";
const OLD_NODE_UNREADABLE: &str = "설정 적용 서비스 응답을 해석하지 못했습니다.";
/// The file was replaced again meanwhile: a second press would put the older one back.
const OLD_NODE_STALE: &str = "stale_material";

/// What the person reads when a node saved a replacement and answered `apply_failed`. `None` leaves the
/// answer of the node as it is. A node up to 2.3.3 keeps serving the old certificate until somebody
/// replaces it again or applies, and its answer does not even say that the new one was saved.
fn replacement_not_applied(answer: &str) -> Option<String> {
    match answer.trim_end() {
        answer if goes_on_by_itself(answer) => None,
        // Known gap until page M12 has words for them: nginx may have the file, or a newer one was saved.
        // No advice is better than a wrong one.
        OLD_NODE_UNCONFIRMED | OLD_NODE_UNREADABLE | OLD_NODE_STALE => None,
        "" | OLD_NODE_NOT_READY => Some(NODE_REPLACE_AGAIN.into()),
        reason => Some(format!("{NODE_REPLACE_AGAIN}\n{reason}")),
    }
}

pub const FORM_IDS: &[&str] = &[
    "node.createNodeUpstream",
    "node.updateNodeUpstream",
    "node.deleteNodeUpstream",
    "node.createNodeServer",
    "node.updateNodeServer",
    "node.patchNodeServer",
    "node.deleteNodeServer",
    "node.toggleNodeServer",
    "node.createNodeStream",
    "node.updateNodeStream",
    "node.deleteNodeStream",
    "node.toggleNodeStream",
    "node.applyNodeConfig",
    "node.rollbackNodeSnapshot",
    "node.createNodeCertificate",
    "node.updateNodeCertificate",
    "node.deleteNodeCertificate",
    "node.retryNodeCertificate",
    "node.renewNodeCertificate",
    "node.renewDnsNodeCertificate",
    "node.submitNodeDnsChallenge",
    "node.importNodeCertificate",
    "node.replaceNodeCertificate",
];
pub fn router() -> Router<AppState> {
    let mut router = Router::new()
        .route("/api/nodes/{id}/metrics", get(metrics))
        .route("/api/nodes/{id}/logs/stream", get(logs))
        .route("/api/nodes/{id}/certificates/{cid}/cancel", post(cancel));
    for id in FORM_IDS {
        router = router.route(&format!("/api/ui/v1/forms/{id}"), post(form));
    }
    router
}
pub fn failure_status(kind: &FailureKind) -> StatusCode {
    match kind {
        FailureKind::Unauthorized => StatusCode::UNAUTHORIZED,
        FailureKind::Forbidden => StatusCode::FORBIDDEN,
        FailureKind::NotFound => StatusCode::NOT_FOUND,
        FailureKind::Validation => StatusCode::BAD_REQUEST,
        FailureKind::DomainFailure => StatusCode::UNPROCESSABLE_ENTITY,
        FailureKind::Conflict => StatusCode::CONFLICT,
        FailureKind::RateLimited => StatusCode::TOO_MANY_REQUESTS,
        _ => StatusCode::BAD_GATEWAY,
    }
}
fn failure_response(result: NodeResult, cancel: bool) -> Response {
    match result {
        NodeResult::Failure { kind, message, .. } => {
            let status = failure_status(&kind);
            (
                status,
                Json(if cancel {
                    json!({"ok":false,"error":message,"code":kind})
                } else {
                    json!({"error":{"code":kind,"message":message}})
                }),
            )
                .into_response()
        }
        _ => ApiError::internal().into_response(),
    }
}
async fn relay_access(
    state: &AppState,
    ctx: &RequestContext,
    headers: &axum::http::HeaderMap,
    id: &str,
    action: Action,
    audit_target: &str,
) -> Result<(service::NodeAccess, crate::contracts::Actor), ApiError> {
    let session =
        principal::require_user(state, headers, ctx, None, TwoFactorGate::Enforce, crate::auth::principal::Use::SessionOrToken).await?;
    if action != Action::ConfigRead { session.check_origin(headers, ctx)?; }
    let actor = session.actor(ctx);
    match service::resolve(state, &session, id, action).await {
        Ok(a) => Ok((a, actor)),
        Err(e) => {
            if e.status == StatusCode::FORBIDDEN {
                if let Ok(client) = state.db.get().await {
                    let _ = crate::auth::audit::write(
                        &**client,
                        &crate::auth::audit::AuditEntry {
                            actor_id: actor.id,
                            via: actor.via,
                            action: "rbac:denied".into(),
                            target: Some(audit_target.into()),
                            before: Some(
                                json!({"role":session.role_label(),"nodeId":id,"requiredAction":action}),
                            ),
                            ip: actor.ip,
                            ..Default::default()
                        },
                    )
                    .await;
                }
            }
            Err(e)
        }
    }
}
async fn metrics(
    State(state): State<AppState>,
    Extension(ctx): Extension<RequestContext>,
    Path(id): Path<String>,
    Query(query): Query<BTreeMap<String, String>>,
    request: Request,
) -> Result<Response, ApiError> {
    let (mut access, _) = relay_access(
        &state,
        &ctx,
        request.headers(),
        &id,
        Action::ConfigRead,
        "node:metrics:read",
    )
    .await?;
    if let Err(failure @ NodeResult::Failure { kind: FailureKind::Unreachable, .. }) = service::prepare_access(&state, &mut access, false).await {
        return Ok(failure_response(failure, false));
    }
    let path = if let Some(range) = query.get("range") {
        format!("/api/v1/metrics?range={}", views::segment(range))
    } else {
        "/api/v1/metrics".into()
    };
    match state
        .node_http
        .call(
            &state.secrets,
            &access.target,
            Method::GET,
            &path,
            None,
            DEFAULT_TIMEOUT,
        )
        .await
    {
        NodeResult::Success { value, .. } => Ok(Json(value).into_response()),
        failure => Ok(failure_response(failure, false)),
    }
}
/// Receiver drop is cancellation: the task owns and drops the upstream response.
struct ByteStream(tokio::sync::mpsc::Receiver<Result<Bytes, std::io::Error>>);
impl futures_core::Stream for ByteStream {
    type Item = Result<Bytes, std::io::Error>;
    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.0.poll_recv(cx)
    }
}
pub fn stream_body(
    mut upstream: reqwest::Response,
    mut shutdown: tokio::sync::watch::Receiver<bool>,
) -> Body {
    let (tx, rx) = tokio::sync::mpsc::channel(4);
    tokio::spawn(async move {
        // Cancel the entire relay, including a send blocked by a slow consumer.
        // Dropping this read-only response closes the remote streaming request.
        let relay = async {
            // A buffering front may wait for body bytes before forwarding headers.
            if tx.send(Ok(Bytes::from_static(b": keepalive\n\n"))).await.is_err() {
                return;
            }
            loop {
                match upstream.chunk().await {
                    Ok(Some(bytes)) => {
                        if tx.send(Ok(bytes)).await.is_err() {
                            break;
                        }
                    }
                    Ok(None) => break,
                    Err(_) => {
                        let _ = tx
                            .send(Err(std::io::Error::other("node stream disconnected")))
                            .await;
                        break;
                    }
                }
            }
        };
        tokio::select! {
            biased;
            _ = shutdown.wait_for(|value| *value) => {},
            _ = tx.closed() => {},
            _ = relay => {},
        }
    });
    Body::from_stream(ByteStream(rx))
}
async fn logs(
    State(state): State<AppState>,
    Extension(ctx): Extension<RequestContext>,
    Path(id): Path<String>,
    Query(query): Query<BTreeMap<String, String>>,
    request: Request,
) -> Result<Response, ApiError> {
    let (mut access, _) = relay_access(
        &state,
        &ctx,
        request.headers(),
        &id,
        Action::ConfigRead,
        "node:logs:stream",
    )
    .await?;
    if let Err(failure @ NodeResult::Failure { kind: FailureKind::Unreachable, .. }) = service::prepare_access(&state, &mut access, false).await {
        return Ok(failure_response(failure, false));
    }
    let path = format!(
        "/api/v1/logs/stream?file={}",
        views::segment(query.get("file").map(String::as_str).unwrap_or("access"))
    );
    let checked_state = state.clone();
    let checked_headers = request.headers().clone();
    let checked_ctx = ctx.clone();
    let mut shutdown = crate::auth::stream_guard::checked_shutdown(
        &state, crate::auth::stream_guard::REVALIDATE_EVERY, move || {
            let state = checked_state.clone();
            let headers = checked_headers.clone();
            let ctx = checked_ctx.clone();
            let id = id.clone();
            async move {
                let checked = async {
                    let session = principal::require_user(&state, &headers, &ctx, Some(Action::ConfigRead), TwoFactorGate::Enforce, crate::auth::principal::Use::SessionOrToken).await?;
                    service::resolve(&state, &session, &id, Action::ConfigRead).await.map(|_| ())
                }.await;
                // Token streams fail closed on node lookup errors too; session outage behaviour stays intact.
                if crate::auth::user_token::is_user_token_request(&headers) { checked.map_err(|_| ApiError::forbidden()) } else { checked }
            }
        },
    );
    let opened = tokio::select! {
        biased;
        _ = shutdown.wait_for(|stopping| *stopping) => {
            return Err(ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE, "not_ready", "API 서버가 준비되지 않았습니다.",
            ));
        }
        result = state.node_http.open_stream(&state.secrets, &access.target, &path, LOG_STREAM_HANDSHAKE) => result,
    };
    match opened {
        Err(failure) => Ok(failure_response(failure, false)),
        Ok(upstream) => Ok(Response::builder()
            .header("content-type", "text/event-stream")
            .header("cache-control", "no-cache, no-transform")
            .header("x-accel-buffering", "no")
            // Ends with the browser session that opened it (see `stream_guard`).
            .body(stream_body(
                upstream,
                shutdown,
            ))
            .unwrap()),
    }
}
async fn cancel(
    State(state): State<AppState>,
    Extension(ctx): Extension<RequestContext>,
    Path((id, cid)): Path<(String, String)>,
    request: Request,
) -> Result<Response, ApiError> {
    let (mut access, actor) = relay_access(
        &state,
        &ctx,
        request.headers(),
        &id,
        Action::ConfigWrite,
        "node:cert:cancel",
    )
    .await?;
    if matches!(cid.as_str(), "." | "..") {
        return Err(ApiError::not_found());
    }
    let started = std::time::Instant::now();
    if let Err(failure) = service::prepare_access(&state, &mut access, true).await {
        return Ok(failure_response(failure, true));
    }
    let result = state
        .node_http
        .call(
            &state.secrets,
            &access.target,
            Method::POST,
            &format!("/api/v1/certificates/{}/cancel", views::segment(&cid)),
            None,
            DEFAULT_TIMEOUT.saturating_sub(started.elapsed()),
        )
        .await;
    bookkeeping(
        &state,
        &access,
        &actor,
        "cert:cancel",
        json!({"certificateId":cid}),
        &result,
        false,
    )
    .await;
    if result.is_ok() {
        Ok(Json(json!({"ok":true})).into_response())
    } else {
        Ok(failure_response(result, true))
    }
}
pub struct Command {
    pub method: Method,
    pub path: String,
    pub action: Action,
    pub audit: &'static str,
    pub detail: Value,
    pub timeout: Duration,
    pub body: Option<Value>,
    pub base: String,
    pub retry: String,
    pub id: String,
    pub envelope: Option<&'static str>,
    pub redirect: bool,
    pub title: Option<&'static str>,
    ignored_fields: Vec<String>,
}
fn bad() -> ApiError {
    ApiError::new(
        StatusCode::BAD_REQUEST,
        "validation_failed",
        "잘못된 요청입니다.",
    )
}
pub fn command(name: &str, node_id: &str, form: &FormInput) -> Result<Command, ApiError> {
    if !FORM_IDS.contains(&name) {
        return Err(ApiError::not_found());
    }
    if form.get("nodeVersionFamily").is_some_and(|family| !matches!(family, "1.19" | "2.0")) {
        return Err(bad().with_field("nodeVersionFamily", "지원하는 노드 버전 계열을 입력하세요."));
    }
    let operation = name.strip_prefix("node.").unwrap();
    let root = format!("/nodes/{}", views::segment(node_id));
    let id = if operation == "rollbackNodeSnapshot" {
        form.args.get(1).map(String::as_str).unwrap_or("")
    } else {
        form.get("id").unwrap_or("").trim()
    };
    let resource = if operation.contains("Upstream") {
        "upstreams"
    } else if operation.contains("Server") {
        "servers"
    } else if operation.contains("Stream") {
        "streams"
    } else if operation.contains("Certificate") || operation == "submitNodeDnsChallenge" {
        "certificates"
    } else if operation == "rollbackNodeSnapshot" {
        "history"
    } else {
        "apply"
    };
    let suffix = match resource {
        "upstreams" => "reverse-proxy/upstreams",
        "servers" => "reverse-proxy",
        "streams" => "stream",
        r => r,
    };
    let mut c = Command {
        method: Method::POST,
        path: format!("/api/v1/{resource}"),
        action: Action::ConfigWrite,
        audit: "",
        detail: json!({}),
        timeout: DEFAULT_TIMEOUT,
        body: None,
        base: format!("{root}/{suffix}"),
        retry: String::new(),
        id: id.into(),
        envelope: None,
        redirect: false,
        title: None,
        ignored_fields: Vec::new(),
    };
    let creating = operation.starts_with("create") || operation == "importNodeCertificate";
    if !creating && resource != "apply" && (id.is_empty() || matches!(id, "." | "..")) {
        let field = if operation == "rollbackNodeSnapshot" { "_apiArgs[1]" } else { "id" };
        return Err(bad().with_field(field, "대상 ID를 입력하세요."));
    }
    let singular = match resource {
        "upstreams" => "upstream",
        "servers" => "server",
        "streams" => "stream",
        "certificates" => "certificate",
        _ => "",
    };
    if !id.is_empty() {
        c.detail[format!("{singular}Id")] = json!(id);
    }
    let is_edit = operation.starts_with("update");
    if creating || is_edit {
        c.body = Some(match resource {
            "upstreams" => crate::control::resources::form_body(
                crate::control::resources::Resource::Upstream,
                form,
            )?,
            "servers" => crate::control::resources::form_body(
                crate::control::resources::Resource::Server,
                form,
            )?,
            "streams" => crate::control::resources::form_body(
                crate::control::resources::Resource::Stream,
                form,
            )?,
            _ => {
                let body = crate::certificates::service::form_input(form);
                crate::certificates::service::node_automation(&body)?;
                body
            }
        });
        c.redirect = true;
        if creating {
            c.envelope = Some(singular);
        } else {
            c.method = Method::PATCH;
        }
    }
    if !creating && resource != "apply" {
        c.path.push('/');
        c.path.push_str(&views::segment(id));
    }
    c.retry = if creating {
        format!("{}/new", c.base)
    } else if is_edit {
        format!("{}/{}/edit", c.base, views::segment(id))
    } else {
        format!("{}/{}", c.base, views::segment(id))
    };
    c.audit = match operation {
        "createNodeUpstream" => "upstream:create",
        "updateNodeUpstream" => "upstream:update",
        "deleteNodeUpstream" => "upstream:delete",
        "createNodeServer" => "server:create",
        "updateNodeServer" | "patchNodeServer" => "server:update",
        "deleteNodeServer" => "server:delete",
        "toggleNodeServer" => "server:toggle",
        "createNodeStream" => "stream:create",
        "updateNodeStream" => "stream:update",
        "deleteNodeStream" => "stream:delete",
        "toggleNodeStream" => "stream:toggle",
        "createNodeCertificate" => "cert:create",
        "updateNodeCertificate" => "cert:update",
        "deleteNodeCertificate" => "cert:delete",
        "retryNodeCertificate" => "cert:retry",
        "renewNodeCertificate" => "cert:renew",
        "renewDnsNodeCertificate" => "cert:renew-dns",
        "submitNodeDnsChallenge" => "cert:dns-submit",
        "importNodeCertificate" => "cert:import",
        "replaceNodeCertificate" => "cert:replace",
        "applyNodeConfig" => "apply",
        "rollbackNodeSnapshot" => "rollback",
        _ => return Err(ApiError::not_found()),
    };
    if operation.starts_with("delete") {
        c.method = Method::DELETE;
        c.redirect = true;
    }
    if operation.starts_with("toggle") {
        c.path.push_str("/toggle");
    }
    match operation {
        "patchNodeServer" => {
            let (body, ignored) = patch_server_form(form)?;
            c.method = Method::PATCH;
            c.path.push_str("/fields");
            c.ignored_fields = ignored;
            c.body = Some(body);
        }
        "applyNodeConfig" => {
            c.action = Action::NginxReload;
            c.timeout = CONFIG_APPLY_TIMEOUT;
            let default = format!("{root}/reverse-proxy");
            let base = form.args.get(1).map(String::as_str).unwrap_or(&default);
            if base != default && base != format!("{root}/stream") {
                return Err(bad().with_field("_apiArgs[1]", "이 노드의 리버스 프록시 또는 스트림 목록 경로를 입력하세요."));
            }
            c.base = base.into();
            c.retry = c.base.clone();
        }
        "rollbackNodeSnapshot" => {
            c.action = Action::NginxReload;
            c.timeout = CONFIG_APPLY_TIMEOUT;
            c.path.push_str("/rollback");
            c.detail = json!({"snapshotId":id});
            c.retry = c.base.clone();
        }
        "retryNodeCertificate" => c.path.push_str("/retry"),
        "renewNodeCertificate" => {
            c.path.push_str("/renew");
            c.action = Action::NginxReload;
            c.timeout = RENEW_TIMEOUT;
            c.title = Some("인증서 갱신 실패");
        }
        "renewDnsNodeCertificate" => {
            c.path.push_str("/renew-dns");
            c.action = Action::NginxReload;
            c.title = Some("인증서 갱신 시작 실패");
        }
        "createNodeCertificate" | "updateNodeCertificate" => c.timeout = APPLY_TIMEOUT,
        "submitNodeDnsChallenge" => {
            c.timeout = APPLY_TIMEOUT;
            c.path.push_str("/dns-challenge");
            c.title = Some("TXT 검증 시작 실패");
        }
        "importNodeCertificate" => {
            c.path.push_str("/import");
            c.retry = format!("{}/import", c.base);
            c.body = Some(
                json!({"certPem":form.get("certPem").unwrap_or(""),"keyPem":form.get("keyPem").unwrap_or("")}),
            );
        }
        "replaceNodeCertificate" => {
            c.path.push_str("/replace");
            c.action = Action::NginxReload;
            // Saved first, then applied: the answer that it was not applied has no other reader.
            c.timeout = CONFIG_APPLY_TIMEOUT;
            c.redirect = true;
            c.retry = format!("{}/{}/replace", c.base, views::segment(id));
            c.title = Some("인증서 교체 결과");
            c.body = Some(
                json!({"certPem":form.get("certPem").unwrap_or(""),"keyPem":form.get("keyPem").unwrap_or("")}),
            );
        }
        _ => {}
    }
    if matches!(operation, "createNodeCertificate" | "retryNodeCertificate" | "renewNodeCertificate")
        && crate::certificates::service::form_dns_skip(form)? {
        c.body.get_or_insert_with(|| json!({}))["skipDnsCheck"] = json!(true);
    }
    if operation != "patchNodeServer" && let Some(body) = c.body.as_mut() {
        // Browser number inputs become JSON numbers on the gateway wire, including old nodes.
        for key in ["listen"] {
            if let Some(raw) = body[key].as_str() {
                body[key] = number(raw);
            }
        }
        if resource == "servers" {
            if body["targetMode"] != "locations" {
                body["targetMode"] = json!("single");
            }
            if let Some(raw) = body["tls"]["tlsPort"].as_str() {
                body["tls"]["tlsPort"] = number(raw);
            }
            if body["certificateId"]
                .as_str()
                .is_none_or(|s| s.trim().is_empty())
            {
                if let Some(value) = body["tls"]["tlsOptions"].get("http2") {
                    if !value.is_boolean() {
                        return Err(crate::control::resources::field_error("http2", "HTTP/2 설정은 true 또는 false여야 합니다."));
                    }
                    if value == true {
                        return Err(crate::control::resources::field_error("http2", "HTTP/2를 사용하려면 인증서를 선택하세요."));
                    }
                }
                body["certificateId"] = Value::Null;
                body["tls"] = Value::Null;
            }
        }
        for key in [
            "name",
            "serverName",
            "proxyPass",
            "upstreamId",
            "certificateId",
        ] {
            if let Some(s) = body[key].as_str() {
                body[key] = json!(s.trim());
            }
        }
        for key in ["servers", "domains"] {
            if let Some(values) = body[key].as_array() {
                body[key] = json!(
                    values
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                );
            }
        }
    }
    if let Some(body) = &c.body {
        let keys: &[&str] = match operation {
            "createNodeUpstream" | "updateNodeUpstream" => &["name"],
            "createNodeServer" => &["serverName", "listen"],
            "updateNodeServer" => &["serverName"],
            "createNodeStream" | "updateNodeStream" => &["listen", "protocol"],
            "createNodeCertificate" => &["domains", "staging", "challengeType"],
            "updateNodeCertificate" => &["domains", "challengeType"],
            _ => &[],
        };
        for key in keys {
            c.detail[*key] = body[*key].clone();
        }
    }
    Ok(c)
}
fn number(raw: &str) -> Value {
    let raw = raw.trim();
    if raw.is_empty() {
        json!(0)
    } else {
        raw.parse::<f64>()
            .ok()
            .and_then(serde_json::Number::from_f64)
            .map(Value::Number)
            .unwrap_or(Value::Null)
    }
}
async fn bookkeeping(
    state: &AppState,
    access: &service::NodeAccess,
    actor: &crate::contracts::Actor,
    audit: &str,
    mut detail: Value,
    result: &NodeResult,
    skip_validation: bool,
) {
    if service::record_probe(state, &access.node.id, result)
        .await
        .is_err()
    {
        eprintln!("[nodes] probe write failed");
    }
    if skip_validation
        && matches!(
            result,
            NodeResult::Failure {
                kind: FailureKind::Validation,
                ..
            }
        )
    {
        return;
    }
    detail["ok"] = json!(result.is_ok());
    if service::audit_node(state, &access.node, audit, actor, detail)
        .await
        .is_err()
    {
        eprintln!("[nodes] audit write failed");
    }
}
/// The node sends this sentence only when its operation record proves that nothing was written.
fn preparation_time_over(result: &NodeResult) -> bool {
    result.code() == Some("config_busy")
        && matches!(result, NodeResult::Failure { message, .. } if message.starts_with(PREPARATION_TIME_OVER))
}
/// What the gateway knows about a failed command, for the words of the page. What provably did not happen comes first.
fn known_outcome(sent: bool, applies: bool, result: &NodeResult) -> Option<&'static str> {
    if result.is_ok() {
        None
    } else if !sent {
        // The node was asked first and the request itself never left.
        Some("not_sent")
    } else if applies && preparation_time_over(result) {
        Some("not_started")
    } else if result.code() == Some("apply_unconfirmed") {
        // The node took the command and does not know its end either.
        Some("unconfirmed")
    } else {
        None
    }
}
fn form_failure(node: &str, c: &Command, failure: NodeResult, detailed: bool) -> Value {
    let mut result = form_failure_body(node, c, &failure);
    if detailed && let Some(code) = failure.code() {
        result["code"] = json!(code);
    }
    result
}

fn form_failure_body(node: &str, c: &Command, failure: &NodeResult) -> Value {
    if let NodeResult::Failure {
        kind,
        message,
        field_errors,
        ..
    } = failure
        && (matches!(kind, FailureKind::Validation) || field_errors.is_some())
    {
        if c.audit == "apply" {
            return form_failure_body(
                node,
                c,
                &NodeResult::failure(FailureKind::NodeError, message, None),
            );
        }
        return json!({"ok":false,"error":message,"fieldErrors":field_errors});
    }
    let error = match failure {
        NodeResult::Failure { message, .. } => message.as_str(),
        _ => "노드가 예상과 다른 응답을 보냈습니다.",
    };
    let mut result = views::failed(node, &c.retry, &c.base, failure.clone(), None);
    result["error"] = json!(error);
    if let Some(title) = c.title {
        result["nodeError"]["domainFailureTitle"] = json!(title);
    }
    result
}
pub fn check_form_version(name: &str, input: &FormInput, previous: Option<&str>, current: Option<&str>) -> Result<(), NodeResult> {
    let replacement = matches!(name, "node.updateNodeServer" | "node.updateNodeStream" | "node.updateNodeUpstream");
    let legacy = |version: Option<&str>| version.and_then(crate::auth::node_version::parse_semver)
        .is_some_and(|v| (v.major, v.minor) == (1, 19));
    let modern = current.and_then(crate::auth::node_version::parse_semver).is_some_and(|v| v.major >= 2);
    if replacement && modern && (input.get("nodeVersionFamily") == Some("1.19")
        || (input.get("nodeVersionFamily").is_none() && legacy(previous))) {
        return Err(NodeResult::failure(FailureKind::Conflict,
            "노드가 2.0으로 업데이트됐습니다. 새로고침한 뒤 다시 저장하세요.", current.map(str::to_owned)));
    }
    Ok(())
}

pub fn supports_http2(version: Option<&str>) -> bool {
    version.and_then(crate::auth::node_version::parse_semver)
        .is_some_and(|v| v.major >= 2 && (v.major > 2 || v.minor >= 1))
}
fn http2_requested(name: &str, body: Option<&Value>) -> bool {
    matches!(name, "node.createNodeServer" | "node.updateNodeServer")
        && body.is_some_and(|b| b["tls"]["tlsOptions"]["http2"] == true)
}
pub fn check_http2_capability(name: &str, body: Option<&mut Value>, version: Option<&str>) -> Result<(), NodeResult> {
    if !matches!(name, "node.createNodeServer" | "node.updateNodeServer") { return Ok(()); }
    let Some(body) = body else { return Ok(()); };
    if body["tls"]["tlsOptions"].get("http2").is_some_and(|value| !value.is_boolean()) {
        let message = "HTTP/2 설정은 true 또는 false여야 합니다.";
        return Err(NodeResult::Failure { ok:false, kind:FailureKind::Validation, code:None, message:message.into(), node_version:version.map(str::to_owned), field_errors:Some(BTreeMap::from([("http2".into(), message.into())])) });
    }
    if !supports_http2(version) {
        if body["tls"]["tlsOptions"]["http2"] == true {
            // The form shows the same sentence under the switch before the save.
            let current = version.filter(|v| crate::auth::node_version::parse_semver(v).is_some())
                .map(|v| format!(" 이 노드는 {v}입니다.")).unwrap_or_default();
            let message = format!("2.1 이상에서 쓸 수 있습니다.{current}");
            return Err(NodeResult::Failure { ok:false, kind:FailureKind::Conflict, code:None, message:message.clone(), node_version:version.map(str::to_owned), field_errors:Some(BTreeMap::from([("http2".into(), message)])) });
        }
    }
    // Canonical off also stays safe if a cached node version is stale.
    if body["tls"]["tlsOptions"]["http2"] == false {
        if let Some(options) = body["tls"].get_mut("tlsOptions").and_then(Value::as_object_mut) { options.remove("http2"); }
    }
    Ok(())
}

fn form_arity(name: &str) -> &'static [usize] {
    match name {
        "node.applyNodeConfig" => &[1, 2],
        "node.rollbackNodeSnapshot" => &[2],
        _ => &[1],
    }
}

fn check_patch_capability(version: Option<&str>) -> Result<(), NodeResult> {
    if version.and_then(crate::auth::node_version::parse_semver)
        .is_some_and(|version| version.major > 2 || (version.major == 2 && version.minor >= 3))
    {
        return Ok(());
    }
    Err(NodeResult::failure(FailureKind::Conflict,
        "부분 수정은 노드를 2.3 이상으로 업데이트한 뒤 사용할 수 있습니다.", version.map(str::to_owned)))
}

/// Cloudflare's text in a node's refusal stays out of the answer; the log keeps it without the token.
fn plain_certificate_refusal(node: &str, body: Option<&Value>, result: &mut NodeResult) {
    let Some(body) = body.filter(|body| matches!(crate::certificates::service::node_automation(body), Ok(true))) else {
        return;
    };
    let NodeResult::Failure { kind: FailureKind::Validation, message, field_errors, .. } = result else {
        return;
    };
    // The node answers with the names trimmed and in lower case.
    let domains: Vec<String> = body["domains"].as_array().into_iter().flatten().filter_map(Value::as_str)
        .map(|name| name.trim().to_lowercase()).collect();
    let domains: Vec<&str> = domains.iter().map(String::as_str).collect();
    let shown = crate::certificates::service::node_refusal(message, &domains);
    if shown != *message {
        let said = crate::certificates::service::log_text(message, body["dnsToken"].as_str().unwrap_or(""));
        eprintln!("[nodes] certificate save refused: node={node} {said}");
        *message = shown;
    }
    if let Some(text) = field_errors.as_mut().and_then(|fields| fields.get_mut("dnsToken")) {
        *text = crate::certificates::service::node_refusal(text, &domains);
    }
}

fn check_certificate_dns_skip(requested: bool, version: Option<&str>) -> Result<(), NodeResult> {
    let supported = version.and_then(crate::auth::node_version::parse_semver)
        .is_some_and(|v| (v.major, v.minor) >= (2, 3));
    if requested && !supported {
        return Err(NodeResult::failure(FailureKind::Conflict,
            "이 노드는 발급 전 DNS 확인을 하지 않으므로 건너뛰기가 필요 없습니다. 건너뛰기 없이 다시 시도하세요.",
            version.map(str::to_owned)));
    }
    Ok(())
}

async fn form(
    State(state): State<AppState>,
    Extension(ctx): Extension<RequestContext>,
    request: Request,
) -> Result<Json<FormResult>, ApiError> {
    let session = principal::require_user(
        &state,
        request.headers(),
        &ctx,
        None,
        TwoFactorGate::Enforce, crate::auth::principal::Use::SessionOrToken)
    .await?;
    session.check_origin(request.headers(), &ctx)?;
    let name = request
        .uri()
        .path()
        .rsplit('/')
        .next()
        .unwrap_or("")
        .to_owned();
    let partial = name == "node.patchNodeServer";
    let detailed = session.is_token() || partial;
    let input = read_control_form(request, detailed).await?;
    let arity = form_arity(&name);
    if !arity.contains(&input.args.len()) {
        return Err(form_arity_error(bad(), &name, arity, detailed));
    }
    let node = &input.args[0];
    if node.is_empty() {
        return Err(if detailed { bad().with_field("_apiArgs[0]", "노드 ID를 입력하세요.") } else { bad() });
    }
    let mut c = match command(&name, node, &input) {
        Ok(c) => c,
        Err(mut e) if e.status == StatusCode::BAD_REQUEST => {
            if !detailed && e.message == bad().message {
                e.field_errors = None;
            }
            let mut result = json!({"ok":false,"error":e.message,"fieldErrors":e.field_errors});
            if detailed {
                result["code"] = json!(e.code);
            }
            return Ok(Json(FormResult { result: Some(result), ..Default::default() }));
        }
        Err(e) => return Err(e),
    };
    let mut access = match service::resolve(&state, &session, node, c.action).await {
        Ok(a) => a,
        Err(e) if e.status == StatusCode::FORBIDDEN && !session.is_token() => {
            let failure = NodeResult::failure(
                FailureKind::Forbidden,
                "이 작업을 수행할 권한이 없습니다.",
                None,
            );
            return Ok(Json(FormResult {
                result: Some(if name == "node.rollbackNodeSnapshot" {
                    serde_json::to_value(failure).unwrap()
                } else {
                    form_failure(node, &c, failure, detailed)
                }),
                ..Default::default()
            }));
        }
        Err(e) => return Err(e),
    };
    if matches!(name.as_str(), "node.rollbackNodeSnapshot" | "node.replaceNodeCertificate") { service::resolve(&state, &session, node, Action::ConfigWrite).await?; }
    let started = std::time::Instant::now();
    let previous_version = access.target.node_version.clone();
    let requested_http2 = http2_requested(&name, c.body.as_ref());
    let requested_dns_skip = c.body.as_ref().is_some_and(|body| body["skipDnsCheck"] == true);
    let prepared = if requested_http2 || partial || requested_dns_skip { service::probe_access(&state, &mut access).await }
        else { service::prepare_access(&state, &mut access, true).await };
    let prepared = prepared.map_err(|mut failure| {
        if requested_http2 {
            if let NodeResult::Failure { kind, node_version, field_errors, message, .. } = &mut failure {
                if matches!(kind, FailureKind::NodeError | FailureKind::TooOld | FailureKind::VersionMismatch)
                    && !supports_http2(node_version.as_deref()) {
                    *field_errors = Some(BTreeMap::from([("http2".into(), message.clone())]));
                }
            }
        }
        failure
    });
    let prepared = prepared.and_then(|_| check_form_version(&name, &input, previous_version.as_deref(), access.target.node_version.as_deref()))
        .and_then(|_| check_http2_capability(&name, c.body.as_mut(), access.target.node_version.as_deref()))
        .and_then(|_| if partial { check_patch_capability(access.target.node_version.as_deref()) } else { Ok(()) })
        .and_then(|_| check_certificate_dns_skip(requested_dns_skip, access.target.node_version.as_deref()));
    let sent = prepared.is_ok();
    let mut result = match prepared {
        Err(failure) => failure,
        Ok(()) => state.node_http.call(
            &state.secrets, &access.target, c.method.clone(), &c.path, c.body.as_ref(),
            c.timeout.saturating_sub(started.elapsed()),
        ).await,
    };
    if sent && matches!(name.as_str(), "node.createNodeCertificate" | "node.updateNodeCertificate") {
        plain_certificate_refusal(&access.node.id, c.body.as_ref(), &mut result);
    }
    if requested_http2 {
        if let NodeResult::Success { value, node_version, .. } = &result {
            if !supports_http2(node_version.as_deref()) || value["server"]["config"]["tlsOptions"]["http2"] != true {
                result = NodeResult::failure(FailureKind::Conflict,
                    "노드가 저장 중에 바뀌었거나 HTTP/2 설정을 확인하지 못했습니다. 다른 설정은 저장됐을 수 있습니다. 새로고침한 뒤 확인하세요.", node_version.clone());
            }
        }
    }
    if sent {
        bookkeeping(
            &state,
            &access,
            &session.actor(&ctx),
            c.audit,
            c.detail.clone(),
            &result,
            true,
        )
        .await;
    }
    if name == "node.replaceNodeCertificate" {
        if result.code() != Some("apply_failed") {
            c.title = Some("인증서 교체 실패");
        } else if let NodeResult::Failure { message, .. } = &mut result
            && let Some(told) = replacement_not_applied(message)
        {
            *message = told;
        }
        if sent && let NodeResult::Failure { kind: FailureKind::Unreachable, message, .. } = &mut result {
            message.push_str(" 교체 결과를 확인하지 못했습니다. 인증서 상세에서 확인하세요.");
        }
    }
    if name == "node.rollbackNodeSnapshot" {
        let mut serialized = json!(result);
        if detailed && let Some(code) = result.code() {
            serialized["code"] = json!(code);
        }
        if let Some(outcome) = known_outcome(sent, true, &result) {
            serialized["outcome"] = json!(outcome);
        }
        return Ok(Json(FormResult {
            result: Some(serialized),
            refresh: Some(true),
            ..Default::default()
        }));
    }
    // A renewal without a result answers with a conflict and sends the reader to the page they are on.
    // An apply that reached the node may have changed it, unless the node says that it never started.
    let refresh = result.is_ok() || (name == "node.renewNodeCertificate"
        && matches!(result, NodeResult::Failure { kind: FailureKind::DomainFailure | FailureKind::Conflict, .. }))
        || (name == "node.applyNodeConfig" && sent && !preparation_time_over(&result));
    let mut output = FormResult {
        refresh: refresh.then_some(true),
        ..Default::default()
    };
    let NodeResult::Success { value, .. } = result else {
        let outcome = known_outcome(sent, name == "node.applyNodeConfig", &result);
        let mut failed = form_failure(node, &c, result, detailed);
        // Refused fields have no `nodeError` to carry it.
        if let Some(outcome) = outcome
            && let Some(context) = failed.get_mut("nodeError").and_then(Value::as_object_mut)
        {
            context.insert("outcome".into(), json!(outcome));
        }
        output.result = Some(failed);
        return Ok(Json(output));
    };
    let unexpected = || {
        form_failure(
            node,
            &c,
            NodeResult::failure(
                FailureKind::NodeError,
                "노드가 예상과 다른 응답을 보냈습니다.",
                None,
            ),
            detailed,
        )
    };
    if partial {
        let row = &value["server"];
        if row["id"] == c.id && row["version"].as_str().is_some_and(|version| !version.is_empty()) {
            output.result = Some(server_patch::success(row, c.ignored_fields));
            output.redirect_to = Some(format!("{}/{}", c.base, views::segment(&c.id)));
        } else {
            output.refresh = None;
            output.result = Some(unexpected());
        }
    } else if let Some(envelope) = c.envelope {
        if let Some(id) = value[envelope]["id"]
            .as_str()
            .filter(|v| !v.is_empty() && !matches!(*v, "." | ".."))
        {
            output.redirect_to = Some(format!("{}/{}", c.base, views::segment(id)));
        } else {
            output.refresh = None;
            output.result = Some(unexpected());
        }
    } else if name == "node.applyNodeConfig" {
        output.result = Some(if let Some(text) = value["output"].as_str() {
            json!({"ok":true,"output":text})
        } else {
            unexpected()
        });
    } else if name == "node.submitNodeDnsChallenge" {
        output.result = Some(if value["submitted"] == true {
            json!({"ok":true})
        } else if value["notPropagated"] == true
            && value["pending"]
                .as_array()
                .is_some_and(|a| a.iter().all(Value::is_string))
        {
            let names = value["pending"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap())
                .collect::<Vec<_>>()
                .join(", ");
            json!({"ok":false,"notPropagated":true,"pending":value["pending"],"error":format!("아직 TXT 레코드가 보이지 않습니다: {names} — 전파를 기다린 뒤 다시 확인하세요.")})
        } else {
            unexpected()
        });
    } else if name == "node.replaceNodeCertificate" {
        if let Some(names) = value["uncovered"]
            .as_array()
            .filter(|a| a.iter().all(Value::is_string))
        {
            let names = names
                .iter()
                .map(|v| v.as_str().unwrap())
                .collect::<Vec<_>>()
                .join(",");
            output.redirect_to = Some(format!(
                "{}/{}{}",
                c.base,
                views::segment(&c.id),
                if names.is_empty() {
                    String::new()
                } else {
                    format!("?uncovered={}", views::segment(&names))
                }
            ));
        } else {
            output.result = Some(unexpected());
        }
    } else if c.redirect {
        output.redirect_to = Some(if c.method == Method::DELETE {
            c.base.clone()
        } else {
            format!("{}/{}", c.base, views::segment(&c.id))
        });
    } else {
        output.result = Some(json!({"ok":true}));
    }
    // Same answer as the gateway's own save. Without it the form keeps its last state as if the save had failed.
    if output.redirect_to.is_some() && matches!(name.as_str(),
        "node.createNodeServer" | "node.updateNodeServer" | "node.createNodeStream" | "node.updateNodeStream"
        | "node.createNodeUpstream" | "node.updateNodeUpstream") {
        output.result = Some(json!({"ok":true}));
    }
    Ok(Json(output))
}

#[cfg(test)]
mod certificate_refusal_tests {
    use super::*;

    #[test]
    fn a_node_refusal_loses_the_providers_text_only_for_a_cloudflare_save() {
        let old = "Cloudflare 토큰 확인 실패 — Invalid access token (code 9109) (토큰이 유효한지, Zone:DNS:Edit + Zone:Zone:Read 권한이 있는지 확인하세요)";
        for (provider, status, shown) in [
            ("cloudflare", 400, "Cloudflare가 요청을 거부했습니다. 토큰과 권한을 확인하세요."),
            ("", 400, old),
            ("cloudflare", 409, old),
        ] {
            let body = json!({"challengeType":"dns-01","dnsProvider":provider,"dnsToken":"token","domains":["example.com"]});
            let answer = json!({"error":{"code":"validation_failed","message":old,"fieldErrors":{"dnsToken":old}}});
            let mut result = super::super::client::classify_response(status, Some("2.3.0".into()), answer);
            plain_certificate_refusal("node", Some(&body), &mut result);
            let NodeResult::Failure { message, field_errors, .. } = result else { panic!("a refusal") };
            assert_eq!(message, shown);
            if status == 400 {
                assert_eq!(field_errors.unwrap()["dnsToken"], shown);
            }
        }
    }

    #[test]
    fn a_domain_typed_with_spaces_or_capitals_keeps_the_zone_sentence() {
        let zone = "Cloudflare에서 도메인을 찾지 못했습니다: shop.example.com. 이 도메인이 Cloudflare 네임서버를 쓰는지, 토큰이 이 도메인에 접근할 수 있는지 확인하세요.";
        let old = "Cloudflare 토큰 확인 실패 — _acme-challenge.shop.example.com 에 해당하는 Cloudflare zone 을 찾지 못했습니다";
        for typed in ["shop.example.com ", " Shop.Example.com", "\t*.shop.example.com"] {
            for sent in [zone, old] {
                let body = json!({"challengeType":"dns-01","dnsProvider":"cloudflare","dnsToken":"token","domains":["other.example.com", typed]});
                let answer = json!({"error":{"code":"validation_failed","message":sent,"fieldErrors":{"dnsToken":sent}}});
                let mut result = super::super::client::classify_response(400, Some("2.3.0".into()), answer);
                plain_certificate_refusal("node", Some(&body), &mut result);
                let NodeResult::Failure { message, .. } = result else { panic!("a refusal") };
                assert_eq!(message, zone, "{typed:?}");
            }
        }
    }
}
