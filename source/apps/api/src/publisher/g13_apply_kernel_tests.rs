#![cfg(unix)]
use super::{LookupDelays, inspect_targets};
use std::time::{Duration, Instant};
use crate::{config::RuntimeConfig,state::AppState,publisher::{apply,files::{CertificateMaterial,RenderedConfig}}};
use std::{collections::BTreeMap,os::unix::fs::PermissionsExt,path::Path};
use tempfile::TempDir;


fn state(dir: &Path, body: &str) -> AppState {
    let bin = dir.join("nginx-fake");
    std::fs::write(&bin, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o700)).unwrap();
    let mut config = RuntimeConfig::read(|key| {
        Some(match key {
            "DATABASE_URL" => "postgres://test:test@127.0.0.1:1/test".into(),
            "AUTH_SECRET" => "test-secret".into(),
            "DATA_KEY_FILE" => dir.join("key").display().to_string(),
            "NGINX_BIN" => bin.display().to_string(),
            "NGINX_CONF_D" => dir.join("conf").display().to_string(),
            "NGINX_STREAM_D" => dir.join("stream").display().to_string(),
            "CERTS_DIR" => dir.join("certs").display().to_string(),
            _ => return None,
        })
    })
    .unwrap();
    config.target_dns.descriptor_path = dir.join("target-dns.json");
    std::fs::write(&config.data_key_file,"A5".repeat(32)).unwrap();let mut state=AppState::new(config).unwrap();
    crate::publisher::test_helpers::nginx::witness(&mut state);
    state
}

fn rendered() -> RenderedConfig {
    RenderedConfig {
        conf: BTreeMap::from([
            ("upstreams.conf".into(), b"upstream new {}\n".to_vec()),
            (
                "server-new.conf".into(),
                b"server { listen 8081; }\n".to_vec(),
            ),
        ]),
        stream: BTreeMap::from([(
            "stream-new.conf".into(),
            b"server { listen 9000; }\n".to_vec(),
        )]),
    }
}

async fn w11_changed_target(phase:&str) {
    let temp = TempDir::new().unwrap();
    let bad = temp.path().join("conf/server-bad.conf");
    let once = temp.path().join("changed");
    let s = state(temp.path(), &format!(
        "if [ \"$*\" = '{phase}' ] && [ ! -e '{once}' ]; then touch '{once}'; echo 'server {{ listen 18090; location / {{ proxy_pass http://127.0.0.1:3001; }} }}' > '{bad}'; fi\nexit 0",
        once=once.display(),bad=bad.display()
    ));
    let mut s=s;
    std::sync::Arc::get_mut(&mut s.config).unwrap().in_container=true;
    let mut input=rendered();
    input.conf.insert("server-bad.conf".into(),b"server { listen 18090; location / { proxy_pass http://192.0.2.1:3001; } }".to_vec());
    let result=apply::apply_rendered(&s,&input,&[]).await.unwrap();
    assert!(result.ok,"{phase}: {}",result.output);
    assert!(!bad.exists(),"{phase}: changed target must be isolated");
    assert!(s.config.nginx_conf_dir.join("server-new.conf").exists());
    assert!(result.output.contains("server-bad.conf"),"isolation must be reported: {}",result.output);
}

