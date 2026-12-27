//! Authenticated apply/history commands and read-only history presentation.
use super::{model::{ApplyResult,NotStarted,RollbackKind,RollbackResult},pending,rendered_diff};
use crate::{
    auth::{
        principal::{
            UserPrincipal, TwoFactorGate, db_unavailable, require_gateway, require_user,
        },
        rbac::Action,
    },
    contracts::{Actor, FormResult},
    error::ApiError,
    http_policy::{form_arity_error, read_control_form},
    request_context::RequestContext,
    state::AppState,
};
use axum::{
    Extension, Json, Router,
    extract::{Path, Request, State},
    http::StatusCode,
    routing::{get, post},
};
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub const FORM_IDS: &[&str] = &["apply.applyConfig", "history.rollback"];
pub fn router() -> Router<AppState> {
    let mut router = Router::new()
        .route("/api/v1/status", get(node_status))
        .route("/api/v1/pending", get(node_pending))
        .route("/api/v1/pending/rendered-diff", get(node_rendered_diff))
        .route("/api/v1/apply", post(node_apply))
        .route("/api/v1/history", get(node_history))
        .route("/api/v1/history/{id}", get(node_detail))
        .route("/api/v1/history/{id}/rollback", post(node_rollback));
    for command in FORM_IDS {
        router = router.route(&format!("/api/ui/v1/forms/{command}"), post(form));
    }
    router
}
fn internal(error: anyhow::Error) -> ApiError {
    eprintln!("[nginx-operation] {error:#}");
    ApiError::internal()
}
fn publisher_error(error: anyhow::Error) -> ApiError {
    use crate::publisher_client::ClientError;
    match error.downcast_ref::<ClientError>() {
        Some(ClientError::Busy) => ApiError::config_busy(error.to_string()),
        Some(ClientError::Unavailable { .. }) => ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "publisher_unavailable", "설정 적용 서비스가 아직 준비되지 않았습니다. 잠시 후 다시 시도하세요."),
        Some(ClientError::Unconfirmed { .. }) => ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "apply_unconfirmed", "설정 적용 결과를 아직 확인하지 못했습니다. 적용 기록에서 결과를 확인한 뒤 필요하면 다시 시도하세요."),
        _ => internal(error),
    }
}
async fn node_status(
    State(state): State<AppState>,
    Extension(ctx): Extension<RequestContext>,
    request: Request,
) -> Result<Json<Value>, ApiError> {
    require_gateway(&state, request.headers(), &ctx, &[Action::ConfigRead]).await?;
    let counts = {
        let client = state.db.get().await.map_err(|_| db_unavailable())?;
        let cutoff = chrono::Utc::now() + chrono::Duration::days(30);
        let row = client.query_one("SELECT (SELECT count(*) FROM nginx_servers), (SELECT count(*) FROM nginx_streams), (SELECT count(*) FROM upstreams), (SELECT count(*) FROM certificates), (SELECT count(*) FROM certificates WHERE expires_at <= $1)", &[&cutoff]).await.map_err(|_|db_unavailable())?;
        (
            row.get::<_, i64>(0),
            row.get::<_, i64>(1),
            row.get::<_, i64>(2),
            row.get::<_, i64>(3),
            row.get::<_, i64>(4),
        )
    };
    // Release the pool connection before pending obtains one (pool size may be one).
    let pending = pending::status(&state).await?;
    let nginx = match crate::publisher_client::validate_live(&state).await {
        Ok(crate::publisher_client::LiveValidation::Checked { ok, output }) => json!({"configOk":ok,"output":output}),
        Ok(crate::publisher_client::LiveValidation::Busy) => return Err(ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "nginx_busy", "설정 적용 중이거나 재시작 점검 중입니다. 잠시 후 새로고침하세요.")),
        Err(_) => return Err(ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "publisher_unavailable", "설정 적용 서비스가 아직 준비되지 않았습니다. 잠시 후 다시 시도하세요.")),
    };
    Ok(Json(
        json!({"semver":state.config.version,"counts":{"servers":counts.0,"streams":counts.1,"upstreams":counts.2},"certificates":{"total":counts.3,"expiringSoon":counts.4},"pending":{"count":pending.count,"hasBaseline":pending.has_baseline},"nginx":nginx}),
    ))
}
/// 「적용」, also after a save and for a gateway. Every way to it is here.
async fn apply_saved(state: &AppState, actor: &Actor, label: Option<&str>) -> Result<ApplyResult, ApiError> {
    let result = crate::publisher_client::apply_saved(state, actor, label).await.map_err(publisher_error)?;
    nginx_answered(state, &result).await;
    Ok(result)
}
/// A rollback from the page or for a gateway.
async fn rollback_snapshot(state: &AppState, id: &str, actor: &Actor) -> Result<RollbackResult, ApiError> {
    let result = crate::publisher_client::rollback_snapshot(state, id, actor).await.map_err(publisher_error)?;
    nginx_answered(state, &result.result).await;
    Ok(result)
}
/// nginx that took this configuration may take a certificate it refused before. That never changes
/// the answer of the apply.
async fn nginx_answered(state: &AppState, result: &ApplyResult) {
    if !result.ok {
        return;
    }
    if let Err(error) = crate::certificates::jobs::retry_refused(state, true).await {
        eprintln!("[nginx-operation] refused certificate deployments keep their time: {error:#}");
    }
}
fn applied_response(result: ApplyResult) -> Result<Json<Value>, ApiError> {
    // For the gateway this is the same as waiting behind another apply: nothing was applied, send it again.
    if result.not_started == Some(NotStarted::Timeout) {
        return Err(ApiError::config_busy(result.output));
    }
    if !result.ok {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "apply_failed",
            result.output,
        ));
    }
    Ok(Json(json!({"ok":true,"output":result.output})))
}
async fn node_pending(
    State(state): State<AppState>,
    Extension(ctx): Extension<RequestContext>,
    request: Request,
) -> Result<Json<pending::PendingStatus>, ApiError> {
    require_gateway(&state, request.headers(), &ctx, &[Action::ConfigRead]).await?;
    Ok(Json(pending::status(&state).await?))
}
async fn node_rendered_diff(
    State(state): State<AppState>,
    Extension(ctx): Extension<RequestContext>,
    request: Request,
) -> Result<Json<Value>, ApiError> {
    require_gateway(&state, request.headers(), &ctx, &[Action::ConfigRead]).await?;
    Ok(Json(rendered_diff::read(&state).await?))
}
async fn node_apply(
    State(state): State<AppState>,
    Extension(ctx): Extension<RequestContext>,
    request: Request,
) -> Result<Json<Value>, ApiError> {
    let caller = require_gateway(&state, request.headers(), &ctx, &[Action::NginxReload]).await?;
    let actor = caller.actor(&ctx);
    let label = format!("apply via {}", actor.label.as_deref().unwrap_or("null"));
    let result = apply_saved(&state, &actor, Some(&label)).await?;
    applied_response(result)
}
fn iso(time: chrono::DateTime<chrono::Utc>) -> String {
    time.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}
