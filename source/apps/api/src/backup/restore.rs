//! Offline logical restore. The source is authenticated before target provisioning.
use super::{audit, cli, files, format::{self, Manifest}, service, snapshot};
use crate::{
    auth::node_version,
    crypto::SecretBox,
    db_upgrade::{inspect, postgres, restore::Target},
    migrations::{self, Migration},
};
use anyhow::{Context, Result, ensure};
use chrono::NaiveTime;
use serde_json::{Value, json};
use std::{fs::{self, File, OpenOptions}, io::Seek, os::unix::fs::OpenOptionsExt, path::Path, process::Stdio};
use tokio_postgres::{GenericClient, Transaction};
use uuid::Uuid;

const RESTORE_MIGRATION: &str = "0040_backup_restore";
const PROOF_TABLE: &str = "public.backup_operation_proofs";
const HEADROOM: i32 = 1 << 20;
const MAX_BUMP: i32 = 1 << 30;

fn version(value: &str) -> Result<(u64, u64, u64)> {
    let v = node_version::parse_semver(value).context("verify_failed")?;
    ensure!(value == format!("{}.{}.{}", v.major,v.minor,v.patch), "verify_failed");
    Ok((v.major, v.minor, v.patch))
}

fn version_gate(manifest: &Manifest, current: &str, migrations: &[Migration]) -> Result<()> {
    let source = version(&manifest.product_version)?;
    let minimum = version(&manifest.min_reader_version)?;
    let current = version(current)?;
    ensure!(minimum <= source && matches!(manifest.architecture.as_str(), "amd64" | "arm64"), "verify_failed");
    ensure!(manifest.pg_major <= 17 && current >= minimum, "backup_newer");
    ensure!(manifest.pg_major == 17, "verify_failed");
    let latest = manifest.migration_journal.last().context("verify_failed")?.created_at;
    let initial_backup = migrations.iter().find(|m| m.tag == "0039_builtin_backup").context("verify_failed")?;
    ensure!(latest >= initial_backup.timestamp, "verify_failed");
    ensure!(migrations.last().is_some_and(|m| m.timestamp >= latest), "backup_newer");
    ensure!(
        manifest.migration_journal.windows(2).all(|m| m[0].created_at <= m[1].created_at)
            && migrations.iter().filter(|m| m.timestamp <= latest).all(|m| manifest.migration_journal.iter().any(|r| r.created_at == m.timestamp))
            && manifest.migration_journal.iter().all(|r| migrations.iter().any(|m| m.timestamp == r.created_at)),
        "verify_failed"
    );
    Ok(())
}

struct Work(std::path::PathBuf);
impl Drop for Work {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(super) async fn run(path: &str, key_file: &str) -> Result<()> {
    let target = Target::empty()?;
    let mut archive = cli::open_regular(path).context("verify_failed")?;
    let header = format::read_header(&mut archive).context("verify_failed")?;
    let key = cli::read_recovery_key(key_file, header.key_id)?;
    service::verify_archive(archive.try_clone().context("verify_failed")?, None).await?;

