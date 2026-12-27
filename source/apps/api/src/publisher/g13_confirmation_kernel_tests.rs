#![cfg(unix)]
use crate::{config::RuntimeConfig,state::AppState,publisher::apply,control::model::RenderedConfig};
use std::{collections::BTreeMap,os::unix::fs::PermissionsExt,time::Duration};


use axum::{Router,extract::State,routing::get};

#[tokio::test]
async fn a_successful_signal_with_only_the_old_generation_never_reports_apply_or_restore_success() {
    let temp = tempfile::tempdir().unwrap();
    let conf = temp.path().join("conf");
    std::fs::create_dir(&conf).unwrap();
    let old = uuid::Uuid::new_v4().to_string();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let app = Router::new()
        .route(
            "/nginx_status",
            get(|State(token): State<String>| async move {
                (
                    [
                        ("x-nwui-config-generation", token),
                        ("cache-control", "no-store".into()),
                    ],
                    "Active connections: 1\n",
                )
            }),
        )
        .with_state(old.clone());
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let bin = temp.path().join("nginx");
    let calls = temp.path().join("calls");
    std::fs::write(
        &bin,
        format!(
            "#!/bin/sh\nprintf '%s\\n' \"$*\" >> '{}'\nexit 0\n",
            calls.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o700)).unwrap();
    let pid = temp.path().join("nginx.pid");
    let _master = crate::publisher::identity_fixture::FakeMaster::spawn(&pid, true);
    let main = temp.path().join("nginx.conf");
    std::fs::write(&main,format!("pid {}; events {{}} http {{ server {{ listen 127.0.0.1:{port}; location = /nginx_status {{ stub_status; allow 127.0.0.3; deny all; include {}/.nwui-generation; }} }} }}\n",pid.display(),conf.display())).unwrap();
    std::fs::write(
        conf.join(".nwui-generation"),
        format!("add_header X-NWUI-Config-Generation \"{old}\";\n"),
    )
    .unwrap();
    let mut config = RuntimeConfig::read(|key| {
        Some(match key {
            "DATABASE_URL" => "postgres://unused@127.0.0.1:1/test".into(),
            "AUTH_SECRET" => "test-secret".into(),
            "DATA_KEY_FILE" => temp.path().join("key").display().to_string(),
            "NGINX_BIN" => bin.display().to_string(),
            "NGINX_CONF" => main.display().to_string(),
            "NGINX_CONF_D" => conf.display().to_string(),
            "NGINX_STREAM_D" => temp.path().join("stream").display().to_string(),
            "CERTS_DIR" => temp.path().join("certs").display().to_string(),
            "NGINX_STATUS_URL" => format!("http://127.0.0.1:{port}/nginx_status"),
            _ => return None,
        })
    })
    .unwrap();
    config.target_dns.descriptor_path = temp.path().join("target-dns.json");
    std::fs::write(&config.data_key_file,"A5".repeat(32)).unwrap();let state = AppState::new(config).unwrap();
    let desired = RenderedConfig {
        conf: BTreeMap::from([(
            "server-new.conf".into(),
            b"server { listen 18443; return 200 NEW; }".to_vec(),
        )]),
        stream: BTreeMap::new(),
    };
    // Neither wait sees its own generation, so the candidate and the recovery each run to the end.
    let result = tokio::time::timeout(
        super::PAIR_ALLOWANCE * 2 + Duration::from_secs(5),
        apply::apply_rendered(&state, &desired, &[]),
    )
    .await
    .unwrap()
    .unwrap();
    server.abort();
    assert!(
        !result.ok,
        "signal delivery is not generation acknowledgement: {}",
        result.output
    );
    assert!(
        result.rolled_back_to.is_none(),
        "old token is not restoration acknowledgement"
    );
    assert!(conf.join(".nwui-apply-uncertain").exists());
    assert!(
        std::fs::read_to_string(calls)
            .unwrap()
            .lines()
            .filter(|l| *l == "-s reload")
            .count()
            >= 2,
        "candidate and recovery must both be attempted"
    );
}

