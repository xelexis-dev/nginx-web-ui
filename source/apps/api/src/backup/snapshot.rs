use std::{
    collections::BTreeMap,
    fs::File,
    io::{self, Write},
    os::{
        fd::AsRawFd,
        unix::{fs::OpenOptionsExt, process::CommandExt},
    },
    process::Stdio,
};

use anyhow::{Context, Result, ensure};
use futures_core::Stream as _;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::process::Command;
use tokio_postgres::{GenericClient, config::Host};

use super::format::{Manifest, MigrationReceipt};
use crate::{
    config::RuntimeConfig,
    crypto::{SealedState, SecretBox},
    db_upgrade::inspect,
};

const POSTGRES_BIN: &str = "/usr/lib/postgresql/17/bin";
const SEALED_COLUMNS: &[(&str, &str, &str)] = &[
    ("acme_accounts", "account_key_pem", "account_key_pem"),
    ("backup_keys", "sealed_key", "sealed_key"),
    ("certificate_jobs", "payload_enc", "payload_enc"),
    ("certificates", "dns_order", "dns_order->>'keyPem'"),
    (
        "certificates",
        "dns_provider_token_enc",
        "dns_provider_token_enc",
    ),
    ("certificates", "key_pem", "key_pem"),
    ("nodes", "token_enc", "token_enc"),
    ("oauth_providers", "client_secret_enc", "client_secret_enc"),
    ("smtp_settings", "password_enc", "password_enc"),
    ("users", "totp_secret", "totp_secret"),
    ("webhook_targets", "headers_enc", "headers_enc"),
    ("webhook_targets", "url_enc", "url_enc"),
];

#[derive(Debug, PartialEq, Eq)]
pub struct Baseline {
    pub table_row_counts: BTreeMap<String, u64>,
    pub sealed_broken_sha256: String,
    pub sealed_broken_counts: BTreeMap<String, u64>,
}

/// Reusable before E2's restore transforms. All reads must share the caller's snapshot.
pub async fn baseline(db: &impl GenericClient, secrets: &SecretBox) -> Result<Baseline> {
    baseline_with_broken_rows(db, secrets, |_, _, _| {}).await
}

pub(super) async fn baseline_with_broken_rows(
    db: &impl GenericClient,
    secrets: &SecretBox,
    mut record: impl FnMut(&str, &str, &str),
) -> Result<Baseline> {
    let mut table_row_counts = BTreeMap::new();
    let relations = db
        .query(
            "SELECT n.nspname,c.relname FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
        WHERE c.relkind IN ('r','p','m') AND n.nspname NOT IN ('pg_catalog','information_schema')
          AND n.nspname !~ '^pg_(toast|temp)(_|$)' ORDER BY n.nspname,c.relname",
            &[],
        )
        .await?;
    for row in relations {
        let schema: String = row.get(0);
        let table: String = row.get(1);
        let qualified = format!("{}.{}", inspect::quote(&schema), inspect::quote(&table));
        let count: i64 = db
            .query_one(&format!("SELECT count(*) FROM ONLY {qualified}"), &[])
            .await?
            .get(0);
        table_row_counts.insert(format!("{schema}.{table}"), count as u64);
    }
    let mut digest = Sha256::new();
    let mut counts = BTreeMap::new();
    for &(table, column, expression) in SEALED_COLUMNS {
        let query = format!(
            "SELECT id::text,{expression} AS sealed FROM public.{table} WHERE strpos({expression},'enc:v1:') > 0 ORDER BY id::text COLLATE \"C\""
        );
        let stream = db
            .query_raw(
                &query,
                std::iter::empty::<&(dyn tokio_postgres::types::ToSql + Sync)>(),
            )
            .await?;
        let mut stream = std::pin::pin!(stream);
        while let Some(row) = std::future::poll_fn(|cx| stream.as_mut().poll_next(cx)).await {
            let row = row?;
            let value: String = row.get(1);
            let state = secrets.sealed_state(Some(&value));
            let broken = state == SealedState::SealedBroken
                || (state == SealedState::SealedOk
                    && table == "certificate_jobs"
                    && secrets
                        .open(Some(&value))
                        .and_then(|opened| serde_json::from_str::<Value>(&opened).ok())
                        .and_then(|v| v["dns_order"]["keyPem"].as_str().map(str::to_owned))
                        .is_some_and(|key| {
                            secrets.sealed_state(Some(&key)) == SealedState::SealedBroken
                        }));
            if broken {
                let id: String = row.get(0);
                record(table, column, &id);
                for part in [table, column, id.as_str()] {
                    digest.update((part.len() as u64).to_be_bytes());
                    digest.update(part.as_bytes());
                }
                *counts.entry(format!("{table}.{column}")).or_insert(0) += 1;
            }
        }
    }
    Ok(Baseline {
        table_row_counts,
        sealed_broken_sha256: hex::encode(digest.finalize()),
        sealed_broken_counts: counts,
    })
}

