//! Shared real-PostgreSQL harness for the auth integration tests (`auth_db`, `auth_http`).
//!
//! Each test gets its own database migrated by the product migrator `nwui_api::migrations::run`
//! (drizzle-exact, root-owned) over `packages/db/drizzle`.
#![allow(dead_code)]

use std::path::{Path, PathBuf};

use nwui_api::config::RuntimeConfig;
use nwui_api::request_context::RequestContext;
use nwui_api::state::AppState;
use nwui_api::control::model::RenderedConfig;
use tokio_postgres::NoTls;

pub const SECRET: &str = "auth-db-test-secret-not-for-production";

pub struct TestDb {
    pub state: AppState,
    pub client: tokio_postgres::Client,
    pub auth_log: PathBuf,
    _target_dns_dir: tempfile::TempDir,
}

fn migrations_dir() -> PathBuf {
    std::env::var("MIGRATIONS_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/db/drizzle"))
}

async fn connect(url: &str) -> tokio_postgres::Client {
    let (client, connection) = tokio_postgres::connect(url, NoTls)
        .await
        .expect("connect to test postgres");
    tokio::spawn(connection);
    client
}

pub async fn test_db() -> TestDb {
    test_db_with(&[]).await
}

/// `extra` overrides environment keys (e.g. `API_DB_POOL_SIZE` or a legacy `MIGRATIONS_DIR`).
pub async fn test_db_with(extra: &[(&str, &str)]) -> TestDb {
    let directory = extra.iter().find(|(key, _)| *key == "MIGRATIONS_DIR")
        .map_or_else(migrations_dir, |(_, value)| PathBuf::from(value));
    test_db_with_migrations(extra, &directory).await
}

pub async fn test_db_with_migrations(extra: &[(&str, &str)], directory: &Path) -> TestDb {
    let admin_url = std::env::var("NWUI_TEST_DATABASE_URL").expect("NWUI_TEST_DATABASE_URL");
    let name = format!("nwui_t_{}", uuid::Uuid::new_v4().simple());
    connect(&admin_url)
        .await
        .batch_execute(&format!("CREATE DATABASE {name}"))
        .await
        .unwrap();
    let (base, _) = admin_url.rsplit_once('/').unwrap();
    let url = format!("{base}/{name}");

    let scratch = std::env::temp_dir().join(&name);
    std::fs::create_dir_all(&scratch).unwrap();
    let key_file = scratch.join("data_key");
    let auth_log = scratch.join("auth.log");
    let target_dns_dir = tempfile::tempdir().unwrap();
    let mut config = RuntimeConfig::read(|key| match key {
        _ if extra.iter().any(|(k, _)| *k == key) => extra
            .iter()
            .find(|(k, _)| *k == key)
            .map(|(_, v)| (*v).to_owned()),
        // Fixture names should never be sent to external resolvers.
        "NWUI_ACME_DNS_CHECK_SERVERS" => Some("fixture-no-dns".into()),
        "DATABASE_URL" => Some(url.clone()),
        "AUTH_SECRET" => Some(SECRET.to_owned()),
        "DATA_KEY_FILE" => Some(key_file.display().to_string()),
        "AUTH_LOG" => Some(auth_log.display().to_string()),
        _ => None,
    })
    .unwrap();
    config.target_dns.descriptor_path = target_dns_dir.path().join("target-dns.json");
    std::fs::write(&config.data_key_file,"A5".repeat(32)).unwrap();let state = AppState::new(config).unwrap();
    // The product migrator (drizzle-exact; includes 0025 users.totp_last_step).
    nwui_api::migrations::run(&state.db, directory)
        .await
        .expect("migrations");
    TestDb {
        state,
        client: connect(&url).await,
        auth_log,
        _target_dns_dir: target_dns_dir,
    }
}

pub async fn expect_log_source(body: &mut axum::body::Body, source: &[u8]) {
    use http_body_util::BodyExt;
    use std::time::Duration;

    let expected = [b": keepalive\n\n".as_slice(), source].concat();
    tokio::time::timeout(Duration::from_secs(2), async {
        let mut bytes = Vec::new();
        while bytes.len() < expected.len() {
            let frame = body.frame().await.expect("stream closed before delivering the source");
            bytes.extend_from_slice(&frame.unwrap().into_data().unwrap());
        }
        assert_eq!(bytes, expected);
    })
    .await
    .expect("stream did not deliver the source");
}

