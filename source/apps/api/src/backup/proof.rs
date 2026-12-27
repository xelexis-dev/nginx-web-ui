use std::collections::BTreeMap;

use axum::{
    extract::FromRequestParts,
    http::{HeaderMap, StatusCode, request::Parts},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, TimeDelta, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio_postgres::Transaction;
use uuid::Uuid;

use crate::{
    auth::{
        account, passkey,
        passkey_ceremony::Ceremony,
        passkey_routes,
        principal::{self, SessionPrincipal, TwoFactorGate, Use, now_unix_ms},
        rbac::Action,
        session, token_digest,
    },
    error::ApiError,
    request_context::RequestContext,
    state::AppState,
};

use super::routes::db;

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "action",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Command {
    Download {
        id: Uuid,
    },
    Delete {
        id: Uuid,
    },
    Settings {
        enabled: bool,
        local_time: String,
        keep_scheduled: i32,
    },
    Rotate,
    Retire {
        id: Uuid,
    },
    Export {
        id: Uuid,
    },
}

impl Command {
    fn digest(&self) -> Result<String, ApiError> {
        Ok(token_digest(
            &serde_json::to_string(self).map_err(|_| ApiError::internal())?,
        ))
    }
}

pub struct Admin {
    pub principal: SessionPrincipal,
    session_digest: String,
}

impl FromRequestParts<AppState> for Admin {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let ctx = parts
            .extensions
            .get::<RequestContext>()
            .ok_or_else(ApiError::internal)?;
        Self::authenticate(state, &parts.headers, ctx).await
    }
}

impl Admin {
    async fn authenticate(
        state: &AppState,
        headers: &HeaderMap,
        ctx: &RequestContext,
    ) -> Result<Self, ApiError> {
        // A credential explicitly sent by a client cannot fall back to browser cookies.
        if headers.contains_key(axum::http::header::AUTHORIZATION) {
            return Err(principal::session_only());
        }
        let principal = principal::require_user(
            state,
            headers,
            ctx,
            Some(Action::UserManage),
            TwoFactorGate::Enforce,
            Use::SessionOnly,
        )
        .await?
        .into_session()?;
        let claims = principal::session_claims(state, headers, ctx, now_unix_ms() / 1000)
            .ok_or_else(ApiError::session_required)?;
        let id = session::session_id(&claims).ok_or_else(ApiError::session_required)?;
        let epoch = claims
            .get("restoreEpoch")
            .and_then(Value::as_str)
            .and_then(|epoch| epoch.parse::<Uuid>().ok());
        let session_digest = token_digest(
            &json!((&principal.user_id, id, principal.session_version, epoch)).to_string(),
        );
        Ok(Self {
            principal,
            session_digest,
        })
    }

