#[path = "auth_support/mod.rs"]
mod auth_support;

use nwui_api::migrations::read_migrations;
use std::fs;

fn fixture(entries: serde_json::Value) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("meta")).unwrap();
    fs::write(dir.path().join("meta/_journal.json"), serde_json::to_vec(&serde_json::json!({
        "version":"7", "dialect":"postgresql", "entries": entries
    })).unwrap()).unwrap();
    dir
}

#[tokio::test]
async fn preserves_exact_drizzle_hash_and_statement_boundaries() {
    let dir = fixture(serde_json::json!([{"idx":0,"when":1234,"tag":"0000_test","version":"7","breakpoints":true}]));
    fs::write(dir.path().join("0000_test.sql"), "select 1;\r\n--> statement-breakpoint\r\nselect 2;\r\n").unwrap();
    let entries = read_migrations(dir.path()).await.unwrap();
    use sha2::Digest;
    assert_eq!(entries[0].hash, hex::encode(sha2::Sha256::digest(fs::read(dir.path().join("0000_test.sql")).unwrap())));
    assert_eq!(entries[0].statements, ["select 1;\r\n", "\r\nselect 2;\r\n"]);
    assert_eq!(entries[0].timestamp, 1234);
}

#[tokio::test]
async fn refuses_ambiguous_or_escaping_journals_before_any_database_work() {
    for entries in [
        serde_json::json!([{"idx":0,"when":1,"tag":"../outside"}]),
        serde_json::json!([{"idx":0,"when":2,"tag":"a"},{"idx":1,"when":1,"tag":"b"}]),
        serde_json::json!([{"idx":0,"when":1,"tag":"a"},{"idx":1,"when":1,"tag":"b"}]),
        serde_json::json!([{"idx":0,"when":1,"tag":"a"},{"idx":1,"when":2,"tag":"a"}]),
    ] {
        let dir = fixture(entries);
        fs::write(dir.path().join("a.sql"), "select 1;").unwrap();
        fs::write(dir.path().join("b.sql"), "select 1;").unwrap();
        assert!(read_migrations(dir.path()).await.is_err());
    }
}

#[tokio::test]
async fn invalid_utf8_is_not_silently_replaced_and_hashed() {
    let dir = fixture(serde_json::json!([{"idx":0,"when":1,"tag":"a"}]));
    fs::write(dir.path().join("a.sql"), [0xff, 0xfe]).unwrap();
    assert!(read_migrations(dir.path()).await.is_err());
}

#[tokio::test]
async fn actual_product_journal_is_accepted() {
    let directory = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/db/drizzle");
    let entries = read_migrations(&directory).await.unwrap();
    assert!(entries.iter().any(|entry| entry.tag == "0025_totp_replay_guard"));
}