pub(super) async fn journal(db: &impl GenericClient) -> Result<Vec<MigrationReceipt>> {
    Ok(db.query(
        "SELECT created_at,hash FROM drizzle.__drizzle_migrations ORDER BY created_at,id", &[],
    ).await?.into_iter().map(|row| Ok(MigrationReceipt {
        created_at: row.try_get(0)?,
        hash: row.try_get(1)?,
    })).collect::<Result<Vec<_>, tokio_postgres::Error>>()?)
}

pub async fn manifest(
    db: &impl GenericClient,
    config: &RuntimeConfig,
    secrets: &SecretBox,
) -> Result<Manifest> {
    let mut schema = Sha256::new();
    for query in inspect::SCHEMA_QUERIES {
        for row in db.query(*query, &[]).await? {
            let line: String = row.get(0);
            schema.update((line.len() as u64).to_be_bytes());
            schema.update(line.as_bytes());
        }
    }
    let baseline = baseline(db, secrets).await?;
    let pg_version: i32 = db
        .query_one("SELECT current_setting('server_version_num')::integer", &[])
        .await?
        .get(0);
    ensure!(
        (170000..180000).contains(&pg_version),
        "backup_pg_unsupported"
    );
    Ok(Manifest {
        product_version: config.version.clone(),
        product_sha: config.git_sha.clone(),
        min_reader_version: config.version.clone(),
        architecture: match std::env::consts::ARCH {
            "aarch64" => "arm64",
            "x86_64" => "amd64",
            arch => arch,
        }
        .to_owned(),
        pg_major: (pg_version / 10000) as u32,
        migration_journal: journal(db).await?,
        schema_sha256: hex::encode(schema.finalize()),
        table_row_counts: baseline.table_row_counts,
        sealed_broken_sha256: baseline.sealed_broken_sha256,
        sealed_broken_counts: baseline.sealed_broken_counts,
        runtime_settings: runtime_settings(config),
        runtime_settings_sha256: String::new(),
        dump_sha256: String::new(),
        key_bundle_sha256: String::new(),
        captured: ["database", "data_key", "runtime_settings"]
            .map(str::to_owned)
            .into(),
        excluded: [
            "wal",
            "physical_database",
            "binaries",
            "materialised_certificates",
            "publisher_store",
            "nginx_conf_d",
            "nginx_stream_d",
            "logs",
            "default_tls",
            "database_password",
            "storage_records",
            "pg15_leftover",
        ]
        .map(str::to_owned)
        .into(),
    })
}

pub(super) fn safe_url(value: Option<&str>) -> Option<String> {
    let mut url = url::Url::parse(value?).ok()?;
    if !matches!(url.scheme(), "http" | "https") || !url.has_host() {
        return None;
    }
    url.set_username("").ok()?;
    url.set_password(None).ok()?;
    url.set_query(None);
    url.set_fragment(None);
    Some(url.into())
}

fn runtime_settings(config: &RuntimeConfig) -> BTreeMap<String, Option<String>> {
    [
        ("AUTH_URL", safe_url(config.auth_url.as_deref())),
        (
            "ACME_DIRECTORY_URL",
            safe_url(config.acme_directory_url.as_deref()),
        ),
        ("CF_API_BASE", safe_url(Some(&config.cloudflare_api_base))),
        ("NGINX_CONF", None),
        ("CERTS_DIR", None),
        ("DATA_KEY_FILE", None),
        ("API_PORT", Some(config.listen.port().to_string())),
        ("PORT", Some(config.web_port.to_string())),
    ]
    .into_iter()
    .map(|(key, value)| (key.to_owned(), value))
    .collect()
}