pub async fn history_list(state: &AppState) -> Result<Vec<Value>, ApiError> {
    let client = state.db.get().await.map_err(|_| db_unavailable())?;
    let rows=client.query("SELECT id,created_at,label,actor_id FROM config_snapshots ORDER BY created_at DESC,id DESC LIMIT 100",&[]).await.map_err(|_|db_unavailable())?;
    Ok(rows.into_iter().map(|r|json!({"id":r.get::<_,String>(0),"createdAt":iso(r.get(1)),"label":r.get::<_,Option<String>>(2),"actorId":r.get::<_,Option<String>>(3)})).collect())
}
async fn node_history(
    State(state): State<AppState>,
    Extension(ctx): Extension<RequestContext>,
    request: Request,
) -> Result<Json<Value>, ApiError> {
    require_gateway(&state, request.headers(), &ctx, &[Action::ConfigRead]).await?;
    Ok(Json(json!({"snapshots":history_list(&state).await?})))
}
pub async fn history_detail(state: &AppState, id: &str) -> Result<Value, ApiError> {
    let client = state.db.get().await.map_err(|_| db_unavailable())?;
    let row = client
        .query_opt(
            "SELECT id,created_at,label,actor_id,data FROM config_snapshots WHERE id=$1",
            &[&id],
        )
        .await
        .map_err(|_| db_unavailable())?
        .ok_or_else(ApiError::not_found)?;
    Ok(
        json!({"id":row.get::<_,String>(0),"createdAt":iso(row.get(1)),"label":row.get::<_,Option<String>>(2),"actorId":row.get::<_,Option<String>>(3),"data":row.get::<_,Value>(4)}),
    )
}
async fn node_detail(
    State(state): State<AppState>,
    Extension(ctx): Extension<RequestContext>,
    Path(id): Path<String>,
    request: Request,
) -> Result<Json<Value>, ApiError> {
    require_gateway(&state, request.headers(), &ctx, &[Action::ConfigRead]).await?;
    Ok(Json(json!({"snapshot":history_detail(&state,&id).await?})))
}
async fn node_rollback(
    State(state): State<AppState>,
    Extension(ctx): Extension<RequestContext>,
    Path(id): Path<String>,
    request: Request,
) -> Result<Json<Value>, ApiError> {
    let caller = require_gateway(
        &state,
        request.headers(),
        &ctx,
        &[Action::ConfigWrite, Action::NginxReload],
    )
    .await?;
    let result = rollback_snapshot(&state, &id, &caller.actor(&ctx)).await?;
    if matches!(result.kind, Some(RollbackKind::NotFound)) {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "not_found",
            result.result.output,
        ));
    }
    applied_response(result.result)
}
async fn form(
    State(state): State<AppState>,
    Extension(ctx): Extension<RequestContext>,
    request: Request,
) -> Result<Json<FormResult>, ApiError> {
    let command = request
        .uri()
        .path()
        .rsplit('/')
        .next()
        .unwrap_or("")
        .to_owned();
    let session = require_user(
        &state,
        request.headers(),
        &ctx,
        Some(Action::NginxReload),
        TwoFactorGate::Enforce, crate::auth::principal::Use::SessionOrToken)
    .await?;
    session.check_origin(request.headers(), &ctx)?;
    if command == "history.rollback" && !session.can(Action::ConfigWrite) {
        return Err(ApiError::forbidden());
    }
    let detailed = session.is_token();
    let input = read_control_form(request, detailed).await?;
    let invalid = || {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "bad_request",
            "잘못된 폼 인자입니다.",
        )
    };
    let result = match command.as_str() {
        "apply.applyConfig" => {
            if !input.args.is_empty() {
                return Err(form_arity_error(invalid(), &command, &[0], detailed));
            }
            json!(apply_saved(&state, &session.actor(&ctx), None).await?)
        }
        "history.rollback" => {
            if input.args.len() != 1 {
                return Err(form_arity_error(invalid(), &command, &[1], detailed));
            }
            if input.args[0].is_empty() {
                return Err(if detailed { invalid().with_field("_apiArgs[0]", "스냅샷 ID를 입력하세요.") } else { invalid() });
            }
            json!(rollback_snapshot(&state, &input.args[0], &session.actor(&ctx)).await?)
        }
        _ => return Err(ApiError::not_found()),
    };
    Ok(Json(FormResult {
        result: Some(result),
        refresh: Some(true),
        ..Default::default()
    }))
}