#[tokio::test]
async fn audit_actor_snapshot_is_a_new_migration() {
    let root=std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/db/drizzle");
    let migrations=read_migrations(&root).await.unwrap();
    let snapshot=migrations.iter().find(|m|m.tag=="0034_audit_actor_snapshot").unwrap();
    assert_eq!(snapshot.timestamp,1793102402000);
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn audit_actor_snapshot_upgrades_the_5de48a33_prefix_and_a_fresh_database() {
    let root=std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/db/drizzle");
    let journal:serde_json::Value=serde_json::from_slice(&fs::read(root.join("meta/_journal.json")).unwrap()).unwrap();
    let previous=journal["entries"].as_array().unwrap().iter().filter(|e|e["idx"].as_u64().unwrap()<=33).cloned().collect::<Vec<_>>();
    assert_eq!(previous.last().unwrap()["tag"],"0033_node_identity_proof");
    assert_eq!(previous.last().unwrap()["when"],1793102401000i64);
    let baseline=fixture(serde_json::json!(previous));
    for entry in &previous {let name=format!("{}.sql",entry["tag"].as_str().unwrap());fs::copy(root.join(&name),baseline.path().join(name)).unwrap();}
    let packaged = read_migrations(&root).await.unwrap();
    let db=auth_support::test_db_with_migrations(&[],baseline.path()).await;
    let latest:i64=db.client.query_one("SELECT max(created_at) FROM drizzle.__drizzle_migrations",&[]).await.unwrap().get(0);
    assert_eq!(latest,1793102401000);
    auth_support::insert_user(&db.client,auth_support::UserRow::default(),None).await;
    db.client.batch_execute("INSERT INTO audit_logs(id,actor_id,actor_label,action) VALUES('pre-upgrade','u1',NULL,'integration:renumber')").await.unwrap();
    assert_eq!(nwui_api::migrations::run(&db.state.db,&root).await.unwrap(),packaged.len()-previous.len());
    assert_eq!(db.client.query_one("SELECT actor_label FROM audit_logs WHERE id='pre-upgrade'",&[]).await.unwrap().get::<_,String>(0),"u1@example.test");
    assert_eq!(db.client.query_one("SELECT count(*) FROM drizzle.__drizzle_migrations WHERE created_at=1793102402000",&[]).await.unwrap().get::<_,i64>(0),1);
    assert_eq!(nwui_api::migrations::run(&db.state.db,&root).await.unwrap(),0);
    eprintln!("UPGRADED DB: exact 5de48a33 prefix (34 migrations, latest1793102401000) -> applied remaining migrations once, backfill verified, repeat0");
    let fresh=auth_support::test_db().await;
    assert_eq!(fresh.client.query_one("SELECT count(*),max(created_at) FROM drizzle.__drizzle_migrations",&[]).await.unwrap().get::<_,i64>(0),packaged.len() as i64);
    assert_eq!(fresh.client.query_one("SELECT max(created_at) FROM drizzle.__drizzle_migrations",&[]).await.unwrap().get::<_,i64>(0),packaged.last().unwrap().timestamp);
    assert_eq!(nwui_api::migrations::run(&fresh.state.db,&root).await.unwrap(),0);
    eprintln!("FRESH DB: all packaged migrations applied, repeat0");
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn audit_chronology_index_on_the_0034_prefix_and_fresh() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/db/drizzle");
    let journal: serde_json::Value = serde_json::from_slice(&fs::read(root.join("meta/_journal.json")).unwrap()).unwrap();
    let previous = journal["entries"].as_array().unwrap().iter()
        .filter(|entry| entry["idx"].as_u64().unwrap() <= 34).cloned().collect::<Vec<_>>();
    assert_eq!(previous.len(), 35);
    assert_eq!(previous.last().unwrap()["tag"], "0034_audit_actor_snapshot");
    let baseline = fixture(serde_json::json!(previous));
    for entry in &previous {
        let name = format!("{}.sql", entry["tag"].as_str().unwrap());
        fs::copy(root.join(&name), baseline.path().join(name)).unwrap();
    }
    let upgraded = auth_support::test_db_with_migrations(&[], baseline.path()).await;
    assert_eq!(nwui_api::migrations::run(&upgraded.state.db, &root).await.unwrap(), read_migrations(&root).await.unwrap().len() - previous.len());
    let fresh = auth_support::test_db().await;
    for (label, db) in [("35-entry prefix", &upgraded), ("fresh", &fresh)] {
        let definition: String = db.client.query_one(
            "SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND indexname='audit_logs_created_at_id_idx'",
            &[],
        ).await.unwrap().get(0);
        assert_eq!(definition, "CREATE INDEX audit_logs_created_at_id_idx ON public.audit_logs USING btree (created_at DESC, id DESC)");
        db.client.batch_execute("SET enable_seqscan=off").await.unwrap();
        let plan: serde_json::Value = db.client.query_one(
            "EXPLAIN (FORMAT JSON) SELECT a.id,a.created_at,a.action,a.target,CASE WHEN u.email IS NOT NULL THEN COALESCE(a.actor_label,u.email) END AS email,a.actor_label,a.ip FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id WHERE ($1::text IS NULL OR a.action=$1) ORDER BY a.created_at DESC,a.id DESC LIMIT 50 OFFSET $2",
            &[&None::<&str>, &0i64],
        ).await.unwrap().get(0);
        assert!(plan.to_string().contains("audit_logs_created_at_id_idx"), "{label}: {plan}");
        assert_eq!(nwui_api::migrations::run(&db.state.db, &root).await.unwrap(), 0);
        eprintln!("{label}: chronology index definition and audit-list plan verified, repeat0");
    }
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn passkey_migration_preserves_the_0035_users_and_starts_with_no_credentials() {
    let root=std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/db/drizzle");
    let journal:serde_json::Value=serde_json::from_slice(&fs::read(root.join("meta/_journal.json")).unwrap()).unwrap();
    let previous=journal["entries"].as_array().unwrap().iter().filter(|e|e["idx"].as_u64().unwrap()<=35).cloned().collect::<Vec<_>>();
    assert_eq!(previous.len(),36);
    assert_eq!(previous.last().unwrap()["tag"],"0035_audit_log_chronology");
    let baseline=fixture(serde_json::json!(previous));
    for entry in &previous { let name=format!("{}.sql",entry["tag"].as_str().unwrap()); fs::copy(root.join(&name),baseline.path().join(name)).unwrap(); }
    let db=auth_support::test_db_with_migrations(&[],baseline.path()).await;
    auth_support::insert_user(&db.client,auth_support::UserRow::default(),Some("unchanged-password-hash")).await;
    assert_eq!(nwui_api::migrations::run(&db.state.db,&root).await.unwrap(),read_migrations(&root).await.unwrap().len()-previous.len());
    let row=db.client.query_one("SELECT password_hash,passkey_user_handle FROM users WHERE id='u1'",&[]).await.unwrap();
    assert_eq!(row.get::<_,Option<String>>(0).as_deref(),Some("unchanged-password-hash"));
    assert!(row.get::<_,Option<Vec<u8>>>(1).is_none());
    assert_eq!(db.client.query_one("SELECT count(*) FROM user_passkeys",&[]).await.unwrap().get::<_,i64>(0),0);
    assert_eq!(nwui_api::migrations::run(&db.state.db,&root).await.unwrap(),0);
}

#[tokio::test]
#[ignore = "real DB"]
async fn user_token_migration_retires_only_live_user_tokens() {
    let root=std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/db/drizzle");
    let mut journal:serde_json::Value=serde_json::from_slice(&fs::read(root.join("meta/_journal.json")).unwrap()).unwrap();
    journal["entries"].as_array_mut().unwrap().truncate(37);
    let baseline=fixture(journal["entries"].clone());
    for entry in journal["entries"].as_array().unwrap() { let name=format!("{}.sql",entry["tag"].as_str().unwrap()); fs::copy(root.join(&name),baseline.path().join(name)).unwrap(); }
    let db=auth_support::test_db_with_migrations(&[],baseline.path()).await;
    auth_support::insert_user(&db.client,auth_support::UserRow::default(),None).await;
    db.client.batch_execute("INSERT INTO access_tokens(id,kind,owner_user_id,name,token_hash,token_suffix,scopes,revoked_at) VALUES ('live','user','u1','live','hash-live','live','[]',NULL),('old','user','u1','old','hash-old','old1','[]','2020-01-01T00:00:00Z'),('server','server',NULL,'server','hash-server','serv','[]',NULL); INSERT INTO gateway_tokens(id,name,token_hash,role) VALUES('gateway','gateway','hash-gateway','admin'); INSERT INTO audit_logs(id,action) VALUES('browser','integration:browser')").await.unwrap();
    assert_eq!(nwui_api::migrations::run(&db.state.db,&root).await.unwrap(),read_migrations(&root).await.unwrap().len()-37);
    assert!(db.client.query_one("SELECT revoked_at IS NOT NULL FROM access_tokens WHERE id='live'",&[]).await.unwrap().get::<_,bool>(0));
    assert_eq!(db.client.query_one("SELECT revoked_at::text FROM access_tokens WHERE id='old'",&[]).await.unwrap().get::<_,String>(0),"2020-01-01 00:00:00+00");
    assert!(db.client.query_one("SELECT revoked_at IS NULL FROM access_tokens WHERE id='server'",&[]).await.unwrap().get::<_,bool>(0));
    assert!(db.client.query_one("SELECT revoked_at IS NULL FROM gateway_tokens WHERE id='gateway'",&[]).await.unwrap().get::<_,bool>(0));
    assert!(db.client.query_one("SELECT via IS NULL FROM audit_logs WHERE id='browser'",&[]).await.unwrap().get::<_,bool>(0));
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn retention_migration_leaves_0037_records_and_both_policies_untouched() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/db/drizzle");
    let mut journal: serde_json::Value = serde_json::from_slice(&fs::read(root.join("meta/_journal.json")).unwrap()).unwrap();
    journal["entries"].as_array_mut().unwrap().truncate(38);
    let baseline = fixture(journal["entries"].clone());
    for entry in journal["entries"].as_array().unwrap() {
        let name = format!("{}.sql", entry["tag"].as_str().unwrap());
        fs::copy(root.join(&name), baseline.path().join(name)).unwrap();
    }
    let db = auth_support::test_db_with_migrations(&[], baseline.path()).await;
    db.client.batch_execute(
        "INSERT INTO app_settings (id,metrics_retention_days) VALUES('current',7);
         INSERT INTO audit_logs (id,created_at,action) VALUES('audit-before-upgrade', now()-interval '200 days','test:event');
         INSERT INTO config_snapshots (id,created_at,data) VALUES('snapshot-before-upgrade', now()-interval '200 days','{}')",
    ).await.unwrap();
    assert_eq!(nwui_api::migrations::run(&db.state.db, &root).await.unwrap(), read_migrations(&root).await.unwrap().len() - 38);
    let row = db.client.query_one(
        "SELECT audit_retention_days, history_retention_days, metrics_retention_days,
         (SELECT id FROM audit_logs), (SELECT id FROM config_snapshots),
         (SELECT count(*) FROM retention_state WHERE total_deleted=0 AND next_run_at IS NULL)
         FROM app_settings WHERE id='current'", &[],
    ).await.unwrap();
    assert_eq!(row.get::<_, Option<i32>>(0), None);
    assert_eq!(row.get::<_, Option<i32>>(1), None);
    assert_eq!(row.get::<_, i32>(2), 7);
    assert_eq!(row.get::<_, String>(3), "audit-before-upgrade");
    assert_eq!(row.get::<_, String>(4), "snapshot-before-upgrade");
    assert_eq!(row.get::<_, i64>(5), 2);
    assert_eq!(nwui_api::migrations::run(&db.state.db, &root).await.unwrap(), 0);
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn backup_migration_subscribes_only_complete_system_subscribers() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/db/drizzle");
    let mut journal: serde_json::Value = serde_json::from_slice(&fs::read(root.join("meta/_journal.json")).unwrap()).unwrap();
    let previous = journal["entries"].as_array_mut().unwrap();
    previous.truncate(39);
    assert_eq!(previous.last().unwrap()["tag"], "0038_record_retention");
    let baseline = fixture(serde_json::json!(previous));
    for entry in previous {
        let name = format!("{}.sql", entry["tag"].as_str().unwrap());
        fs::copy(root.join(&name), baseline.path().join(name)).unwrap();
    }
    let db = auth_support::test_db_with_migrations(&[], baseline.path()).await;
    let kept = "system.db_upgrade_backup_kept";
    let failed = "system.db_upgrade_activation_failed";
    let new = "system.backup_failed";
    for (id, items) in [("all", vec![kept, failed, "cert.issued"]), ("partial", vec![kept]), ("already", vec![kept, failed, new])] {
        let events = serde_json::json!(items);
        db.client.execute("INSERT INTO mail_recipients(id,address,events) VALUES($1,'test@example.test',$2)", &[&id, &events]).await.unwrap();
        db.client.execute("INSERT INTO webhook_targets(id,name,url_enc,events) VALUES($1,$1,'fixture',$2)", &[&id, &events]).await.unwrap();
    }
    assert_eq!(nwui_api::migrations::run(&db.state.db, &root).await.unwrap(), read_migrations(&root).await.unwrap().len() - 39);
    for table in ["mail_recipients", "webhook_targets"] {
        let rows = db.client.query(&format!("SELECT id,events FROM {table} WHERE id IN ('all','partial','already') ORDER BY id"), &[]).await.unwrap();
        assert_eq!(rows[0].get::<_, serde_json::Value>(1), serde_json::json!([kept, failed, "cert.issued", new]));
        assert_eq!(rows[1].get::<_, serde_json::Value>(1), serde_json::json!([kept, failed, new]));
        assert_eq!(rows[2].get::<_, serde_json::Value>(1), serde_json::json!([kept]));
    }
    let settings = db.client.query_one("SELECT enabled,local_time,keep_scheduled FROM backup_settings", &[]).await.unwrap();
    assert!(!settings.get::<_, bool>(0));
    assert_eq!(settings.get::<_, chrono::NaiveTime>(1), chrono::NaiveTime::from_hms_opt(3, 0, 0).unwrap());
    assert_eq!(settings.get::<_, i32>(2), 7);
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn backup_baseline_distinguishes_sealed_broken_row_identity() {
    let db = auth_support::test_db().await;
    let secret = nwui_api::crypto::SecretBox::from_key([17; 32]);
    let broken = nwui_api::crypto::SecretBox::from_key([18; 32]).seal("fixture").unwrap();
    let good = secret.seal("fixture").unwrap();
    db.client.execute("INSERT INTO smtp_settings(id,host,port,from_email,password_enc) VALUES
        ('old','localhost',25,'test@example.test',$1),('new','localhost',25,'test@example.test',$2)", &[&broken, &good]).await.unwrap();
    let before = nwui_api::backup::snapshot::baseline(&db.client, &secret).await.unwrap();
    db.client.execute("UPDATE smtp_settings SET password_enc=CASE id WHEN 'old' THEN $1 ELSE $2 END", &[&good, &broken]).await.unwrap();
    let after = nwui_api::backup::snapshot::baseline(&db.client, &secret).await.unwrap();
    assert_eq!(before.sealed_broken_counts["smtp_settings.password_enc"], 1);
    assert_eq!(before.sealed_broken_counts, after.sealed_broken_counts);
    assert_eq!(before.table_row_counts, after.table_row_counts);
    assert_ne!(before.sealed_broken_sha256, after.sealed_broken_sha256);
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn restore_migration_creates_objects_in_public_under_the_offline_search_path() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/db/drizzle");
    let migrations = read_migrations(&root).await.unwrap();
    let migration = migrations.iter().find(|m| m.tag == "0040_backup_restore").unwrap();
    let journal: serde_json::Value = serde_json::from_slice(&fs::read(root.join("meta/_journal.json")).unwrap()).unwrap();
    let entries: Vec<_> = journal["entries"].as_array().unwrap().iter()
        .take_while(|e| e["when"].as_i64().unwrap() < migration.timestamp).cloned().collect();
    let baseline = fixture(serde_json::json!(entries));
    for entry in &entries {
        let name = format!("{}.sql", entry["tag"].as_str().unwrap());
        fs::copy(root.join(&name), baseline.path().join(name)).unwrap();
    }
    let db = auth_support::test_db_with_migrations(&[], baseline.path()).await;
    let role = format!("nwui_restore_{}", uuid::Uuid::new_v4().simple());
    db.client.batch_execute(&format!("CREATE ROLE {role} NOLOGIN;
        GRANT USAGE,CREATE ON SCHEMA public TO {role};
        ALTER TABLE public.app_settings OWNER TO {role};
        ALTER TABLE public.certificate_jobs OWNER TO {role};
        ALTER TABLE public.backup_settings OWNER TO {role};
        SET ROLE {role}; SET search_path=pg_catalog,public;")).await.unwrap();
    let result = async {
        for statement in &migration.statements {
            db.client.batch_execute(statement).await?;
        }
        db.client.query_one("SELECT to_regclass('public.certificate_restore_holds') IS NOT NULL,
            to_regprocedure('public.require_backup_restore_schedule_confirmation()') IS NOT NULL", &[]).await
    }.await;
    db.client.batch_execute(&format!("RESET ROLE; DROP OWNED BY {role} CASCADE; DROP ROLE {role}")).await.unwrap();
    let row = result.unwrap();
    assert!(row.get::<_, bool>(0));
    assert!(row.get::<_, bool>(1));
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn last_seen_upgrade_leaves_existing_users_without_a_timestamp() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/db/drizzle");
    let mut journal: serde_json::Value = serde_json::from_slice(&fs::read(root.join("meta/_journal.json")).unwrap()).unwrap();
    let previous = journal["entries"].as_array_mut().unwrap();
    previous.truncate(42);
    assert_eq!(previous.last().unwrap()["tag"], "0041_backup_operation_proofs");
    let baseline = fixture(serde_json::json!(previous));
    for entry in previous {
        let name = format!("{}.sql", entry["tag"].as_str().unwrap());
        fs::copy(root.join(&name), baseline.path().join(name)).unwrap();
    }
    let db = auth_support::test_db_with_migrations(&[], baseline.path()).await;
    auth_support::insert_user(&db.client, auth_support::UserRow::default(), None).await;
    let pending = read_migrations(&root).await.unwrap().len() - 42;
    assert_eq!(nwui_api::migrations::run(&db.state.db, &root).await.unwrap(), pending);
    for view in [
        serde_json::to_value(nwui_api::admin::users::list(&db.state).await.unwrap().remove(0)).unwrap(),
        serde_json::to_value(nwui_api::admin::users::detail(&db.state, "u1").await.unwrap()).unwrap(),
    ] {
        assert_eq!(view.get("lastSeenAt"), Some(&serde_json::Value::Null));
    }
    assert_eq!(nwui_api::migrations::run(&db.state.db, &root).await.unwrap(), 0);
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn destination_upgrade_holds_old_work_once_without_rewriting_history() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/db/drizzle");
    let journal: serde_json::Value = serde_json::from_slice(&fs::read(root.join("meta/_journal.json")).unwrap()).unwrap();
    let previous = &journal["entries"].as_array().unwrap()[..43];
    assert_eq!(previous.last().unwrap()["tag"], "0042_user_last_seen");
    let baseline = fixture(serde_json::json!(previous));
    for entry in previous {
        let name = format!("{}.sql", entry["tag"].as_str().unwrap());
        fs::copy(root.join(&name), baseline.path().join(name)).unwrap();
    }
    let db = auth_support::test_db_with_migrations(&[], baseline.path()).await;
    db.client.batch_execute(
        "INSERT INTO notifications(id,type,severity,title,dedupe_key) VALUES
            ('dns','cert.renewal_due','warning','DNS','cert.renewal_due:dns:1:initial'),
            ('manual','cert.replacement_due','warning','manual','cert.replacement_due:manual:1:initial'),
            ('ordinary','cert.issued','success','ordinary',NULL),
            ('retired','cert.replacement_due','warning','retired',NULL);
         INSERT INTO notification_deliveries(id,notification_id,channel,target_id,status,attempts,lease_owner,lease_until,last_error) VALUES
            ('1','ordinary','mail','a','pending',1,NULL,NULL,NULL),
            ('2','ordinary','webhook','a','delivering',2,'expired',now()-interval '1 second','old'),
            ('3','ordinary','webhook','b','delivering',3,'valid',now()+interval '1 minute',NULL),
            ('4','ordinary','mail','b','delivering',4,NULL,NULL,NULL),
            ('5','dns','mail','a','failed',5,NULL,NULL,'old'),
            ('6','manual','webhook','a','failed',6,NULL,NULL,'old'),
            ('7','ordinary','mail','c','failed',7,NULL,NULL,'old'),
            ('8','retired','mail','a','failed',8,NULL,NULL,'old'),
            ('9','dns','webhook','b','delivered',1,NULL,NULL,NULL),
            ('a','dns','mail','b','cancelled',0,NULL,NULL,NULL)"
    ).await.unwrap();
    assert_eq!(nwui_api::migrations::run(&db.state.db, &root).await.unwrap(), 1);
    let actual = db.client.query(
        "SELECT status,destination_generation,lease_owner IS NULL,attempts,last_error
         FROM notification_deliveries ORDER BY id", &[],
    ).await.unwrap();
    assert_eq!(actual.iter().map(|row| row.get::<_, &str>(0)).collect::<Vec<_>>(), [
        "held_pending", "held_delivering", "held_delivering", "held_delivering",
        "held_failed", "held_failed", "failed", "failed", "delivered", "cancelled",
    ]);
    assert!(actual.iter().all(|row| row.get::<_, i64>(1) == 0 && row.get::<_, bool>(2)));
    assert_eq!((actual[1].get::<_, i32>(3), actual[1].get::<_, &str>(4)), (2, "old"));
    assert_eq!(db.client.query_one(
        "SELECT count(*) FROM notification_deliveries WHERE status='held_delivering' AND lease_until IS NOT NULL", &[],
    ).await.unwrap().get::<_, i64>(0), 2);
    let now = chrono::Utc::now();
    assert_eq!(nwui_api::notifications::queue::plan(&db.state, now).await.unwrap(), 0);
    assert_eq!(nwui_api::notifications::queue::dispatch_once(&db.state, now).await.unwrap(), 0);
    db.client.execute(
        "INSERT INTO notification_deliveries(id,notification_id,channel,target_id,destination_generation)
         VALUES ('new','ordinary','mail','a',1)", &[],
    ).await.unwrap();
    assert_eq!(nwui_api::migrations::run(&db.state.db, &root).await.unwrap(), 0);
    assert_eq!(db.client.query_one(
        "SELECT status FROM notification_deliveries WHERE id='new'", &[],
    ).await.unwrap().get::<_, &str>(0), "pending");
}
