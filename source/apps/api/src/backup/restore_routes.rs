use axum::{
    Extension, Json, Router,
    extract::{FromRequest, Path, Request, State},
    http::{HeaderMap, StatusCode, header},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{
    auth::{principal::{TwoFactorGate, Use, UserPrincipal, db_unavailable, require_user}, rbac::Action},
    certificates::restore_holds,
    error::ApiError,
    request_context::RequestContext,
    state::AppState,
};

use super::{audit, files::Directory};

pub(crate) fn router() -> Router<AppState> {
    Router::new()
        .route("/api/ui/v1/admin/backups/restore", get(record))
        .route("/api/ui/v1/admin/backups/restore/acknowledge", post(acknowledge))
        .route("/api/ui/v1/admin/backups/restore/confirm-schedule", post(confirm_schedule))
        .route("/api/ui/v1/admin/backups/restore/holds", get(all_holds))
        .route("/api/ui/v1/certificates/{id}/restore-holds", get(certificate_holds))
        .route("/api/ui/v1/admin/backups/restore/holds/{id}/release", post(release))
        .route("/api/ui/v1/admin/backups/restore/holds/{id}/restart", post(restart))
}

async fn admin(state: &AppState, headers: &HeaderMap, ctx: &RequestContext, action: Action) -> Result<UserPrincipal, ApiError> {
    if headers.contains_key(header::AUTHORIZATION) && !crate::auth::user_token::is_user_token_request(headers) {
        return Err(ApiError::session_required());
    }
    let actor = require_user(state, headers, ctx, Some(Action::UserManage), TwoFactorGate::Enforce, Use::SessionOnly).await?;
    if action != Action::UserManage {
        crate::auth::principal::authorize(state, &actor, ctx, action).await?;
    }
    Ok(actor)
}

async fn record(State(state): State<AppState>, Extension(ctx): Extension<RequestContext>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    admin(&state, &headers, &ctx, Action::UserManage).await?;
    let client = state.db.get().await.map_err(|_| db_unavailable())?;
    let row = client.query_opt("SELECT restore_record || jsonb_build_object(
        'epoch',restore_epoch,'acknowledgedBy',restore_acknowledged_by,'acknowledgedAt',restore_acknowledged_at,
        'previousSchedule',restore_record->'previousSchedule')
        FROM app_settings WHERE id='current' AND restore_epoch IS NOT NULL", &[]).await.map_err(|_| db_unavailable())?;
    Ok(Json(json!({"restore":row.and_then(|row| row.get::<_, Option<Value>>(0))})))
}

#[derive(Deserialize)]
struct Acknowledge { epoch: Uuid }

async fn acknowledge(
    State(state): State<AppState>, Extension(ctx): Extension<RequestContext>, request: Request,
) -> Result<Json<Value>, ApiError> {
    let actor = admin(&state, request.headers(), &ctx, Action::UserManage).await?;
    let input: Acknowledge = read_json(request, &state).await?;
    let mut client = state.db.get().await.map_err(|_| db_unavailable())?;
    let tx = client.transaction().await.map_err(|_| db_unavailable())?;
    let changed = tx.execute("UPDATE app_settings SET restore_acknowledged_at=now(),restore_acknowledged_by=$2
        WHERE id='current' AND restore_epoch=$1 AND restore_acknowledged_at IS NULL", &[&input.epoch,&actor.user_id])
        .await.map_err(|_| db_unavailable())?;
    if changed == 1 {
        audit(&*tx, Some(&actor.user_id), "backup:restore-acknowledge", input.epoch, None)
            .await.map_err(|_| db_unavailable())?;
    } else {
        let current = tx.query_opt("SELECT 1 FROM app_settings WHERE id='current' AND restore_epoch=$1", &[&input.epoch])
            .await.map_err(|_| db_unavailable())?;
        if current.is_none() {
            return Err(refresh_needed());
        }
    }
    tx.commit().await.map_err(|_| db_unavailable())?;
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)]
#[serde(rename_all="camelCase")]
struct ScheduleConfirmation { epoch: Uuid, key_id: Uuid, location: String }

fn refresh_needed() -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "restore_refresh_needed", "복원 상태 또는 백업 설정이 바뀌었습니다. 새로고침한 뒤 다시 확인하세요.")
}