    // The same private, unlinked bytes verified here are passed to the importing process.
    let mut dump = OpenOptions::new().read(true).write(true).mode(0o600)
        .custom_flags(libc::O_TMPFILE | libc::O_CLOEXEC).open("/run").context("verify_failed")?;
    let verified = service::verify_archive_to(archive, Some(&key), Some(&mut dump)).await
        .map_err(|e| if super::code(&e) == "key_mismatch" { e } else { e.context("verify_failed") })?;
    ensure!(verified.header == header, "verify_failed");
    let raw_key = verified.data_key().context("verify_failed")?;
    let manifest = verified.manifest.context("verify_failed")?;
    let package: Value = serde_json::from_str(include_str!("../../../web/package.json"))?;
    let migrations_dir = std::env::var_os("MIGRATIONS_DIR").unwrap_or_else(|| "/app/drizzle".into());
    let migrations = migrations::read_migrations(Path::new(&migrations_dir)).await.context("verify_failed")?;
    version_gate(&manifest, package["version"].as_str().context("verify_failed")?, &migrations)?;
    let key_path = target.key_path(&raw_key)?;
    dump.rewind().context("verify_failed")?;
    restore_verified(target, &key_path, &raw_key, &header, &manifest, &migrations, dump)
        .await.map_err(|error| {
            match super::code(&error) {
                "key_mismatch" | "auth_secret_headroom" | "verify_failed" => error,
                _ => error.context("restore_incomplete"),
            }
        })
}

async fn import(pg: &postgres::Private, work: &Path, password: &str, dump: File) -> Result<()> {
    let passfile = work.join("restore.pgpass");
    postgres::private_file(&passfile, format!("{}:50432:nginx_web_ui:nginx:{password}\n", pg.socket.display()).as_bytes())?;
    let (uid, gid) = postgres::postgres_ids()?;
    let mut command = tokio::process::Command::new("/usr/lib/postgresql/17/bin/pg_restore");
    command.args(["--single-transaction","--exit-on-error","--no-owner","--no-privileges","--no-password",
        "--port=50432","--username=nginx","--dbname=nginx_web_ui"])
        .arg("--host").arg(&pg.socket).env_clear().env("PGPASSFILE", &passfile)
        .uid(uid).gid(gid).stdin(Stdio::from(dump)).stdout(Stdio::null()).stderr(Stdio::null()).kill_on_drop(true);
    ensure!(command.status().await?.success(), "restore_incomplete");
    fs::remove_file(passfile)?;
    Ok(())
}

async fn restore_verified(
    target: Target, key_path: &Path, raw_key: &[u8;32], header: &format::Header,
    manifest: &Manifest, migrations: &[Migration], dump: File,
) -> Result<()> {
    let work = Work(crate::db_upgrade::restore::workspace()?);
    target.begin(header.archive_id)?;
    let (pair, pg) = target.provision(&work.0).await?;
    target.write_key(key_path, raw_key)?;
    let password = target.password()?;
    import(&pg, &work.0, &password, dump).await?;
    let mut db = inspect::connect(&pg.socket, "nginx_web_ui", "nginx", Some(&password)).await?;
    db.client.batch_execute("SET default_transaction_read_only=off; SET search_path=pg_catalog,public").await?;
    let secrets = SecretBox::from_key(*raw_key);
    let tx = db.client.transaction().await?;
    let mut broken_rows = Vec::new();
    let mut expected = snapshot::baseline_with_broken_rows(&tx, &secrets, |table, column, id| {
        let row_id: String = id.chars().filter(|ch| !ch.is_control()).take(253).collect();
        broken_rows.push(json!({"table":table,"column":column,"rowId":row_id}));
    }).await?;
    ensure!(
        expected.table_row_counts == manifest.table_row_counts
            && expected.sealed_broken_sha256 == manifest.sealed_broken_sha256
            && expected.sealed_broken_counts == manifest.sealed_broken_counts
            && snapshot::journal(&tx).await? == manifest.migration_journal,
        "verify_failed"
    );
    let restore_migration = migrations.iter().find(|m| m.tag == RESTORE_MIGRATION).context("restore_incomplete")?;
    if !manifest.migration_journal.iter().any(|r| r.created_at == restore_migration.timestamp) {
        for statement in &restore_migration.statements {
            tx.batch_execute(statement).await?;
        }
        tx.execute("INSERT INTO drizzle.__drizzle_migrations (hash,created_at) VALUES($1,$2)", &[&restore_migration.hash,&restore_migration.timestamp]).await?;
        *expected.table_row_counts.get_mut("drizzle.__drizzle_migrations").context("restore_incomplete")? += 1;
        expected.table_row_counts.insert("public.certificate_restore_holds".into(),0);
    }
    let mut epoch_bytes = [0; 16];
    let mut bump_bytes = [0; 4];
    getrandom::fill(&mut epoch_bytes).map_err(|_| anyhow::anyhow!("restore_incomplete"))?;
    getrandom::fill(&mut bump_bytes).map_err(|_| anyhow::anyhow!("restore_incomplete"))?;
    let epoch = Uuid::from_bytes(epoch_bytes);
    let bump = HEADROOM + (u32::from_le_bytes(bump_bytes) % ((MAX_BUMP - HEADROOM + 1) as u32)) as i32;
    let proof_rows = expected.table_row_counts.get_mut(PROOF_TABLE);
    let counts = transform(&tx, &secrets, epoch, bump, header, manifest, proof_rows).await?;
    expected.table_row_counts.insert("public.sessions".into(),0);
    expected.table_row_counts.insert("public.acme_challenges".into(),0);
    expected.table_row_counts.insert("public.metric_parse_state".into(),0);
    *expected.table_row_counts.get_mut("public.app_settings").context("restore_incomplete")? += counts.settings_inserted;
    *expected.table_row_counts.get_mut("public.certificate_restore_holds").context("restore_incomplete")? += counts.holds_inserted;
    *expected.table_row_counts.get_mut("public.audit_logs").context("restore_incomplete")? += 1;
    ensure!(snapshot::baseline(&tx, &secrets).await? == expected, "verify_failed");
    let unavailable = unavailable_items(&tx, &secrets).await?;
    let holds = crate::certificates::restore_holds::list(&tx, None).await?;
    tx.commit().await?;
    drop(db);
    pg.stop()?;
    target.finish(pair)?;
    println!("restore_complete {epoch}");
    println!("warning: retained tokens, revocations and passwords reflect backup time");
    if ["AUTH_SECRET","AUTH_SECRET_1","AUTH_SECRET_2","AUTH_SECRET_3"].iter().any(|name| crate::nonroot::startup_value(name).is_some_and(|s| !s.is_empty())) {
        println!("warning: configured authentication secrets may be unchanged; session cookies still require the new restore epoch");
    }
    println!("{}", json!({
        "unavailable": unavailable, "heldItems":holds, "sealedBroken":manifest.sealed_broken_counts,
        "sealedBrokenRows":broken_rows,
        "runtimeSettingsToReview":report_settings(manifest),
    }));
    Ok(())
}

fn report_settings(manifest: &Manifest) -> Value {
    let mut settings = serde_json::Map::new();
    for (name, value) in &manifest.runtime_settings {
        let value = value.as_deref();
        let safe = match name.as_str() {
            "AUTH_URL" | "ACME_DIRECTORY_URL" | "CF_API_BASE" => snapshot::safe_url(value),
            "API_PORT" | "PORT" => value.and_then(|s| s.parse::<u16>().ok())
                .filter(|port| *port != 0).map(|port| port.to_string()),
            "NGINX_CONF" | "CERTS_DIR" | "DATA_KEY_FILE" => None,
            _ => continue,
        };
        settings.insert(name.clone(), json!(safe));
    }
    Value::Object(settings)
}

fn check_bump(max: Option<i32>, bump: i32) -> Result<()> {
    ensure!((HEADROOM..=MAX_BUMP).contains(&bump), "auth_secret_headroom");
    ensure!(max.is_none_or(|max| i64::from(max) + i64::from(bump) <= i64::from(i32::MAX - HEADROOM)), "auth_secret_headroom");
    Ok(())
}

struct Counts { settings_inserted: u64, holds_inserted: u64 }

async fn transform(
    tx: &Transaction<'_>, secrets: &SecretBox, epoch: Uuid, bump: i32,
    header: &format::Header, manifest: &Manifest, proof_rows: Option<&mut u64>,
) -> Result<Counts> {
    let max = tx.query_one("SELECT max(session_version) FROM users", &[]).await?.get(0);
    check_bump(max, bump)?;
    tx.execute("UPDATE users SET session_version=session_version+$1", &[&bump]).await?;
    let previous_schedule = tx.query_opt("SELECT enabled,local_time,keep_scheduled FROM backup_settings", &[]).await?
        .map(|row| json!({
            "enabled":row.get::<_, bool>(0),
            "localTime":row.get::<_, NaiveTime>(1).format("%H:%M").to_string(),
            "keepScheduled":row.get::<_, i32>(2),
        }));
    // Ordinary login, OIDC and passkey ceremonies start empty in the new processes.
    if let Some(count) = proof_rows {
        tx.execute("DELETE FROM public.backup_operation_proofs", &[]).await?;
        *count = 0;
    }
    restore_catalog(tx, header).await?;
    tx.batch_execute("DELETE FROM sessions; DELETE FROM metric_parse_state; DELETE FROM acme_challenges;
        UPDATE backup_requests SET finished_at=now(),result='restore_closed' WHERE finished_at IS NULL;
        UPDATE backup_settings SET enabled=false,enabled_at=NULL,scheduled_day=NULL,scheduled_failures=0,retry_at=NULL").await?;
    let closed: i64 = tx.query_one("WITH closed AS (
        UPDATE notification_deliveries SET status='cancelled',lease_until=NULL,lease_owner=NULL
        WHERE status IN ('pending','delivering') RETURNING notification_id
      ), unplanned AS (
        UPDATE notifications SET delivery_planned_at=now() WHERE delivery_planned_at IS NULL RETURNING id
      ) SELECT count(*) FROM (SELECT notification_id FROM closed UNION SELECT id FROM unplanned) changed", &[]).await?.get(0);
    let holds_inserted = crate::certificates::restore_holds::capture(tx, secrets).await?;
    let held_count: i64 = tx.query_one("SELECT count(*) FROM certificate_restore_holds WHERE released_at IS NULL", &[]).await?.get(0);
    let record = json!({
        "restoredAt": chrono::Utc::now(), "archiveCreatedAt": header.created_at,
        "sourceVersion":manifest.product_version,"sourceArchitecture":manifest.architecture,
        "heldJobCount":held_count,"closedNotificationCount":closed,
        "previousSchedule":previous_schedule,
    });
    let settings_inserted = tx.execute("INSERT INTO app_settings(id) VALUES('current') ON CONFLICT DO NOTHING", &[]).await?;
    tx.execute("UPDATE app_settings SET restore_epoch=$1,restore_record=$2,restore_acknowledged_by=NULL,
        restore_acknowledged_at=NULL,restore_confirmed_key_id=NULL,restore_confirmed_location=NULL WHERE id='current'", &[&epoch,&record]).await?;
    audit(tx, None, "backup:restore", header.archive_id, Some(json!({"epoch":epoch,"heldJobCount":held_count,"closedNotificationCount":closed}))).await?;
    Ok(Counts { settings_inserted, holds_inserted })
}

async fn restore_catalog(tx: &Transaction<'_>, header: &format::Header) -> Result<()> {
    let id = header.archive_id;
    let source = tx.query_opt("SELECT kind FROM backup_catalog WHERE id=$1", &[&id]).await?;
    tx.execute("UPDATE backup_catalog SET historical=true,
        result=CASE WHEN result='running' AND id<>$1 THEN 'backup_interrupted' ELSE result END", &[&id]).await?;
    if let Some(row) = source {
        let kind = files::Kind::parse(row.get(0)).context("verify_failed")?;
        let name = files::name(header, kind);
        let size = i64::try_from(header.size_bytes).context("verify_failed")?;
        // The archive has just been verified with its recovery key.
        let verified_at = chrono::Utc::now();
        tx.execute("UPDATE backup_catalog SET result='verified',file_name=$2,key_id=$3,size_bytes=$4,verified_at=$5
            WHERE id=$1", &[&id, &name, &header.key_id, &size, &verified_at]).await?;
        ensure!(tx.query_one("SELECT EXISTS(SELECT 1 FROM backup_catalog
            WHERE id=$1 AND result='verified' AND file_name=$2 AND key_id=$3 AND size_bytes=$4 AND verified_at=$5)",
            &[&id, &name, &header.key_id, &size, &verified_at]).await?.get::<_, bool>(0), "verify_failed");
    }
    ensure!(tx.query_one("SELECT NOT EXISTS(SELECT 1 FROM backup_catalog WHERE NOT historical OR result='running')",
        &[]).await?.get::<_, bool>(0), "verify_failed");
    Ok(())
}

async fn unavailable_items(db: &impl GenericClient, secrets: &SecretBox) -> Result<Value> {
    let mut unavailable = Vec::new();
    for row in db.query("SELECT id,cert_pem,key_pem,status::text FROM certificates ORDER BY id", &[]).await? {
        let cert: Option<String> = row.get(1);
        let key: Option<String> = row.get(2);
        let ready = row.get::<_, &str>(3) == "issued"
            && cert.as_deref().zip(secrets.open_maybe_plain(key.as_deref()).as_deref())
                .is_some_and(|(cert,key)| crate::certificates::pem::parse_certificate_pem(cert,key).is_ok());
        if !ready {
            let id: String = row.get(0);
            let routes: Vec<String> = db.query("SELECT id FROM nginx_servers WHERE certificate_id=$1 ORDER BY id", &[&id]).await?
                .into_iter().map(|row| row.get(0)).collect();
            unavailable.push(json!({"certificateId":id,"routeIds":routes}));
        }
    }
    Ok(json!({"certificates":unavailable,"externalPrerequisites":"Review runtime settings, upstream reachability and held DNS names before switching volumes."}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn version_gate_checks_the_reader_minimum_and_packaged_journal() {
        let directory = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/db/drizzle");
        let migrations = migrations::read_migrations(&directory).await.unwrap();
        let mut manifest: Manifest = serde_json::from_value(json!({
            "productVersion":"2.3.0","productSha":"","minReaderVersion":"2.3.0","architecture":"amd64",
            "pgMajor":17,"migrationJournal":migrations.iter().map(|m| json!({"createdAt":m.timestamp,"hash":m.hash})).collect::<Vec<_>>(),
            "schemaSha256":"","tableRowCounts":{},"sealedBrokenSha256":"","sealedBrokenCounts":{},
            "runtimeSettings":{},"runtimeSettingsSha256":"","dumpSha256":"","keyBundleSha256":"","captured":[],"excluded":[]
        })).unwrap();
        assert!(version_gate(&manifest,"2.3.0",&migrations).is_ok());
        assert!(version_gate(&manifest,"2.4.0",&migrations).is_ok());
        assert_eq!(super::super::code(&version_gate(&manifest,"2.2.1",&migrations).unwrap_err()),"backup_newer");
        manifest.min_reader_version = "2.2.1".into();
        assert!(version_gate(&manifest,"2.2.1",&migrations).is_ok());
        assert_eq!(super::super::code(&version_gate(&manifest,"2.3.0",&migrations[..migrations.len()-1]).unwrap_err()),"backup_newer");
        manifest.pg_major = 18;
        assert_eq!(super::super::code(&version_gate(&manifest,"2.3.0",&migrations).unwrap_err()),"backup_newer");
        manifest.pg_major = 17;
        manifest.product_version = "2.3.0-beta".into();
        assert_eq!(super::super::code(&version_gate(&manifest,"2.3.0",&migrations).unwrap_err()),"verify_failed");
    }

    #[tokio::test]
    #[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
    async fn restore_clears_pending_and_proved_rows_and_resets_schedule() {
        let mut db = super::super::auth_support::test_db().await;
        let key = Uuid::new_v4();
        let old_epoch = Uuid::new_v4();
        db.client.execute("INSERT INTO app_settings(id,restore_epoch,restore_confirmed_key_id,restore_confirmed_location)
            VALUES('current',$1,$2,'internal')", &[&old_epoch,&key]).await.unwrap();
        db.client.batch_execute(r#"UPDATE backup_settings SET enabled=true,local_time='07:13',keep_scheduled=11;
            INSERT INTO certificates(id,domains,status,challenge_type,dns_order)
                VALUES ('manual','["manual.example.test"]','awaiting-dns','dns-01','{}'),
                       ('live','["live.example.test"]','issuing','http-01',NULL);
            INSERT INTO certificate_jobs(id,certificate_id,kind,mode,state,payload_enc,actor,certificate_name)
                VALUES ('active','live','http','initial','queued','','{}','Live'),
                       ('cleanup','gone','dns_auto','renew','cleanup','','{}','Gone');
            INSERT INTO notifications(id,type,severity,title,delivery_planned_at) VALUES
                ('mixed','cert.issued','success','Mixed',NULL), ('held','cert.issued','success','Held',now());
            INSERT INTO notification_deliveries(id,notification_id,channel,target_id,destination_generation,status)
                VALUES ('current','mixed','mail','a',1,'pending'),
                       ('old','mixed','mail','a',0,'held_pending'),
                       ('held','held','webhook','a',0,'held_failed');
            INSERT INTO backup_operation_proofs(id,session_digest,operation_digest,expires_at,challenge,proved_at)
            VALUES ('00000000-0000-0000-0000-000000000001','fixture','fixture',now()+interval '5 minutes',decode('aa','hex'),NULL),
                   ('00000000-0000-0000-0000-000000000002','fixture','fixture',now()+interval '5 minutes',NULL,now())"#).await.unwrap();
        let archive = format::Header {
            archive_id: Uuid::new_v4(), key_id: key, created_at: chrono::Utc::now(), size_bytes: 0,
        };
        for had_proofs in [true, false] {
            let tx = db.client.transaction().await.unwrap();
            if !had_proofs {
                tx.batch_execute("DROP TABLE backup_operation_proofs").await.unwrap();
            }
            let secrets = &db.state.secrets;
            let manifest = snapshot::manifest(&tx, &db.state.config, secrets).await.unwrap();
            let mut counts = manifest.table_row_counts.clone();
            assert_eq!(counts.get(PROOF_TABLE).copied(), had_proofs.then_some(2));
            let epoch = Uuid::new_v4();
            transform(&tx, secrets, epoch, HEADROOM, &archive, &manifest, counts.get_mut(PROOF_TABLE)).await.unwrap();
            let after = snapshot::baseline(&tx, secrets).await.unwrap();
            assert_eq!(counts.get(PROOF_TABLE).copied(), had_proofs.then_some(0));
            assert_eq!(after.table_row_counts.get(PROOF_TABLE).copied(), had_proofs.then_some(0));
            let row = tx.query_one("SELECT restore_epoch,restore_confirmed_key_id,restore_confirmed_location,enabled,restore_record
                FROM app_settings CROSS JOIN backup_settings WHERE id='current'", &[]).await.unwrap();
            assert_eq!(row.get::<_, Uuid>(0), epoch);
            assert!(row.get::<_, Option<Uuid>>(1).is_none());
            assert!(row.get::<_, Option<String>>(2).is_none());
            assert!(!row.get::<_, bool>(3));
            let record: Value = row.get(4);
            assert_eq!(record["closedNotificationCount"], json!(1));
            let deliveries = tx.query(
                "SELECT status,destination_generation FROM notification_deliveries ORDER BY id", &[],
            ).await.unwrap();
            let results = deliveries.iter().map(|row| (row.get::<_, &str>(0), row.get::<_, i64>(1))).collect::<Vec<_>>();
            assert_eq!(results, [("cancelled", 1), ("held_failed", 0), ("held_pending", 0)]);
            assert_eq!(record["previousSchedule"], json!({"enabled":true,"localTime":"07:13","keepScheduled":11}));
            let holds = crate::certificates::restore_holds::list(&tx, None).await.unwrap();
            assert_eq!(holds.len(), 3);
            assert_eq!(record["heldJobCount"], json!(holds.len()));
            let refusal = tx.execute("UPDATE backup_settings SET enabled=true", &[]).await.unwrap_err();
            assert_eq!(refusal.as_db_error().unwrap().constraint(), Some("backup_restore_schedule_confirmation"));
            tx.rollback().await.unwrap();
        }
    }

    /// Only a renewal has a step of its own while the CA checks its TXT. A first issue keeps its status.
    #[tokio::test]
    #[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
    async fn a_submitted_renewal_order_is_held_as_verifying() {
        let mut db = super::super::auth_support::test_db().await;
        let secrets = &db.state.secrets;
        let tx = db.client.transaction().await.unwrap();
        tx.batch_execute(r#"INSERT INTO certificates(id,domains,status,source,challenge_type,dns_order) VALUES
            ('first-sent','["a.example.test"]','issuing','acme','dns-01','{"records":[],"submittedAt":"2026-12-24T01:00:00Z"}'),
            ('first-waiting','["b.example.test"]','awaiting-dns','acme','dns-01','{"records":[]}'),
            ('held-before','["c.example.test"]','issued','acme','dns-01','{"records":[],"submittedAt":"2026-12-24T01:00:00Z"}'),
            ('renewal-null','["d.example.test"]','issued','acme','dns-01','{"records":[],"submittedAt":null}'),
            ('renewal-sent','["e.example.test"]','issued','acme','dns-01','{"records":[],"submittedAt":"2026-12-24T01:00:00Z"}'),
            ('renewal-waiting','["f.example.test"]','issued','acme','dns-01','{"records":[]}'),
                ('uploaded','["g.example.test"]','issued','manual','http-01',NULL);
            INSERT INTO certificate_jobs(id,certificate_id,kind,mode,state,payload_enc,actor,certificate_name)
                VALUES ('job','renewal-sent','dns_complete','renew','active','','{}','e.example.test');
            INSERT INTO certificate_jobs(id,certificate_id,kind,mode,state,payload_enc,actor,certificate_name,deploy_pending)
                VALUES ('replacement','uploaded','http','renew','cleanup','','{}','g.example.test',true);
            INSERT INTO certificate_restore_holds(id,certificate_id,display_name,kind,step,txt_names) VALUES
                ('00000000-0000-0000-0000-000000000001','held-before','c.example.test','manual_dns','issued','[]')"#).await.unwrap();
        assert_eq!(crate::certificates::restore_holds::capture(&tx, secrets).await.unwrap(), 6);
        let holds = tx.query("SELECT certificate_id,kind,step FROM certificate_restore_holds ORDER BY 1,2", &[]).await.unwrap();
        let holds = holds.iter().map(|row| (row.get::<_, &str>(0), row.get::<_, &str>(1), row.get::<_, &str>(2))).collect::<Vec<_>>();
        assert_eq!(holds, [
            ("first-sent", "manual_dns", "issuing"),
            ("first-waiting", "manual_dns", "awaiting-dns"),
            ("held-before", "manual_dns", "issued"),
            ("renewal-null", "manual_dns", "issued"),
            ("renewal-sent", "dns_complete", "active"),
            ("renewal-sent", "manual_dns", "verifying"),
            ("renewal-waiting", "manual_dns", "issued"),
        ]);
        // A replaced certificate has no hold: nginx gets the restored file without a question.
        let due: bool = tx.query_one("SELECT state='cleanup' AND deploy_pending AND NOT cancel_requested FROM certificate_jobs WHERE id='replacement'", &[]).await.unwrap().get(0);
        assert!(due);
    }

    #[tokio::test]
    #[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
    async fn restore_completes_source_catalog_row_and_interrupts_other_running_rows() {
        let mut db = super::super::auth_support::test_db().await;
        let secrets = &db.state.secrets;
        let tx = db.client.transaction().await.unwrap();
        let archive = format::Header {
            archive_id: Uuid::parse_str("3894a104-689c-4388-875d-17b13d8206ed").unwrap(),
            key_id: Uuid::new_v4(), created_at: "2026-11-26T18:00:04Z".parse().unwrap(), size_bytes: 128,
        };
        let interrupted = Uuid::new_v4();
        let previous = Uuid::new_v4();
        let previous_name = "nwui-backup-20261125T180004Z-cli-12345678.nwbk";
        tx.execute("INSERT INTO backup_catalog(id,kind,created_at,result,label,file_name) VALUES
            ($1,'scheduled',$4,'running','source',NULL),
            ($2,'manual',$4,'running','other',NULL),
            ($3,'cli',$4,'verified','previous',$5)",
            &[&archive.archive_id, &interrupted, &previous, &archive.created_at, &previous_name]).await.unwrap();

        let manifest = snapshot::manifest(&tx, &db.state.config, secrets).await.unwrap();
        let started = chrono::Utc::now();
        transform(&tx, secrets, Uuid::new_v4(), HEADROOM, &archive, &manifest, None).await.unwrap();

        let rows = tx.query("SELECT id,result,file_name,key_id,size_bytes,verified_at,historical,label
            FROM backup_catalog", &[]).await.unwrap();
        assert_eq!(rows.len(), 3);
        let find = |id| rows.iter().find(|row| row.get::<_, Uuid>("id") == id).unwrap();
        assert!(rows.iter().all(|row| row.get::<_, bool>("historical")));
        let source = find(archive.archive_id);
        assert_eq!(source.get::<_, &str>("result"), "verified");
        assert_eq!(source.get::<_, &str>("file_name"), "nwui-backup-20261126T180004Z-scheduled-3894a104.nwbk");
        assert_eq!(source.get::<_, Uuid>("key_id"), archive.key_id);
        assert_eq!(source.get::<_, i64>("size_bytes"), 128);
        assert!(source.get::<_, chrono::DateTime<chrono::Utc>>("verified_at") >= started);
        assert_eq!(source.get::<_, &str>("label"), "source");
        let other = find(interrupted);
        assert_eq!(other.get::<_, &str>("result"), "backup_interrupted");
        assert_eq!(other.get::<_, Option<&str>>("file_name"), None);
        let previous = find(previous);
        assert_eq!(previous.get::<_, &str>("result"), "verified");
        assert_eq!(previous.get::<_, &str>("file_name"), previous_name);
    }

    #[test]
    fn bump_reserves_integer_headroom() {
        assert!(check_bump(Some(i32::MAX - HEADROOM - MAX_BUMP), MAX_BUMP).is_ok());
        assert!(check_bump(Some(i32::MAX - HEADROOM - MAX_BUMP + 1), MAX_BUMP).is_err());
        assert!(check_bump(None, HEADROOM - 1).is_err());
    }
}