    async fn lock_account(&self, tx: &Transaction<'_>) -> Result<tokio_postgres::Row, ApiError> {
        let user = tx.query_opt(
            "SELECT role::text, session_version, password_hash, totp_secret, totp_enabled, enabled, approved, passkey_user_handle FROM users WHERE id=$1 FOR UPDATE",
            &[&self.principal.user_id],
        ).await.map_err(db)?.ok_or_else(ApiError::unauthorized)?;
        if user.get::<_, &str>(0) != "admin"
            || user.get::<_, i32>("session_version") != self.principal.session_version
            || !user.get::<_, bool>("enabled")
            || !user.get::<_, bool>("approved")
        {
            return Err(ApiError::forbidden());
        }
        Ok(user)
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "method",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Input {
    Authenticator {
        command: Command,
        current_password: Option<String>,
        code: Option<String>,
    },
    PasskeyStart {
        command: Command,
    },
    PasskeyFinish {
        command: Command,
        challenge_id: Uuid,
        credential: String,
    },
}

pub fn invalid() -> ApiError {
    ApiError::new(
        StatusCode::FORBIDDEN,
        "backup_proof_invalid",
        "이 본인 확인을 쓸 수 없습니다. 다시 본인 확인을 하세요.",
    )
}
fn unavailable() -> ApiError {
    ApiError::new(
        StatusCode::FORBIDDEN,
        "backup_proof_unavailable",
        "계정에 사용할 수 있는 인증 수단이 없습니다. 2단계 인증을 설정하세요.",
    )
}

pub async fn options(
    state: &AppState,
    admin: &Admin,
    ctx: &RequestContext,
) -> Result<Value, ApiError> {
    let client = state.db.get().await.map_err(db)?;
    let origin = passkey_routes::available(state, ctx)
        .ok()
        .map(|(_, origin)| origin);
    let row = client
        .query_one(
            "SELECT password_hash IS NOT NULL, totp_enabled AND totp_secret IS NOT NULL,
         EXISTS(SELECT 1 FROM user_passkeys WHERE user_id=$1 AND origin=$2) FROM users WHERE id=$1",
            &[&admin.principal.user_id, &origin],
        )
        .await
        .map_err(db)?;
    Ok(
        json!({"password": row.get::<_, bool>(0), "authenticator": row.get::<_, bool>(1), "passkey": row.get::<_, bool>(2)}),
    )
}

pub async fn issue(
    state: &AppState,
    admin: &Admin,
    ctx: &RequestContext,
    input: Input,
) -> Result<Value, ApiError> {
    match input {
        Input::Authenticator {
            command,
            current_password,
            code,
        } => {
            let id = &admin.principal.user_id;
            let (hash, secret, enrolled) = {
                let client = state.db.get().await.map_err(db)?;
                let row = client
                    .query_one(
                        "SELECT password_hash,totp_secret,totp_enabled FROM users WHERE id=$1",
                        &[id],
                    )
                    .await
                    .map_err(db)?;
                (
                    row.get::<_, Option<String>>(0),
                    row.get::<_, Option<String>>(1),
                    row.get::<_, bool>(2),
                )
            };
            if (enrolled && secret.is_none()) || (!enrolled && hash.is_none()) {
                return Err(unavailable());
            }
            let current = current_password.as_deref().unwrap_or("");
            let code = crate::crypto::js_trim(code.as_deref().unwrap_or(""));
            // Every blank is named at once, before either check can count an attempt.
            let mut blank = BTreeMap::new();
            if hash.is_some() && current.is_empty() {
                blank.insert(
                    "currentPassword".to_owned(),
                    "현재 비밀번호를 입력하세요.".to_owned(),
                );
            }
            if enrolled && code.is_empty() {
                blank.insert(
                    "code".to_owned(),
                    account::REGENERATE_CODE_MISSING.to_owned(),
                );
            }
            if !blank.is_empty() {
                return Err(account::invalid(blank));
            }
            if let Some(ref hash) = hash {
                account::check_password_against(state, id, current, hash.clone()).await?;
            }
            if enrolled {
                account::prove_authenticator_code(state, ctx, id, secret.clone(), code).await?;
            }
            let proved_at = Utc::now();
            let mut client = state.db.get().await.map_err(db)?;
            let tx = client.transaction().await.map_err(db)?;
            let user = admin.lock_account(&tx).await?;
            if user.get::<_, bool>("totp_enabled") != enrolled
                || user.get::<_, Option<&str>>("totp_secret") != secret.as_deref()
                || user.get::<_, Option<&str>>("password_hash") != hash.as_deref()
            {
                return Err(invalid());
            }
            let view = insert_proof(&tx, admin, &command, None, proved_at).await?;
            tx.commit().await.map_err(db)?;
            Ok(view)
        }
        Input::PasskeyStart { command } => {
            passkey_routes::start_budget(state, ctx)?;
            let (rp, origin) = passkey_routes::available(state, ctx)?;
            let mut challenge = [0; 32];
            getrandom::fill(&mut challenge).map_err(|_| ApiError::internal())?;
            let mut client = state.db.get().await.map_err(db)?;
            let tx = client.transaction().await.map_err(db)?;
            admin.lock_account(&tx).await?;
            let ids = tx.query("SELECT credential_id FROM user_passkeys WHERE user_id=$1 AND rp_id=$2 AND origin=$3",
                &[&admin.principal.user_id, &rp, &origin]).await.map_err(db)?
                .iter().map(|row| json!({"type":"public-key", "id":URL_SAFE_NO_PAD.encode(row.get::<_, &[u8]>(0))})).collect::<Vec<_>>();
            if ids.is_empty() {
                return Err(unavailable());
            }
            let mut view = insert_proof(
                &tx,
                admin,
                &command,
                Some((&challenge, &origin)),
                Utc::now(),
            )
            .await?;
            tx.commit().await.map_err(db)?;
            view["publicKey"] = json!({"challenge":URL_SAFE_NO_PAD.encode(challenge), "rpId":rp, "userVerification":"required", "timeout":300000, "allowCredentials":ids});
            Ok(view)
        }
        Input::PasskeyFinish {
            command,
            challenge_id,
            credential,
        } => {
            passkey_routes::start_budget(state, ctx)?;
            let (rp, origin) = passkey_routes::available(state, ctx)?;
            let mut client = state.db.get().await.map_err(db)?;
            let digest = command.digest()?;
            // The assertion consumes its challenge even if verification fails.
            let row = client.query_opt(
                "DELETE FROM backup_operation_proofs WHERE id=$1 AND session_digest=$2 AND operation_digest=$3
                 AND challenge IS NOT NULL AND challenge_origin=$4 AND expires_at>clock_timestamp() RETURNING challenge,expires_at",
                &[&challenge_id, &admin.session_digest, &digest, &origin],
            ).await.map_err(db)?.ok_or_else(invalid)?;
            let challenge = row
                .get::<_, Vec<u8>>(0)
                .try_into()
                .map_err(|_| ApiError::internal())?;
            let expires_at: DateTime<Utc> = row.get(1);
            let ceremony = Ceremony {
                challenge,
                rp_id: rp,
                origin,
                expires_ms: expires_at.timestamp_millis(),
                registration: None,
            };
            let assertion = passkey::parse_assertion(&credential).map_err(|_| invalid())?;
            let tx = client.transaction().await.map_err(db)?;
            let user = admin.lock_account(&tx).await?;
            let handle = user
                .get::<_, Option<&[u8]>>("passkey_user_handle")
                .ok_or_else(invalid)?;
            let key = tx.query_opt("SELECT * FROM user_passkeys WHERE credential_id=$1 AND user_id=$2 AND rp_id=$3 FOR UPDATE",
                &[&assertion.raw_id(), &admin.principal.user_id, &ceremony.rp_id]).await.map_err(db)?.ok_or_else(invalid)?;
            let verified = passkey_routes::verify_assertion(&assertion, &ceremony, &key, handle)?;
            passkey_routes::current_ceremony(state, ctx, &ceremony)?;
            if !passkey::counter_accepts(
                key.get::<_, i64>("sign_count") as u32,
                verified.sign_count,
            ) {
                return Err(invalid());
            }
            tx.execute("UPDATE user_passkeys SET sign_count=$2, backup_state=$3,last_used_at=now() WHERE id=$1",
                &[&key.get::<_, &str>("id"), &i64::from(verified.sign_count), &verified.backup_state]).await.map_err(db)?;
            let view = insert_proof(&tx, admin, &command, None, Utc::now()).await?;
            tx.commit().await.map_err(db)?;
            Ok(view)
        }
    }
}

async fn insert_proof(
    tx: &Transaction<'_>,
    admin: &Admin,
    command: &Command,
    ceremony: Option<(&[u8], &str)>,
    issued_at: DateTime<Utc>,
) -> Result<Value, ApiError> {
    tx.execute(
        "DELETE FROM backup_operation_proofs WHERE expires_at < now() - interval '25 minutes'",
        &[],
    )
    .await
    .map_err(db)?;
    let id = Uuid::new_v4();
    let (challenge, origin) = ceremony.unzip();
    let expires_at = issued_at + TimeDelta::minutes(5);
    let proved_at = challenge.is_none().then_some(issued_at);
    tx.execute(
        "INSERT INTO backup_operation_proofs(id,session_digest,operation_digest,challenge,challenge_origin,expires_at,proved_at)
         VALUES($1,$2,$3,$4,$5,$6,$7)",
        &[&id, &admin.session_digest, &command.digest()?, &challenge, &origin, &expires_at, &proved_at],
    ).await.map_err(db)?;
    Ok(json!({"id": id, "expiresAt": expires_at}))
}

#[derive(Clone, Copy)]
pub enum UseProof {
    Once,
    Reveal,
    Download,
    Confirm,
}

impl UseProof {
    pub async fn consume(
        self,
        tx: &Transaction<'_>,
        admin: &Admin,
        id: Uuid,
        command: &Command,
    ) -> Result<DateTime<Utc>, ApiError> {
        admin.lock_account(tx).await?;
        let (column, guard) = match self {
            Self::Once => ("consumed_at", "expires_at > clock_timestamp()"),
            Self::Reveal => ("revealed_at", "expires_at > clock_timestamp()"),
            Self::Download => ("downloaded_at", "expires_at > clock_timestamp()"),
            Self::Confirm => (
                "confirmed_at",
                "proved_at + interval '30 minutes' > clock_timestamp() AND (revealed_at IS NOT NULL OR downloaded_at IS NOT NULL)",
            ),
        };
        let digest = command.digest()?;
        let row = tx
            .query_opt(
                &format!(
                    "UPDATE backup_operation_proofs SET {column}=clock_timestamp()
            WHERE id=$1 AND session_digest=$2 AND operation_digest=$3 AND proved_at IS NOT NULL
            AND {column} IS NULL AND {guard} RETURNING expires_at"
                ),
                &[&id, &admin.session_digest, &digest],
            )
            .await
            .map_err(db)?;
        if let Some(row) = row {
            return Ok(row.get(0));
        }
        let entry = tx.query_opt(
            &format!("SELECT {column} IS NOT NULL,expires_at<=clock_timestamp() FROM backup_operation_proofs
            WHERE id=$1 AND session_digest=$2 AND operation_digest=$3 AND proved_at IS NOT NULL"),
            &[&id, &admin.session_digest, &digest],
        ).await.map_err(db)?;
        if let Some(entry) = entry {
            if entry.get(0) {
                return Err(ApiError::new(
                    StatusCode::CONFLICT,
                    "backup_proof_used",
                    "이 본인 확인으로는 이미 처리했습니다.",
                ));
            }
            if entry.get(1) {
                return Err(ApiError::new(
                    StatusCode::CONFLICT,
                    "backup_proof_expired",
                    "본인 확인 시간이 지났습니다.",
                ));
            }
        }
        Err(invalid())
    }
}

pub async fn export_status(
    state: &AppState,
    admin: &Admin,
    key: Uuid,
    operation: Uuid,
) -> Result<Value, ApiError> {
    let client = state.db.get().await.map_err(db)?;
    let row = client
        .query_opt(
            "SELECT downloaded_at, expires_at FROM backup_operation_proofs
        WHERE id=$1 AND session_digest=$2 AND operation_digest=$3 AND proved_at IS NOT NULL",
            &[
                &operation,
                &admin.session_digest,
                &Command::Export { id: key }.digest()?,
            ],
        )
        .await
        .map_err(db)?
        .ok_or_else(invalid)?;
    let downloaded_at: Option<DateTime<Utc>> = row.get(0);
    Ok(json!({"downloaded":downloaded_at.is_some(), "downloadedAt":downloaded_at, "expiresAt":row.get::<_, DateTime<Utc>>(1)}))
}