pub async fn view(
    state: &AppState,
    session: &UserPrincipal,
    path: &str,
    _query: &BTreeMap<String, String>,
) -> Result<Option<Value>, ApiError> {
    if path == rendered_diff::VIEW_PATH {
        if !session.can(Action::ConfigRead) {
            return Err(ApiError::forbidden());
        }
        return Ok(Some(rendered_diff::read(state).await?));
    }
    if path != "/history" && !path.starts_with("/history/") {
        return Ok(None);
    }
    if !session.can(Action::ConfigRead) {
        return Err(ApiError::forbidden());
    }
    let mut client = state.db.get().await.map_err(|_| db_unavailable())?;
    let tx = client
        .build_transaction()
        .isolation_level(tokio_postgres::IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()
        .await
        .map_err(|_| db_unavailable())?;
    if path == "/history" {
        let rows = tx
            .query(
                "SELECT s.id, s.created_at, s.label, u.email,
                        CASE WHEN jsonb_typeof(s.data->'upstreams') = 'array'
                             THEN jsonb_array_length(s.data->'upstreams') ELSE 0 END AS upstream_count,
                        CASE WHEN jsonb_typeof(s.data->'servers') = 'array'
                             THEN jsonb_array_length(s.data->'servers') ELSE 0 END AS server_count,
                        CASE WHEN jsonb_typeof(s.data->'streams') = 'array'
                             THEN jsonb_array_length(s.data->'streams') ELSE 0 END AS stream_count
                 FROM config_snapshots s LEFT JOIN users u ON u.id = s.actor_id
                 ORDER BY s.created_at DESC, s.id DESC LIMIT 50",
                &[],
            )
            .await
            .map_err(|_| db_unavailable())?;
        let items: Vec<Value> = rows
            .iter()
            .map(|r| json!({
                "id": r.get::<_, String>("id"),
                "iso": iso(r.get("created_at")),
                "label": r.get::<_, Option<String>>("label"),
                "actorEmail": r.get::<_, Option<String>>("email"),
                "upstreamCount": r.get::<_, i32>("upstream_count"),
                "serverCount": r.get::<_, i32>("server_count"),
                "streamCount": r.get::<_, i32>("stream_count")
            }))
            .collect();
        let last_cleanup = crate::retention::last_cleanup(&*tx, crate::retention::Collection::History).await.map_err(|_| db_unavailable())?;
        return Ok(Some(json!({"data":{"items":items,"showDetails":true,"lastCleanup":last_cleanup}})));
    }
    let id = path.strip_prefix("/history/").unwrap();
    if id.is_empty() || id.contains('/') {
        return Ok(None);
    }
    let row=tx.query_opt("SELECT s.id,s.created_at,s.label,s.data,u.email,s.actor_id FROM config_snapshots s LEFT JOIN users u ON u.id=s.actor_id WHERE s.id=$1",&[&id]).await.map_err(|_|db_unavailable())?.ok_or_else(ApiError::not_found)?;
    let created: chrono::DateTime<chrono::Utc> = row.get(1);
    let previous=tx.query_opt("SELECT data FROM config_snapshots WHERE (created_at,id)<($1,$2) ORDER BY created_at DESC,id DESC LIMIT 1",&[&created,&id]).await.map_err(|_|db_unavailable())?;
    let before = previous.map(|r| pending::snapshot_from_value(&r.get::<_, Value>(0)));
    let previous_pruned = before.is_none() && tx.query_one(
        "SELECT EXISTS (
            SELECT 1 FROM retention_state WHERE collection='history' AND (newest_deleted_at,newest_deleted_id) < ($1,$2)
        )", &[&created, &id],
    ).await.map_err(|_| db_unavailable())?.get::<_, bool>(0);
    let data = pending::snapshot_from_value(&row.get::<_, Value>(3));
    let diff = pending::diff_config(before.as_ref(), &data);
    let iso = iso(created);
    let snapshot = json!({"id":row.get::<_,String>(0),"createdAt":iso,"label":row.get::<_,Option<String>>(2),"data":row.get::<_,Value>(3),"actorEmail":row.get::<_,Option<String>>(4),"actorId":row.get::<_,Option<String>>(5)});
    tx.commit().await.map_err(|_| db_unavailable())?;
    Ok(Some(
        json!({"snapshot":snapshot,"upstreams":data.upstreams,"servers":data.servers,"streams":data.streams,"diff":diff,"isFirst":before.is_none()&&!previous_pruned,"previousPruned":previous_pruned,"canRollback":session.can(Action::ConfigWrite)&&session.can(Action::NginxReload),"iso":iso}),
    ))
}

