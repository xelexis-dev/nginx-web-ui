use std::{
    fs::File,
    pin::Pin,
    task::{Context, Poll},
};

use axum::{
    Extension, Form, Json, Router,
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, Path, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::{DateTime, Local, LocalResult, NaiveTime, TimeDelta, TimeZone, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::{AsyncRead, ReadBuf};
use tokio_postgres::{GenericClient, Row, Transaction, error::SqlState};
use uuid::Uuid;

use crate::{auth::principal, error::ApiError, request_context::RequestContext, state::AppState};

use super::{
    audit, files,
    format::{Header, Reader},
    keys,
    proof::{self, Admin, Command, UseProof},
    service,
};

pub fn router() -> Router<AppState> {
    let routes = Router::new()
        .route("/api/ui/v1/admin/backups", get(list).post(create))
        .route("/api/ui/v1/admin/backups/settings", get(settings).put(update_settings))
        .route("/api/ui/v1/admin/backups/proof", get(proof_options).post(issue_proof))
        .route("/api/ui/v1/admin/backups/requests/{id}", get(request_status))
        .route("/api/ui/v1/admin/backups/keys", get(list_keys))
        .route("/api/ui/v1/admin/backups/keys/rotate", post(rotate))
        .route("/api/ui/v1/admin/backups/keys/{id}/retire", post(retire))
        .route("/api/ui/v1/admin/backups/keys/{id}/export/reveal", post(reveal_key))
        .route("/api/ui/v1/admin/backups/keys/{id}/export/download", post(download_key))
        .route("/api/ui/v1/admin/backups/keys/{id}/export/confirm", post(confirm_key))
        .route("/api/ui/v1/admin/backups/keys/{id}/export/{operation}", get(key_export_status))
        .route("/api/ui/v1/admin/backups/{id}", get(detail))
        .route("/api/ui/v1/admin/backups/{id}/download", post(download))
        .route("/api/ui/v1/admin/backups/{id}/delete", post(delete));
    routes.layer(DefaultBodyLimit::max(16 * 1024))
}

pub(super) fn db<E>(_: E) -> ApiError {
    principal::db_unavailable()
}

fn conflict(code: &'static str, message: &str) -> ApiError {
    ApiError::new(StatusCode::CONFLICT, code, message)
}

fn bad_input(message: &str) -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, "bad_request", message)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProofRef {
    proof_id: Uuid,
}

async fn proof_options(
    State(state): State<AppState>,
    Extension(ctx): Extension<RequestContext>,
    admin: Admin,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(proof::options(&state, &admin, &ctx).await?))
}

async fn issue_proof(
    State(state): State<AppState>,
    Extension(ctx): Extension<RequestContext>,
    admin: Admin,
    Json(input): Json<proof::Input>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(proof::issue(&state, &admin, &ctx, input).await?))
}

const CATALOG_FIELDS: &str =
    "id,file_name,kind,key_id,size_bytes,created_at,verified_at,result,historical,label";

fn present_file(row: &Row) -> Option<(File, Header)> {
    let name: Option<&str> = row.get("file_name");
    let (file, header) = files::open_api_download(name?).ok()?;
    let id: Uuid = row.get("id");
    header.archive_id.eq(&id).then_some((file, header))
}

fn date(row: &Row, field: &str) -> Option<DateTime<Utc>> {
    row.get(field)
}

fn archive_view(row: &Row, present: bool) -> Value {
    json!({
        "id":row.get::<_, Uuid>("id"), "fileName":row.get::<_, Option<&str>>("file_name"),
        "kind":row.get::<_, &str>("kind"), "keyId":row.get::<_, Option<Uuid>>("key_id"),
        "sizeBytes":row.get::<_, Option<i64>>("size_bytes"), "createdAt":row.get::<_, DateTime<Utc>>("created_at"),
        "verifiedAt":date(row, "verified_at"), "result":row.get::<_, &str>("result"),
        "historical":row.get::<_, bool>("historical"), "label":row.get::<_, Option<&str>>("label"),
        "filePresent":present,
    })
}

