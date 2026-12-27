//! Durable certificate/job storage; no network side effect occurs in a transaction.
use super::{
    protocol::{create_account_key, resolve_directory_url},
    service::CertificateInput,
};
use crate::{
    auth::{
        audit::{self, AuditEntry},
        principal::db_unavailable,
    },
    contracts::Actor,
    error::ApiError,
    state::AppState,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio_postgres::GenericClient;

#[derive(Deserialize)]
pub struct Certificate {
    pub id: String,
    pub domains: Value,
    pub alias: Option<String>,
    pub status: String,
    pub source: String,
    pub staging: bool,
    pub challenge_type: String,
    pub dns_provider: Option<String>,
    pub dns_provider_token_enc: Option<String>,
    pub cert_pem: Option<String>,
    pub key_pem: Option<String>,
    pub dns_order: Option<Value>,
    pub issued_at: Option<DateTime<Utc>>,
    pub expires_at: Option<DateTime<Utc>>,
    pub last_attempt_at: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
    pub failure_count: i32,
    pub issue_log: Value,
    pub created_at: DateTime<Utc>,
}
impl Certificate {
    pub fn names(&self) -> Vec<String> {
        self.domains
            .as_array()
            .map(|v| {
                v.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default()
    }
}
pub async fn get(db: &impl GenericClient, id: &str, lock: bool) -> Result<Certificate, ApiError> {
    read(db, id, if lock {
        "SELECT to_jsonb(c) FROM certificates c WHERE id=$1 FOR UPDATE"
    } else {
        "SELECT to_jsonb(c) FROM certificates c WHERE id=$1"
    }).await
}
/// Locks a certificate that the caller goes on to change.
///
/// Lock order against 「적용」 and a rollback (`lock_tables` in `publisher/apply.rs`): both hold the
/// whole table IN SHARE MODE until they end. That lets a row lock through and stops the UPDATE
/// after it. The rollback then writes servers, whose foreign key needs KEY SHARE on this row. `FOR
/// UPDATE` refuses that, and each would wait for the other. So: this weaker lock where the row is
/// only changed (also `settle` and the end of `cleanup` in `jobs.rs`), and the table before the row
/// where it is deleted (`service::remove`). The job of the certificate always comes after it.
pub(super) async fn get_to_change(db: &impl GenericClient, id: &str) -> Result<Certificate, ApiError> {
    read(db, id, "SELECT to_jsonb(c) FROM certificates c WHERE id=$1 FOR NO KEY UPDATE").await
}
async fn read(db: &impl GenericClient, id: &str, sql: &str) -> Result<Certificate, ApiError> {
    let row = db
        .query_opt(sql, &[&id])
        .await
        .map_err(|_| db_unavailable())?
        .ok_or_else(ApiError::not_found)?;
    serde_json::from_value(row.get(0)).map_err(|_| ApiError::internal())
}
pub async fn active(db: &impl GenericClient, id: &str) -> Result<bool, ApiError> {
    Ok(db.query_opt("SELECT id FROM certificate_jobs WHERE certificate_id=$1 AND state IN ('queued','active','cleanup')",&[&id]).await.map_err(|_|db_unavailable())?.is_some())
}
pub async fn audit(
    db: &impl GenericClient,
    actor: &Actor,
    action: &str,
    id: &str,
    after: Value,
) -> Result<(), ApiError> {
    // A queued job can outlive its requesting account. Keep its attribution as
    // a label rather than failing the certificate commit on the audit FK.
    let actor_id = if let Some(id) = &actor.id {
        db.query_opt("SELECT id FROM users WHERE id=$1 FOR KEY SHARE", &[id])
            .await
            .map_err(|_| db_unavailable())?
            .map(|row| row.get::<_, String>(0))
    } else {
        None
    };
    let actor_label = actor.label.clone().or_else(|| {
        if actor_id.is_none() {
            actor.id.as_ref().map(|id| format!("deleted-user:{id}"))
        } else {
            None
        }
    });
    audit::write(
        db,
        &AuditEntry {
            actor_id,
            actor_label,
            via: actor.via.clone(),
            ip: actor.ip.clone(),
            action: action.into(),
            target: Some(id.into()),
            after: Some(after),
            ..Default::default()
        },
    )
    .await
    .map_err(|_| db_unavailable())
}
pub async fn account(
    db: &impl GenericClient,
    state: &AppState,
    staging: bool,
    email: &str,
) -> Result<(String, String), ApiError> {
    let directory = resolve_directory_url(staging, state.config.acme_directory_url.as_deref());
    let key = create_account_key().map_err(|_| ApiError::internal())?;
    let sealed = state.secrets.seal(&key).map_err(|_| ApiError::internal())?;
    let row=db.query_one("INSERT INTO acme_accounts(id,directory_url,email,account_key_pem) VALUES($1,$2,$3,$4) ON CONFLICT(directory_url) DO UPDATE SET email=EXCLUDED.email RETURNING account_key_pem",&[&uuid::Uuid::new_v4().to_string(),&directory,&email,&sealed]).await.map_err(|_|db_unavailable())?;
    let stored: String = row.get(0);
    let key = state
        .secrets
        .open_maybe_plain(Some(&stored))
        .ok_or_else(ApiError::internal)?;
    Ok((directory, key))
}
#[derive(Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Trigger {
    Manual,
    #[default]
    Automatic,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsCheckOptions {
    #[serde(default)]
    pub trigger: Trigger,
    #[serde(default)]
    pub skip_dns_check: bool,
}

/// Plaintext exists only in memory; the entire snapshot is sealed in payload_enc.
#[derive(Serialize, Deserialize)]
pub struct JobPayload {
    pub directory: String,
    pub account_key: String,
    pub email: String,
    pub domains: Vec<String>,
    pub dns_token: Option<String>,
    pub dns_order: Option<Value>,
    #[serde(flatten)]
    pub dns_check: DnsCheckOptions,
}
impl JobPayload {
    /// For a job that only hands a saved certificate to nginx: no ACME account, order or token.
    /// The worker opens the snapshot of every job, so this one is sealed as well.
    fn deployment(domains: Vec<String>) -> Self {
        Self {
            directory: String::new(),
            account_key: String::new(),
            email: String::new(),
            domains,
            dns_token: None,
            dns_order: None,
            dns_check: DnsCheckOptions::default(),
        }
    }
}
pub async fn payload(
    db: &impl GenericClient,
    state: &AppState,
    cert: &Certificate,
) -> Result<JobPayload, ApiError> {
    let directory = resolve_directory_url(cert.staging, state.config.acme_directory_url.as_deref());
    let row = db
        .query_opt(
            "SELECT email,account_key_pem FROM acme_accounts WHERE directory_url=$1",
            &[&directory],
        )
        .await
        .map_err(|_| db_unavailable())?
        .ok_or_else(|| super::service::conflict("ACME 계정을 찾을 수 없습니다."))?;
    let stored: String = row.get(1);
    Ok(JobPayload {
        directory,
        account_key: state
            .secrets
            .open_maybe_plain(Some(&stored))
            .ok_or_else(ApiError::internal)?,
        email: row.get(0),
        domains: cert.names(),
        dns_token: state.secrets.open(cert.dns_provider_token_enc.as_deref()),
        dns_order: cert.dns_order.clone(),
        dns_check: DnsCheckOptions::default(),
    })
}
pub fn job_kind(input: &CertificateInput) -> &'static str {
    if input.challenge_type == "http-01" {
        "http"
    } else if input.dns_provider.as_deref() == Some("cloudflare") {
        "dns_auto"
    } else {
        "dns_begin"
    }
}
pub fn cert_kind(cert: &Certificate) -> &'static str {
    if cert.challenge_type == "http-01" {
        "http"
    } else if cert.dns_provider.as_deref() == Some("cloudflare") {
        "dns_auto"
    } else {
        "dns_begin"
    }
}
/// Ends the open deployment of an uploaded certificate and returns its error. A pass of the worker
/// or a request that still works on it then writes nothing (`jobs::settle`).
pub(super) async fn close_deployment(
    db: &impl GenericClient,
    id: &str,
) -> Result<Option<String>, ApiError> {
    Ok(db.query_opt("UPDATE certificate_jobs SET state='cancelled',deploy_pending=false,payload_enc='',updated_at=now() WHERE certificate_id=$1 AND state IN ('queued','active','cleanup') RETURNING error",&[&id])
        .await.map_err(|_| db_unavailable())?.and_then(|row| row.get(0)))
}
/// The deployment of an uploaded certificate, written with its file. The request that saved the
/// file deploys it and settles this job; the worker takes it if that request died. A request needs
/// at most about 5 minutes, counted from here and not from the start of a transaction that may
/// have waited for the certificate.
pub(super) async fn open_deployment(
    db: &impl GenericClient,
    state: &AppState,
    cert: &Certificate,
    domains: &[String],
    actor: &Actor,
    error: Option<&str>,
) -> Result<String, ApiError> {
    let payload = JobPayload::deployment(domains.to_vec());
    let sealed = state
        .secrets
        .seal(&serde_json::to_string(&payload).map_err(|_| ApiError::internal())?)
        .map_err(|_| ApiError::internal())?;
    let id = uuid::Uuid::new_v4().to_string();
    let name = cert.alias.as_ref().or_else(|| domains.first());
    db.execute("INSERT INTO certificate_jobs(id,certificate_id,kind,mode,state,deploy_pending,payload_enc,actor,certificate_name,error,updated_at) VALUES($1,$2,'http','renew','cleanup',true,$3,$4,$5,$6,clock_timestamp()+interval '6 minutes')",&[&id,&cert.id,&sealed,&json!(actor),&name,&error]).await.map_err(|_| db_unavailable())?;
    Ok(id)
}
pub async fn enqueue(
    db: &impl GenericClient,
    state: &AppState,
    cert: &Certificate,
    kind: &str,
    mode: &str,
    actor: &Actor,
    dns_check: DnsCheckOptions,
) -> Result<String, ApiError> {
    super::restore_holds::guarded(db, &cert.id).await?;
    if active(db, &cert.id).await? {
        return Err(super::service::conflict("발급이 진행 중입니다."));
    }
    let mut payload = payload(db, state, cert).await?;
    payload.dns_check = dns_check;
    let sealed = state
        .secrets
        .seal(&serde_json::to_string(&payload).map_err(|_| ApiError::internal())?)
        .map_err(|_| ApiError::internal())?;
    let id = uuid::Uuid::new_v4().to_string();
    let name = cert.alias.clone().or_else(|| cert.names().into_iter().next());
    db.execute("INSERT INTO certificate_jobs(id,certificate_id,kind,mode,payload_enc,actor,certificate_name) VALUES($1,$2,$3,$4,$5,$6,$7)",&[&id,&cert.id,&kind,&mode,&sealed,&json!(actor),&name]).await.map_err(|e|if e.code()==Some(&tokio_postgres::error::SqlState::UNIQUE_VIOLATION){super::service::conflict("발급이 진행 중입니다.")}else{db_unavailable()})?;
    Ok(id)
}