#[cfg(test)]
pub(crate) mod publisher_caller_tests {
    use super::*;
    use crate::publisher_client::ClientError;

    #[test]
    fn publisher_admission_timeout_is_a_config_busy_503() {
        use axum::{http::header, response::IntoResponse};
        let error = publisher_error(ClientError::Busy.into());
        assert_eq!(error.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(error.code, "config_busy");
        assert_eq!(error.message, "설정 적용 대기가 30초를 넘었습니다. 잠시 후 다시 시도하세요.");
        assert_eq!(error.into_response().headers()[header::RETRY_AFTER], "1");
    }

    #[test]
    fn publisher_unavailable_is_a_retryable_503() {
        let result=publisher_error(anyhow::Error::new(ClientError::Unavailable {detail:"fixture connection refused".into()}));
        assert_eq!(result.status,StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(result.code,"publisher_unavailable");
        assert_eq!(result.message,"설정 적용 서비스가 아직 준비되지 않았습니다. 잠시 후 다시 시도하세요.");
    }
    #[test]
    fn unconfirmed_apply_is_distinct_from_unavailable() {
        let result=publisher_error(anyhow::Error::new(ClientError::Unconfirmed {operation_id:uuid::Uuid::new_v4().to_string()}));
        assert_eq!(result.status,StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(result.code,"apply_unconfirmed");
        assert_eq!(result.message,"설정 적용 결과를 아직 확인하지 못했습니다. 적용 기록에서 결과를 확인한 뒤 필요하면 다시 시도하세요.");
    }
    #[test]
    fn protocol_and_writer_errors_keep_the_existing_internal_response() {
        for error in [anyhow::Error::new(ClientError::Protocol {detail:"fixture protocol mismatch".into()}),anyhow::anyhow!("fixture writer failure")] {
            let result=publisher_error(error);
            assert_eq!(result.status,StatusCode::INTERNAL_SERVER_ERROR);
            assert_eq!(result.code,"internal_error");
            assert_eq!(result.message,ApiError::internal().message);
        }
    }
    use crate::publisher_client::{Bounds,Client,fake::{Server,Script}};
    use crate::publisher::protocol::OpResult;
    use std::{path::Path,sync::Arc,time::Duration};
    const SECRET:&str="publisher-caller-test-secret";
    const SNAPSHOT:&str="3d521ab4-34ad-44e8-b7eb-882c0feff693";

    pub(crate) fn state_with_client(client:Client,url:&str)->(tempfile::TempDir,AppState) {
        let root=tempfile::tempdir().unwrap();
        let mut config=crate::config::RuntimeConfig::read(|key|match key {
            "DATABASE_URL"=>Some(url.into()),"AUTH_SECRET"=>Some(SECRET.into()),
            "DATA_KEY_FILE"=>Some(root.path().join("key").display().to_string()),
            "AUTH_LOG"=>Some(root.path().join("auth.log").display().to_string()),
            "NGINX_CONF_D"=>Some(root.path().join("conf").display().to_string()),
            "NGINX_STREAM_D"=>Some(root.path().join("stream").display().to_string()),
            "CERTS_DIR"=>Some(root.path().join("certs").display().to_string()),
            "NGINX_BIN"=>Some(root.path().join("must-not-run-nginx").display().to_string()),
            "API_DB_POOL_SIZE"=>Some("1".into()),_=>None,
        }).unwrap();
        config.target_dns.descriptor_path=root.path().join("target-dns.json");
        std::fs::write(&config.data_key_file,"A5".repeat(32)).unwrap();let mut state=AppState::new(config).unwrap();
        Arc::get_mut(&mut state.runtime).unwrap().publisher=client;
        (root,state)
    }
    struct Fixture { _root:tempfile::TempDir,state:AppState,db:tokio_postgres::Client }
    async fn database(client:Client)->Fixture {
        let admin_url=std::env::var("NWUI_TEST_DATABASE_URL").expect("real DB: NWUI_TEST_DATABASE_URL");
        let (admin,connection)=tokio_postgres::connect(&admin_url,tokio_postgres::NoTls).await.unwrap();tokio::spawn(connection);
        let name=format!("nwui_callers_{}",uuid::Uuid::new_v4().simple());admin.batch_execute(&format!("CREATE DATABASE {name}")).await.unwrap();
        let base=admin_url.rsplit_once('/').unwrap().0;let url=format!("{base}/{name}");let(root,state)=state_with_client(client,&url);
        crate::migrations::run(&state.db,&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/db/drizzle")).await.unwrap();
        let(db,connection)=tokio_postgres::connect(&url,tokio_postgres::NoTls).await.unwrap();tokio::spawn(connection);
        db.batch_execute("INSERT INTO users(id,email,role,session_version,enabled,approved,totp_enabled) VALUES('caller-user','caller@example.test','admin',3,true,true,false)").await.unwrap();
        db.execute("INSERT INTO gateway_tokens(id,name,token_hash,role,created_by_user_id) VALUES('caller-gateway','caller-fixture',$1,'admin','caller-user')",&[&crate::auth::token_digest("caller-gateway-secret")]).await.unwrap();
        Fixture{_root:root,state,db}
    }
    async fn send(f:&Fixture,path:&str,args:&[&str])->(u16,Value) {
        let response = route_response(f, path, args).await;
        let status=response.status().as_u16();let bytes=axum::body::to_bytes(response.into_body(),65536).await.unwrap();
        (status,serde_json::from_slice(&bytes).unwrap())
    }
    async fn route_response(f:&Fixture,path:&str,args:&[&str])->axum::response::Response {
        use axum::body::Body;
        use tower::ServiceExt;
        let is_form=path.starts_with("/api/ui/");
        let mut request=axum::http::Request::builder().method(if path=="/api/v1/status"{"GET"}else{"POST"}).uri(path)
            .header("host","caller.example.test").header("origin","http://caller.example.test");
        let body=if is_form {
            let now=crate::auth::principal::now_unix_ms()/1000;let claims=json!({"id":"caller-user","sv":3,"mfaVerified":true});
            let token=crate::auth::session::encode(claims.as_object().unwrap(),SECRET,crate::auth::session::COOKIE_NAME_PLAIN,now,3600).unwrap();
            request=request.header("cookie",format!("authjs.session-token={token}")).header("content-type","application/x-www-form-urlencoded");
            url::form_urlencoded::Serializer::new(String::new()).append_pair("_apiArgs",&json!(args).to_string()).finish()
        } else {
            request=request.header("authorization","Bearer caller-gateway-secret").header("x-gateway-version",&f.state.config.version);String::new()
        };
        let context=RequestContext{ip:Some("198.51.100.42".into()),external_origin:"http://caller.example.test".into(),secure:false,origin_configured:false,protected_ui_route:false};
        let app=router().with_state(f.state.clone()).layer(Extension(context));
        tokio::time::timeout(Duration::from_secs(5),app.oneshot(request.body(Body::from(body)).unwrap())).await.unwrap().unwrap()
    }
    fn success(ok:bool)->OpResult {
        OpResult::Ok{apply:Some(ApplyResult{ok,output:"publisher-fixture".into(),rolled_back_to:None,not_started:None}),skipped:vec![],uncertain:false,phase:"done".into()}
    }
    #[tokio::test]
    #[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
    async fn history_list_counts_match_snapshot_decoding() {
        use crate::{auth::principal::SessionPrincipal, contracts::Role};

        let server = Server::start(std::iter::empty::<Script>()).await.unwrap();
        let fixture = database(Client::socket_for_tests(server.path().to_owned(), Bounds::default())).await;
        let cases = [
            json!({"upstreams":[{}], "servers":[null,{}], "streams":[1,{},[]]}),
            json!({"upstreams":[], "servers":[], "streams":[]}),
            json!({}),
            json!({"upstreams":null, "servers":null, "streams":null}),
            json!({"upstreams":true, "servers":1, "streams":"scalar"}),
            json!({"upstreams":{"a":1}, "servers":{}, "streams":{"b":[]}}),
            json!([{"servers":[{}]}]),
            json!("scalar snapshot"),
            json!({
                "upstreams": vec![json!({"blob": "x".repeat(4096)}); 512],
                "servers": vec![json!({}); 256],
                "streams": vec![json!(null); 128]
            }),
        ];
        fixture.db.batch_execute(
            "INSERT INTO config_snapshots (id, created_at, data)
             SELECT 'tie-' || lpad(n::text, 2, '0'), '2026-11-18T00:00:00Z', '{}'::jsonb
             FROM generate_series(1, 50) n",
        ).await.unwrap();
        for (index, data) in cases.iter().enumerate() {
            let id = format!("case-{index}");
            fixture.db.execute(
                "INSERT INTO config_snapshots (id, created_at, label, actor_id, data)
                 VALUES ($1, '2026-11-19T00:00:00Z', $1, 'caller-user', $2)",
                &[&id, data],
            ).await.unwrap();
        }
        let rows = fixture.db.query(
            "SELECT s.id,s.created_at,s.label,s.data,u.email
             FROM config_snapshots s LEFT JOIN users u ON u.id=s.actor_id
             ORDER BY s.created_at DESC,s.id DESC LIMIT 50",
            &[],
        ).await.unwrap();
        let items: Vec<Value> = rows.iter().map(|r| {
            let data = pending::snapshot_from_value(&r.get::<_, Value>(3));
            json!({
                "id": r.get::<_, String>(0),
                "iso": iso(r.get(1)),
                "label": r.get::<_, Option<String>>(2),
                "actorEmail": r.get::<_, Option<String>>(4),
                "upstreamCount": data.upstreams.len(),
                "serverCount": data.servers.len(),
                "streamCount": data.streams.len()
            })
        }).collect();
        let session = SessionPrincipal {
            user_id: "caller-user".into(),
            email: Some("caller@example.test".into()),
            name: None,
            role: Role::Admin,
            session_version: 3,
            totp_enabled: false,
            requires_2fa: false,
            mfa_verified: false,
            signed_in_at: None,
            expires_at: i64::MAX,
        }.into();
        let actual = view(&fixture.state, &session, "/history", &BTreeMap::new())
            .await.unwrap().unwrap();
        let actual_ids: Vec<_> = actual["data"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["id"].as_str().unwrap())
            .collect();
        let expected_ids: Vec<_> = (0..cases.len()).rev().map(|n| format!("case-{n}"))
            .chain((cases.len() + 1..=50).rev().map(|n| format!("tie-{n:02}")))
            .collect();
        assert_eq!(actual_ids, expected_ids, "history list ID order");
        let expected = json!({"data":{"items":items,"showDetails":true,"lastCleanup":null}});
        assert_eq!(serde_json::to_vec(&actual).unwrap(), serde_json::to_vec(&expected).unwrap());
    }

    async fn audit_count(f:&Fixture)->i64 {f.db.query_one("SELECT count(*) FROM audit_logs",&[]).await.unwrap().get(0)}
    /// A certificate that nginx refused, as it waits for its 15 minutes.
    async fn refused_deployment(f:&Fixture) {
        f.db.execute("INSERT INTO certificate_jobs(id,certificate_id,kind,mode,state,deploy_pending,payload_enc,actor,error,updated_at) VALUES('refused','refused','http','renew','cleanup',true,'','{}','refused',now()+interval '15 minutes')",&[]).await.unwrap();
    }
    async fn deployment_is_due(f:&Fixture)->bool {f.db.query_one("SELECT updated_at<now()-interval '30 seconds' FROM certificate_jobs WHERE id='refused'",&[]).await.unwrap().get(0)}
    async fn socket_route(path:&str,args:&[&str],operation:&str) {
        let server=Server::start([Script::Reply(success(true))]).await.unwrap();
        let f=database(Client::socket_for_tests(server.path().to_owned(),Bounds::default())).await;let before=audit_count(&f).await;
        refused_deployment(&f).await;
        let(status,body)=send(&f,path,args).await;assert_eq!(status,200,"{body}");
        assert_eq!(deployment_is_due(&f).await,operation!="ValidateLive","{operation}");
        if operation=="ValidateLive" {assert_eq!(body["nginx"],json!({"configOk":true,"output":"publisher-fixture"}));}
        else if path.starts_with("/api/ui/"){assert_eq!(body["result"]["ok"],true);assert_eq!(body["refresh"],true);}
        else {assert_eq!(body["ok"],true);}
        let requests=server.requests.lock().await;assert_eq!(requests.len(),1);
        let wire=serde_json::to_value(&requests[0]).unwrap();assert_eq!(wire["op"]["op"],operation);
        if operation!="ValidateLive" {
            assert_eq!(wire["actor"]["ip"],"198.51.100.42");
            if path.starts_with("/api/ui/"){assert_eq!(wire["actor"]["userId"],"caller-user");}
            else{assert_eq!(wire["actor"]["label"],"gateway:caller-fixture");}
        }
        if operation=="ApplySaved" {
            assert!(wire["op"]["args"]["expected_saved_digest"].is_null());
            assert_eq!(wire["op"]["args"]["label"],if path.starts_with("/api/ui/"){Value::Null}else{json!("apply via gateway:caller-fixture")});
        }
        if operation=="RollbackSnapshot" {assert_eq!(wire["op"]["args"]["snapshot_id"],SNAPSHOT);}
        assert!(server.errors.lock().await.is_empty());assert_eq!(audit_count(&f).await,before,"API must not add writer audit rows");
    }
    #[tokio::test] #[ignore="real DB and socket client: NWUI_TEST_DATABASE_URL"]
    async fn node_status_uses_the_socket_validation_result(){socket_route("/api/v1/status",&[],"ValidateLive").await;}
    #[tokio::test] #[ignore="real DB and socket client: NWUI_TEST_DATABASE_URL"]
    async fn node_apply_uses_the_socket_result(){socket_route("/api/v1/apply",&[],"ApplySaved").await;}
    #[tokio::test] #[ignore="real DB and socket client: NWUI_TEST_DATABASE_URL"]
    async fn node_rollback_uses_the_socket_result(){socket_route(&format!("/api/v1/history/{SNAPSHOT}/rollback"),&[],"RollbackSnapshot").await;}
    #[tokio::test] #[ignore="real DB and socket client: NWUI_TEST_DATABASE_URL"]
    async fn form_apply_uses_the_socket_result(){socket_route("/api/ui/v1/forms/apply.applyConfig",&[],"ApplySaved").await;}
    #[tokio::test] #[ignore="real DB and socket client: NWUI_TEST_DATABASE_URL"]
    async fn form_rollback_uses_the_socket_result(){socket_route("/api/ui/v1/forms/history.rollback",&[SNAPSHOT],"RollbackSnapshot").await;}

    #[tokio::test] #[ignore="real DB and socket client: NWUI_TEST_DATABASE_URL"]
    async fn only_an_apply_that_nginx_took_makes_a_refused_deployment_due() {
        let rollback=format!("/api/v1/history/{SNAPSHOT}/rollback");
        let(none,snapshot):(&[&str],&[&str])=(&[],&[SNAPSHOT]);
        for reply in [(||success(false)) as fn()->OpResult,||OpResult::Busy,||OpResult::Unavailable] {
            for(path,args)in [("/api/v1/apply",none),(rollback.as_str(),none),("/api/ui/v1/forms/apply.applyConfig",none),("/api/ui/v1/forms/history.rollback",snapshot)] {
                let server=Server::start([Script::Reply(reply())]).await.unwrap();
                let f=database(Client::socket_for_tests(server.path().to_owned(),Bounds::default())).await;
                refused_deployment(&f).await;
                let(status,body)=send(&f,path,args).await;
                assert!(status!=200||body["result"]["ok"]==false,"{path}: {body}");
                assert!(!deployment_is_due(&f).await,"{path}: {body}");
            }
        }
    }
    /// Someone who settles or replaces the certificate holds the job: the apply is done all the same.
    #[tokio::test] #[ignore="real DB and socket client: NWUI_TEST_DATABASE_URL"]
    async fn a_locked_deployment_does_not_change_the_answer_of_an_apply() {
        let server=Server::start([Script::Reply(success(true))]).await.unwrap();
        let f=database(Client::socket_for_tests(server.path().to_owned(),Bounds::default())).await;
        refused_deployment(&f).await;
        f.db.batch_execute("BEGIN; SELECT id FROM certificate_jobs WHERE id='refused' FOR UPDATE").await.unwrap();
        let(status,body)=send(&f,"/api/v1/apply",&[]).await;
        f.db.batch_execute("ROLLBACK").await.unwrap();
        assert_eq!(status,200,"{body}");assert_eq!(body["ok"],true);
        assert!(!deployment_is_due(&f).await);
    }
    #[tokio::test] #[ignore="real DB and socket client: NWUI_TEST_DATABASE_URL"]
    async fn node_status_busy_and_every_error_fail_closed() {
        for(reply,expected)in [(OpResult::Busy,"nginx_busy"),(OpResult::Unavailable,"publisher_unavailable"),(OpResult::Unknown,"publisher_unavailable")] {
            let server=Server::start([Script::Reply(reply)]).await.unwrap();let f=database(Client::socket_for_tests(server.path().to_owned(),Bounds::default())).await;
            let(status,body)=send(&f,"/api/v1/status",&[]).await;assert_eq!(status,503,"{body}");assert_eq!(body["error"]["code"],expected);
            let requests=server.requests.lock().await;assert_eq!(requests.len(),1);assert!(matches!(requests[0].op,crate::publisher::protocol::Op::ValidateLive));assert!(server.errors.lock().await.is_empty());
        }
    }
    #[tokio::test] #[ignore="real DB: NWUI_TEST_DATABASE_URL"]
    async fn noncanonical_rollback_keeps_node_404_form_kind_and_sends_zero_requests() {
        let server=Server::start(std::iter::empty::<Script>()).await.unwrap();let f=database(Client::socket_for_tests(server.path().to_owned(),Bounds::default())).await;let before=audit_count(&f).await;
        for id in ["missing".to_owned(),SNAPSHOT.to_uppercase()] {
            let(status,body)=send(&f,&format!("/api/v1/history/{id}/rollback"),&[]).await;assert_eq!(status,404,"{body}");assert_eq!(body["error"]["code"],"not_found");
            let(status,body)=send(&f,"/api/ui/v1/forms/history.rollback",&[&id]).await;assert_eq!(status,200,"{body}");assert_eq!(body["result"]["kind"],"not_found");assert_eq!(body["result"]["ok"],false);
        }
        assert!(server.requests.lock().await.is_empty());assert!(server.errors.lock().await.is_empty());assert_eq!(audit_count(&f).await,before);
    }
    #[tokio::test] #[ignore="real DB and socket client: NWUI_TEST_DATABASE_URL"]
    async fn rollback_socket_kinds_preserve_node_status_and_form_json() {
        for(code,kind,node_status)in [("snapshot_not_found","not_found",404),("db_restore_failed","db_restore_failed",422)] {
            for form in [false,true] {
                let server=Server::start([Script::Reply(OpResult::Failed{code:code.into(),output:"rollback-fixture".into()})]).await.unwrap();let f=database(Client::socket_for_tests(server.path().to_owned(),Bounds::default())).await;
                let path=if form{"/api/ui/v1/forms/history.rollback".to_owned()}else{format!("/api/v1/history/{SNAPSHOT}/rollback")};let(status,body)=send(&f,&path,if form{&[SNAPSHOT]}else{&[]}).await;
                assert_eq!(status,if form{200}else{node_status},"{body}");if form{assert_eq!(body["result"]["kind"],kind);assert!(body["result"]["rolledBackTo"].is_null());}else{assert_eq!(body["error"]["code"],if node_status==404{"not_found"}else{"apply_failed"});}
                assert_eq!(server.requests.lock().await.len(),1);
            }
        }
    }
    #[tokio::test] #[ignore="real DB and socket client: NWUI_TEST_DATABASE_URL"]
    async fn empty_id_bad_request_mutation_is_internal_without_status_lookup() {
        let reply=crate::publisher::protocol::Response{v:1,id:String::new(),epoch:1,result:OpResult::BadRequest{code:"invalid_request".into()}};
        let body=serde_json::to_vec(&reply).unwrap();let mut frame=(body.len()as u32).to_be_bytes().to_vec();frame.extend(body);
        let server=Server::start([Script::Garbage(frame)]).await.unwrap();
        let f=database(Client::socket_for_tests(server.path().to_owned(),Bounds::default())).await;let before=audit_count(&f).await;
        let(status,body)=send(&f,"/api/v1/apply",&[]).await;
        let requests=server.requests.lock().await;
        let lookups=requests.iter().filter(|r|matches!(&r.op,crate::publisher::protocol::Op::OperationStatus{..})).count();
        assert_eq!((status,requests.len(),lookups),(500,1,0),"{body}");
        assert_eq!(body["error"]["code"],"internal_error");
        assert!(matches!(&requests[0].op,crate::publisher::protocol::Op::ApplySaved{..}));
        assert_eq!(server.connections.load(std::sync::atomic::Ordering::SeqCst),1);
        assert!(server.errors.lock().await.is_empty());assert_eq!(audit_count(&f).await,before);
    }
    #[tokio::test]
    #[ignore = "real DB and socket client: NWUI_TEST_DATABASE_URL"]
    async fn busy_apply_and_rollback_keep_retry_header_and_do_not_audit() {
        let server = Server::start((0..4).map(|_| Script::Reply(OpResult::Busy))).await.unwrap();
        let fixture = database(Client::socket_for_tests(server.path().to_owned(),
            Bounds { admission: Duration::from_millis(20), ..Default::default() })).await;
        let before = audit_count(&fixture).await;
        let rollback_path = format!("/api/v1/history/{SNAPSHOT}/rollback");
        let paths = [
            ("/api/v1/apply", &[][..]),
            (rollback_path.as_str(), &[][..]),
            ("/api/ui/v1/forms/apply.applyConfig", &[][..]),
            ("/api/ui/v1/forms/history.rollback", &[SNAPSHOT][..]),
        ];
        for local_contention in [true, false] {
            let guard = if local_contention { Some(fixture.state.runtime.apply_lock.lock().await) } else { None };
            for (path, args) in paths {
                let response = route_response(&fixture, path, args).await;
                assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
                assert_eq!(response.headers()["retry-after"], "1");
                let body = axum::body::to_bytes(response.into_body(), 65536).await.unwrap();
                let body: Value = serde_json::from_slice(&body).unwrap();
                assert_eq!(body["error"], json!({"code":"config_busy","message":
                    "설정 적용 대기가 30초를 넘었습니다. 잠시 후 다시 시도하세요."}));
            }
            drop(guard);
            assert_eq!(audit_count(&fixture).await, before);
            assert_eq!(server.requests.lock().await.len(), if local_contention { 0 } else { 4 });
        }
    }

    #[tokio::test]
    #[ignore = "real DB and socket client: NWUI_TEST_DATABASE_URL"]
    async fn an_apply_or_rollback_that_never_started_is_busy_only_for_a_time_over() {
        const TEXT: &str = "30초 안에 적용 준비를 마치지 못했습니다. nginx 설정은 그대로입니다.\n잠시 후 다시 시도하세요.";
        let reply = |not_started: NotStarted, output: &str| Script::Reply(OpResult::Ok {
            apply: Some(ApplyResult { ok: false, output: output.into(), rolled_back_to: None, not_started: Some(not_started) }),
            skipped: vec![], uncertain: false, phase: "done".into(),
        });
        let replies = || [
            reply(NotStarted::Timeout, TEXT), reply(NotStarted::Timeout, TEXT),
            reply(NotStarted::Refused, "refused-fixture"), reply(NotStarted::Refused, "refused-fixture"),
        ];
        let server = Server::start(replies().into_iter().chain(replies())).await.unwrap();
        let f = database(Client::socket_for_tests(server.path().to_owned(), Bounds::default())).await;

        let rollback = format!("/api/v1/history/{SNAPSHOT}/rollback");
        for (node, form, args) in [
            ("/api/v1/apply", "/api/ui/v1/forms/apply.applyConfig", &[][..]),
            (rollback.as_str(), "/api/ui/v1/forms/history.rollback", &[SNAPSHOT][..]),
        ] {
            let response = route_response(&f, node, &[]).await;
            assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
            assert_eq!(response.headers()["retry-after"], "1");
            let bytes = axum::body::to_bytes(response.into_body(), 65536).await.unwrap();
            // The node contract allows nothing beside these two fields.
            assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap(), json!({"error":{"code":"config_busy","message":TEXT}}));
            let (status, body) = send(&f, form, args).await;
            assert_eq!(status, 200, "{body}");
            assert_eq!(body["result"], json!({"ok":false,"output":TEXT,"notStarted":"timeout"}));

            let (status, body) = send(&f, node, &[]).await;
            assert_eq!(status, 422, "{body}");
            assert_eq!(body, json!({"error":{"code":"apply_failed","message":"refused-fixture"}}));
            let (status, body) = send(&f, form, args).await;
            assert_eq!(status, 200, "{body}");
            assert_eq!(body["result"], json!({"ok":false,"output":"refused-fixture","notStarted":"refused"}));
        }
        assert_eq!(server.requests.lock().await.len(), 8);
        assert!(server.errors.lock().await.is_empty());
    }

    #[tokio::test] #[ignore="real DB and socket client: NWUI_TEST_DATABASE_URL"]
    async fn mutation_route_errors_distinguish_unavailable_and_unconfirmed_without_api_audits() {
        for(unconfirmed,expected)in [(false,"publisher_unavailable"),(true,"apply_unconfirmed")] {
            let script=if unconfirmed{vec![Script::CloseAfterRead,Script::Reply(OpResult::Unknown)]}else{vec![Script::Reply(OpResult::Unavailable)]};
            let server=Server::start(script).await.unwrap();let f=database(Client::socket_for_tests(server.path().to_owned(),Bounds::default())).await;let before=audit_count(&f).await;
            let(status,body)=send(&f,"/api/v1/apply",&[]).await;assert_eq!(status,503,"{body}");assert_eq!(body["error"]["code"],expected);
            assert_eq!(server.requests.lock().await.len(),if unconfirmed{2}else{1});assert_eq!(audit_count(&f).await,before);
        }
    }

}