async fn archive(db_client: &impl GenericClient, id: Uuid) -> Result<Row, ApiError> {
    db_client
        .query_opt(
            &format!("SELECT {CATALOG_FIELDS} FROM backup_catalog WHERE id=$1"),
            &[&id],
        )
        .await
        .map_err(db)?
        .ok_or_else(ApiError::not_found)
}

const SETTINGS: &str = "SELECT enabled, local_time, keep_scheduled, enabled_at, last_success_at, last_result, retry_at,
    public.backup_restore_schedule_confirmation_required() AS restore_confirmation_required,
    (SELECT size_bytes FROM backup_catalog WHERE NOT historical AND file_name IS NOT NULL ORDER BY created_at DESC,id LIMIT 1) AS last_size
    FROM backup_settings";

fn stale(row: &Row, now: DateTime<Utc>) -> bool {
    row.get::<_, bool>("enabled")
        && date(row, "last_success_at")
            .max(date(row, "enabled_at"))
            .is_some_and(|baseline| now - baseline >= TimeDelta::hours(48))
}

fn scheduled_retry(row: &Row) -> Option<DateTime<Utc>> {
    row.get::<_, bool>("enabled").then(|| date(row, "retry_at")).flatten()
}

fn settings_view(row: &Row, storage: &Value) -> Value {
    let enabled: bool = row.get("enabled");
    let time: NaiveTime = row.get("local_time");
    let retry = scheduled_retry(row);
    let tz = std::env::var("TZ")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "UTC".into());
    let now = Utc::now();
    let next = enabled
        .then(|| {
            retry
                .filter(|at| *at > now)
                .or_else(|| next_schedule(time, now))
        })
        .flatten();
    json!({
        "enabled":enabled, "localTime":time.format("%H:%M").to_string(),
        "keepScheduled":row.get::<_, i32>("keep_scheduled"),
        "lastSuccessAt":date(row, "last_success_at"), "lastResult":row.get::<_, Option<&str>>("last_result"),
        "retryAt":retry, "nextRunAt":next, "timeZone":tz,
        "location":files::location_label(), "stale":stale(row, now),
        "freeBytes":storage["freeBytes"],
        "restoreScheduleConfirmationRequired":row.get::<_, bool>("restore_confirmation_required"),
    })
}

fn next_schedule(time: NaiveTime, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    let local = now.with_timezone(&Local);
    let mut target = local.date_naive().and_time(time);
    if target <= local.naive_local() {
        target += TimeDelta::days(1);
    }
    // The root scheduler runs as soon as the local clock passes a skipped time.
    for minutes in 0..=180 {
        match Local.from_local_datetime(&(target + TimeDelta::minutes(minutes))) {
            LocalResult::Single(at) | LocalResult::Ambiguous(at, _) => return Some(at.to_utc()),
            LocalResult::None => {}
        }
    }
    None
}

fn space_view(row: &Row) -> Value {
    let last_size = row
        .get::<_, Option<i64>>("last_size")
        .and_then(|size| size.try_into().ok());
    match files::api_space(service::required_space(last_size)) {
        Ok((free, need)) => {
            json!({"code":if free < need { Some("backup_disk_full") } else { None }, "freeBytes":free, "requiredBytes":need})
        }
        Err(_) => {
            json!({"code":"backup_location_unavailable","freeBytes":null,"requiredBytes":null,"readOnlyHostMount":files::read_only_host_mount()})
        }
    }
}