#[tokio::test]
async fn deleting_certificate_removes_crash_temporary_keys_but_preserves_user_files() {
    let temp = TempDir::new().unwrap();
    let s = state(temp.path(), "exit 0");
    let directory = s.config.certs_dir.join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir_all(&directory).unwrap();
    let stale = directory.join(format!(".nwui-{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&stale, b"private key left by killed writer").unwrap();
    std::fs::write(directory.join("user-note"), b"keep").unwrap();
    apply::apply_rendered(&s, &rendered(), &[]).await.unwrap();
    assert!(
        !stale.exists(),
        "stale private key must not survive certificate removal"
    );
    assert!(directory.join("user-note").exists());
}

#[tokio::test]
async fn w11_checks_targets_after_validation() {w11_changed_target("-t").await;}

#[tokio::test]
async fn w11_checks_targets_after_reload() {w11_changed_target("-s reload").await;}

#[tokio::test]
async fn successful_apply_writes_managed_files_and_preserves_user_files() {
    let temp = TempDir::new().unwrap();
    let s = state(temp.path(), "echo ok; exit 0");
    std::fs::create_dir_all(&s.config.nginx_conf_dir).unwrap();
    std::fs::write(s.config.nginx_conf_dir.join("user.conf"), "user").unwrap();
    std::fs::write(s.config.nginx_conf_dir.join("server-stale.conf"), "old").unwrap();
    let result = apply::apply_rendered(&s, &rendered(), &[]).await.unwrap();
    assert!(result.ok);
    assert_eq!(
        std::fs::read(s.config.nginx_conf_dir.join("server-new.conf")).unwrap(),
        rendered().conf["server-new.conf"]
    );
    assert!(!s.config.nginx_conf_dir.join("server-stale.conf").exists());
    assert_eq!(
        std::fs::read_to_string(s.config.nginx_conf_dir.join("user.conf")).unwrap(),
        "user"
    );
}

#[tokio::test]
async fn validation_failure_restores_files_without_claiming_an_unconfirmed_worker() {
    let temp = TempDir::new().unwrap();
    let log = temp.path().join("calls");
    let s = state(
        temp.path(),
        &format!(
            "echo \"$*\" >> '{}'; echo invalid >&2; exit 1",
            log.display()
        ),
    );
    std::fs::create_dir_all(&s.config.nginx_conf_dir).unwrap();
    std::fs::create_dir_all(&s.config.nginx_stream_dir).unwrap();
    std::fs::write(s.config.nginx_conf_dir.join("server-old.conf"), "before").unwrap();
    std::fs::write(
        s.config.nginx_stream_dir.join("stream-old.conf"),
        "before-stream",
    )
    .unwrap();
    let result = apply::apply_rendered(&s, &rendered(), &[]).await.unwrap();
    assert!(!result.ok);
    assert!(result.rolled_back_to.is_none());
    assert_eq!(
        std::fs::read_to_string(s.config.nginx_conf_dir.join("server-old.conf")).unwrap(),
        "before"
    );
    assert_eq!(
        std::fs::read_to_string(s.config.nginx_stream_dir.join("stream-old.conf")).unwrap(),
        "before-stream"
    );
    assert!(!s.config.nginx_conf_dir.join("server-new.conf").exists());
    assert_eq!(std::fs::read_to_string(log).unwrap(), "-t\n-t\n");
}

#[tokio::test]
async fn certificates_are_decrypted_private_and_restored_on_failed_validation() {
    let temp = TempDir::new().unwrap();
    let s = state(temp.path(), "echo invalid; exit 1");
    let id = "51f19cb6-336c-4fb0-a3cb-5cfe55ec98f0";
    let cert_dir = s.config.certs_dir.join(id);
    std::fs::create_dir_all(&cert_dir).unwrap();
    std::fs::write(cert_dir.join("privkey.pem"), "old key").unwrap();
    std::fs::write(cert_dir.join("fullchain.pem"), "old cert").unwrap();
    let cert = CertificateMaterial {
        id: id.into(),
        cert_pem: "new cert".into(),
        key_pem: s.secrets.seal("new key").unwrap(),
    };
    let result = apply::apply_rendered(&s, &rendered(), &[cert])
        .await
        .unwrap();
    assert!(!result.ok);
    assert_eq!(
        std::fs::read_to_string(cert_dir.join("privkey.pem")).unwrap(),
        "old key"
    );
    assert_eq!(
        std::fs::metadata(cert_dir.join("privkey.pem"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
}

#[tokio::test]
async fn partial_write_failure_restores_previously_written_files() {
    let temp = TempDir::new().unwrap();
    let s = state(temp.path(), "exit 0");
    std::fs::create_dir_all(&s.config.nginx_conf_dir).unwrap();
    std::fs::write(s.config.nginx_conf_dir.join("upstreams.conf"), "previous").unwrap();
    let mut bad = rendered();
    bad.stream.insert(
        format!("stream-{}.conf", "x".repeat(300)),
        b"too long".to_vec(),
    );
    let result = apply::apply_rendered(&s, &bad, &[]).await.unwrap();
    assert!(!result.ok);
    assert_eq!(
        std::fs::read_to_string(s.config.nginx_conf_dir.join("upstreams.conf")).unwrap(),
        "previous"
    );
    assert!(!s.config.nginx_conf_dir.join("server-new.conf").exists());
}

#[tokio::test]
async fn reload_failure_restores_and_reloads_previous_configuration() {
    let temp = TempDir::new().unwrap();
    let marker = temp.path().join("first-reload");
    let s = state(
        temp.path(),
        &format!(
            "if [ \"$1\" = '-s' ] && [ ! -f '{}' ]; then touch '{}'; echo reload-failure; exit 7; fi; exit 0",
            marker.display(),
            marker.display()
        ),
    );
    std::fs::create_dir_all(&s.config.nginx_conf_dir).unwrap();
    std::fs::write(s.config.nginx_conf_dir.join("server-old.conf"), "previous").unwrap();
    let result = apply::apply_rendered(&s, &rendered(), &[]).await.unwrap();
    assert!(!result.ok);
    assert!(result.rolled_back_to.is_some());
    assert!(!s.config.nginx_conf_dir.join(".nwui-apply-uncertain").exists());
    assert!(result.output.contains("exit code 7"));
    assert_eq!(
        std::fs::read_to_string(s.config.nginx_conf_dir.join("server-old.conf")).unwrap(),
        "previous"
    );
    assert!(!s.config.nginx_conf_dir.join("server-new.conf").exists());
}

#[tokio::test]
async fn successful_certificate_materialization_opens_sealed_key_with_private_mode() {
    let temp = TempDir::new().unwrap();
    let s = state(temp.path(), "exit 0");
    let id = "c348c518-da7d-4d7f-8bc9-0da2940b65c2";
    let cert = CertificateMaterial {
        id: id.into(),
        cert_pem: "cert".into(),
        key_pem: s.secrets.seal("plain-key").unwrap(),
    };
    assert!(
        apply::apply_rendered(&s, &rendered(), &[cert])
            .await
            .unwrap()
            .ok
    );
    let key = s.config.certs_dir.join(id).join("privkey.pem");
    assert_eq!(std::fs::read_to_string(&key).unwrap(), "plain-key");
    assert_eq!(
        std::fs::metadata(key).unwrap().permissions().mode() & 0o777,
        0o600
    );
}

#[tokio::test]
async fn apply_mutex_prevents_interleaved_nginx_commands() {
    let temp = TempDir::new().unwrap();
    let log = temp.path().join("calls");
    let s = state(
        temp.path(),
        &format!("echo \"$*\" >> '{}'; sleep 0.05; exit 0", log.display()),
    );
    let a = rendered();
    let b = rendered();
    let (a, b) = tokio::join!(
        apply::apply_rendered(&s, &a, &[]),
        apply::apply_rendered(&s, &b, &[])
    );
    assert!(a.unwrap().ok && b.unwrap().ok);
    assert_eq!(
        std::fs::read_to_string(log).unwrap(),
        "-t\n-t\n-s reload\n-s reload\n-t\n-t\n-s reload\n-s reload\n"
    );
}

#[tokio::test]
async fn dropping_the_request_does_not_abandon_half_applied_files() {
    let temp = TempDir::new().unwrap();
    let log = temp.path().join("calls");
    let s = state(
        temp.path(),
        &format!("echo \"$*\" >> '{}'; sleep 0.15; exit 0", log.display()),
    );
    let running = {
        let s = s.clone();
        tokio::spawn(async move { apply::apply_rendered(&s, &rendered(), &[]).await })
    };
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        while !log.exists() {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    running.abort();
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        loop {
            if std::fs::read_to_string(&log).unwrap().contains("-s reload") {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    // Wait until the owned task releases its lock before the temp directory drops.
    let _guard = s.runtime.apply_lock.lock().await;
    assert!(s.config.nginx_conf_dir.join("server-new.conf").exists());
}

#[tokio::test]
async fn a_restore_write_failure_keeps_uncertainty_without_claiming_restoration() {
    let temp=TempDir::new().unwrap();let collision=temp.path().join("conf/server-old.conf");
    let s=state(temp.path(),&format!("if [ \"$1\" = -s ]; then mkdir '{}'; exit 7; fi; exit 0",collision.display()));
    std::fs::write(&collision,"OLD").unwrap();
    let result=apply::apply_rendered(&s,&rendered(),&[]).await.unwrap();
    assert!(!result.ok);assert!(result.rolled_back_to.is_none());
    assert!(s.config.nginx_conf_dir.join(".nwui-apply-uncertain").exists());
    assert!(result.output.contains("확인하지 못했습니다"),"{}",result.output);
}

#[tokio::test]
async fn a_restore_signal_failure_keeps_uncertainty_without_accepting_the_old_worker() {
    let temp=TempDir::new().unwrap();let s=state(temp.path(),"if [ \"$1\" = -s ]; then exit 7; fi; exit 0");
    std::fs::write(s.config.nginx_conf_dir.join("server-old.conf"),"OLD").unwrap();
    let result=apply::apply_rendered(&s,&rendered(),&[]).await.unwrap();
    assert!(!result.ok);assert!(result.rolled_back_to.is_none());
    assert!(s.config.nginx_conf_dir.join(".nwui-apply-uncertain").exists());
    assert_eq!(std::fs::read_to_string(s.config.nginx_conf_dir.join("server-old.conf")).unwrap(),"OLD");
}

#[tokio::test]
async fn multihop_reports_cross_server_cycles_without_isolating_them() {
    let temp=TempDir::new().unwrap();
    let mut s=state(temp.path(), "exit 0");
    std::sync::Arc::get_mut(&mut s.config).unwrap().in_container=true;
    let input=RenderedConfig {conf:BTreeMap::from([
        ("server-a.conf".into(),b"server { listen 18090; location /api { proxy_pass http://127.0.0.1:18091; } }".to_vec()),
        ("server-b.conf".into(),b"server { listen 18091; location /auth { proxy_pass http://127.0.0.1:18090; } }".to_vec()),
    ]),stream:BTreeMap::new()};
    let result=apply::apply_rendered(&s,&input,&[]).await.unwrap();
    assert!(result.ok,"{}",result.output);
    assert!(result.output.contains("같은 요청이 순환하면 누구나 nginx 연결을 소진시킬 수 있습니다"));
    for name in input.conf.keys(){assert!(s.config.nginx_conf_dir.join(name).exists());}
}

#[test]
fn lookup_diagnostics_include_current_name_once_and_bound_the_summary() {
    let delays = LookupDelays::default();
    let mut output = String::from("설정 확인 실패");
    delays.append_to(&mut output);
    assert_eq!(output, "설정 확인 실패");
    {
        let mut samples = delays.0.lock().unwrap();
        for index in 0..10 {
            samples.slow.insert(format!("host{index}.test"), Duration::from_secs(2));
        }
        samples.current = Some(("host0.test".into(), Instant::now() - Duration::from_secs(3)));
    }
    delays.append_to(&mut output);
    assert_eq!(output.matches("host0.test").count(), 1);
    assert!(output.contains("host0.test (3"));
    assert!(output.contains("host7.test"));
    assert!(!output.contains("host8.test"));
    assert!(output.contains("외 2개"));
}

#[test]
fn time_over_notice_names_only_lookups_of_a_second_or_more() {
    let delays = LookupDelays::default();
    {
        // The limit cut one healthy lookup into the list and left another one running.
        let mut samples = delays.0.lock().unwrap();
        samples.slow.insert("a-cut.test".into(), Duration::from_millis(40));
        samples.current = Some(("a-running.test".into(), Instant::now() - Duration::from_millis(200)));
    }
    let unnamed = "30초 안에 적용 준비를 마치지 못했습니다. nginx 설정은 그대로입니다.\n잠시 후 다시 시도하세요.";
    for rollback in [false, true] {
        assert_eq!(delays.time_over(String::new()).notice(rollback), unnamed);
    }
    for index in 0..10 {
        delays.0.lock().unwrap().slow.insert(format!("host{index}.test"), Duration::from_secs(2));
    }
    let named = "30초 안에 적용 준비를 마치지 못했습니다. nginx 설정은 그대로입니다.\n주소 확인이 오래 걸린 이름: host0.test, host1.test, host2.test, host3.test, host4.test, host5.test, host6.test, host7.test 외 2개\n";
    let over = delays.time_over("cause".into());
    assert_eq!(over.notice(false), format!("{named}DNS 응답을 확인한 뒤 다시 적용하세요."));
    assert_eq!(over.notice(true), format!("{named}DNS 응답을 확인한 뒤 다시 시도하세요."));
    assert_eq!(over.detail, "cause");
}

#[tokio::test]
async fn expired_target_inspection_cannot_return_a_clean_scan() {
    let temp = tempfile::tempdir().unwrap();
    let state = state(temp.path(), "exit 0");
    let result = inspect_targets(state.config.clone(), Instant::now(), &LookupDelays::default()).await;
    assert!(result.err().unwrap().to_string().contains("재검사"));
}

#[test]
fn containment_cutoff_keeps_the_validation_failure_and_reports_measured_delay_once() {
    let delays = LookupDelays::default();
    delays.0.lock().unwrap().slow.insert("slow.test".into(), Duration::from_secs(2));
    let mut report = super::super::containment::Report {
        validation: super::super::process::ValidationResult { ok: false, output: "previous nginx failure".into() },
        deadline_exhausted: true,
        actions: Vec::new(),
        quarantine_dirs: Vec::new(),
    };
    let error = delays.containment_validation(&report).unwrap_err();
    let output = delays.failure_output(&error, Instant::now());
    assert!(output.starts_with("previous nginx failure"));
    assert_eq!(output.matches("slow.test (2000ms)").count(), 1);
    report.deadline_exhausted = false;
    assert_eq!(delays.containment_validation(&report).unwrap_err().to_string(), "previous nginx failure");
}

#[tokio::test]
async fn durable_containment_cutoff_reports_measured_delays_before_the_forward_deadline() {
    use super::super::{adoption, confirmation::Budget, journal::{Admission, Operation, Phase}, mutation::Mutation};
    let (_temp, state, store, _) = adoption::tests::fixture();
    let id = uuid::Uuid::new_v4().to_string();
    let Admission::New(operation) = Operation::admit(&store, &id, &"a".repeat(64)).unwrap() else { panic!() };
    let mut mutation = Mutation::begin(&state.config, store, operation, Vec::new()).await.unwrap();
    let delays = LookupDelays::default();
    delays.0.lock().unwrap().slow.insert("slow.test".into(), Duration::from_secs(2));
    let budget = Budget::new();
    let result = super::stage_durable(
        &state, &RenderedConfig::default(), &super::ConfigSnapshotData::default(), &budget,
        &mut mutation, &delays, (Some(Instant::now() - Duration::from_secs(60)), None),
    ).await;
    budget.forward().unwrap();
    let error = result.err().unwrap().to_string();
    assert!(error.contains("nginx 오류 격리의 새 작업을 시작할 시간이 없습니다."));
    assert_eq!(error.matches("slow.test (2000ms)").count(), 1);
    assert_eq!(mutation.operation.phase, Phase::Intent);
}

/// Runs the main path through a real pair, after which 146 of the 280 seconds are over.
async fn second_scan_at_146_seconds(target_changes: bool) {
    use super::super::{
        adoption, confirmation::{self, Budget}, files, journal::{Admission, Operation, Phase},
        mutation::Mutation, protocol::OpResult, store::Origin,
    };
    let (temp, state, store, _) = adoption::tests::fixture();
    let previous = BTreeMap::from([("conf/server-old.conf".to_owned(), b"server { listen 18080; }\n".to_vec())]);
    let generation = uuid::Uuid::new_v4().to_string();
    store.stage(&generation, Origin::Publisher, None, BTreeMap::new(), previous.clone()).unwrap();
    store.select(&generation).unwrap();
    files::restore_payload_files(&state.config, &previous).await.unwrap();

    // The first reload may change a target once, so only the scan after the pair can see it.
    let late = state.config.nginx_conf_dir.join("server-late.conf");
    let once = temp.path().join("target-changed");
    let mut head = format!(
        "#!/bin/sh\nif [ \"$1\" = -T ]; then printf '# configuration file %s:\\n' '{}'; exit 0; fi\n",
        state.config.nginx_main_conf.display(),
    );
    if target_changes {
        head.push_str(&format!(
            "if [ \"$1\" = -s ] && [ ! -e '{once}' ]; then touch '{once}'; echo 'server {{ listen 18090; location / {{ proxy_pass http://100.100.100.200:9000; }} }}' > '{late}'; fi\n",
            once = once.display(), late = late.display(),
        ));
    }
    let bin = temp.path().join("nginx");
    let script = std::fs::read_to_string(&bin).unwrap();
    std::fs::write(&bin, script.replacen("#!/bin/sh\n", &head, 1)).unwrap();

    let id = uuid::Uuid::new_v4().to_string();
    let Admission::New(operation) = Operation::admit(&store, &id, &"a".repeat(64)).unwrap() else { panic!() };
    let mut mutation = Mutation::begin(&state.config, store.clone(), operation, Vec::new()).await.unwrap();
    let data = super::ConfigSnapshotData {
        servers: vec![serde_json::json!({"id":"11111111-1111-4111-8111-111111111111","serverName":"late.example.test",
            "listen":18081,"enabled":true,"config":{"proxyPass":"http://127.0.0.1:19000"}})],
        ..Default::default()
    };
    let candidate = super::render_config(&state.config, &data, &[]).rendered;
    let after_pair = Budget::with_elapsed(Duration::from_secs(280), Duration::from_secs(146));
    assert!(after_pair.forward().is_err(), "no new isolation may start any more");
    let result = super::stage_durable(
        &state, &candidate, &super::ConfigSnapshotData::default(), &Budget::new(),
        &mut mutation, &LookupDelays::default(), (None, Some(&after_pair)),
    ).await;
    // Both cases end on the acknowledged candidate: an isolation would have written another one.
    assert_eq!(mutation.operation.phase, Phase::C);
    if !target_changes {
        let applied = result.unwrap();
        assert!(applied.result.ok, "{}", applied.result.output);
        assert!(applied.actions.is_empty());
        let next = mutation.operation.next.as_deref().unwrap();
        assert_eq!(files::capture_payload_files(&state.config).await.unwrap(), store.payload(next).unwrap().files);
        return;
    }
    // Later looks at the clock refuse as well, so the message tells which one stopped the apply.
    let error = result.err().expect("a late change must not be applied").to_string();
    assert!(error.contains("이전 설정 복구 시간을 남기기 위해 새 적용을 중단했습니다."), "{error}");
    assert!(late.exists(), "nothing was isolated");
    let failed = OpResult::Failed { code: "publish_failed".into(), output: error };
    let restored = mutation.restore(&state.config, &after_pair, "apply_validation_failed", failed).await.unwrap();
    assert!(restored.rolled_back_to.is_some());
    assert_eq!(files::capture_payload_files(&state.config).await.unwrap(), previous);
    assert!(!confirmation::uncertain(&state.config).await);
}

#[tokio::test]
async fn a_clean_second_scan_may_end_after_the_time_for_isolation() {
    second_scan_at_146_seconds(false).await;
}

#[tokio::test]
async fn a_target_changed_after_the_time_for_isolation_restores_the_previous_files() {
    second_scan_at_146_seconds(true).await;
}