pub fn ctx() -> RequestContext {
    RequestContext {
        ip: Some("198.51.100.7".into()),
        external_origin: "http://admin.example.test".into(),
        secure: false,
        origin_configured: false,
        protected_ui_route: false,
    }
}

pub struct UserRow<'a> {
    pub id: &'a str,
    pub email: &'a str,
    pub role: &'a str,
    pub sv: i32,
    pub enabled: bool,
    pub approved: bool,
    pub totp_enabled: bool,
}

impl Default for UserRow<'_> {
    fn default() -> Self {
        Self {
            id: "u1",
            email: "u1@example.test",
            role: "editor",
            sv: 3,
            enabled: true,
            approved: true,
            totp_enabled: false,
        }
    }
}

pub async fn insert_user(
    client: &tokio_postgres::Client,
    row: UserRow<'_>,
    password_hash: Option<&str>,
) {
    client
        .execute(
            "INSERT INTO users (id, email, password_hash, role, session_version, enabled, approved, totp_enabled) \
             VALUES ($1, $2, $3, $4::text::role, $5, $6, $7, $8)",
            &[&row.id, &row.email, &password_hash, &row.role, &row.sv, &row.enabled, &row.approved, &row.totp_enabled],
        )
        .await
        .unwrap();
}

pub async fn last_seen(db: &TestDb, id: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    db.client.query_one("SELECT last_seen_at FROM users WHERE id = $1", &[&id]).await.unwrap().get(0)
}

pub async fn clear_last_seen(db: &TestDb, id: &str) {
    db.client.execute("UPDATE users SET last_seen_at = NULL WHERE id = $1", &[&id]).await.unwrap();
}

pub async fn audit_rows(client: &tokio_postgres::Client, action: &str) -> Vec<tokio_postgres::Row> {
    client
        .query("SELECT actor_id, actor_label, target, before, after, ip FROM audit_logs WHERE action = $1", &[&action])
        .await
        .unwrap()
}

#[cfg(unix)]
pub mod nginx;

/// A gateway fixture delegates a real active administrator, like the pairing route.
pub async fn gateway_issuer(client: &tokio_postgres::Client) {
    client.execute("INSERT INTO users(id,email,role,enabled,approved) VALUES('q3-gateway-issuer','q3-gateway-issuer@example.test','admin',true,true) ON CONFLICT(id) DO NOTHING", &[]).await.unwrap();
}

/// Wrong app codes at the sign-in step, counted where that step counts them. Returns the key of the
/// account's limit.
pub async fn wrong_app_codes(db: &TestDb, id: &str, times: usize) -> String {
    let row = db.client.query_one("SELECT password_hash, totp_secret FROM users WHERE id = $1", &[&id]).await.unwrap();
    let key = nwui_api::auth::throttle::factor_key(id, row.get(0), row.get(1));
    for _ in 0..times {
        let now = nwui_api::auth::principal::now_unix_ms();
        db.state.runtime.login_throttle.begin_factor(&key, now).unwrap().keep();
    }
    key
}

pub fn app_codes_closed(db: &TestDb, key: &str) -> bool {
    db.state.runtime.login_throttle.is_factor_locked(key, nwui_api::auth::principal::now_unix_ms())
}

#[cfg(unix)]
pub mod restart_guard;

/// Returns once two statements that begin with `text` wait for a lock of this database, so that two requests overlap
/// for sure. Fails after ten seconds.
pub async fn wait_for_two_at_a_lock(db: &TestDb, text: &str) {
    for _ in 0..200 {
        let waiting: i64 = db.client.query_one(
            "SELECT count(*) FROM pg_stat_activity
             WHERE datname=current_database() AND wait_event_type='Lock' AND starts_with(ltrim(query, E' \\n'), $1)", &[&text],
        ).await.unwrap().get(0);
        if waiting == 2 {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("no two statements wait at a lock: {text}");
}