async fn settings(State(state): State<AppState>, _admin: Admin) -> Result<Json<Value>, ApiError> {
    let client = state.db.get().await.map_err(db)?;
    let row = client.query_one(SETTINGS, &[]).await.map_err(db)?;
    Ok(Json(settings_view(&row, &space_view(&row))))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChangeSettings {
    proof_id: Uuid,
    enabled: bool,
    local_time: String,
    keep_scheduled: i32,
}

async fn update_settings(
    State(state): State<AppState>,
    admin: Admin,
    Json(input): Json<ChangeSettings>,
) -> Result<Json<Value>, ApiError> {
    let time = parse_settings(&input.local_time, input.keep_scheduled)?;
    let command = Command::Settings {
        enabled: input.enabled,
        local_time: input.local_time,
        keep_scheduled: input.keep_scheduled,
    };
    let mut client = state.db.get().await.map_err(db)?;
    let tx = client.transaction().await.map_err(db)?;
    UseProof::Once
        .consume(&tx, &admin, input.proof_id, &command)
        .await?;
    tx.execute(
        "UPDATE backup_settings SET
        enabled_at=CASE WHEN $1 AND NOT enabled THEN now() ELSE enabled_at END,
        scheduled_day=CASE WHEN $1 AND NOT enabled THEN NULL ELSE scheduled_day END,
        scheduled_failures=CASE WHEN $1 AND NOT enabled THEN 0 ELSE scheduled_failures END,
        retry_at=CASE WHEN $1 AND NOT enabled THEN NULL ELSE retry_at END,
        enabled=$1,local_time=$2,keep_scheduled=$3",
        &[&input.enabled, &time, &input.keep_scheduled],
    )
    .await
    .map_err(|error| {
        if error.as_db_error().is_some_and(|error| {
            error.code() == &SqlState::CHECK_VIOLATION
                && error.constraint() == Some("backup_restore_schedule_confirmation")
        }) {
            conflict(
                "restore_schedule_confirmation_required",
                "예약 백업을 켜려면 복원 후 백업 키를 저장하고 백업 위치를 확인하세요.",
            )
        } else {
            db(error)
        }
    })?;
    audit(&*tx, Some(&admin.principal.user_id), "backup.settings", input.proof_id,
        Some(json!({"enabled":input.enabled,"localTime":time.format("%H:%M").to_string(),"keepScheduled":input.keep_scheduled}))).await.map_err(db)?;
    let row = tx.query_one(SETTINGS, &[]).await.map_err(db)?;
    let view = settings_view(&row, &space_view(&row));
    tx.commit().await.map_err(db)?;
    Ok(Json(view))
}

fn parse_settings(raw_time: &str, keep: i32) -> Result<NaiveTime, ApiError> {
    let time = NaiveTime::parse_from_str(raw_time, "%H:%M")
        .ok()
        .filter(|time| time.format("%H:%M").to_string() == raw_time)
        .ok_or_else(|| bad_input("시각은 시:분 형식으로 입력하세요."))?;
    if !(3..=90).contains(&keep) {
        return Err(bad_input(
            "예약 백업은 3개부터 90개까지 보관할 수 있습니다.",
        ));
    }
    Ok(time)
}

async fn list(State(state): State<AppState>, _admin: Admin) -> Result<Json<Value>, ApiError> {
    let client = state.db.get().await.map_err(db)?;
    let row = client.query_one(SETTINGS, &[]).await.map_err(db)?;
    let archives = client.query(&format!("SELECT {CATALOG_FIELDS} FROM backup_catalog WHERE result <> 'deleted' ORDER BY created_at DESC,id"), &[]).await.map_err(db)?;
    let archives = tokio::task::spawn_blocking(move || {
        archives
            .iter()
            .map(|r| archive_view(r, present_file(r).is_some()))
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|_| ApiError::internal())?;
    let requests = client.query("SELECT id,kind,argument,created_at,started_at,finished_at,result,archive_id
       FROM backup_requests WHERE kind='create' AND (finished_at IS NULL OR finished_at > now() - interval '1 hour') ORDER BY created_at DESC,id LIMIT 100", &[]).await.map_err(db)?;
    let keys = keys::list(&**client).await.map_err(db)?;
    let storage = space_view(&row);
    Ok(Json(json!({
        "settings":settings_view(&row, &storage), "storage":storage, "archives":archives,
        "requests":requests.iter().map(request_view).collect::<Vec<_>>(), "keys":keys,
    })))
}

fn request_view(row: &Row) -> Value {
    let kind: &str = row.get("kind");
    json!({
        "id":row.get::<_, Uuid>("id"), "kind":kind,
        "label":if kind=="create" {row.get::<_, Option<&str>>("argument")} else {None},
        "createdAt":row.get::<_, DateTime<Utc>>("created_at"), "startedAt":date(row, "started_at"),
        "finishedAt":date(row, "finished_at"),"result":row.get::<_, Option<&str>>("result"),
        "archiveId":row.get::<_, Option<Uuid>>("archive_id"),
    })
}

async fn request_status(
    State(state): State<AppState>,
    admin: Admin,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let client = state.db.get().await.map_err(db)?;
    request_status_for_actor(&**client, id, &admin.principal.user_id).await.map(Json)
}

pub(super) async fn request_status_for_actor(
    client: &impl GenericClient,
    id: Uuid,
    actor: &str,
) -> Result<Value, ApiError> {
    let row = client.query_opt("SELECT id,kind,argument,created_at,started_at,finished_at,result,archive_id,
        (SELECT after->>'retryAt' FROM audit_logs
         WHERE target=$1::uuid::text AND action='backup.delete.rate_limited' ORDER BY created_at DESC LIMIT 1) AS retry_at,
        (SELECT after->>'keyId' FROM audit_logs
         WHERE target=$1::uuid::text AND action='backup.key.rotate.complete' ORDER BY created_at DESC LIMIT 1) AS key_id,
        (SELECT after->>'protection' FROM audit_logs
         WHERE target=$1::uuid::text AND action='backup.delete.protected' ORDER BY created_at DESC LIMIT 1) AS protection
        FROM backup_requests WHERE id=$1 AND actor_id=$2", &[&id,&actor]).await.map_err(db)?.ok_or_else(ApiError::not_found)?;
    let mut view = request_view(&row);
    view["retryMinutes"] = json!(
        row.get::<_, Option<&str>>("retry_at")
            .and_then(|at| DateTime::parse_from_rfc3339(at).ok())
            .map(|at| ((at.to_utc() - Utc::now()).num_seconds() + 59)
                .div_euclid(60)
                .max(1))
    );
    view["keyId"] = json!(row.get::<_, Option<&str>>("key_id").and_then(|id| Uuid::parse_str(id).ok()));
    view["protection"] = json!(row.get::<_, Option<&str>>("protection"));
    Ok(view)
}

async fn detail(
    State(state): State<AppState>,
    _admin: Admin,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let client = state.db.get().await.map_err(db)?;
    let row = archive(&**client, id).await?;
    let file = present_file(&row);
    let mut result = archive_view(&row, file.is_some());
    result["protection"] = json!(if file.is_some() {
        protection(&**client, id).await?
    } else {
        None
    });
    let outcome = client.query_opt("SELECT action,created_at,after->'details' AS details FROM audit_logs
        WHERE action IN ('backup.complete','backup.fail') AND target=$1 ORDER BY created_at DESC LIMIT 1",
        &[&id.to_string()]).await.map_err(db)?;
    let details = outcome.as_ref().and_then(|row| row.get::<_, Option<Value>>("details"));
    result["failedAt"] = json!(outcome.as_ref().filter(|row| row.get::<_, &str>("action") == "backup.fail")
        .map(|row| row.get::<_, DateTime<Utc>>("created_at")));
    let settings = client.query_one(SETTINGS, &[]).await.map_err(db)?;
    result["retryAt"] = json!(scheduled_retry(&settings));
    result["keepScheduled"] = json!(settings.get::<_, i32>("keep_scheduled"));
    result["details"] = match (details, file) {
        (Some(details), _) => details,
        (None, Some((file, header))) => {
            let key = keys::lookup(&**client, &state.secrets, header.key_id).await.ok();
            drop(client);
            if let Some(key) = key {
                // Retention may remove the completion audit while the verified archive remains.
                tokio::task::spawn_blocking(move || {
                    let mut reader = Reader::new(file, Some(&key)).ok()?;
                    while reader.next_dump().ok()?.is_some() {}
                    reader.manifest.map(|manifest| manifest.archive_details())
                }).await.map_err(|_| ApiError::internal())?.unwrap_or(Value::Null)
            } else {
                Value::Null
            }
        }
        (None, None) => Value::Null,
    };
    Ok(Json(result))
}

async fn protection(
    client: &impl GenericClient,
    id: Uuid,
) -> Result<Option<&'static str>, ApiError> {
    let rows = client
        .query(
            &format!(
                "SELECT {CATALOG_FIELDS} FROM backup_catalog
        WHERE file_name IS NOT NULL AND result='verified' ORDER BY created_at DESC,file_name DESC"
            ),
            &[],
        )
        .await
        .map_err(db)?;
    let mut newest = true;
    let mut scheduled = 0;
    for row in rows {
        if present_file(&row).is_none() {
            continue;
        }
        if row.get::<_, Uuid>("id") == id {
            if newest {
                return Ok(Some("newest"));
            }
            if row.get::<_, &str>("kind") == "scheduled" && scheduled < 3 {
                return Ok(Some("scheduled"));
            }
            break;
        }
        newest = false;
        scheduled += u8::from(row.get::<_, &str>("kind") == "scheduled");
        if scheduled == 3 {
            break;
        }
    }
    Ok(None)
}

#[derive(Deserialize)]
struct Create {
    label: Option<String>,
}

async fn create(
    State(state): State<AppState>,
    admin: Admin,
    Json(input): Json<Create>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let label = input
        .label
        .as_deref()
        .map(str::trim)
        .filter(|label| !label.is_empty());
    if label.is_some_and(|label| label.chars().count() > 80 || label.chars().any(char::is_control))
    {
        return Err(bad_input(
            "이름은 제어 문자 없이 80자까지 입력할 수 있습니다.",
        ));
    }
    let mut client = state.db.get().await.map_err(db)?;
    let tx = client.transaction().await.map_err(db)?;
    let row = tx
        .query_one(&format!("{SETTINGS} FOR UPDATE"), &[])
        .await
        .map_err(db)?;
    let storage = space_view(&row);
    match storage["code"].as_str() {
        Some("backup_disk_full") => {
            return Err(conflict(
                "backup_disk_full",
                "백업에 필요한 공간이 부족합니다.",
            ));
        }
        Some("backup_location_unavailable") => {
            return Err(conflict(
                "backup_location_unavailable",
                "백업 저장 위치를 사용할 수 없습니다.",
            ));
        }
        _ => {}
    }
    if tx.query_one("SELECT EXISTS(SELECT 1 FROM backup_requests WHERE kind='create' AND finished_at IS NULL)
        OR EXISTS(SELECT 1 FROM backup_catalog WHERE result='running' AND NOT historical)", &[]).await.map_err(db)?.get::<_, bool>(0) {
        return Err(conflict("backup_busy", "이미 백업을 만들고 있습니다."));
    }
    let result = queue(&tx, &admin, "create", label).await?;
    tx.commit().await.map_err(db)?;
    Ok(result)
}

type Accepted = (StatusCode, Json<Value>);
async fn queue(
    tx: &Transaction<'_>,
    admin: &Admin,
    kind: &str,
    argument: Option<&str>,
) -> Result<Accepted, ApiError> {
    let id = Uuid::new_v4();
    tx.execute(
        "INSERT INTO backup_requests(id,kind,actor_id,argument) VALUES($1,$2,$3,$4)",
        &[&id, &kind, &admin.principal.user_id, &argument],
    )
    .await
    .map_err(db)?;
    audit(
        tx,
        Some(&admin.principal.user_id),
        "backup.request",
        id,
        Some(json!({"kind":kind})),
    )
    .await
    .map_err(db)?;
    Ok((StatusCode::ACCEPTED, Json(json!({"id":id}))))
}

async fn delete(
    State(state): State<AppState>,
    admin: Admin,
    Path(id): Path<Uuid>,
    Json(input): Json<ProofRef>,
) -> Result<Accepted, ApiError> {
    let mut client = state.db.get().await.map_err(db)?;
    let tx = client.transaction().await.map_err(db)?;
    UseProof::Once
        .consume(&tx, &admin, input.proof_id, &Command::Delete { id })
        .await?;
    let row = archive(&*tx, id).await?;
    if present_file(&row).is_none() {
        return Err(missing_file());
    }
    let queued = queue(&tx, &admin, "delete", row.get("file_name")).await?;
    tx.commit().await.map_err(db)?;
    Ok(queued)
}

fn missing_file() -> ApiError {
    conflict("backup_not_found", "이 서버에 파일 없음")
}

async fn download(
    State(state): State<AppState>,
    admin: Admin,
    Path(id): Path<Uuid>,
    Form(input): Form<ProofRef>,
) -> Result<Response, ApiError> {
    let mut client = state.db.get().await.map_err(db)?;
    let tx = client.transaction().await.map_err(db)?;
    UseProof::Once
        .consume(&tx, &admin, input.proof_id, &Command::Download { id })
        .await?;
    let row = archive(&*tx, id).await?;
    let (file, archive_header) = present_file(&row).ok_or_else(missing_file)?;
    let name: &str = row.get("file_name");
    let mut response = attachment(
        "application/octet-stream",
        name,
        Body::from_stream(FileStream {
            file: tokio::fs::File::from_std(file),
            block: vec![0; 64 * 1024],
        }),
    )?;
    let length = header_value(&archive_header.size_bytes.to_string())?;
    response
        .headers_mut()
        .insert(header::CONTENT_LENGTH, length);
    audit(
        &*tx,
        Some(&admin.principal.user_id),
        "backup.download",
        id,
        None,
    )
    .await
    .map_err(db)?;
    tx.commit().await.map_err(db)?;
    Ok(response)
}

struct FileStream {
    file: tokio::fs::File,
    block: Vec<u8>,
}

impl futures_core::Stream for FileStream {
    type Item = Result<Bytes, std::io::Error>;
    fn poll_next(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let Self { file, block } = self.get_mut();
        let mut buffer = ReadBuf::new(block);
        match Pin::new(file).poll_read(cx, &mut buffer) {
            Poll::Ready(Ok(())) if buffer.filled().is_empty() => Poll::Ready(None),
            Poll::Ready(Ok(())) => Poll::Ready(Some(Ok(Bytes::copy_from_slice(buffer.filled())))),
            Poll::Ready(Err(error)) => Poll::Ready(Some(Err(error))),
            Poll::Pending => Poll::Pending,
        }
    }
}

fn header_value(value: &str) -> Result<axum::http::HeaderValue, ApiError> {
    value.parse().map_err(|_| ApiError::internal())
}

fn attachment(content_type: &'static str, name: &str, body: Body) -> Result<Response, ApiError> {
    let disposition = header_value(&format!("attachment; filename=\"{name}\""))?;
    Ok((
        [
            (header::CONTENT_DISPOSITION, disposition),
            (header::CONTENT_TYPE, header_value(content_type)?),
            (header::CACHE_CONTROL, header_value("no-store")?),
        ],
        body,
    )
        .into_response())
}

async fn list_keys(State(state): State<AppState>, _admin: Admin) -> Result<Json<Value>, ApiError> {
    let client = state.db.get().await.map_err(db)?;
    let keys = keys::list(&**client).await.map_err(db)?;
    let rows = client.query("SELECT target, actor_label FROM
        (SELECT DISTINCT ON (target) target,actor_label,created_at,id FROM audit_logs
         WHERE action IN ('backup.key.export','backup.key.download') ORDER BY target,created_at DESC,id DESC) viewed", &[]).await.map_err(db)?;
    let counts = client.query("SELECT key_id,count(*) FROM backup_catalog WHERE NOT historical AND file_name IS NOT NULL GROUP BY key_id", &[]).await.map_err(db)?
        .into_iter().map(|r| (r.get::<_, Option<Uuid>>(0), r.get::<_, i64>(1))).collect::<std::collections::HashMap<_,_>>();
    let mut result = Vec::new();
    for key in keys {
        let id = key.id.to_string();
        let actor = rows
            .iter()
            .find(|r| r.get::<_, Option<&str>>(0) == Some(&id))
            .and_then(|r| r.get::<_, Option<&str>>(1));
        let archives = counts.get(&Some(key.id)).copied().unwrap_or_default();
        let mut item = serde_json::to_value(key).map_err(|_| ApiError::internal())?;
        item["shownBy"] = json!(actor);
        item["archiveCount"] = json!(archives);
        result.push(item);
    }
    Ok(Json(json!(result)))
}

async fn rotate(
    State(state): State<AppState>,
    admin: Admin,
    Json(input): Json<ProofRef>,
) -> Result<Accepted, ApiError> {
    let mut client = state.db.get().await.map_err(db)?;
    let tx = client.transaction().await.map_err(db)?;
    UseProof::Once
        .consume(&tx, &admin, input.proof_id, &Command::Rotate)
        .await?;
    // One new key per admin at a time: a request that still waits or runs is the answer to the next one. The account
    // row that `consume` locks until the commit holds two requests at the same moment apart.
    let open: Option<Uuid> = tx
        .query_opt(
            "SELECT id FROM backup_requests WHERE kind='key_rotate' AND actor_id=$1 AND finished_at IS NULL
             ORDER BY created_at,id LIMIT 1",
            &[&admin.principal.user_id],
        )
        .await
        .map_err(db)?
        .map(|row| row.get(0));
    let queued = match open {
        Some(id) => (StatusCode::ACCEPTED, Json(json!({"id":id}))),
        None => queue(&tx, &admin, "key_rotate", None).await?,
    };
    tx.commit().await.map_err(db)?;
    Ok(queued)
}

async fn retire(
    State(state): State<AppState>,
    admin: Admin,
    Path(id): Path<Uuid>,
    Json(input): Json<ProofRef>,
) -> Result<Accepted, ApiError> {
    let mut client = state.db.get().await.map_err(db)?;
    let tx = client.transaction().await.map_err(db)?;
    UseProof::Once
        .consume(&tx, &admin, input.proof_id, &Command::Retire { id })
        .await?;
    let queued = queue(&tx, &admin, "key_retire", Some(&id.to_string())).await?;
    tx.commit().await.map_err(db)?;
    Ok(queued)
}

async fn export_material(
    state: &AppState,
    admin: &Admin,
    key: Uuid,
    operation: Uuid,
    download: bool,
) -> Result<(String, DateTime<Utc>, Option<DateTime<Utc>>), ApiError> {
    let mut client = state.db.get().await.map_err(db)?;
    let tx = client.transaction().await.map_err(db)?;
    let use_proof = if download {
        UseProof::Download
    } else {
        UseProof::Reveal
    };
    let expires = use_proof
        .consume(&tx, admin, operation, &Command::Export { id: key })
        .await?;
    let material = keys::show(
        &tx,
        &state.secrets,
        key,
        Some(&admin.principal.user_id),
        download,
    )
    .await
    .map_err(|_| {
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "backup_export_failed",
            "키를 내보내지 못했습니다.",
        )
    })?;
    let shown_at = if download {
        None
    } else {
        tx.query_one("SELECT revealed_at FROM backup_operation_proofs WHERE id=$1", &[&operation])
            .await.map_err(db)?.get(0)
    };
    tx.commit().await.map_err(db)?;
    Ok((keys::export_text(key, &material), expires, shown_at))
}

async fn reveal_key(
    State(state): State<AppState>,
    admin: Admin,
    Path(id): Path<Uuid>,
    Json(input): Json<ProofRef>,
) -> Result<Json<Value>, ApiError> {
    let (text, expires, shown_at) = export_material(&state, &admin, id, input.proof_id, false).await?;
    Ok(Json(json!({"text":text, "expiresAt":expires, "shownAt":shown_at})))
}

async fn download_key(
    State(state): State<AppState>,
    admin: Admin,
    Path(id): Path<Uuid>,
    Form(input): Form<ProofRef>,
) -> Result<Response, ApiError> {
    let (text, _, _) = export_material(&state, &admin, id, input.proof_id, true).await?;
    attachment(
        "text/plain; charset=utf-8",
        &format!("nwui-backup-key-{id}.txt"),
        Body::from(text),
    )
}

async fn confirm_key(
    State(state): State<AppState>,
    admin: Admin,
    Path(id): Path<Uuid>,
    Json(input): Json<ProofRef>,
) -> Result<Json<Value>, ApiError> {
    let mut client = state.db.get().await.map_err(db)?;
    let tx = client.transaction().await.map_err(db)?;
    UseProof::Confirm
        .consume(&tx, &admin, input.proof_id, &Command::Export { id })
        .await?;
    keys::confirm_saved(&tx, id, Some(&admin.principal.user_id))
        .await
        .map_err(db)?;
    tx.commit().await.map_err(db)?;
    Ok(Json(json!({"ok":true})))
}

async fn key_export_status(
    State(state): State<AppState>,
    admin: Admin,
    Path((id, operation)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        proof::export_status(&state, &admin, id, operation).await?,
    ))
}