#[tokio::test]
async fn a_confirmed_candidate_clears_uncertainty_and_retains_unmanaged_files() {
    let temp = tempfile::tempdir().unwrap();
    let bin = temp.path().join("nginx");
    std::fs::write(&bin, "#!/bin/sh\nexit 0\n").unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o700)).unwrap();
    let config = RuntimeConfig::read(|key| {
        Some(match key {
            "DATABASE_URL" => "postgres://unused@127.0.0.1:1/test".into(),
            "AUTH_SECRET" => "test-secret".into(),
            "DATA_KEY_FILE" => temp.path().join("key").display().to_string(),
            "NGINX_BIN" => bin.display().to_string(),
            "NGINX_CONF_D" => temp.path().join("conf").display().to_string(),
            "NGINX_STREAM_D" => temp.path().join("stream").display().to_string(),
            "CERTS_DIR" => temp.path().join("certs").display().to_string(),
            _ => return None,
        })
    })
    .unwrap();
    std::fs::write(&config.data_key_file,"A5".repeat(32)).unwrap();let mut state = AppState::new(config).unwrap();
    crate::publisher::test_helpers::nginx::witness(&mut state);
    std::fs::write(state.config.nginx_conf_dir.join("user.conf"), "KEEP").unwrap();
    let desired = RenderedConfig {
        conf: BTreeMap::from([(
            "server-new.conf".into(),
            b"server { listen 18443; }".to_vec(),
        )]),
        stream: BTreeMap::new(),
    };
    let result = tokio::time::timeout(
        Duration::from_secs(3),
        apply::apply_rendered(&state, &desired, &[]),
    )
    .await
    .unwrap()
    .unwrap();
    assert!(result.ok, "{}", result.output);
    assert!(result.rolled_back_to.is_none());
    assert!(
        !state
            .config
            .nginx_conf_dir
            .join(".nwui-apply-uncertain")
            .exists()
    );
    assert_eq!(
        std::fs::read_to_string(state.config.nginx_conf_dir.join("user.conf")).unwrap(),
        "KEEP"
    );
}

