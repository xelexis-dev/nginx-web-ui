mod auth_support;
use axum::{
    Router,
    body::Bytes,
    extract::State,
    http::{HeaderMap, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use nwui_api::{
    certificates::{jobs, pem, service, store},
    contracts::Actor,
    state::AppState,
};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
struct Ca {
    base: String,
    status: String,
    cert: String,
    fail: bool,
    orders: usize,
    requests: usize,
    invalidate_order: bool,
    finish_gate: Option<tokio::sync::oneshot::Sender<deadpool_postgres::Object>>,
    late_cancel_gate: Option<tokio::sync::oneshot::Sender<tokio_postgres::Client>>,
    state: AppState,
}
struct CsrPublic(Vec<u8>);
impl rcgen::PublicKeyData for CsrPublic {
    fn der_bytes(&self) -> &[u8] {
        &self.0
    }
    fn algorithm(&self) -> &'static rcgen::SignatureAlgorithm {
        &rcgen::PKCS_RSA_SHA256
    }
}
async fn ca(
    State(shared): State<Arc<tokio::sync::Mutex<Ca>>>,
    method: Method,
    uri: Uri,
    body: Bytes,
) -> Response {
    let mut s = shared.lock().await;
    s.requests += 1;
    let mut headers = HeaderMap::new();
    headers.insert("replay-nonce", "dGVzdC1ub25jZQ".parse().unwrap());
    let payload = if method == Method::POST {
        let jws: Value = serde_json::from_slice(&body).unwrap();
        serde_json::from_slice(
            &URL_SAFE_NO_PAD
                .decode(jws["payload"].as_str().unwrap())
                .unwrap(),
        )
        .unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    let mut status = StatusCode::OK;
    let reply = match uri.path() {
        "/directory" => {
            json!({"newNonce":format!("{}/nonce",s.base),"newAccount":format!("{}/account",s.base),"newOrder":format!("{}/new-order",s.base)})
        }
        "/account" => {
            headers.insert("location", format!("{}/account/1", s.base).parse().unwrap());
            json!({"status":"valid","orders":format!("{}/orders",s.base)})
        }
        "/new-order" => {
            s.orders += 1;
            headers.insert("location", format!("{}/order/1", s.base).parse().unwrap());
            order(&s)
        }
        "/order/1" => order(&s),
        "/auth/1" if s.status == "invalid" => json!({
            "identifier":{"type":"dns","value":"example.com"},"status":"invalid",
            "challenges":[{"type":"http-01","url":format!("{}/challenge/http",s.base),"status":"invalid","token":"worker-token",
                "error":{"type":"urn:ietf:params:acme:error:connection","detail":"Timeout during connect (nonce dGVzdC1ub25jZQ)",
                    "validationRecord":[{"url":"http://example.com/.well-known/acme-challenge/worker-token?ignored=1","hostname":"example.com",
                        "addressUsed":"192.0.2.8","port":"80","addressesResolved":["192.0.2.8"]}]}}]
        }),
        "/auth/1" => {
            json!({"identifier":{"type":"dns","value":"example.com"},"status":"pending","challenges":[{"type":"http-01","url":format!("{}/challenge/http",s.base),"status":"pending","token":"worker-token"},{"type":"dns-01","url":format!("{}/challenge/dns",s.base),"status":"pending","token":"worker-token"}]})
        }
        "/challenge/http" | "/challenge/dns" => {
            if uri.path().ends_with("http") {
                let db = s.state.db.get().await.unwrap();
                assert!(
                    db.query_opt(
                        "SELECT token FROM acme_challenges WHERE token='worker-token'",
                        &[]
                    )
                    .await
                    .unwrap()
                    .is_some(),
                    "challenge must be committed before CA validation"
                );
            }
            if s.fail {
                status = StatusCode::BAD_REQUEST;
                json!({"type":"urn:ietf:params:acme:error:unauthorized","detail":"mock denied","status":400})
            } else {
                s.status = if s.invalidate_order { "invalid" } else { "ready" }.into();
                json!({"type":"http-01","url":format!("{}{}",s.base,uri.path()),"status":"pending","token":"worker-token"})
            }
        }
        "/finalize" => {
            use x509_parser::prelude::FromDer;
            let der = URL_SAFE_NO_PAD
                .decode(payload["csr"].as_str().unwrap())
                .unwrap();
            let (_, csr) =
                x509_parser::certification_request::X509CertificationRequest::from_der(&der)
                    .unwrap();
            let public = CsrPublic(
                csr.certification_request_info
                    .subject_pki
                    .subject_public_key
                    .data
                    .to_vec(),
            );
            let issuer = rcgen::Issuer::new(
                rcgen::CertificateParams::default(),
                rcgen::KeyPair::generate().unwrap(),
            );
            s.cert = rcgen::CertificateParams::new(vec!["example.com".into()])
                .unwrap()
                .signed_by(&public, &issuer)
                .unwrap()
                .pem();
            s.status = "valid".into();
            order(&s)
        }
        "/cert" => {
            if let Some(gate) = s.finish_gate.take() {
                let held = s.state.db.get().await.unwrap();
                gate.send(held).ok().unwrap();
            }
            if let Some(gate)=s.late_cancel_gate.take() {
                let(client,connection)=tokio_postgres::connect(&s.state.config.database_url,tokio_postgres::NoTls).await.unwrap();
                tokio::spawn(async move {connection.await.unwrap();});
                client.batch_execute("BEGIN").await.unwrap();
                client.query_one("SELECT c.id FROM certificates c JOIN certificate_jobs j ON j.certificate_id=c.id WHERE j.state='active' FOR UPDATE OF c",&[]).await.unwrap();
                gate.send(client).ok().unwrap();
            }
            return (status, headers, s.cert.clone()).into_response();
        }
        _ => json!({"status":"valid"}),
    };
    (status, headers, axum::Json(reply)).into_response()
}
fn order(s: &Ca) -> Value {
    json!({"status":s.status,"identifiers":[{"type":"dns","value":"example.com"}],"authorizations":[format!("{}/auth/1",s.base)],"finalize":format!("{}/finalize",s.base),"certificate":if s.status=="valid"{Some(format!("{}/cert",s.base))}else{None}})
}
fn actor() -> Actor {
    Actor {
        via: None,
        id: None,
        label: Some("test:issuance".into()),
        ip: None,
    }
}
async fn setup(fail: bool) -> (auth_support::TestDb, tokio::task::JoinHandle<()>) {
    let (t, server, _) = setup_with(fail, &[]).await;
    (t, server)
}
async fn setup_with(
    fail: bool,
    extra: &[(&str, &str)],
) -> (
    auth_support::TestDb,
    tokio::task::JoinHandle<()>,
    Arc<tokio::sync::Mutex<Ca>>,
) {
    let (mut t,socket,base)=setup_environment(extra).await;
    if extra.iter().any(|(key,_)|*key=="NGINX_BIN") {auth_support::nginx::witness(&mut t.state);}
    let (task,ca)=start_ca(&t,socket,base,fail);
    (t,task,ca)
}
async fn setup_environment(extra:&[(&str,&str)])->(auth_support::TestDb,tokio::net::TcpListener,String) {
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", socket.local_addr().unwrap());
    let dir = format!("{base}/directory");
    let mut settings = vec![
        ("ACME_DIRECTORY_URL", dir.as_str()),
        ("API_ACME_TIMEOUT_SECS", "3"),
    ];
    settings.extend_from_slice(extra);
    let t = auth_support::test_db_with(&settings).await;
    (t,socket,base)
}
fn start_ca(t:&auth_support::TestDb,socket:tokio::net::TcpListener,base:String,fail:bool)->(tokio::task::JoinHandle<()>,Arc<tokio::sync::Mutex<Ca>>) {
    let ca = Arc::new(tokio::sync::Mutex::new(Ca {
        base,
        status: "pending".into(),
        cert: String::new(),
        fail,
        orders: 0,
        requests: 0,
        invalidate_order: false,
        finish_gate: None,
        late_cancel_gate: None,
        state: t.state.clone(),
    }));
    let app = Router::new().fallback(ca_handler).with_state(ca.clone());
    let task = tokio::spawn(async move { axum::serve(socket, app).await.unwrap() });
    (task, ca)
}
async fn ca_handler(
    state: State<Arc<tokio::sync::Mutex<Ca>>>,
    method: Method,
    uri: Uri,
    body: Bytes,
) -> Response {
    ca(state, method, uri, body).await
}
async fn wait(t: &auth_support::TestDb, id: &str, status: &str) {
    for _ in 0..300 {
        let r = t
            .client
            .query_one("SELECT status::text FROM certificates WHERE id=$1", &[&id])
            .await
            .unwrap();
        if r.get::<_, String>(0) == status {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("certificate did not reach {status}");
}
#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn http_worker_issues_matching_certificate_and_cleans_challenge() {
    let (t, server) = setup(false).await;
    let input =
        service::parse_input(&json!({"domains":["example.com"],"email":"admin@example.com"}))
            .unwrap();
    let id = service::create(&t.state, &input, &actor()).await.unwrap();
    let worker = jobs::start(t.state.clone()).await.unwrap();
    wait(&t, &id, "issued").await;
    worker.shutdown().await.unwrap();
    let cert = store::get(&t.client, &id, false).await.unwrap();
    let key = t.state.secrets.open(cert.key_pem.as_deref()).unwrap();
    pem::parse_certificate_pem(cert.cert_pem.as_deref().unwrap(), &key).unwrap();
    assert_eq!(
        t.client
            .query_one("SELECT count(*) FROM acme_challenges", &[])
            .await
            .unwrap()
            .get::<_, i64>(0),
        0
    );
    let row = t
        .client
        .query_one(
            "SELECT state,payload_enc FROM certificate_jobs WHERE certificate_id=$1",
            &[&id],
        )
        .await
        .unwrap();
    assert_eq!(row.get::<_, String>(0), "succeeded");
    assert_eq!(row.get::<_, String>(1), "");
    server.abort();
}
#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn failed_http_renew_preserves_issued_pair() {
    let (t, server) = setup(true).await;
    let input =
        service::parse_input(&json!({"domains":["example.com"],"email":"admin@example.com"}))
            .unwrap();
    let id = service::create(&t.state, &input, &actor()).await.unwrap();
    t.client
        .execute(
            "UPDATE certificate_jobs SET state='cancelled',payload_enc='' WHERE certificate_id=$1",
            &[&id],
        )
        .await
        .unwrap();
    t.client.execute("UPDATE certificates SET status='issued',cert_pem='live certificate',key_pem='live key',expires_at=now()+interval '90 days' WHERE id=$1",&[&id]).await.unwrap();
    let worker = jobs::start(t.state.clone()).await.unwrap();
    let result = tokio::time::timeout(
        Duration::from_secs(8),
        service::renew(&t.state, &id, &actor(), false),
    )
    .await
    .unwrap();
    assert!(result.is_err());
    worker.shutdown().await.unwrap();
    let cert = store::get(&t.client, &id, false).await.unwrap();
    assert_eq!(cert.status, "issued");
    assert_eq!(cert.cert_pem.as_deref(), Some("live certificate"));
    assert_eq!(cert.key_pem.as_deref(), Some("live key"));
    assert_eq!(cert.failure_count, 1);
    let reason = cert.last_error.as_deref().unwrap();
    assert!(reason.contains("mock denied") && reason.lines().count() == 1);
    let entries = cert.issue_log.as_array().unwrap();
    assert!(entries.iter().any(|entry| entry["msg"] == reason && entry["level"] == "error"));
    server.abort();
}
#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn manual_dns_complete_resumes_persisted_csr_and_sealed_key() {
    let (t, server) = setup(false).await;
    let input = service::parse_input(
        &json!({"domains":["example.com"],"email":"admin@example.com","challengeType":"dns-01"}),
    )
    .unwrap();
    let id = service::create(&t.state, &input, &actor()).await.unwrap();
    let worker = jobs::start(t.state.clone()).await.unwrap();
    wait(&t, &id, "awaiting-dns").await;
    // This CA mock supplies no external DNS dependency. Wire/DNS TXT gates cover
    // record checking separately; here the submitted persisted order is exercised.
    for _ in 0..100 {
        if !t.client.query_one("SELECT EXISTS(SELECT 1 FROM certificate_jobs WHERE certificate_id=$1 AND state IN ('active','cleanup'))",&[&id]).await.unwrap().get::<_,bool>(0){break;}
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    t.client
        .execute(
            "UPDATE certificates SET dns_order=jsonb_set(dns_order,'{records}','[]') WHERE id=$1",
            &[&id],
        )
        .await
        .unwrap();
    assert_eq!(
        service::submit_dns(&t.state, &id, &actor()).await.unwrap()["submitted"],
        true
    );
    wait(&t, &id, "issued").await;
    worker.shutdown().await.unwrap();
    let cert = store::get(&t.client, &id, false).await.unwrap();
    assert!(cert.dns_order.is_none());
    let key = t.state.secrets.open(cert.key_pem.as_deref()).unwrap();
    pem::parse_certificate_pem(cert.cert_pem.as_deref().unwrap(), &key).unwrap();
    server.abort();
}

async fn terminal(t: &auth_support::TestDb, id: &str) -> String {
    for _ in 0..1500 {
        let state:String=t.client.query_one("SELECT state FROM certificate_jobs WHERE certificate_id=$1 ORDER BY created_at DESC LIMIT 1",&[&id]).await.unwrap().get(0);
        if ["succeeded", "failed", "cancelled"].contains(&state.as_str()) {
            return state;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("job did not settle");
}
async fn linked_child(name:&str)->bool {
    if std::env::var_os("NWUI_CERT_BOOT_CHILD").is_some(){return true;}
    let root=tempfile::tempdir().unwrap();
    let output=tokio::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact",name,"--ignored","--nocapture","--test-threads=1"])
        .env("NWUI_CERT_BOOT_CHILD",root.path()).env("PATH",format!("{}:/usr/sbin:/usr/bin:/sbin:/bin",root.path().display()))
        .kill_on_drop(true).output().await.unwrap();
    assert!(output.status.success(),"{name}: {}\n{}",String::from_utf8_lossy(&output.stdout),String::from_utf8_lossy(&output.stderr));
    let stdout=String::from_utf8_lossy(&output.stdout);
    assert!(stdout.lines().any(|line|line.starts_with("test result: ok. 1 passed; 0 failed;")),"{name}: child must execute exactly one test: {stdout}");
    false
}
async fn linked_issuance(
    fail_apply: bool,
) -> (
    auth_support::TestDb,
    tokio::task::JoinHandle<()>,
    Arc<tokio::sync::Mutex<Ca>>,
    tempfile::TempDir,
    String,
) {
    use std::os::unix::fs::PermissionsExt;
    let root=std::path::PathBuf::from(std::env::var_os("NWUI_CERT_BOOT_CHILD").expect("linked baseline runs in its admission-isolated child"));
    let tmp = tempfile::tempdir_in(&root).unwrap();
    let bin = tmp.path().join("nginx");
    let fault = tmp.path().join("apply-fault");
    std::fs::write(&bin,format!("#!/bin/sh\nif [ -f '{}' ]; then echo 'injected apply failure' >&2; exit 1; fi\nexit 0\n",fault.display())).unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o700)).unwrap();
    let paths = [
        bin.display().to_string(),
        tmp.path().join("conf").display().to_string(),
        tmp.path().join("stream").display().to_string(),
        tmp.path().join("certs").display().to_string(),
        tmp.path().join("main.conf").display().to_string(),
        tmp.path().join("quarantine").display().to_string(),
    ];
    let (mut t, socket, base) = setup_environment(
        &[
            ("NGINX_BIN", &paths[0]),
            ("NGINX_CONF_D", &paths[1]),
            ("NGINX_STREAM_D", &paths[2]),
            ("CERTS_DIR", &paths[3]),
            ("NGINX_CONF", &paths[4]),
            ("NGINX_GUARD_QUARANTINE", &paths[5]),
        ],
    )
    .await;
    let input =
        service::parse_input(&json!({"domains":["example.com"],"email":"admin@example.com"}))
            .unwrap();
    let id = service::create(&t.state, &input, &actor()).await.unwrap();
    t.client.execute("INSERT INTO nginx_servers(id,server_name,listen,certificate_id,config) VALUES($1,'example.com',19090,$2,$3)",&[&uuid::Uuid::new_v4().to_string(),&id,&json!({"proxyPass":"http://192.0.2.5:9000"})]).await.unwrap();
    // A deploy replaces material used by a live server; saved-only linkage never reloads.
    let previous = rcgen::generate_simple_self_signed(vec!["example.com".into()]).unwrap();
    let previous_key = t.state.secrets.seal(&previous.signing_key.serialize_pem()).unwrap();
    t.client.execute("UPDATE certificates SET status='issued',cert_pem=$2,key_pem=$3 WHERE id=$1", &[&id,&previous.cert.pem(),&previous_key]).await.unwrap();
    use nwui_api::publisher::{boot,test_support};
    std::fs::create_dir_all(&t.state.config.nginx_conf_dir).unwrap();
    std::fs::create_dir_all(&t.state.config.nginx_stream_dir).unwrap();
    std::fs::write(&t.state.config.nginx_main_conf,format!("pid {}; events {{}} http {{ include {}/*.conf; server {{ listen 127.0.0.1:8080; location = /nginx_status {{ stub_status; allow 127.0.0.3; deny all; include {}/.nwui-generation; }} }} }}",tmp.path().join("nginx.pid").display(),t.state.config.nginx_conf_dir.display(),t.state.config.nginx_conf_dir.display())).unwrap();
    let version=format!("if [ \"$1\" = -V ]; then printf '%s\\n' 'nginx version: nginx/1.30.6' 'configure arguments: --prefix={} --conf-path={}' >&2; exit 0; fi\n",tmp.path().display(),t.state.config.nginx_main_conf.display());
    std::fs::write(&bin,format!("#!/bin/sh\n{version}for arg do if [ \"$arg\" = -T ]; then printf '# configuration file %s:\\n' '{}'; fi; done\nexit 0\n",t.state.config.nginx_main_conf.display())).unwrap();
    std::fs::copy(&bin,root.join("nginx")).unwrap();
    let store=test_support::open_store_fixture(t.state.config.data_key_file.parent().unwrap()).unwrap();
    // No actor/history/audit baseline: publish while stopped, then start the witness and adopt.
    let payload=boot::prepare_payload(&t.state.config,&t.state.secrets,boot::PgSource::Pool(&t.state.db),&store,nwui_api::publisher::boot::BootMode::Conversion).await.unwrap();
    boot::publish_live(&t.state.config,&store,&payload).await.unwrap();
    auth_support::nginx::witness(&mut t.state);
    test_support::adopt_current(&t.state,&store).await.unwrap();
    let (server,ca)=start_ca(&t,socket,base,false);
    t.client.execute("UPDATE certificates SET status='issuing' WHERE id=$1", &[&id]).await.unwrap();
    let current=t.state.config.certs_dir.join(&id).join("fullchain.pem");let previous_file=tmp.path().join("previous-cert.pem");
    std::fs::copy(&current,&previous_file).unwrap();
    // Let the precheck see the old material before arming the persistent fault.
    std::fs::write(&bin, format!(
        "#!/bin/sh\n{version}\
         if [ -f '{fault}' ] && {{ ! cmp -s '{current}' '{previous}' || \
             {{ grep -qx persistent '{fault}' && [ -f '{fault}.started' ]; }}; }}; then\n\
             if grep -qx persistent '{fault}'; then : > '{fault}.started'; fi\n\
             echo 'injected apply failure' >&2\n\
             echo 'nginx: configuration file test failed' >&2\n\
             exit 1\n\
         fi\n\
         if [ \"$1\" = -T ]; then printf '# configuration file %s:\\n' '{main}'; fi\n\
         exit 0\n",
        fault = fault.display(),
        current = current.display(),
        previous = previous_file.display(),
        main = t.state.config.nginx_main_conf.display(),
    )).unwrap();
    if fail_apply {
        std::fs::write(&fault, "fail").unwrap();
    }
    (t, server, ca, tmp, id)
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn issued_leaf_apply_failure_is_pending_not_success_and_retries_without_another_order() {
    if !linked_child("issued_leaf_apply_failure_is_pending_not_success_and_retries_without_another_order").await {return;}
    let (t, server, ca, tmp, id) = linked_issuance(true).await;
    t.client
        .execute(
            "UPDATE certificate_jobs SET mode='renew' WHERE certificate_id=$1",
            &[&id],
        )
        .await
        .unwrap();
    let worker = jobs::start(t.state.clone()).await.unwrap();
    wait(&t, &id, "issued").await;
    let failures = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let count: i64 = t
                .client
                .query_one(
                    "SELECT count(*) FROM notifications WHERE type='cert.renew_failed'",
                    &[],
                )
                .await
                .unwrap()
                .get(0);
            if count > 0 {
                break count;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("failed deployment must announce renewal failure");
    let success: i64 = t
        .client
        .query_one(
            "SELECT count(*) FROM notifications WHERE type='cert.renewed'",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(
        success, 0,
        "issuance must not announce deployment success before apply succeeds"
    );
    assert_eq!(failures, 1);
    // The notice shows the first line and marks that more follows; the data keeps both.
    let notice = t.client.query_one("SELECT body,data->>'error',title FROM notifications WHERE type='cert.renew_failed'", &[]).await.unwrap();
    assert_eq!(notice.get::<_, String>(2), "인증서를 갱신했지만 nginx 적용에 실패했습니다. 다시 적용합니다.");
    assert_eq!(notice.get::<_, String>(0), "example.com — injected apply failure…");
    assert!(notice.get::<_, String>(1).contains("configuration file test failed"));
    let state: String = t
        .client
        .query_one(
            "SELECT state FROM certificate_jobs WHERE certificate_id=$1",
            &[&id],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(state, "cleanup", "pending deployment must remain retryable");
    // One immediate retry may fail; subsequent background attempts must be spaced out.
    t.client.execute("UPDATE certificate_jobs SET updated_at=now()-interval '1 minute' WHERE certificate_id=$1",&[&id]).await.unwrap();
    tokio::time::timeout(Duration::from_secs(20),async {
        loop {
            let attempts:i64=t.client.query_one("SELECT count(*) FROM audit_logs WHERE action='nginx:apply' AND NOT (\"after\"->>'ok')::boolean",&[]).await.unwrap().get(0);
            // The apply audit commits before retry_deployment persists its backoff.
            let postponed:bool=t.client.query_one("SELECT updated_at>=now()+interval '14 minutes' FROM certificate_jobs WHERE certificate_id=$1",&[&id]).await.unwrap().get(0);
            if attempts>=2 && postponed {break;}tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }).await.unwrap();
    let postponed:bool=t.client.query_one("SELECT updated_at>=now()+interval '14 minutes' FROM certificate_jobs WHERE certificate_id=$1",&[&id]).await.unwrap().get(0);
    assert!(
        postponed,
        "second deployment failure must postpone further background applies"
    );
    let attempts:i64=t.client.query_one("SELECT count(*) FROM audit_logs WHERE action='nginx:apply' AND NOT (\"after\"->>'ok')::boolean",&[]).await.unwrap().get(0);
    assert!(attempts <= 2);
    let leaf = store::get(&t.client, &id, false)
        .await
        .unwrap()
        .cert_pem
        .unwrap();
    worker.shutdown().await.unwrap();
    std::fs::remove_file(tmp.path().join("apply-fault")).unwrap();
    let worker = jobs::start(t.state.clone()).await.unwrap();
    t.client.execute("UPDATE certificate_jobs SET updated_at=now()-interval '1 minute' WHERE certificate_id=$1",&[&id]).await.unwrap();
    assert_eq!(terminal(&t, &id).await, "succeeded");
    worker.shutdown().await.unwrap();
    assert_eq!(ca.lock().await.orders, 1);
    assert_eq!(
        store::get(&t.client, &id, false)
            .await
            .unwrap()
            .cert_pem
            .as_deref(),
        Some(leaf.as_str())
    );
    assert!(
        store::get(&t.client, &id, false)
            .await
            .unwrap()
            .last_error
            .is_none()
    );
    assert_eq!(
        t.client
            .query_one(
                "SELECT count(*) FROM notifications WHERE type='cert.renewed'",
                &[]
            )
            .await
            .unwrap()
            .get::<_, i64>(0),
        1
    );
    server.abort();
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn persistent_deploy_and_restore_failure_blocks_until_publisher_restart_recovers_without_a_new_order() {
    if !linked_child("persistent_deploy_and_restore_failure_blocks_until_publisher_restart_recovers_without_a_new_order").await {return;}
    use nwui_api::{control::model,publisher::test_support,publisher_client::{self,Client,ClientError}};
    let(mut t,ca_server,ca,tmp,id)=linked_issuance(true).await;
    t.client.execute("UPDATE certificate_jobs SET mode='renew' WHERE certificate_id=$1",&[&id]).await.unwrap();
    std::fs::write(tmp.path().join("apply-fault"),"persistent").unwrap();
    let directory=tmp.path().join("publisher-socket");let socket=directory.join("control.sock");
    let mut runtime=nwui_api::state::RuntimeState::default();runtime.publisher=Client::socket_for_tests(socket,Default::default());t.state.runtime=Arc::new(runtime);
    let publisher=test_support::serve(&t.state,&directory,41).unwrap();
    let worker=jobs::start(t.state.clone()).await.unwrap();wait(&t,&id,"issued").await;
    tokio::time::timeout(Duration::from_secs(20),async {
        loop {
            let failed:bool=t.client.query_one("SELECT last_error IS NOT NULL FROM certificates WHERE id=$1",&[&id]).await.unwrap().get(0);
            if failed {break;}tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }).await.unwrap();
    worker.shutdown().await.unwrap();
    let row=t.client.query_one("SELECT cert_pem,key_pem FROM certificates WHERE id=$1",&[&id]).await.unwrap();let leaf:String=row.get(0);let sealed:String=row.get(1);let digest=model::certificate_content_digest(&leaf,&sealed);
    let error=publisher_client::deploy_certificate(&t.state,&id,&digest,&actor()).await.unwrap_err();
    assert!(matches!(error.downcast_ref::<ClientError>(),Some(ClientError::Unavailable{..})),"{error:#}");
    assert!(t.state.config.nginx_conf_dir.join(".nwui-apply-uncertain").exists());
    let row=t.client.query_one("SELECT deploy_pending,state FROM certificate_jobs WHERE certificate_id=$1",&[&id]).await.unwrap();assert!(row.get::<_,bool>(0));assert_eq!(row.get::<_,String>(1),"cleanup");
    assert_eq!(ca.lock().await.orders,1);assert_eq!(std::fs::read(t.state.config.certs_dir.join(&id).join("fullchain.pem")).unwrap(),std::fs::read(tmp.path().join("previous-cert.pem")).unwrap());
    assert_eq!(t.client.query_one("SELECT count(*) FROM notifications WHERE type='cert.renewed'",&[]).await.unwrap().get::<_,i64>(0),0);
    drop(publisher);std::fs::remove_file(tmp.path().join("apply-fault")).unwrap();
    test_support::restart_after_start(&t.state).await.unwrap();
    let _publisher=test_support::serve(&t.state,&directory,42).unwrap();assert!(publisher_client::hello(&t.state).await.unwrap().ready);
    t.client.execute("UPDATE certificate_jobs SET updated_at=now()-interval '1 minute' WHERE certificate_id=$1",&[&id]).await.unwrap();
    let worker=jobs::start(t.state.clone()).await.unwrap();assert_eq!(terminal(&t,&id).await,"succeeded");worker.shutdown().await.unwrap();
    assert_eq!(ca.lock().await.orders,1);assert_eq!(std::fs::read_to_string(t.state.config.certs_dir.join(&id).join("fullchain.pem")).unwrap(),leaf);
    assert!(!t.state.config.nginx_conf_dir.join(".nwui-apply-uncertain").exists());
    assert!(!t.client.query_one("SELECT deploy_pending FROM certificate_jobs WHERE certificate_id=$1",&[&id]).await.unwrap().get::<_,bool>(0));
    assert_eq!(t.client.query_one("SELECT count(*) FROM notifications WHERE type='cert.renewed'",&[]).await.unwrap().get::<_,i64>(0),1);
    ca_server.abort();
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn linked_issuance_preserves_unapplied_edits_without_history_and_records_system_audit() {
    if !linked_child("linked_issuance_preserves_unapplied_edits_without_history_and_records_system_audit").await {return;}
    let (t, server, _ca, _tmp, id) = linked_issuance(false).await;
    auth_support::insert_user(&t.client,auth_support::UserRow::default(),None).await;
    let via=json!({"kind":"token","id":"issuance-token","name":"job token"});
    t.client.execute("UPDATE certificate_jobs SET actor=actor||jsonb_build_object('id','u1','via',$1::jsonb) WHERE certificate_id=$2",&[&via,&id]).await.unwrap();
    t.client.execute("INSERT INTO nginx_servers(id,server_name,listen,config) VALUES('unrelated-draft','draft.example.com',19091,$1)", &[&json!({"proxyPass":"http://192.0.2.5:9000"})]).await.unwrap();
    assert_eq!(nwui_api::control::pending::status(&t.state).await.unwrap().count, 1);
    let worker = jobs::start(t.state.clone()).await.unwrap();
    assert_eq!(terminal(&t, &id).await, "succeeded");
    worker.shutdown().await.unwrap();
    let snapshots: i64 = t
        .client
        .query_one("SELECT count(*) FROM config_snapshots", &[])
        .await
        .unwrap()
        .get(0);
    assert_eq!(
        snapshots, 0,
        "certificate-only deployment must not create configuration history"
    );
    assert_eq!(nwui_api::control::pending::status(&t.state).await.unwrap().count, 1);
    assert!(!t.state.config.nginx_conf_dir.join("server-unrelated-draft.conf").exists());
    let actor:String=t.client.query_one("SELECT actor_label FROM audit_logs WHERE action='nginx:apply' AND (\"after\"->>'ok')::boolean",&[]).await.unwrap().get(0);
    assert_eq!(actor, "system:certificate");
    assert!(t.client.query_one("SELECT via IS NULL FROM audit_logs WHERE action='nginx:apply' AND (\"after\"->>'ok')::boolean",&[]).await.unwrap().get::<_,bool>(0));
    assert_eq!(t.client.query_one("SELECT via FROM audit_logs WHERE action='cert:issue-result' AND target=$1",&[&id]).await.unwrap().get::<_,Value>(0),via);
    assert_eq!(t.client.query_one("SELECT actor_id FROM audit_logs WHERE action='cert:issue-result' AND target=$1",&[&id]).await.unwrap().get::<_,String>(0),"u1");
    server.abort();
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn finish_pool_timeout_retains_the_issued_leaf_and_retries_commit() {
    let (t, server, ca) = setup_with(false, &[("API_DB_POOL_SIZE", "1")]).await;
    let input = service::parse_input(
        &json!({"domains":["example.com"],"email":"admin@example.com","challengeType":"dns-01"}),
    )
    .unwrap();
    let id = service::create(&t.state, &input, &actor()).await.unwrap();
    let worker = jobs::start(t.state.clone()).await.unwrap();
    wait(&t, &id, "awaiting-dns").await;
    assert_eq!(terminal(&t, &id).await, "succeeded");
    t.client
        .execute(
            "UPDATE certificates SET dns_order=jsonb_set(dns_order,'{records}','[]') WHERE id=$1",
            &[&id],
        )
        .await
        .unwrap();
    let (gate, held) = tokio::sync::oneshot::channel();
    ca.lock().await.finish_gate = Some(gate);
    service::submit_dns(&t.state, &id, &actor()).await.unwrap();
    let held = tokio::time::timeout(Duration::from_secs(5), held)
        .await
        .unwrap()
        .unwrap();
    let failed = worker.failure_receiver();
    tokio::time::sleep(Duration::from_secs(6)).await;
    let unexpectedly_failed = *failed.borrow();
    drop(held);
    assert!(
        !unexpectedly_failed,
        "finish pool timeout must not discard the issued leaf"
    );
    wait(&t, &id, "issued").await;
    assert_eq!(terminal(&t, &id).await, "succeeded");
    worker.shutdown().await.unwrap();
    assert_eq!(ca.lock().await.orders, 1);
    let cert = store::get(&t.client, &id, false).await.unwrap();
    let key = t.state.secrets.open(cert.key_pem.as_deref()).unwrap();
    pem::parse_certificate_pem(cert.cert_pem.as_deref().unwrap(), &key).unwrap();
    server.abort();
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn late_cancel_does_not_discard_a_validated_issued_leaf() {
    let (t, server, ca) = setup_with(false, &[]).await;
    let(gate,held)=tokio::sync::oneshot::channel();ca.lock().await.late_cancel_gate=Some(gate);
    let input =
        service::parse_input(&json!({"domains":["example.com"],"email":"admin@example.com"}))
            .unwrap();
    let id = service::create(&t.state, &input, &actor()).await.unwrap();
    let worker = jobs::start(t.state.clone()).await.unwrap();
    let held=tokio::time::timeout(Duration::from_secs(5),held).await.unwrap().unwrap();
    // finish() reaches this row lock only after local PEM validation has produced Issued.
    tokio::time::timeout(Duration::from_secs(5),async {
        loop {
            let finishing:bool=t.client.query_one("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query='SELECT id FROM certificates WHERE id=$1 FOR UPDATE')",&[]).await.unwrap().get(0);
            if finishing{break;}tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.expect("validated issuance must reach finish before late cancellation");
    tokio::time::timeout(Duration::from_secs(5),t.client.execute("UPDATE certificate_jobs SET cancel_requested=true WHERE certificate_id=$1",&[&id]))
        .await.expect("late cancellation must not wait for finish to release the job row").unwrap();
    held.batch_execute("COMMIT").await.unwrap();
    let state = terminal(&t, &id).await;
    worker.shutdown().await.unwrap();
    let cert = store::get(&t.client, &id, false).await.unwrap();
    assert_eq!(
        cert.status, "issued",
        "a late cancel must not discard a completed CA issuance ({state})"
    );
    assert_eq!(ca.lock().await.orders, 1);
    let key = t.state.secrets.open(cert.key_pem.as_deref()).unwrap();
    pem::parse_certificate_pem(cert.cert_pem.as_deref().unwrap(), &key).unwrap();
    server.abort();
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn failed_renewal_keeps_attempt_start_for_the_next_twelve_hour_sweep() {
    let (t, server) = setup(true).await;
    let input =
        service::parse_input(&json!({"domains":["example.com"],"email":"admin@example.com"}))
            .unwrap();
    let id = service::create(&t.state, &input, &actor()).await.unwrap();
    t.client
        .execute(
            "UPDATE certificate_jobs SET mode='renew' WHERE certificate_id=$1",
            &[&id],
        )
        .await
        .unwrap();
    t.client.execute("UPDATE certificates SET status='issued',expires_at=now()+interval '20 days',last_attempt_at=now()-interval '10 minutes' WHERE id=$1",&[&id]).await.unwrap();
    let started: chrono::DateTime<chrono::Utc> = t
        .client
        .query_one(
            "SELECT last_attempt_at FROM certificates WHERE id=$1",
            &[&id],
        )
        .await
        .unwrap()
        .get(0);
    let worker = jobs::start(t.state.clone()).await.unwrap();
    assert_eq!(terminal(&t, &id).await, "failed");
    worker.shutdown().await.unwrap();
    let finished: chrono::DateTime<chrono::Utc> = t
        .client
        .query_one(
            "SELECT last_attempt_at FROM certificates WHERE id=$1",
            &[&id],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(
        finished, started,
        "completion must not push the retry beyond the next 12h sweep"
    );
    server.abort();
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn user_pem_replace_keeps_the_callers_apply_actor() {
    if !linked_child("user_pem_replace_keeps_the_callers_apply_actor").await {return;}
    let (t, server, _ca, _tmp, id) = linked_issuance(false).await;
    t.client
        .execute(
            "UPDATE certificate_jobs SET state='cancelled' WHERE certificate_id=$1",
            &[&id],
        )
        .await
        .unwrap();
    t.client
        .execute(
            "UPDATE certificates SET source='manual',status='issued' WHERE id=$1",
            &[&id],
        )
        .await
        .unwrap();
    let leaf = rcgen::generate_simple_self_signed(vec!["example.com".into()]).unwrap();
    let input = service::CertificatePemInput {
        cert_pem: leaf.cert.pem(),
        key_pem: leaf.signing_key.serialize_pem(),
    };
    let actor = Actor {
        via: None,
        id: None,
        label: Some("gateway:editor".into()),
        ip: None,
    };
    assert!(
        service::replace(&t.state, &id, &input, &actor)
            .await
            .unwrap()["applyError"]
            .is_null()
    );
    let label: String = t
        .client
        .query_one(
            "SELECT actor_label FROM audit_logs WHERE action='nginx:apply'",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(label, "gateway:editor");
    server.abort();
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn cancelled_failed_deployment_does_not_promise_another_retry() {
    if !linked_child("cancelled_failed_deployment_does_not_promise_another_retry").await {return;}
    use std::os::unix::fs::PermissionsExt;
    let (t, server, _ca, tmp, id) = linked_issuance(true).await;
    let started = tmp.path().join("started");
    let release = tmp.path().join("release");
    let bin = tmp.path().join("nginx");
    std::fs::write(&bin,format!("#!/bin/sh\ntouch '{}'\nwhile [ ! -f '{}' ]; do sleep 0.02; done\necho 'injected apply failure' >&2\nexit 1\n",started.display(),release.display())).unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o700)).unwrap();
    let worker = jobs::start(t.state.clone()).await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while !started.exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let state = t.state.clone();
    let cancel_id = id.clone();
    let cancel = tokio::spawn(async move { service::cancel(&state, &cancel_id, &actor()).await });
    tokio::time::timeout(Duration::from_secs(3),async {
        loop {
            let blocked:bool=t.client.query_one("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'UPDATE certificates SET status=CASE WHEN%')",&[]).await.unwrap().get(0);
            if blocked {break;}tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.expect("cancel must reach the certificate table lock held by apply");
    std::fs::write(release, "go").unwrap();
    cancel.await.unwrap().unwrap();
    assert_eq!(terminal(&t, &id).await, "cancelled");
    worker.shutdown().await.unwrap();
    let title: String = t
        .client
        .query_one(
            "SELECT title FROM notifications WHERE type='cert.failed'",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    assert!(
        !title.contains("다시 적용"),
        "cancelled jobs must not promise retry"
    );
    server.abort();
}

/// As it is today: a stop without the name of the job also ends the wait for the next try. The new certificate
/// stays saved as issued and nginx keeps the old one.
#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn a_stop_while_a_refused_deployment_waits_ends_its_retries() {
    if !linked_child("a_stop_while_a_refused_deployment_waits_ends_its_retries").await {
        return;
    }
    a_stop_ends_the_retries(false).await;
}

/// The same through 「갱신 중단」 on the page, which names the job it shows.
#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn a_stop_through_the_target_of_a_refused_renewal_ends_its_retries() {
    if !linked_child("a_stop_through_the_target_of_a_refused_renewal_ends_its_retries").await {
        return;
    }
    a_stop_ends_the_retries(true).await;
}

async fn a_stop_ends_the_retries(through_the_page: bool) {
    let (t, server, ca, tmp, id) = linked_issuance(true).await;
    t.client
        .execute(
            "UPDATE certificate_jobs SET mode='renew' WHERE certificate_id=$1",
            &[&id],
        )
        .await
        .unwrap();
    let job = || async {
        let row = t
            .client
            .query_one(
                "SELECT state,deploy_pending,cancel_requested FROM certificate_jobs WHERE certificate_id=$1",
                &[&id],
            )
            .await
            .unwrap();
        (
            row.get::<_, String>(0),
            row.get::<_, bool>(1),
            row.get::<_, bool>(2),
        )
    };
    let worker = jobs::start(t.state.clone()).await.unwrap();
    tokio::time::timeout(Duration::from_secs(20), async {
        // Written with the refusal, in the same transaction.
        while t
            .client
            .query_opt(
                "SELECT 1 FROM notifications WHERE type='cert.renew_failed'",
                &[],
            )
            .await
            .unwrap()
            .is_none()
        {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("nginx must refuse the new certificate");
    // The next try comes 30 seconds later. Without the worker none can start before the stop.
    worker.shutdown().await.unwrap();
    assert_eq!(job().await, ("cleanup".to_owned(), true, false));

    auth_support::insert_user(&t.client, auth_support::UserRow::default(), None).await;
    let page = || async {
        let editor = nwui_api::auth::principal::SessionPrincipal {
            user_id: "u1".into(),
            email: None,
            name: None,
            role: nwui_api::contracts::Role::Editor,
            session_version: 3,
            totp_enabled: false,
            requires_2fa: false,
            mfa_verified: true,
            signed_in_at: None,
            expires_at: i64::MAX,
        };
        nwui_api::certificates::views::view(
            &t.state,
            &editor.into(),
            &format!("/certificates/{id}"),
            &Default::default(),
        )
        .await
        .unwrap()
        .unwrap()["data"]
            .clone()
    };
    let refused = page().await;
    assert_eq!(refused["renewalPhase"], "retrying");
    if through_the_page {
        let claims = json!({"id":"u1","sv":3});
        let name = nwui_api::auth::session::COOKIE_NAME_PLAIN;
        let now = nwui_api::auth::principal::now_unix_ms() / 1000;
        let session = nwui_api::auth::session::encode(
            claims.as_object().unwrap(),
            auth_support::SECRET,
            name,
            now,
            3600,
        )
        .unwrap();
        let request = axum::http::Request::builder()
            .method("POST")
            .uri(format!("/api/certificates/{id}/cancel"))
            .header("host", "admin.example.test")
            .header("origin", "http://admin.example.test")
            .header("cookie", format!("{name}={session}"))
            .header(
                "x-certificate-stop-target",
                refused["stopTarget"].as_str().unwrap(),
            )
            .extension(axum::extract::ConnectInfo(std::net::SocketAddr::from((
                [127, 0, 0, 1],
                1234,
            ))))
            .body(axum::body::Body::empty())
            .unwrap();
        let answer = tower::ServiceExt::oneshot(nwui_api::server::router(t.state.clone()), request)
            .await
            .unwrap();
        assert_eq!(answer.status(), StatusCode::OK);
    } else {
        service::cancel(&t.state, &id, &actor()).await.unwrap();
    }
    assert_eq!(job().await, ("cleanup".to_owned(), true, true));
    // nginx would take it now.
    std::fs::remove_file(tmp.path().join("apply-fault")).unwrap();
    t.client.execute("UPDATE certificate_jobs SET updated_at=now()-interval '1 minute' WHERE certificate_id=$1",&[&id]).await.unwrap();
    let worker = jobs::start(t.state.clone()).await.unwrap();
    assert_eq!(terminal(&t, &id).await, "cancelled");
    worker.shutdown().await.unwrap();
    assert_eq!(job().await, ("cancelled".to_owned(), false, true));

    let applies: i64 = t
        .client
        .query_one(
            "SELECT count(*) FROM audit_logs WHERE action='nginx:apply'",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(applies, 1, "no further try after the stop");
    assert_eq!(ca.lock().await.orders, 1);
    let cert = store::get(&t.client, &id, false).await.unwrap();
    assert_eq!(cert.status, "issued");
    assert!(
        cert.last_error
            .is_some_and(|error| error.starts_with("인증서 적용 대기: "))
    );
    let live =
        std::fs::read_to_string(t.state.config.certs_dir.join(&id).join("fullchain.pem")).unwrap();
    let previous = std::fs::read_to_string(tmp.path().join("previous-cert.pem")).unwrap();
    assert_eq!(live, previous);
    assert_ne!(cert.cert_pem.as_deref(), Some(previous.as_str()));
    let renewed = t
        .client
        .query_opt("SELECT 1 FROM notifications WHERE type='cert.renewed'", &[])
        .await
        .unwrap();
    assert!(renewed.is_none());
    let stops: i64 = t
        .client
        .query_one(
            "SELECT count(*) FROM audit_logs WHERE action='cert:cancel'",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(stops, 1);
    // Nothing holds back 「지금 갱신」 any more, and the page still says why nginx has the old one.
    let ended = page().await;
    for field in ["renewalPhase", "stopTarget", "dnsOrder"] {
        assert!(ended[field].is_null(), "{field}");
    }
    assert_eq!(ended["afterIssue"], "not-applied");
    assert_eq!(ended["afterIssueMode"], "renew");
    server.abort();
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn shutdown_stops_finish_retries_after_a_final_attempt() {
    let (t, server, ca) = setup_with(false, &[("API_DB_POOL_SIZE", "1")]).await;
    let input = service::parse_input(
        &json!({"domains":["example.com"],"email":"admin@example.com","challengeType":"dns-01"}),
    )
    .unwrap();
    let id = service::create(&t.state, &input, &actor()).await.unwrap();
    let worker = jobs::start(t.state.clone()).await.unwrap();
    wait(&t, &id, "awaiting-dns").await;
    assert_eq!(terminal(&t, &id).await, "succeeded");
    t.client
        .execute(
            "UPDATE certificates SET dns_order=jsonb_set(dns_order,'{records}','[]') WHERE id=$1",
            &[&id],
        )
        .await
        .unwrap();
    let (gate, held) = tokio::sync::oneshot::channel();
    ca.lock().await.finish_gate = Some(gate);
    service::submit_dns(&t.state, &id, &actor()).await.unwrap();
    let held = tokio::time::timeout(Duration::from_secs(5), held)
        .await
        .unwrap()
        .unwrap();
    tokio::time::sleep(Duration::from_secs(6)).await;
    let stopped = tokio::time::timeout(Duration::from_secs(12), worker.shutdown()).await;
    drop(held);
    server.abort();
    assert!(
        stopped.is_ok(),
        "finish must not ignore shutdown indefinitely while the pool remains busy"
    );
}

async fn missing_dns() -> (String, tokio::task::JoinHandle<()>) {
    use hickory_resolver::proto::{
        op::{Message, OpCode, ResponseCode},
        rr::{Name, RData, Record, rdata::SOA},
    };
    let socket = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let address = socket.local_addr().unwrap().to_string();
    let task = tokio::spawn(async move {
        let mut bytes = [0; 4096];
        while let Ok((size, peer)) = socket.recv_from(&mut bytes).await {
            let request = Message::from_vec(&bytes[..size]).unwrap();
            let mut reply = Message::response(request.id, OpCode::Query);
            reply.metadata.recursion_desired = request.recursion_desired;
            reply.metadata.recursion_available = true;
            reply.metadata.response_code = ResponseCode::NXDomain;
            reply.queries = request.queries;
            let zone = Name::from_ascii("example.com.").unwrap();
            reply.authorities.push(Record::from_rdata(
                zone.clone(), 240,
                RData::SOA(SOA::new(zone.clone(), zone, 1, 60, 60, 600, 240)),
            ));
            socket.send_to(&reply.to_vec().unwrap(), peer).await.unwrap();
        }
    });
    (address, task)
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn dns_preflight_stops_before_contacting_ca_and_skip_is_for_one_attempt() {
    let (dns, dns_task) = missing_dns().await;
    let (t, server, ca) = setup_with(true, &[("NWUI_ACME_DNS_CHECK_SERVERS", &dns)]).await;
    let input = service::parse_input(&json!({"domains":["example.com"],"email":"admin@example.com"})).unwrap();
    let id = service::create(&t.state, &input, &actor()).await.unwrap();
    let worker = jobs::start(t.state.clone()).await.unwrap();
    assert_eq!(terminal(&t, &id).await, "failed");
    assert_eq!(ca.lock().await.requests, 0);
    let blocked = store::get(&t.client, &id, false).await.unwrap();
    assert_eq!(blocked.failure_count, 0);
    assert_eq!(blocked.last_error.as_deref(), Some("레코드를 방금 만들었다면 약 4분 뒤에 다시 발급하세요."));
    let detail = nwui_api::certificates::views::detail(&t.state, &id).await.unwrap();
    assert_eq!(detail["issueLog"][0]["detail"]["stopped"], true);
    assert_eq!(detail["issueLog"][0]["detail"]["names"][0]["classification"], "none");

    service::retry(&t.state, &id, &actor(), true).await.unwrap();
    assert_eq!(terminal(&t, &id).await, "failed");
    assert_eq!(ca.lock().await.orders, 1);
    let failed = store::get(&t.client, &id, false).await.unwrap();
    assert_eq!(failed.failure_count, 1);
    assert!(failed.issue_log[0]["msg"].as_str().unwrap().contains("이번 한 번, 사용자 요청"));

    service::retry(&t.state, &id, &actor(), false).await.unwrap();
    assert_eq!(terminal(&t, &id).await, "failed");
    assert_eq!(ca.lock().await.orders, 1);
    assert_eq!(store::get(&t.client, &id, false).await.unwrap().failure_count, 1);
    worker.shutdown().await.unwrap();
    server.abort();
    dns_task.abort();
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn dns_preflight_preserves_an_issued_certificate_and_automatic_renewal_continues() {
    let (dns, dns_task) = missing_dns().await;
    let (t, server, ca) = setup_with(true, &[("NWUI_ACME_DNS_CHECK_SERVERS", &dns)]).await;
    let input = service::parse_input(&json!({"domains":["example.com"],"email":"admin@example.com"})).unwrap();
    let id = service::create(&t.state, &input, &actor()).await.unwrap();
    t.client.execute("DELETE FROM certificate_jobs WHERE certificate_id=$1", &[&id]).await.unwrap();
    t.client.execute("UPDATE certificates SET status='issued',cert_pem='installed certificate',key_pem='installed key',expires_at=now()+interval '90 days' WHERE id=$1", &[&id]).await.unwrap();
    let before = store::get(&t.client, &id, false).await.unwrap();
    let worker = jobs::start(t.state.clone()).await.unwrap();
    assert!(service::renew(&t.state, &id, &actor(), false).await.is_err());
    let after = store::get(&t.client, &id, false).await.unwrap();
    assert_eq!(after.status, "issued");
    assert_eq!(after.cert_pem, before.cert_pem);
    assert_eq!(after.key_pem, before.key_pem);
    assert_eq!(after.expires_at, before.expires_at);
    assert_eq!(after.failure_count, before.failure_count);
    assert_eq!(ca.lock().await.requests, 0);
    worker.shutdown().await.unwrap();

    t.client.execute("UPDATE certificates SET expires_at=now()+interval '2 days',last_attempt_at=NULL WHERE id=$1", &[&id]).await.unwrap();
    let worker = jobs::start(t.state.clone()).await.unwrap();
    tokio::time::timeout(Duration::from_secs(8), async {
        loop {
            let cert = store::get(&t.client, &id, false).await.unwrap();
            if cert.failure_count == 1 {
                assert!(cert.issue_log[0]["msg"].as_str().unwrap().contains("자동 갱신이라 멈추지 않고 인증기관에 요청합니다."));
                assert_eq!(cert.issue_log[0]["detail"]["stopped"], false);
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }).await.unwrap();
    assert_eq!(ca.lock().await.orders, 1);
    worker.shutdown().await.unwrap();
    server.abort();
    dns_task.abort();
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn invalid_authorization_appends_redacted_captured_ca_view() {
    let (t, server, ca) = setup_with(false, &[]).await;
    ca.lock().await.invalidate_order = true;
    let input = service::parse_input(&json!({"domains":["example.com"],"email":"admin@example.com"})).unwrap();
    let id = service::create(&t.state, &input, &actor()).await.unwrap();
    let worker = jobs::start(t.state.clone()).await.unwrap();
    assert_eq!(terminal(&t, &id).await, "failed");
    let detail = nwui_api::certificates::views::detail(&t.state, &id).await.unwrap();
    let error = detail["lastError"].as_str().unwrap();
    assert!(error.contains("Timeout during connect"));
    // The notice begins with our own hint, shows 120 characters and marks that more follows; the data keeps
    // the reason as the certificate's page shows it.
    let hint = "인증기관이 이 서버의 80 포트에 연결하지 못했습니다. 해외에서도 80 포트로 접속되는지 확인하세요.";
    let (said, rest) = error.split_once(&format!(" {hint}")).unwrap();
    let told = format!("{hint} {said}{rest}");
    let notice = t.client.query_one("SELECT body,data->>'error' FROM notifications WHERE type='cert.failed'", &[]).await.unwrap();
    assert!(error.chars().count() > 120, "{error}");
    assert_eq!(notice.get::<_, String>(0), format!("example.com — {}…", told.chars().take(120).collect::<String>()));
    assert_eq!(notice.get::<_, String>(1), error);
    let log = detail["issueLog"].as_array().unwrap();
    let last = log.last().unwrap();
    assert!(last["msg"].as_str().unwrap().contains("인증기관이 접속한 곳"));
    assert_eq!(last["detail"]["kind"], "acmeValidation");
    let auth = &last["detail"]["authorizations"][0];
    assert_eq!(auth["name"], "example.com");
    assert_eq!(auth["challenges"][0]["validationRecord"][0]["url"], "http://example.com/.well-known/acme-challenge/…");
    assert!(!detail.to_string().contains("worker-token"));
    assert!(!detail.to_string().contains("dGVzdC1ub25jZQ"));
    assert_eq!(last["detail"]["orderUrl"], format!("{}/order/1", ca.lock().await.base));
    worker.shutdown().await.unwrap();
    server.abort();
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn restored_holds_survive_boot_and_discard_old_work_without_external_calls() {
    use axum::{body::Body, extract::ConnectInfo, http::Request};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tower::ServiceExt;

    let cf_calls = Arc::new(AtomicUsize::new(0));
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let cf_base = format!("http://{}",socket.local_addr().unwrap());
    let requests = cf_calls.clone();
    let cf = tokio::spawn(async move {
        axum::serve(socket, Router::new().fallback(move || {
            requests.fetch_add(1,Ordering::SeqCst);
            async { StatusCode::BAD_REQUEST }
        })).await.unwrap();
    });
    let (t, server, ca) = setup_with(true,&[("CF_API_BASE",&cf_base)]).await;
    auth_support::insert_user(&t.client,auth_support::UserRow { role:"admin",..Default::default() },None).await;
    let input = service::parse_input(&json!({"domains":["example.com"],"email":"admin@example.com"})).unwrap();
    let issued = service::create(&t.state,&input,&actor()).await.unwrap();
    let manual = service::create(&t.state,&input,&actor()).await.unwrap();
    let renewal = service::create(&t.state,&input,&actor()).await.unwrap();
    let orphan = service::create(&t.state,&input,&actor()).await.unwrap();
    t.client.execute("UPDATE certificates SET status='issued',cert_pem='kept leaf',expires_at=now()+interval '90 days'
        WHERE id=$1 OR id=$2", &[&issued,&renewal]).await.unwrap();
    let order = json!({"order":{"url":"https://old-order.invalid/"},"records":[
        {"recordName":"_acme-challenge.example.com","recordValue":"old-challenge"}]});
    t.client.execute("UPDATE certificates SET challenge_type='dns-01',dns_order=$3,
        status=CASE WHEN id=$1 THEN 'awaiting-dns'::cert_status ELSE status END WHERE id=$1 OR id=$2",
        &[&manual,&renewal,&order]).await.unwrap();
    t.client.execute("UPDATE certificate_jobs SET state='succeeded',payload_enc='' WHERE certificate_id=$1 OR certificate_id=$2",
        &[&manual,&renewal]).await.unwrap();
    let old_cf = json!([{"zone_id":"fixture","name":"_acme-challenge.example.com","value":"old-challenge","owner":"fixture","record_id":"old-id"}]);
    t.client.execute("UPDATE certificate_jobs SET state='cleanup',updated_at=now()-interval '1 minute',cf_records=$3
        WHERE certificate_id=$1 OR certificate_id=$2",&[&issued,&orphan,&old_cf]).await.unwrap();
    t.client.execute("UPDATE certificate_jobs SET mode='renew' WHERE certificate_id=$1", &[&orphan]).await.unwrap();
    t.client.execute("DELETE FROM certificates WHERE id=$1", &[&orphan]).await.unwrap();
    let mut holds = Vec::new();
    for (cert,kind) in [(&issued,"http"),(&orphan,"http"),(&manual,"manual_dns"),(&renewal,"manual_dns")] {
        let id=uuid::Uuid::new_v4();
        t.client.execute("INSERT INTO certificate_restore_holds(id,certificate_id,job_id,display_name,kind,step,txt_names)
            VALUES($1,$2,(SELECT id FROM certificate_jobs WHERE certificate_id=$2 AND state='cleanup'),'saved name',$3,'fixture',$4)",
            &[&id,cert,&kind,&json!(["_acme-challenge.example.com"])]).await.unwrap();
        holds.push(id);
    }
    let worker = jobs::start(t.state.clone()).await.unwrap();
    assert!(service::submit_dns(&t.state,&manual,&actor()).await.is_err());
    assert!(service::renew_dns(&t.state,&renewal,&actor()).await.is_err());
    assert_eq!(nwui_api::certificates::views::detail(&t.state,&manual).await.unwrap()["dnsRecords"],Value::Null);
    let current = t.client.query_one("SELECT state FROM certificate_jobs WHERE certificate_id=$1",&[&issued]).await.unwrap();
    assert_eq!(current.get::<_,String>(0),"cleanup");
    worker.shutdown().await.unwrap();

    let app = nwui_api::server::router(t.state.clone());
    let claims = json!({"id":"u1","sv":3});
    let cookie = nwui_api::auth::session::encode(claims.as_object().unwrap(),auth_support::SECRET,
        nwui_api::auth::session::COOKIE_NAME_PLAIN,nwui_api::auth::principal::now_unix_ms()/1000,3600).unwrap();
    let request = |method,path: String| Request::builder().method(method).uri(path)
        .header("host","admin.example.test").header("origin","http://admin.example.test")
        .header("cookie",format!("{}={cookie}",nwui_api::auth::session::COOKIE_NAME_PLAIN))
        .extension(ConnectInfo(std::net::SocketAddr::from(([127,0,0,1],1234))))
        .body(Body::empty()).unwrap();
    let prefix = "/api/ui/v1/admin/backups/restore/holds";
    let response = app.clone().oneshot(request("GET",prefix.to_owned())).await.unwrap();
    assert_eq!(response.status(),StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(),1<<20).await.unwrap();
    let body: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(body.as_array().unwrap().len(),4);
    let items = body.as_array().unwrap();
    let mode = |certificate: &str| {
        items.iter().find(|item| item["certificateId"] == certificate).unwrap()["mode"].clone()
    };
    assert!(items.iter().any(|v| v["orphan"] == true && v["displayName"] == "saved name"));
    assert_eq!(mode(&issued), "initial");
    assert_eq!(mode(&orphan), "renew");
    assert_eq!(mode(&manual), Value::Null);
    let response = app.clone().oneshot(request("GET",format!("/api/ui/v1/certificates/{issued}/restore-holds"))).await.unwrap();
    assert_eq!(response.status(),StatusCode::OK);
    let scoped: Value = serde_json::from_slice(&axum::body::to_bytes(response.into_body(),1<<20).await.unwrap()).unwrap();
    assert_eq!(scoped.as_array().unwrap().len(),1);
    assert_eq!(scoped[0]["mode"], "initial");
    assert_eq!(app.clone().oneshot(request("POST",format!("{prefix}/{}/restart",holds[1]))).await.unwrap().status(),StatusCode::CONFLICT);
    for id in &holds {
        assert_eq!(app.clone().oneshot(request("POST",format!("{prefix}/{id}/release"))).await.unwrap().status(),StatusCode::OK);
    }
    for cert in [&issued,&orphan] {
        let state = t.client.query_one("SELECT state,payload_enc,cf_records FROM certificate_jobs WHERE certificate_id=$1",&[cert]).await.unwrap();
        assert_eq!(state.get::<_,String>(0),"cancelled");
        assert_eq!(state.get::<_,String>(1),"");
        assert_eq!(state.get::<_,Value>(2),json!([]));
    }
    assert_eq!(store::get(&t.client,&issued,false).await.unwrap().cert_pem.as_deref(),Some("kept leaf"));
    assert_eq!(store::get(&t.client,&renewal,false).await.unwrap().status,"issued");
    assert_eq!(store::get(&t.client,&manual,false).await.unwrap().status,"failed");
    let worker = jobs::start(t.state.clone()).await.unwrap();
    worker.shutdown().await.unwrap();
    assert_eq!(ca.lock().await.requests,0);
    assert_eq!(cf_calls.load(Ordering::SeqCst),0);

    let new = service::create(&t.state,&input,&actor()).await.unwrap();
    let old_job: String = t.client.query_one("SELECT id FROM certificate_jobs WHERE certificate_id=$1",&[&new]).await.unwrap().get(0);
    let hold = uuid::Uuid::new_v4();
    t.client.execute("INSERT INTO certificate_restore_holds(id,certificate_id,job_id,display_name,kind,step,txt_names)
        VALUES($1,$2,$3,'saved name','http','queued','[]')",&[&hold,&new,&old_job]).await.unwrap();
    assert_eq!(app.oneshot(request("POST",format!("{prefix}/{hold}/restart"))).await.unwrap().status(),StatusCode::OK);
    let jobs = t.client.query("SELECT id,state,payload_enc FROM certificate_jobs WHERE certificate_id=$1",&[&new]).await.unwrap();
    assert_eq!(jobs.len(),2);
    assert!(jobs.iter().any(|row| row.get::<_,String>(0)==old_job && row.get::<_,String>(1)=="cancelled" && row.get::<_,String>(2).is_empty()));
    let new_job = jobs.iter().find(|row| row.get::<_,String>(1)=="queued").unwrap();
    let sealed: String = new_job.get(2);
    let payload: store::JobPayload = serde_json::from_str(&t.state.secrets.open(Some(&sealed)).unwrap()).unwrap();
    assert!(payload.dns_order.is_none());
    assert_eq!(ca.lock().await.requests,0);
    assert_eq!(cf_calls.load(Ordering::SeqCst),0);
    server.abort();
    cf.abort();
}
