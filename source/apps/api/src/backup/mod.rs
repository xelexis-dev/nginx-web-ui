pub mod routes;
mod proof;
pub mod files;
pub mod format;
pub mod keys;
pub mod snapshot;

mod cli;
mod restore;
mod restore_routes;
pub(crate) use restore_routes::router;
mod service;
pub use cli::run_cli;
pub use files::check_access_probe;
pub use service::{run_service, verify_archive};

use anyhow::{Context, Result, ensure};
use serde_json::Value;
use tokio_postgres::{Client, GenericClient};
use uuid::Uuid;

use crate::{
    auth::audit::{self, AuditEntry},
    config::RuntimeConfig,
    crypto::SecretBox,
    db_upgrade::{inspect::Connection, key_file, paths},
};

const BACKUP_LOCK: i64 = 0x4e575549_4241434b;
const DEADLINE: std::time::Duration = std::time::Duration::from_secs(30 * 60);

struct Runtime {
    config: RuntimeConfig,
    pg: tokio_postgres::Config,
    data_key: [u8; 32],
    secrets: SecretBox,
}

impl Runtime {
    fn load() -> Result<Self> {
        ensure!(unsafe { libc::geteuid() } == 0, "backup_root_required");
        let config = RuntimeConfig::read(crate::nonroot::runner_value)?;
        let mut pg: tokio_postgres::Config = config.database_url.parse()?;
        pg.connect_timeout(std::time::Duration::from_secs(10));
        pg.options(
            "-c search_path=pg_catalog,public -c lock_timeout=10000 -c statement_timeout=1800000",
        );
        let app = std::path::Path::new(paths::APPROOT);
        let path = paths::resolve_data_key_file(app, Some(config.data_key_file.as_os_str()));
        let material = key_file::read_key_file(&path, key_file::canonical_policy(app, &path))
            .map_err(|_| anyhow::anyhow!("backup_data_key_unavailable"))?;
        let mut data_key = [0; 32];
        hex::decode_to_slice(
            crate::crypto::js_trim(std::str::from_utf8(&material.bytes)?),
            &mut data_key,
        )?;
        Ok(Self {
            config,
            pg,
            data_key,
            secrets: material.secrets,
        })
    }

    async fn connect(&self) -> Result<Connection> {
        Connection::open(&self.pg).await.context("backup_db_unavailable")
    }
}

async fn acquire_db_lock(db: &Client) -> Result<()> {
    let ok = db
        .query_one("SELECT pg_try_advisory_lock($1)", &[&BACKUP_LOCK])
        .await?
        .get::<_, bool>(0);
    ensure!(ok, "backup_busy");
    Ok(())
}

async fn audit(
    db: &impl GenericClient,
    actor: Option<&str>,
    action: &str,
    id: Uuid,
    after: Option<Value>,
) -> Result<()> {
    audit::write(
        db,
        &AuditEntry {
            actor_id: actor.map(str::to_owned),
            action: action.to_owned(),
            target: Some(id.to_string()),
            after,
            ..AuditEntry::default()
        },
    )
    .await?;
    Ok(())
}

fn code(error: &anyhow::Error) -> &'static str {
    const CODES: &[&str] = &[
        "backup_busy",
        "backup_disk_full",
        "backup_location_unavailable",
        "backup_db_unavailable",
        "backup_data_key_unavailable",
        "backup_pg_unsupported",
        "backup_timeout",
        "backup_file_invalid",
        "backup_delete_protected",
        "backup_delete_rate_limited",
        "backup_key_not_saved",
        "backup_key_not_shown",
        "backup_key_current",
        "backup_key_in_use",
        "backup_key_missing",
        "backup_key_unreadable",
        "backup_key_generation_failed",
        "backup_root_required",
        "backup_label_invalid",
        "backup_not_found",
        "backup_interrupted",
        "verify_failed",
        "key_mismatch",
        "usage",
        "not_empty",
        "backup_newer",
        "restore_incomplete",
        "auth_secret_headroom",
    ];
    for reason in error.chain() {
        if let Some(found) = CODES.iter().find(|&&code| reason.to_string() == code) {
            return found;
        }
        if reason
            .downcast_ref::<std::io::Error>()
            .and_then(std::io::Error::raw_os_error)
            == Some(libc::ENOSPC)
        {
            return "backup_disk_full";
        }
    }
    "backup_failed"
}

#[cfg(test)]
#[path = "../../tests/auth_support/mod.rs"]
mod auth_support;