/// The same rule on the path of the product: dispatcher, transaction, `stage_durable` and `finish_restore`.
#[tokio::test]
#[ignore = "real PostgreSQL: NWUI_TEST_DATABASE_URL"]
async fn a_durable_apply_that_only_the_old_generation_answers_stays_unconfirmed_until_a_start_confirms_the_restore() {
    use crate::publisher::{
        journal::{Operation, Phase},
        protocol::{Actor, Op, OpResult, Request},
        test_support,
    };
    use serde_json::{Value, json};
    const SERVER: &str = "11111111-1111-4111-8111-111111111111";
    // Room for the commands and the database around the waits of the product.
    const SLACK: Duration = Duration::from_secs(10);
    async fn connect(url: &str) -> tokio_postgres::Client {
        let (client, connection) = tokio_postgres::connect(url, tokio_postgres::NoTls).await.unwrap();
        tokio::spawn(connection);
        client
    }
    fn request(id: &str, op: Op) -> Request {
        let actor = Actor { user_id: None, label: Some("unconfirmed-fixture".into()), ip: None, via: None };
        Request { v: 1, id: id.into(), op, deadline_ms: 280_000, actor }
    }
    fn apply_saved() -> Op {
        Op::ApplySaved { label: None, expected_saved_digest: None }
    }
    fn shown(result: &OpResult) -> String {
        serde_json::to_string(result).unwrap()
    }

    let admin = std::env::var("NWUI_TEST_DATABASE_URL").expect("NWUI_TEST_DATABASE_URL");
    let database = format!("nwui_unconfirmed_{}", uuid::Uuid::new_v4().simple());
    connect(&admin).await.batch_execute(&format!("CREATE DATABASE {database}")).await.unwrap();
    let url = format!("{}/{database}", admin.rsplit_once('/').unwrap().0);

    let temp = tempfile::tempdir().unwrap();
    let (bin, main) = (temp.path().join("nginx"), temp.path().join("nginx.conf"));
    let (conf, stream, app) = (temp.path().join("conf"), temp.path().join("stream"), temp.path().join("app"));
    let (calls, held) = (temp.path().join("calls"), temp.path().join("reload-changes-nothing"));
    for directory in [&conf, &stream, &app] {
        std::fs::create_dir_all(directory).unwrap();
    }
    std::fs::write(&main, "events {} http {}\n").unwrap();
    std::fs::write(
        &bin,
        format!(
            "#!/bin/sh\nif [ \"$1\" = -T ]; then printf '# configuration file %s:\\n' '{}'; fi\nif [ \"$1\" = -s ]; then printf '%s\\n' \"$*\" >> '{}'; fi\nexit 0\n",
            main.display(),
            calls.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o700)).unwrap();
    let mut config = RuntimeConfig::read(|key| {
        Some(match key {
            "DATABASE_URL" => url.clone(),
            "API_DB_POOL_SIZE" => "2".into(),
            "AUTH_SECRET" => "test-secret".into(),
            "NWUI_ACME_DNS_CHECK_SERVERS" => "fixture-no-dns".into(),
            "DATA_KEY_FILE" => app.join("key").display().to_string(),
            "NGINX_BIN" => bin.display().to_string(),
            "NGINX_CONF" => main.display().to_string(),
            "NGINX_CONF_D" => conf.display().to_string(),
            "NGINX_STREAM_D" => stream.display().to_string(),
            "NGINX_GUARD_QUARANTINE" => temp.path().join("quarantine").display().to_string(),
            "CERTS_DIR" => temp.path().join("certs").display().to_string(),
            _ => return None,
        })
    })
    .unwrap();
    config.target_dns.descriptor_path = temp.path().join("target-dns.json");
    std::fs::write(&config.data_key_file, "A5".repeat(32)).unwrap();
    let mut state = AppState::new(config).unwrap();
    crate::publisher::test_helpers::nginx::witness(&mut state);
    // While `held` exists nginx takes the signal with exit code 0, and the old generation keeps answering.
    let double = std::fs::read_to_string(&state.config.nginx_bin).unwrap();
    let holding = double.replace(
        "[ \"$1\" = -s ]; then cp",
        &format!("[ \"$1\" = -s ] && [ ! -e '{}' ]; then cp", held.display()),
    );
    assert_ne!(holding, double, "the double must be able to keep the old generation");
    std::fs::write(&state.config.nginx_bin, holding).unwrap();

    let migrations = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/db/drizzle");
    crate::migrations::run(&state.db, &migrations).await.unwrap();
    let client = connect(&url).await;
    let reloads = || {
        let calls = std::fs::read_to_string(&calls).unwrap_or_default();
        calls.lines().filter(|line| *line == "-s reload").count()
    };
    let live = || std::fs::read_to_string(conf.join(format!("server-{SERVER}.conf"))).unwrap();
    let uncertain = || conf.join(".nwui-apply-uncertain").exists();

    // A confirmed apply is the previous state.
    client
        .execute(
            "INSERT INTO nginx_servers(id,server_name,listen,config) VALUES($1,'unconfirmed.example.test',18081,$2)",
            &[&SERVER, &json!({"proxyPass": "http://127.0.0.1:19000"})],
        )
        .await
        .unwrap();
    let first = uuid::Uuid::new_v4().to_string();
    let confirmed = test_support::dispatch(&state, request(&first, apply_saved())).await;
    assert!(matches!(&confirmed, OpResult::Ok { apply: Some(apply), uncertain: false, .. } if apply.ok), "{}", shown(&confirmed));
    assert!(live().contains("127.0.0.1:19000") && !uncertain());
    let applied = "SELECT data FROM applied_config WHERE id='current'";
    let before: Value = client.query_one(applied, &[]).await.unwrap().get(0);

    client
        .execute("UPDATE nginx_servers SET config=$1 WHERE id=$2", &[&json!({"proxyPass": "http://127.0.0.1:19001"}), &SERVER])
        .await
        .unwrap();
    std::fs::write(&held, "").unwrap();
    std::fs::remove_file(&calls).unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    // Neither wait sees its own generation, so the candidate and the restore each run to the end.
    let result = tokio::time::timeout(
        super::PAIR_ALLOWANCE * 2 + SLACK,
        test_support::dispatch(&state, request(&id, apply_saved())),
    )
    .await
    .unwrap();
    let OpResult::Failed { code, output } = &result else {
        panic!("a taken signal is neither a success nor a finished restore: {}", shown(&result));
    };
    assert_eq!(code, "unconfirmed", "{output}");
    assert!(output.contains("이전 설정의 동작을 확인하지 못했습니다."), "{output}");
    assert_eq!(output.matches("nginx 1차 설정 확인 실패").count(), 2, "candidate and restore both lack their answer: {output}");
    assert_eq!(reloads(), 2, "candidate and restore must both be attempted");

    // The previous files are back, but nothing says that nginx runs them.
    assert!(live().contains("127.0.0.1:19000"));
    assert!(uncertain());
    let store = test_support::open_store_fixture(&app).unwrap();
    let operation = Operation::load(&store, &id).unwrap();
    assert_eq!(operation.phase, Phase::RestoreValidated);
    assert!(operation.uncertain && !operation.terminal());
    assert!(operation.restore_target.is_some() && operation.restore_target == operation.previous);
    assert_eq!(operation.result.unwrap()["code"], "unconfirmed");
    let status = test_support::dispatch(&state, request(&uuid::Uuid::new_v4().to_string(), Op::OperationStatus { operation_id: id.clone() })).await;
    assert!(matches!(&status, OpResult::Ok { apply: None, uncertain: true, phase, .. } if phase == "running"), "{}", shown(&status));
    assert_eq!(client.query_one(applied, &[]).await.unwrap().get::<_, Value>(0), before);
    assert_eq!(client.query_one("SELECT count(*) FROM config_snapshots", &[]).await.unwrap().get::<_, i64>(0), 1);
    let audit = client.query("SELECT \"after\" FROM audit_logs WHERE id=$1", &[&id]).await.unwrap();
    assert_eq!(audit.len(), 1);
    assert_eq!(audit[0].get::<_, Value>(0)["ok"], false);

    // The next operation waits for the restart recovery and signals nothing.
    let next = test_support::dispatch(&state, request(&uuid::Uuid::new_v4().to_string(), apply_saved())).await;
    assert!(matches!(next, OpResult::Unavailable), "{}", shown(&next));
    assert_eq!(reloads(), 2);

    // A start that sees only the old generation does not settle it either.
    let start = tokio::time::timeout(super::PAIR_ALLOWANCE + SLACK, test_support::restart_after_start(&state)).await.unwrap();
    assert!(start.is_err());
    assert_eq!(reloads(), 3);
    assert!(uncertain() && !Operation::load(&store, &id).unwrap().terminal());

    // Once nginx answers with the new generation, the start closes the restore, never as a success.
    std::fs::remove_file(&held).unwrap();
    test_support::restart_after_start(&state).await.unwrap();
    let closed = Operation::load(&store, &id).unwrap();
    assert!(closed.phase == Phase::Done && !closed.uncertain && !uncertain());
    assert_eq!(closed.result.unwrap()["status"], "failed");
    assert!(live().contains("127.0.0.1:19000"));
    let last = test_support::dispatch(&state, request(&uuid::Uuid::new_v4().to_string(), apply_saved())).await;
    assert!(matches!(&last, OpResult::Ok { apply: Some(apply), uncertain: false, .. } if apply.ok), "{}", shown(&last));
    assert!(live().contains("127.0.0.1:19001"));
}