pub fn restore_reader() -> tokio::process::Command {
    let mut command = Command::new(format!("{POSTGRES_BIN}/pg_restore"));
    command
        .arg("--file=/dev/null")
        .arg("--exit-on-error")
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    if unsafe { libc::geteuid() } == 0 {
        command.uid(65534).gid(65534);
    }
    command
}

pub struct Dump {
    pub command: Command,
    pub passfile_bytes: u64,
    _passfile: File,
}

fn escape_pass_field(bytes: &[u8]) -> Result<String> {
    let field = std::str::from_utf8(bytes)?;
    ensure!(!field.contains(['\r', '\n', '\0']), "backup_db_unavailable");
    Ok(field.replace('\\', "\\\\").replace(':', "\\:"))
}

pub(crate) fn dump(pg: &tokio_postgres::Config, snapshot: &str) -> Result<Dump> {
    let host = match pg.get_hosts() {
        [Host::Tcp(host)] => host.clone(),
        [Host::Unix(socket)] => socket.to_str().context("backup_db_unavailable")?.to_owned(),
        _ => anyhow::bail!("backup_db_unavailable"),
    };
    let port = pg.get_ports().first().copied().unwrap_or(5432).to_string();
    let user = pg.get_user().context("backup_db_unavailable")?;
    let database = pg.get_dbname().context("backup_db_unavailable")?;
    // libpq treats a dbname with an equals sign or a URI prefix as a connection string.
    ensure!(
        !database.contains('=')
            && !database.starts_with("postgres://")
            && !database.starts_with("postgresql://"),
        "backup_db_unavailable"
    );
    // An unnamed file on /run disappears even if the creator is killed.
    let mut passfile = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .mode(0o600)
        .custom_flags(libc::O_TMPFILE | libc::O_CLOEXEC)
        .open("/run")?;
    let pass_fd = passfile.as_raw_fd();
    let mut command = Command::new("/usr/bin/nice");
    command
        .args(["-n", "10"])
        .arg(format!("{POSTGRES_BIN}/pg_dump"))
        .args([
            "--format=custom",
            "--compress=6",
            "--no-password",
            "--lock-wait-timeout=10s",
        ])
        .arg(format!("--snapshot={snapshot}"))
        .arg(format!("--host={host}"))
        .arg(format!("--port={port}"))
        .arg(format!("--username={user}"))
        .arg(format!("--dbname={database}"))
        .env_clear()
        .env("PGPASSFILE", format!("/proc/self/fd/{pass_fd}"))
        .env("PGOPTIONS", "-c search_path=pg_catalog")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    unsafe {
        command.as_std_mut().pre_exec(move || {
            if libc::fcntl(pass_fd, libc::F_SETFD, 0) < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let password = pg.get_password().unwrap_or_default();
    let entry = [
        host.as_bytes(),
        port.as_bytes(),
        user.as_bytes(),
        database.as_bytes(),
        password,
    ];
    let line = [entry[0], entry[1], entry[3], entry[2], entry[4]]
        .into_iter()
        .map(escape_pass_field)
        .collect::<Result<Vec<_>>>()?
        .join(":");
    writeln!(passfile, "{line}")?;
    Ok(Dump {
        command,
        _passfile: passfile,
        passfile_bytes: line.len() as u64 + 1,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn runtime_url_drops_credentials_query_and_fragment() {
        assert_eq!(
            safe_url(Some(
                "https://user:demo@example.test:8443/v1?token=demo#also-demo"
            ))
            .as_deref(),
            Some("https://example.test:8443/v1")
        );
        assert!(safe_url(Some("file:///private")).is_none());
        assert!(safe_url(Some("unparsed")).is_none());
        assert_eq!(escape_pass_field(b"a:b\\c").unwrap(), "a\\:b\\\\c");
        assert!(escape_pass_field(b"a\nb").is_err());
    }
}