async fn confirm_schedule(
    State(state): State<AppState>, Extension(ctx): Extension<RequestContext>, request: Request,
) -> Result<Json<Value>, ApiError> {
    let actor = admin(&state, request.headers(), &ctx, Action::UserManage).await?;
    let input: ScheduleConfirmation = read_json(request, &state).await?;
    let mut client = state.db.get().await.map_err(|_| db_unavailable())?;
    let tx = client.transaction().await.map_err(|_| db_unavailable())?;
    let location = Directory::configured_location().map_err(|_| refresh_needed())?;
    if input.location != location {
        return Err(refresh_needed());
    }
    let key = tx.query_opt("SELECT id FROM backup_keys WHERE is_current AND id=$1 AND saved_at IS NOT NULL FOR SHARE", &[&input.key_id])
        .await.map_err(|_| db_unavailable())?;
    if key.is_none() {
        return Err(refresh_needed());
    }
    let current = tx.query_opt("SELECT restore_confirmed_key_id=$2 AND restore_confirmed_location=$3
        FROM app_settings WHERE id='current' AND restore_epoch=$1 FOR UPDATE", &[&input.epoch,&input.key_id,&location])
        .await.map_err(|_| db_unavailable())?.ok_or_else(refresh_needed)?;
    if current.get::<_, Option<bool>>(0) != Some(true) {
        tx.execute("UPDATE app_settings SET restore_confirmed_key_id=$2,restore_confirmed_location=$3
            WHERE id='current' AND restore_epoch=$1", &[&input.epoch,&input.key_id,&location])
            .await.map_err(|_| db_unavailable())?;
        audit(&*tx, Some(&actor.user_id), "backup:restore-confirm-schedule", input.epoch,
            Some(json!({"keyId":input.key_id,"location":location}))).await.map_err(|_| db_unavailable())?;
    }
    tx.commit().await.map_err(|_| db_unavailable())?;
    Ok(Json(json!({"ok":true})))
}

async fn read_json<T: serde::de::DeserializeOwned>(request: Request, state: &AppState) -> Result<T, ApiError> {
    Json::<T>::from_request(request, state).await.map(|Json(body)| body)
        .map_err(|error| ApiError::new(error.status(), "bad_request", "복원 요청 형식을 확인하세요."))
}

async fn all_holds(State(state): State<AppState>, Extension(ctx): Extension<RequestContext>, headers: HeaderMap) -> Result<Json<Vec<Value>>, ApiError> {
    admin(&state, &headers, &ctx, Action::ConfigRead).await?;
    let client = state.db.get().await.map_err(|_| db_unavailable())?;
    Ok(Json(restore_holds::list(&**client, None).await?))
}

async fn certificate_holds(State(state): State<AppState>, Extension(ctx): Extension<RequestContext>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Vec<Value>>, ApiError> {
    admin(&state, &headers, &ctx, Action::ConfigRead).await?;
    let client = state.db.get().await.map_err(|_| db_unavailable())?;
    Ok(Json(restore_holds::list(&**client, Some(&id)).await?))
}

async fn release(State(state): State<AppState>, Extension(ctx): Extension<RequestContext>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let admin = admin(&state, &headers, &ctx, Action::ConfigWrite).await?;
    restore_holds::resolve(&state, id.parse().map_err(|_| ApiError::not_found())?, &admin.actor(&ctx), false).await?;
    Ok(Json(json!({"ok":true})))
}

async fn restart(State(state): State<AppState>, Extension(ctx): Extension<RequestContext>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let admin = admin(&state, &headers, &ctx, Action::NginxReload).await?;
    restore_holds::resolve(&state, id.parse().map_err(|_| ApiError::not_found())?, &admin.actor(&ctx), true).await?;
    Ok(Json(json!({"ok":true})))
}
