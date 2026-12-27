use nwui_api::certificates::views;
use serde_json::{Value, json};

#[test]
fn certificate_projection_allowlists_nested_dns_records_and_never_returns_secrets() {
    let raw = json!({"id":"c","domains":["example.test"],"alias":"edge","source":"acme","status":"issued","staging":false,"challenge_type":"dns-01","dns_provider":"cloudflare","dns_provider_token_enc":"token-secret","key_pem":"key-secret","cert_pem":"pem-body","dns_order":{"records":[{"domain":"example.test","recordName":"_acme-challenge.example.test","recordValue":"txt","keyPem":"record-secret"}],"submittedAt":"2026-09-01T00:00:00Z","csrPem":"csr-secret","orderUrl":"order-secret"},"issue_log":[{"at":"2026-09-01T00:00:00Z","level":"info","msg":"ready","unexpected":"log-secret"}],"created_at":"2026-09-01T00:00:00Z","failure_count":0});
    let safe = views::certificate_view(&raw, Some("owner@example.test"));
    assert_eq!(safe["alias"], "edge");
    assert_eq!(safe["hasDnsToken"], true);
    assert_eq!(safe["acmeEmail"], "owner@example.test");
    assert_eq!(safe["dnsSubmittedAt"], "2026-09-01T00:00:00Z");
    let text = safe.to_string();
    for forbidden in [
        "secret",
        "keyPem",
        "certPem",
        "dnsOrder",
        "orderUrl",
        "csrPem",
        "dnsProviderTokenEnc",
    ] {
        assert!(!text.contains(forbidden), "{forbidden}");
    }
}

#[path = "auth_support/mod.rs"]
mod auth_support;
mod g13_support;
use axum::{
    body::Body,
    extract::ConnectInfo,
    http::{Request, StatusCode},
};
use std::net::SocketAddr;

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn public_challenge_aliases_return_only_active_key_authorization_without_cache() {
    let db = auth_support::test_db().await;
    db.client.execute("INSERT INTO acme_challenges(token,key_authorization) VALUES('valid_Token-123','valid_Token-123.thumbprint')",&[]).await.unwrap();
    let app = nwui_api::certificates::routes::router().with_state(db.state.clone());
    for path in [
        "/api/acme-challenge/valid_Token-123",
        "/.well-known/acme-challenge/valid_Token-123",
    ] {
        let response = app
            .clone()
            .oneshot(Request::builder().uri(path).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["cache-control"], "no-store");
        assert_eq!(response.headers()["content-type"], "text/plain");
        assert_eq!(
            axum::body::to_bytes(response.into_body(), 1024)
                .await
                .unwrap(),
            "valid_Token-123.thumbprint"
        );
    }
    for path in [
        "/api/acme-challenge/missing",
        "/api/acme-challenge/invalid.token",
    ] {
        assert_eq!(
            app.clone()
                .oneshot(Request::builder().uri(path).body(Body::empty()).unwrap())
                .await
                .unwrap()
                .status(),
            StatusCode::NOT_FOUND
        );
    }
    db.client
        .execute("DELETE FROM acme_challenges", &[])
        .await
        .unwrap();
    assert_eq!(
        app.oneshot(
            Request::builder()
                .uri("/api/acme-challenge/valid_Token-123")
                .body(Body::empty())
                .unwrap()
        )
        .await
        .unwrap()
        .status(),
        StatusCode::NOT_FOUND
    );
}
use tower::ServiceExt;
fn node_request(
    state: &nwui_api::state::AppState,
    method: &str,
    path: &str,
    token: &str,
    body: Value,
) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(path)
        .header("host", "admin.example.test")
        .header("x-gateway-version", &state.config.version)
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json")
        .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000))))
        .body(Body::from(body.to_string()))
        .unwrap()
}
async fn body(response: axum::response::Response) -> Value {
    serde_json::from_slice(
        &axum::body::to_bytes(response.into_body(), 1 << 20)
            .await
            .unwrap(),
    )
    .unwrap()
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn node_certificate_routes_project_safe_metadata_enforce_role_and_queue_cancel_without_ca() {
    let db = auth_support::test_db().await;
    for role in ["viewer", "editor"] {
        auth_support::gateway_issuer(&db.client).await;
        db.client.execute("INSERT INTO gateway_tokens(id,name,role,token_hash,created_by_user_id) VALUES($1,$1,$1::text::role,$2,'q3-gateway-issuer')",&[&role,&nwui_api::auth::token_digest(role)]).await.unwrap();
    }
    let app = nwui_api::app::with_request_context(
        nwui_api::certificates::routes::router().with_state(db.state.clone()),
        None,
    );
    let input = json!({"domains":["example.test"],"email":"owner@example.test","alias":"edge"});
    let r = app
        .clone()
        .oneshot(node_request(
            &db.state,
            "POST",
            "/api/v1/certificates",
            "viewer",
            input.clone(),
        ))
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
    let r = app
        .clone()
        .oneshot(node_request(
            &db.state,
            "POST",
            "/api/v1/certificates",
            "editor",
            input,
        ))
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::CREATED);
    let id = body(r).await["certificate"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let r = app
        .clone()
        .oneshot(node_request(
            &db.state,
            "GET",
            &format!("/api/v1/certificates/{id}"),
            "viewer",
            Value::Null,
        ))
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    let data = body(r).await;
    assert_eq!(data["certificate"]["alias"], "edge");
    assert_eq!(data["certificate"]["acmeEmail"], "owner@example.test");
    assert!(data["certificate"].get("keyPem").is_none());
    let r = app
        .clone()
        .oneshot(node_request(
            &db.state,
            "POST",
            &format!("/api/v1/certificates/{id}/cancel"),
            "editor",
            Value::Null,
        ))
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    assert!(
        db.client
            .query_one(
                "SELECT cancel_requested FROM certificate_jobs WHERE certificate_id=$1",
                &[&id]
            )
            .await
            .unwrap()
            .get::<_, bool>(0)
    );
    let r = app
        .oneshot(node_request(
            &db.state,
            "GET",
            "/api/v1/certificates/missing",
            "viewer",
            Value::Null,
        ))
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
}

fn principal(role: nwui_api::contracts::Role) -> nwui_api::auth::principal::SessionPrincipal {
    nwui_api::auth::principal::SessionPrincipal {
        user_id: "u1".into(),
        email: Some("me@example.test".into()),
        name: None,
        role,
        session_version: 3,
        totp_enabled: false,
        requires_2fa: false,
        mfa_verified: true,
        signed_in_at: None,
        expires_at: i64::MAX,
    }
}
fn cookie() -> String {
    cookie_for("u1")
}
fn cookie_for(id: &str) -> String {
    let claims = json!({"id":id,"sub":id,"sv":3,"requires2fa":false});
    let token = nwui_api::auth::session::encode(
        claims.as_object().unwrap(),
        auth_support::SECRET,
        nwui_api::auth::session::COOKIE_NAME_PLAIN,
        nwui_api::auth::principal::now_unix_ms() / 1000,
        3600,
    )
    .unwrap();
    format!("authjs.session-token={token}")
}
#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn browser_views_resolve_saved_email_dns_phase_link_count_and_read_authority() {
    use nwui_api::contracts::Role;
    let db = auth_support::test_db().await;
    let directory = nwui_api::certificates::protocol::resolve_directory_url(false, None);
    db.client.execute("INSERT INTO acme_accounts(id,directory_url,email,account_key_pem) VALUES('a',$1,'saved@example.test','account-secret')",&[&directory]).await.unwrap();
    db.client.execute("INSERT INTO certificates(id,domains,status,alias,challenge_type,dns_order,dns_provider_token_enc,key_pem,cert_pem,issued_at) VALUES('c','[\"example.test\"]','issued','edge','dns-01',$1,'dns-secret','key-secret','certificate-body','2026-08-31T00:00:00Z')",&[&json!({"records":[{"domain":"example.test","recordName":"txt","recordValue":"value"}],"submittedAt":"2026-09-01T00:00:00Z","orderUrl":"order-secret"})]).await.unwrap();
    db.client.execute("INSERT INTO nginx_servers(id,server_name,certificate_id) VALUES('s','example.test','c')",&[]).await.unwrap();
    let query = std::collections::BTreeMap::new();
    let editor = principal(Role::Editor);
    let viewer = principal(Role::Viewer);
    let listing = views::view(&db.state, &(viewer).clone().into(), "/certificates", &query)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(listing["data"]["items"][0]["linkedCount"], 1);
    assert_eq!(listing["data"]["items"][0]["issuedAt"], "2026-08-31T00:00:00.000Z");
    assert_eq!(listing["canWrite"], false);
    let detail = views::view(&db.state, &(viewer).clone().into(), "/certificates/c", &query)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(detail["data"]["dnsOrder"]["phase"], "verifying");
    assert!(!detail.to_string().contains("secret"));
    // The record page shows the port the certificate is served on, 443 when none is stored.
    let linked = &detail["data"]["linkedServers"];
    assert_eq!(linked, &json!([{"id":"s","serverName":"example.test","listen":80,"tlsPort":443}]));
    let doc: Value = serde_json::from_str(include_str!("../../../packages/contracts/openapi.json")).unwrap();
    let schema = json!({"$ref":"#/components/schemas/CertificateLinkedServerView","components":doc["components"]});
    let checker = jsonschema::draft202012::options().build(&schema).unwrap();
    assert!(checker.is_valid(&linked[0]), "{linked}");
    db.client.execute("UPDATE nginx_servers SET config='{\"tlsPort\":8443}' WHERE id='s'", &[]).await.unwrap();
    let detail = views::view(&db.state, &(viewer).clone().into(), "/certificates/c", &query)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(detail["data"]["linkedServers"][0]["tlsPort"], 8443);
    assert!(
        views::view(&db.state, &(viewer).clone().into(), "/certificates/new", &query)
            .await
            .is_err()
    );
    let new = views::view(&db.state, &(editor).clone().into(), "/certificates/new", &query)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(new["defaultEmail"], "me@example.test");
    let edit = views::view(&db.state, &(editor).clone().into(), "/certificates/c/edit", &query)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(edit["defaults"]["email"], "saved@example.test");
    assert_eq!(edit["hasStoredToken"], true);
    db.client
        .execute("UPDATE certificates SET source='manual' WHERE id='c'", &[])
        .await
        .unwrap();
    assert_eq!(
        views::view(&db.state, &(editor).clone().into(), "/certificates/c/edit", &query)
            .await
            .unwrap()
            .unwrap()["redirectTo"],
        "/certificates/c/replace"
    );
    assert_eq!(
        views::view(&db.state, &(editor).clone().into(), "/certificates/c/replace", &query)
            .await
            .unwrap()
            .unwrap(),
        json!({"id":"c"})
    );
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn browser_cancel_requires_origin_and_cookie_and_forms_keep_field_errors() {
    let db = auth_support::test_db().await;
    auth_support::insert_user(&db.client, auth_support::UserRow::default(), None).await;
    db.client
        .execute(
            "INSERT INTO certificates(id,domains,status) VALUES('c','[]','issuing')",
            &[],
        )
        .await
        .unwrap();
    let app = nwui_api::app::with_request_context(
        nwui_api::certificates::routes::router().with_state(db.state.clone()),
        None,
    );
    let request = |path: &str, origin: bool, body: &str| {
        let mut r = Request::builder()
            .method("POST")
            .uri(path)
            .header("host", "admin.example.test")
            .header("cookie", cookie())
            .header("content-type", "application/x-www-form-urlencoded")
            .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000))));
        if origin {
            r = r.header("origin", "http://admin.example.test")
        }
        r.body(Body::from(body.to_owned())).unwrap()
    };
    assert_eq!(
        app.clone()
            .oneshot(request("/api/certificates/c/cancel", false, ""))
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        app.clone()
            .oneshot(request("/api/certificates/c/cancel", true, ""))
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    let r = app
        .clone()
        .oneshot(request(
            "/api/ui/v1/forms/certificates.createCertificate",
            true,
            "domains=example.com&email=a%40example.com&challengeType=dns-01&dnsProvider=cloudflare&dnsToken=",
        ))
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    let missing = "Cloudflare API 토큰을 입력하세요.";
    assert_eq!(body(r).await["result"], json!({"ok":false,"error":missing,"fieldErrors":{"dnsToken":missing}}));
    let r = app
        .oneshot(request(
            "/api/ui/v1/forms/certificates.createCertificate",
            true,
            "domains=&email=bad",
        ))
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    assert!(body(r).await["result"]["fieldErrors"].is_object());
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn local_renewal_acknowledges_one_job_and_audit_without_claiming_completion() {
    let db = auth_support::test_db().await;
    auth_support::insert_user(&db.client, auth_support::UserRow::default(), None).await;
    let directory = nwui_api::certificates::protocol::resolve_directory_url(false, db.state.config.acme_directory_url.as_deref());
    db.client.execute("INSERT INTO acme_accounts(id,email,directory_url,account_key_pem) VALUES('a','owner@example.test',$1,'account-key')", &[&directory]).await.unwrap();
    db.client.batch_execute(r#"INSERT INTO certificates(id,domains,status,cert_pem) VALUES('c','["example.test"]','issued','serving-leaf')"#).await.unwrap();
    let app = nwui_api::server::router(db.state.clone());
    let renew = || Request::builder().method("POST")
        .uri("/api/ui/v1/forms/certificates.renewCertificate")
        .header("host", "admin.example.test")
        .header("origin", "http://admin.example.test")
        .header("cookie", cookie())
        .header("content-type", "application/x-www-form-urlencoded")
        .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000))))
        .body(Body::from("id=c&_apiArgs=%5B%5D")).unwrap();

    let response = tokio::time::timeout(std::time::Duration::from_secs(2), app.clone().oneshot(renew()))
        .await.expect("the browser must not wait for the worker").unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let reply = body(response).await;
    assert_eq!(reply["refresh"], true);
    assert_eq!(reply["result"], json!({"ok":false,"started":true}));
    let duplicate = body(app.oneshot(renew()).await.unwrap()).await;
    assert_eq!(duplicate["refresh"], true);
    assert_eq!(duplicate["result"]["ok"], false);
    assert!(duplicate["result"]["started"].is_null());
    let row = db.client.query_one(
        "SELECT id,state,(SELECT count(*) FROM audit_logs WHERE target='c' AND action='cert:renew') FROM certificate_jobs WHERE certificate_id='c'",
        &[],
    ).await.unwrap();
    assert_eq!(row.get::<_, String>(1), "queued");
    assert_eq!(row.get::<_, i64>(2), 1);
    let view = views::view(&db.state, &principal(nwui_api::contracts::Role::Editor).into(),
        "/certificates/c", &Default::default()).await.unwrap().unwrap();
    assert_eq!(view["data"]["status"], "issued");
    assert_eq!(view["data"]["renewalPhase"], "queued");
    assert_eq!(view["data"]["jobMode"], "renew");
    assert!(view["data"]["stopTarget"].as_str().unwrap().starts_with("job:"));
    assert!(!view.to_string().contains(row.get::<_, &str>(0)));
    let peer = views::detail(&db.state, "c").await.unwrap();
    assert!(peer.get("renewalPhase").is_none());
    assert!(peer.get("jobMode").is_none());
    assert!(peer.get("stopTarget").is_none());
    assert_eq!(db.client.query_one("SELECT cert_pem FROM certificates WHERE id='c'", &[])
        .await.unwrap().get::<_, String>(0), "serving-leaf");
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn observed_stop_refuses_successor_jobs_and_orders_and_preserves_cleanup() {
    let db = auth_support::test_db().await;
    auth_support::insert_user(&db.client, auth_support::UserRow::default(), None).await;
    db.client.batch_execute("INSERT INTO certificates(id,domains,status,challenge_type,cert_pem) VALUES('c','[]','issued','dns-01','serving-leaf')").await.unwrap();
    let app = nwui_api::server::router(db.state.clone());
    let editor = principal(nwui_api::contracts::Role::Editor).into();
    let read = || async {
        views::view(&db.state, &editor, "/certificates/c", &Default::default())
            .await.unwrap().unwrap()["data"].clone()
    };
    let stop = |target: &str| {
        app.clone().oneshot(Request::builder().method("POST").uri("/api/certificates/c/cancel")
            .header("host", "admin.example.test").header("origin", "http://admin.example.test")
            .header("cookie", cookie()).header("x-certificate-stop-target", target)
            .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000))))
            .body(Body::empty()).unwrap())
    };
    let mut order = json!({
        "jobId":"old-dns-begin", "order":{"url":"https://ca.example.test/order/first"},
        "keyPem":"sealed-key", "records":[{"domain":"example.test","recordName":"txt","recordValue":"value"}],
    });
    db.client.execute("UPDATE certificates SET dns_order=$1 WHERE id='c'", &[&order]).await.unwrap();
    let waiting = read().await;
    assert_eq!(waiting["renewalPhase"], "awaiting-txt");
    assert!(!waiting.to_string().contains("old-dns-begin"));
    assert!(!waiting.to_string().contains("sealed-key"));
    let old_order = waiting["stopTarget"].as_str().unwrap();
    order["submittedAt"] = json!("2026-12-21T00:00:00Z");
    db.client.execute("UPDATE certificates SET dns_order=$1 WHERE id='c'", &[&order]).await.unwrap();
    db.client.batch_execute("INSERT INTO certificate_jobs(id,certificate_id,kind,mode,payload_enc,actor,state) VALUES('verify-a','c','dns_complete','renew','sealed','{}','active')").await.unwrap();
    let verifying = read().await;
    assert_eq!(verifying["renewalPhase"], "verifying");
    let old_job = verifying["stopTarget"].as_str().unwrap();
    assert_eq!(stop(old_order).await.unwrap().status(), StatusCode::CONFLICT);

    db.client.batch_execute("UPDATE certificate_jobs SET state='cleanup',deploy_pending=true WHERE id='verify-a'").await.unwrap();
    assert_eq!(read().await["renewalPhase"], "applying");
    let refused = stop(old_job).await.unwrap();
    assert_eq!(refused.status(), StatusCode::CONFLICT);
    // It stays on the page, so it has to be true beside a job in cleanup, another person's stop and a new job.
    assert_eq!(body(refused).await["error"], "그 사이 작업 상태가 바뀌어 중단 요청을 처리하지 않았습니다. 지금 상태를 확인하세요.");
    assert!(db.client.query_one("SELECT deploy_pending AND NOT cancel_requested FROM certificate_jobs WHERE id='verify-a'", &[]).await.unwrap().get::<_, bool>(0));
    db.client.batch_execute("UPDATE certificate_jobs SET state='succeeded',deploy_pending=false WHERE id='verify-a'; INSERT INTO certificate_jobs(id,certificate_id,kind,mode,payload_enc,actor,state) VALUES('verify-b','c','dns_complete','renew','sealed','{}','active')").await.unwrap();
    let successor = read().await;
    let new_job = successor["stopTarget"].as_str().unwrap();
    assert_ne!(old_job, new_job);
    assert_eq!(stop(old_job).await.unwrap().status(), StatusCode::CONFLICT);
    assert_eq!(stop(new_job).await.unwrap().status(), StatusCode::OK);
    assert_eq!(read().await["renewalPhase"], "stopping");
    // The same press again: the job is still active and still the one shown, only already stopping.
    assert_eq!(stop(new_job).await.unwrap().status(), StatusCode::CONFLICT);
    assert_eq!(read().await["renewalPhase"], "stopping");
    assert_eq!(db.client.query_one("SELECT count(*) FROM audit_logs WHERE target='c' AND action='cert:cancel'", &[]).await.unwrap().get::<_, i64>(0), 1);

    order.as_object_mut().unwrap().remove("submittedAt");
    order["jobId"] = json!("new-dns-begin");
    db.client.batch_execute("UPDATE certificate_jobs SET state='cancelled' WHERE id='verify-b'").await.unwrap();
    db.client.execute("UPDATE certificates SET dns_order=$1 WHERE id='c'", &[&order]).await.unwrap();
    let successor = read().await;
    let new_order = successor["stopTarget"].as_str().unwrap();
    assert_ne!(old_order, new_order);
    assert_eq!(stop(old_order).await.unwrap().status(), StatusCode::CONFLICT);
    assert_eq!(stop(old_job).await.unwrap().status(), StatusCode::CONFLICT);
    assert_eq!(read().await["issueLog"], json!([]));
    assert_eq!(stop(new_order).await.unwrap().status(), StatusCode::OK);
    let final_view = read().await;
    assert_eq!(final_view["status"], "issued");
    assert!(final_view["stopTarget"].is_null());
    assert!(final_view["dnsOrder"].is_null());
    let log: Value = db.client.query_one("SELECT issue_log FROM certificates WHERE id='c'", &[])
        .await.unwrap().get(0);
    let entries = log.as_array().unwrap();
    assert_eq!(entries.len(), 1);
    assert!(entries[0].is_object());
    assert_eq!(entries[0]["msg"], "사용자가 갱신을 중단했습니다.");
    assert_eq!(final_view["issueLog"].as_array().unwrap().len(), 1);
    assert_eq!(final_view["issueLog"][0]["msg"], entries[0]["msg"]);
    assert_eq!(stop(new_order).await.unwrap().status(), StatusCode::CONFLICT);
    assert_eq!(read().await["issueLog"], final_view["issueLog"]);


    order.as_object_mut().unwrap().remove("jobId");
    db.client.execute("UPDATE certificates SET dns_order=$1 WHERE id='c'", &[&order]).await.unwrap();
    let legacy = read().await;
    let legacy_order = legacy["stopTarget"].as_str().unwrap();
    assert_ne!(new_order, legacy_order);
    order["order"]["url"] = json!("https://ca.example.test/order/legacy-successor");
    db.client.execute("UPDATE certificates SET dns_order=$1 WHERE id='c'", &[&order]).await.unwrap();
    assert_eq!(stop(legacy_order).await.unwrap().status(), StatusCode::CONFLICT);
    let legacy = read().await;
    assert_eq!(stop(legacy["stopTarget"].as_str().unwrap()).await.unwrap().status(), StatusCode::OK);
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn a_first_issue_shows_that_it_is_being_stopped() {
    let db = auth_support::test_db().await;
    auth_support::insert_user(&db.client, auth_support::UserRow::default(), None).await;
    db.client.batch_execute(r#"INSERT INTO certificates(id,domains,status) VALUES('c','["example.test"]','issuing');
        INSERT INTO certificate_jobs(id,certificate_id,kind,mode,payload_enc,actor,state) VALUES('first','c','http','initial','sealed','{}','queued')"#).await.unwrap();
    let app = nwui_api::server::router(db.state.clone());
    let editor = principal(nwui_api::contracts::Role::Editor).into();
    let read = || async {
        views::view(&db.state, &editor, "/certificates/c", &Default::default())
            .await.unwrap().unwrap()["data"].clone()
    };
    let waiting = read().await;
    // The status says 「발급 중」 itself; only the stop is something else.
    assert!(waiting["renewalPhase"].is_null());
    let target = waiting["stopTarget"].as_str().unwrap();
    let stopped = app.oneshot(Request::builder().method("POST").uri("/api/certificates/c/cancel")
        .header("host", "admin.example.test").header("origin", "http://admin.example.test")
        .header("cookie", cookie()).header("x-certificate-stop-target", target)
        .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000))))
        .body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(stopped.status(), StatusCode::OK);
    // Still queued behind another certificate, then running, then checking a submitted TXT order.
    for step in ["SELECT 1", "UPDATE certificate_jobs SET state='active' WHERE id='first'",
        r#"UPDATE certificates SET dns_order='{"submittedAt":"2026-12-24T00:00:00Z","records":[]}' WHERE id='c'"#] {
        db.client.batch_execute(step).await.unwrap();
        let view = read().await;
        assert_eq!(view["status"], "issuing", "{step}");
        assert_eq!(view["renewalPhase"], "stopping", "{step}");
        assert!(view["stopTarget"].is_null(), "{step}");
    }
    db.client.batch_execute("UPDATE certificate_jobs SET state='cleanup' WHERE id='first'; UPDATE certificates SET status='failed',dns_order=NULL WHERE id='c'").await.unwrap();
    let cleaning = read().await;
    assert_eq!(cleaning["status"], "failed");
    assert_eq!(cleaning["renewalPhase"], "cleaning");
    assert_eq!(cleaning["jobMode"], "initial");
    assert!(cleaning["stopTarget"].is_null());
    assert_eq!(cleaning["txtCleanupFailing"], false);
    db.client.batch_execute("UPDATE certificate_jobs SET state='cancelled' WHERE id='first'").await.unwrap();
    let ended = read().await;
    assert_eq!(ended["status"], "failed");
    assert!(ended["renewalPhase"].is_null());
}

/// A token or an older gateway stops without naming the job. The certificate then reads as failed at once,
/// although its job has yet to end. The phase says so, or the page would offer what the API refuses.
#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn a_first_issue_stopped_without_naming_its_job_reads_as_failed_at_once() {
    let db = auth_support::test_db().await;
    auth_support::insert_user(&db.client, auth_support::UserRow::default(), None).await;
    db.client.batch_execute(r#"INSERT INTO certificates(id,domains,status) VALUES
        ('queued','["one.example.test"]','issuing'),('active','["two.example.test"]','issuing');
        INSERT INTO certificate_jobs(id,certificate_id,kind,mode,payload_enc,actor,state) VALUES
        ('first','queued','http','initial','sealed','{}','queued'),('second','active','http','initial','sealed','{}','active')"#).await.unwrap();
    let app = nwui_api::server::router(db.state.clone());
    let editor = principal(nwui_api::contracts::Role::Editor).into();
    for state in ["queued", "active"] {
        let stopped = app.clone().oneshot(Request::builder().method("POST").uri(format!("/api/certificates/{state}/cancel"))
            .header("host", "admin.example.test").header("origin", "http://admin.example.test")
            .header("cookie", cookie())
            .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000))))
            .body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(stopped.status(), StatusCode::OK, "{state}");
        let job = db.client.query_one("SELECT state,cancel_requested FROM certificate_jobs WHERE certificate_id=$1", &[&state]).await.unwrap();
        assert_eq!((job.get::<_, &str>(0), job.get::<_, bool>(1)), (state, true));
        let view = views::view(&db.state, &editor, &format!("/certificates/{state}"), &Default::default()).await.unwrap().unwrap();
        assert_eq!(view["data"]["status"], "failed", "{state}");
        assert_eq!(view["data"]["lastError"], "사용자가 발급을 중단했습니다.", "{state}");
        assert_eq!(view["data"]["renewalPhase"], "stopping", "{state}");
        assert!(view["data"]["stopTarget"].is_null(), "{state}");
        assert_eq!(view["data"]["jobMode"], "initial", "{state}");
        assert_eq!(view["data"]["txtCleanupFailing"], false, "{state}");
    }
}

/// While the cleanup of a failed first issue is retried, `last_error` holds the progress of that cleanup.
/// The gateway's page shows why the issue failed; only a TXT record at Cloudflare is worth a notice.
#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn a_failed_first_issue_keeps_its_reason_while_its_cleanup_is_retried() {
    const REASON: &str = "원래 발급 오류";
    let db = auth_support::test_db().await;
    db.client.batch_execute(r#"INSERT INTO certificates(id,domains,status) VALUES('c','["example.test"]','failed');
        INSERT INTO certificate_jobs(id,certificate_id,kind,mode,payload_enc,actor,state) VALUES('first','c','http','initial','sealed','{}','cleanup')"#).await.unwrap();
    let editor = principal(nwui_api::contracts::Role::Editor).into();
    let progress = ["발급 후 정리가 완료되지 않았습니다: 503", "발급 후 정리를 재시도합니다: 503"];
    for (status, challenge, provider, stored, error, shown, failing) in [
        ("failed", "dns-01", Some("cloudflare"), progress[0], Some(REASON), REASON, true),
        ("failed", "dns-01", Some("cloudflare"), progress[1], Some(REASON), REASON, true),
        // No try has failed yet.
        ("failed", "dns-01", Some("cloudflare"), REASON, Some(REASON), REASON, false),
        // No record at Cloudflare.
        ("failed", "http-01", None, progress[1], Some(REASON), REASON, false),
        ("failed", "dns-01", None, progress[1], Some(REASON), REASON, false),
        // A job without a reason of its own: nothing better to show.
        ("failed", "dns-01", Some("cloudflare"), progress[0], None, progress[0], true),
        // The issue succeeded, so its cleanup is what there is to tell.
        ("issued", "dns-01", Some("cloudflare"), progress[0], None, progress[0], false),
        // A renewal that failed: the certificate is still the old one.
        ("issued", "dns-01", Some("cloudflare"), progress[1], Some(REASON), progress[1], false),
    ] {
        let case = format!("{status} {challenge} {provider:?} {stored} {error:?}");
        db.client.execute("UPDATE certificates SET status=$1::text::cert_status,challenge_type=$2::text::challenge_type,dns_provider=$3,last_error=$4 WHERE id='c'",
            &[&status, &challenge, &provider, &stored]).await.unwrap();
        db.client.execute("UPDATE certificate_jobs SET error=$1 WHERE id='first'", &[&error]).await.unwrap();
        let view = views::view(&db.state, &editor, "/certificates/c", &Default::default()).await.unwrap().unwrap();
        assert_eq!(view["data"]["renewalPhase"], "cleaning", "{case}");
        assert_eq!(view["data"]["lastError"], shown, "{case}");
        assert_eq!(view["data"]["txtCleanupFailing"], failing, "{case}");
        assert_eq!(view["data"]["afterIssue"], if status == "issued" && error.is_none() { json!("cleanup") } else { Value::Null }, "{case}");
        // The node API reads the same row and knows neither the phase nor the mark.
        let node = views::detail(&db.state, "c").await.unwrap();
        assert_eq!(node["lastError"], stored, "{case}");
        for field in ["renewalPhase", "txtCleanupFailing", "afterIssue", "afterIssueMode"] {
            assert!(node.get(field).is_none(), "{field}: {case}");
        }
    }
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn an_issued_certificate_shows_the_end_of_its_first_issue() {
    let db = auth_support::test_db().await;
    db.client.batch_execute(r#"INSERT INTO certificates(id,domains,status) VALUES('c','["example.test"]','issued');
        INSERT INTO certificate_jobs(id,certificate_id,kind,mode,payload_enc,actor,state,deploy_pending) VALUES('first','c','dns_auto','initial','sealed','{}','cleanup',true)"#).await.unwrap();
    let editor = principal(nwui_api::contracts::Role::Editor).into();
    for (step, phase, mode) in [
        ("SELECT 1", json!("applying"), json!("initial")),
        ("UPDATE certificate_jobs SET error='nginx' WHERE id='first'", json!("retrying"), json!("initial")),
        // Applied; the TXT record is still being removed.
        ("UPDATE certificate_jobs SET error=NULL,deploy_pending=false WHERE id='first'", json!("cleaning"), json!("initial")),
        ("UPDATE certificate_jobs SET state='succeeded' WHERE id='first'", Value::Null, Value::Null),
    ] {
        db.client.batch_execute(step).await.unwrap();
        let view = views::view(&db.state, &editor, "/certificates/c", &Default::default()).await.unwrap().unwrap();
        assert_eq!(view["data"]["status"], "issued", "{step}");
        assert_eq!(view["data"]["renewalPhase"], phase, "{step}");
        assert_eq!(view["data"]["jobMode"], mode, "{step}");
        assert_eq!(view["data"]["afterIssue"], if phase == "retrying" { json!("apply") } else { Value::Null }, "{step}");
        assert_eq!(view["data"]["afterIssueMode"], if phase == "retrying" { json!("initial") } else { Value::Null }, "{step}");
        assert!(view["data"]["stopTarget"].is_null(), "{step}");
        // The list says so only after a first try has failed, like this page.
        let list = views::view(&db.state, &editor, "/certificates", &Default::default()).await.unwrap().unwrap();
        let retry = if phase == "retrying" { mode } else { Value::Null };
        assert_eq!(list["data"]["items"][0]["applyRetry"], retry, "{step}");
    }
    // The job has ended; only the text is left. The same text says nothing about a certificate that failed.
    for (status, after) in [("issued", json!("txt-left")), ("failed", Value::Null), ("issued", json!("txt-left"))] {
        db.client.execute("UPDATE certificates SET status=$1::text::cert_status,last_error='Cloudflare TXT 레코드를 지우지 못해 정리를 멈췄습니다. 레코드가 남아 있습니다' WHERE id='c'", &[&status]).await.unwrap();
        let view = views::view(&db.state, &editor, "/certificates/c", &Default::default()).await.unwrap().unwrap();
        assert_eq!(view["data"]["afterIssue"], after, "{status}");
        assert!(view["data"]["afterIssueMode"].is_null(), "{status}");
    }
    // A renewal, then the states in which the phase is another one or none.
    db.client.batch_execute("UPDATE certificate_jobs SET state='cleanup',mode='renew',error='nginx',deploy_pending=true WHERE id='first'").await.unwrap();
    for (step, retry) in [
        ("SELECT 1", json!("renew")),
        ("UPDATE certificate_jobs SET cancel_requested=true", Value::Null),
        ("UPDATE certificate_jobs SET cancel_requested=false; UPDATE certificates SET status='failed'", Value::Null),
    ] {
        db.client.batch_execute(step).await.unwrap();
        let list = views::view(&db.state, &editor, "/certificates", &Default::default()).await.unwrap().unwrap();
        assert_eq!(list["data"]["items"][0]["applyRetry"], retry, "{step}");
        // The node API does not know the field.
        assert!(views::list(&db.state).await.unwrap()[0].get("applyRetry").is_none(), "{step}");
    }
}

/// The row of an uploaded certificate has the mode of a renewal. The gateway's pages call it a replacement, only after
/// nginx has not taken the file, and the node API stays as it was.
#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn the_views_name_a_replacement_only_after_its_first_failure() {
    const REFUSED: &str = "인증서 적용 대기: nginx -t: emerg";
    let db = auth_support::test_db().await;
    auth_support::insert_user(&db.client, auth_support::UserRow::default(), None).await;
    let editor = principal(nwui_api::contracts::Role::Editor).into();
    db.client.batch_execute("INSERT INTO certificates(id,domains,status,source,challenge_type) VALUES('c','[\"example.test\"]','issued','manual','http-01');
        INSERT INTO certificate_jobs(id,certificate_id,kind,mode,payload_enc,actor,state,deploy_pending) VALUES('j','c','http','renew','sealed','{}','cleanup',true)").await.unwrap();
    let query = Default::default();
    let read = |path: &'static str| {
        let (db, editor, query) = (&db, &editor, &query);
        async move { views::view(&db.state, editor, path, query).await.unwrap().unwrap()["data"].clone() }
    };

    // The request that saved the file is at work.
    let saved = read("/certificates/c").await;
    for field in ["renewalPhase", "jobMode", "afterIssue", "afterIssueMode", "stopTarget", "lastError"] {
        assert!(saved[field].is_null(), "{field}: {saved}");
    }
    assert!(read("/certificates").await["items"][0]["applyRetry"].is_null());

    db.client.execute("UPDATE certificate_jobs SET error=$1", &[&REFUSED]).await.unwrap();
    db.client.execute("UPDATE certificates SET last_error=$1", &[&REFUSED]).await.unwrap();
    let waiting = read("/certificates/c").await;
    assert_eq!(waiting["renewalPhase"], "retrying");
    assert_eq!(waiting["jobMode"], "replace");
    assert_eq!(waiting["afterIssue"], "apply");
    assert_eq!(waiting["afterIssueMode"], "replace");
    assert_eq!(waiting["lastError"], "nginx -t: emerg");
    assert!(waiting["stopTarget"].is_null());
    assert_eq!(read("/certificates").await["items"][0]["applyRetry"], "replace");
    let node = views::detail(&db.state, "c").await.unwrap();
    assert_eq!(node["lastError"], REFUSED);
    assert!(node.get("renewalPhase").is_none() && node.get("jobMode").is_none());

    // nginx took it: the row is closed and nothing is left to say.
    db.client.batch_execute("UPDATE certificate_jobs SET state='succeeded',deploy_pending=false,error=NULL; UPDATE certificates SET last_error=NULL").await.unwrap();
    assert!(read("/certificates/c").await["renewalPhase"].is_null());
    assert!(read("/certificates").await["items"][0]["applyRetry"].is_null());
}

/// The cleanup can fail in the same pass in which nginx refused the certificate, and it writes last. A stop that names
/// no job (a token, an older gateway) ends the retry. The certificate was issued all the same, and the reason is nginx's.
#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn a_certificate_nginx_has_not_taken_shows_that_reason_during_and_after_the_retry() {
    const REFUSED: &str = "인증서 적용 대기: nginx -t: emerg";
    const CLEANUP: &str = "발급 후 정리가 완료되지 않았습니다: 503";
    let db = auth_support::test_db().await;
    auth_support::insert_user(&db.client, auth_support::UserRow::default(), None).await;
    let app = nwui_api::server::router(db.state.clone());
    let editor = principal(nwui_api::contracts::Role::Editor).into();
    for mode in ["initial", "renew"] {
        db.client.execute("INSERT INTO certificates(id,domains,status,challenge_type,dns_provider,last_error) VALUES($1,'[\"example.test\"]','issued','dns-01','cloudflare',$2)",
            &[&mode, &CLEANUP]).await.unwrap();
        db.client.execute("INSERT INTO certificate_jobs(id,certificate_id,kind,mode,payload_enc,actor,state,deploy_pending,error) VALUES($1,$1,'dns_auto',$1,'sealed','{}','cleanup',true,$2)",
            &[&mode, &REFUSED]).await.unwrap();
        let path = format!("/certificates/{mode}");
        let query = Default::default();
        let read = || async { views::view(&db.state, &editor, &path, &query).await.unwrap().unwrap()["data"].clone() };

        let retrying = read().await;
        assert_eq!(retrying["renewalPhase"], "retrying", "{mode}");
        assert_eq!(retrying["afterIssue"], "apply", "{mode}");
        assert_eq!(retrying["afterIssueMode"], mode, "{mode}");
        assert_eq!(retrying["lastError"], REFUSED, "{mode}");
        // The page offers 「갱신 중단」 for a renewal only.
        let target = (mode == "renew").then(|| format!("job:{}", nwui_api::auth::token_digest(mode)));
        assert_eq!(retrying["stopTarget"], json!(target), "{mode}");
        // A node's answer stays as it was.
        let node = views::detail(&db.state, mode).await.unwrap();
        assert_eq!(node["lastError"], CLEANUP, "{mode}");
        assert!(node.get("afterIssueMode").is_none(), "{mode}");

        let stopped = app.clone().oneshot(Request::builder().method("POST").uri(format!("/api/certificates/{mode}/cancel"))
            .header("host", "admin.example.test").header("origin", "http://admin.example.test")
            .header("cookie", cookie())
            .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000))))
            .body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(stopped.status(), StatusCode::OK, "{mode}");
        let cleaning = read().await;
        assert_eq!(cleaning["renewalPhase"], "cleaning", "{mode}");
        assert_eq!(cleaning["afterIssue"], "not-applied", "{mode}: nothing is applied again");
        assert_eq!(cleaning["afterIssueMode"], mode, "{mode}");
        assert_eq!(cleaning["lastError"], "nginx -t: emerg", "{mode}: nothing waits any more");

        // The end of the cleanup gives the certificate the job's own outcome.
        db.client.execute("UPDATE certificate_jobs SET state='cancelled',deploy_pending=false WHERE id=$1", &[&mode]).await.unwrap();
        db.client.execute("UPDATE certificates SET last_error=$2 WHERE id=$1", &[&mode, &REFUSED]).await.unwrap();
        let ended = read().await;
        assert!(ended["renewalPhase"].is_null(), "{mode}");
        assert_eq!(ended["afterIssue"], "not-applied", "{mode}");
        assert_eq!(ended["lastError"], "nginx -t: emerg", "{mode}");
        assert!(ended["jobMode"].is_null(), "{mode}: no job is left");
        assert_eq!(ended["afterIssueMode"], mode, "{mode}");
        // A newer job of the other kind has started and nginx has refused nothing of it yet.
        let newer = if mode == "initial" { "renew" } else { "initial" };
        db.client.execute("INSERT INTO certificate_jobs(id,certificate_id,kind,mode,payload_enc,actor) VALUES($1::text||'-newer',$1,'dns_auto',$2,'sealed','{}')",
            &[&mode, &newer]).await.unwrap();
        let running = read().await;
        assert_eq!(running["jobMode"], newer, "{mode}");
        assert_eq!(running["afterIssueMode"], mode, "{mode}: the error is still that of the older job");
        db.client.execute("UPDATE certificate_jobs SET state='cancelled',error=$2 WHERE certificate_id=$1 AND mode=$3", &[&mode, &REFUSED, &newer]).await.unwrap();
        assert_eq!(read().await["afterIssueMode"], newer, "{mode}: nginx has refused the newer one too");
        // Without its job the certificate cannot tell.
        db.client.execute("DELETE FROM certificate_jobs WHERE certificate_id=$1", &[&mode]).await.unwrap();
        let forgotten = read().await;
        assert_eq!(forgotten["afterIssue"], "not-applied", "{mode}");
        assert!(forgotten["afterIssueMode"].is_null(), "{mode}");
        // Any other reason is a renewal that failed.
        db.client.execute("UPDATE certificates SET last_error='원래 발급 오류' WHERE id=$1", &[&mode]).await.unwrap();
        let failed = read().await;
        assert!(failed["afterIssue"].is_null() && failed["afterIssueMode"].is_null(), "{mode}");
    }
}

/// Two reasons end with the promise of another try. It is true until the stop, and the page does not repeat it after.
/// The database and the node API keep the whole text.
#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn the_reason_of_a_stopped_retry_no_longer_promises_another_try() {
    let db = auth_support::test_db().await;
    auth_support::insert_user(&db.client, auth_support::UserRow::default(), None).await;
    let editor = principal(nwui_api::contracts::Role::Editor).into();
    let query = Default::default();
    for (id, mode, stored, shown) in [
        ("tries", "renew", "인증서 적용 대기: 설정 적용 서비스가 아직 준비되지 않아 인증서를 적용하지 못했습니다. 자동으로 다시 시도합니다.",
            "설정 적용 서비스가 아직 준비되지 않아 인증서를 적용하지 못했습니다."),
        ("checks", "renew", "인증서 적용 대기: 인증서 적용 결과를 아직 확인하지 못했습니다. 자동으로 다시 확인합니다.",
            "인증서 적용 결과를 아직 확인하지 못했습니다."),
        ("first", "initial", "인증서 적용 대기: 설정 적용 서비스가 아직 준비되지 않아 인증서를 적용하지 못했습니다. 자동으로 다시 시도합니다.",
            "설정 적용 서비스가 아직 준비되지 않아 인증서를 적용하지 못했습니다."),
    ] {
        db.client.execute("INSERT INTO certificates(id,domains,status,challenge_type,last_error) VALUES($1,'[\"example.test\"]','issued','http-01',$2)",
            &[&id, &stored]).await.unwrap();
        db.client.execute("INSERT INTO certificate_jobs(id,certificate_id,kind,mode,payload_enc,actor,state,deploy_pending,error) VALUES($1,$1,'http',$2,'sealed','{}','cleanup',true,$3)",
            &[&id, &mode, &stored]).await.unwrap();
        let path = format!("/certificates/{id}");
        let read = || async { views::view(&db.state, &editor, &path, &query).await.unwrap().unwrap()["data"].clone() };

        let retrying = read().await;
        assert_eq!((&retrying["afterIssue"], &retrying["lastError"]), (&json!("apply"), &json!(stored)), "{id}");

        db.client.execute("UPDATE certificate_jobs SET cancel_requested=true WHERE id=$1", &[&id]).await.unwrap();
        let cleaning = read().await;
        assert_eq!((&cleaning["afterIssue"], &cleaning["lastError"]), (&json!("not-applied"), &json!(shown)), "{id}");

        db.client.execute("UPDATE certificate_jobs SET state='cancelled',deploy_pending=false WHERE id=$1", &[&id]).await.unwrap();
        let ended = read().await;
        assert_eq!((&ended["afterIssue"], &ended["lastError"]), (&json!("not-applied"), &json!(shown)), "{id}");
        assert_eq!(ended["afterIssueMode"], mode, "{id}");
        assert_eq!(views::detail(&db.state, id).await.unwrap()["lastError"], stored, "{id}");
    }
}

/// 「갱신 중단」 while nginx refuses a renewed certificate and it is tried again. The stop takes exactly the job
/// for which the page names a target, also from somebody who knows the target of another state.
#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn a_renewal_nginx_refused_is_stopped_by_its_target_and_no_other_cleanup_is() {
    const REFUSED: &str = "인증서 적용 대기: nginx -t: emerg";
    const LATE: &str = "그 사이 작업 상태가 바뀌어 중단 요청을 처리하지 않았습니다. 지금 상태를 확인하세요.";
    let db = auth_support::test_db().await;
    auth_support::insert_user(&db.client, auth_support::UserRow::default(), None).await;
    let app = nwui_api::server::router(db.state.clone());
    let editor = principal(nwui_api::contracts::Role::Editor).into();
    let query = Default::default();
    let read = |id: &str| {
        let path = format!("/certificates/{id}");
        let (db, editor, query) = (&db, &editor, &query);
        async move { views::view(&db.state, editor, &path, query).await.unwrap().unwrap()["data"].clone() }
    };
    let stop = |id: &str, target: &str| {
        app.clone().oneshot(Request::builder().method("POST").uri(format!("/api/certificates/{id}/cancel"))
            .header("host", "admin.example.test").header("origin", "http://admin.example.test")
            .header("cookie", cookie()).header("x-certificate-stop-target", target)
            .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000))))
            .body(Body::empty()).unwrap())
    };
    let target = |job: &str| format!("job:{}", nwui_api::auth::token_digest(job));
    let stops = || async {
        db.client.query_one("SELECT count(*) FROM audit_logs WHERE action='cert:cancel'", &[]).await.unwrap().get::<_, i64>(0)
    };

    // Nothing here is a renewal that nginx refused and that is tried again. The names of the certificates say what it is.
    for (id, source, mode, deploy, error) in [
        ("applying", "acme", "renew", true, None),
        ("cleaning", "acme", "renew", false, Some("원래 발급 오류")),
        ("first-applying", "acme", "initial", true, None),
        ("first-retrying", "acme", "initial", true, Some(REFUSED)),
        ("uploaded", "manual", "renew", true, Some(REFUSED)),
    ] {
        db.client.execute("INSERT INTO certificates(id,domains,status,source,challenge_type) VALUES($1,'[\"example.test\"]','issued',$2::text::cert_source,'http-01')",
            &[&id, &source]).await.unwrap();
        db.client.execute("INSERT INTO certificate_jobs(id,certificate_id,kind,mode,payload_enc,actor,state,deploy_pending,error) VALUES($1,$1,'http',$2,'sealed','{}','cleanup',$3,$4)",
            &[&id, &mode, &deploy, &error]).await.unwrap();
        assert!(read(id).await["stopTarget"].is_null(), "{id}");
        let refused = stop(id, &target(id)).await.unwrap();
        assert_eq!(refused.status(), StatusCode::CONFLICT, "{id}");
        assert_eq!(body(refused).await["error"], LATE, "{id}");
        let job = db.client.query_one("SELECT cancel_requested,deploy_pending FROM certificate_jobs WHERE id=$1", &[&id]).await.unwrap();
        assert_eq!((job.get::<_, bool>(0), job.get::<_, bool>(1)), (false, deploy), "{id}");
    }
    assert_eq!(stops().await, 0);

    // The next try is up to 15 minutes away.
    db.client.execute("INSERT INTO certificates(id,domains,status,challenge_type,cert_pem,last_error) VALUES('c','[\"example.test\"]','issued','http-01','new leaf',$1)", &[&REFUSED]).await.unwrap();
    db.client.execute("INSERT INTO certificate_jobs(id,certificate_id,kind,mode,payload_enc,actor,state,deploy_pending,error,updated_at) VALUES('old','c','http','renew','sealed','{}','cleanup',true,$1,now()+interval '15 minutes')", &[&REFUSED]).await.unwrap();
    let retrying = read("c").await;
    assert_eq!(retrying["renewalPhase"], "retrying");
    let old = retrying["stopTarget"].as_str().unwrap().to_owned();
    assert_eq!(old, target("old"));

    // A restored job waits for a decision of its own: the hold comes before the target.
    db.client.batch_execute("INSERT INTO certificate_restore_holds(id,certificate_id,job_id,display_name,kind,step,txt_names) VALUES(gen_random_uuid(),'c','old','example.test','http','cleanup','[]')").await.unwrap();
    assert!(read("c").await["stopTarget"].is_null());
    let held = stop("c", &old).await.unwrap();
    assert_eq!(held.status(), StatusCode::CONFLICT);
    assert_ne!(body(held).await["error"], LATE);
    assert_eq!(stops().await, 0);
    db.client.batch_execute("DELETE FROM certificate_restore_holds").await.unwrap();

    // The job of the page has ended and a newer renewal is refused as well: it is not the one that was meant.
    db.client.batch_execute("UPDATE certificate_jobs SET state='failed',deploy_pending=false,updated_at=now() WHERE id='old'").await.unwrap();
    db.client.execute("INSERT INTO certificate_jobs(id,certificate_id,kind,mode,payload_enc,actor,state,deploy_pending,error,updated_at) VALUES('new','c','http','renew','sealed','{}','cleanup',true,$1,now()+interval '15 minutes')", &[&REFUSED]).await.unwrap();
    let late = stop("c", &old).await.unwrap();
    assert_eq!(late.status(), StatusCode::CONFLICT);
    assert_eq!(body(late).await["error"], LATE);
    let waiting = "SELECT cancel_requested,deploy_pending,state,updated_at<=now() FROM certificate_jobs WHERE id='new'";
    assert!(!db.client.query_one(waiting, &[]).await.unwrap().get::<_, bool>(0));
    assert_eq!(stops().await, 0);

    let new = read("c").await["stopTarget"].as_str().unwrap().to_owned();
    assert_ne!(new, old);
    assert_eq!(stop("c", &new).await.unwrap().status(), StatusCode::OK);
    // The worker ends it: it sees the request, does not ask nginx again, and no longer waits for the 15 minutes.
    let job = db.client.query_one(waiting, &[]).await.unwrap();
    assert!(job.get::<_, bool>(0) && job.get::<_, bool>(1) && job.get::<_, bool>(3));
    assert_eq!(job.get::<_, &str>(2), "cleanup");
    let cert = db.client.query_one("SELECT status::text,cert_pem,last_error FROM certificates WHERE id='c'", &[]).await.unwrap();
    assert_eq!((cert.get::<_, &str>(0), cert.get::<_, &str>(1), cert.get::<_, &str>(2)), ("issued", "new leaf", REFUSED));
    let stopped = read("c").await;
    assert_eq!(stopped["renewalPhase"], "cleaning");
    assert_eq!(stopped["afterIssue"], "not-applied");
    assert_eq!(stopped["afterIssueMode"], "renew");
    assert!(stopped["stopTarget"].is_null());
    // A second press of the same button.
    assert_eq!(stop("c", &new).await.unwrap().status(), StatusCode::CONFLICT);
    assert_eq!(stops().await, 1);
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn paired_http_renew_waits_for_eight_second_success_and_shutdown_releases_an_empty_pool_wait() {
    use std::time::Duration;
    let db = auth_support::test_db_with(&[("API_DB_POOL_SIZE", "1")]).await;
    auth_support::gateway_issuer(&db.client).await;
    db.client.execute(
        "INSERT INTO gateway_tokens(id,name,role,token_hash,created_by_user_id) VALUES('editor','editor','editor',$1,'q3-gateway-issuer')",
        &[&nwui_api::auth::token_digest("editor")],
    ).await.unwrap();
    let directory = nwui_api::certificates::protocol::resolve_directory_url(false, db.state.config.acme_directory_url.as_deref());
    db.client.execute("INSERT INTO acme_accounts(id,email,directory_url,account_key_pem) VALUES('a','owner@example.test',$1,'account-key')", &[&directory]).await.unwrap();
    db.client.batch_execute(r#"INSERT INTO certificates(id,domains,status) VALUES
        ('slow','["example.test"]','issued'),('stop','["example.test"]','issued')"#).await.unwrap();
    let app = nwui_api::server::router(db.state.clone());
    let start = |path| app.clone().oneshot(node_request(&db.state, "POST", path, "editor", json!({})));
    let wait_queued = |id: &str| {
        let id = id.to_owned();
        let client = &db.client;
        async move {
            tokio::time::timeout(Duration::from_secs(4), async {
                loop {
                    if client.query_opt("SELECT 1 FROM certificate_jobs WHERE certificate_id=$1", &[&id])
                        .await.unwrap().is_some() { break; }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            }).await.unwrap();
        }
    };

    let slow = tokio::spawn(start("/api/v1/certificates/slow/renew"));
    wait_queued("slow").await;
    tokio::time::sleep(Duration::from_secs(8)).await;
    assert!(!slow.is_finished(), "paired acceptance cannot substitute for completion");
    db.client.execute("UPDATE certificate_jobs SET state='succeeded' WHERE certificate_id='slow'", &[])
        .await.unwrap();
    let response = tokio::time::timeout(Duration::from_secs(2), slow).await.unwrap().unwrap().unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(body(response).await, json!({"renewed":true}));

    let pending = tokio::spawn(start("/api/v1/certificates/stop/renew"));
    wait_queued("stop").await;
    let lease = db.state.db.get().await.unwrap();
    tokio::time::timeout(Duration::from_secs(2), async {
        while db.state.db.status().waiting == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.expect("the observation must be blocked in pool acquisition");
    db.state.runtime.shutdown.send_replace(true);
    let response = tokio::time::timeout(Duration::from_secs(1), pending).await.unwrap().unwrap().unwrap();
    assert_eq!(response.status(), StatusCode::CONFLICT);
    drop(lease);
    let row = db.client.query_one("SELECT state,cancel_requested FROM certificate_jobs WHERE certificate_id='stop'", &[]).await.unwrap();
    assert_eq!(row.get::<_, String>(0), "queued");
    assert!(!row.get::<_, bool>(1));
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn local_renewal_refreshes_after_commit_timeout_without_replaying_the_write() {
    let db = auth_support::test_db().await;
    auth_support::insert_user(&db.client, auth_support::UserRow::default(), None).await;
    let directory = nwui_api::certificates::protocol::resolve_directory_url(false, db.state.config.acme_directory_url.as_deref());
    db.client.execute("INSERT INTO acme_accounts(id,email,directory_url,account_key_pem) VALUES('a','owner@example.test',$1,'account-key')", &[&directory]).await.unwrap();
    db.client.batch_execute(r#"
        INSERT INTO certificates(id,domains,status) VALUES('c','["example.test"]','issued');
        CREATE FUNCTION delay_renew_commit() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_sleep(2); RETURN NEW; END $$;
        CREATE CONSTRAINT TRIGGER delay_renew_commit AFTER INSERT ON certificate_jobs
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION delay_renew_commit();
    "#).await.unwrap();
    let response = nwui_api::server::router(db.state.clone()).oneshot(Request::builder()
        .method("POST").uri("/api/ui/v1/forms/certificates.renewCertificate")
        .header("host", "admin.example.test").header("origin", "http://admin.example.test")
        .header("cookie", cookie()).header("content-type", "application/x-www-form-urlencoded")
        .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000))))
        .body(Body::from("id=c&_apiArgs=%5B%5D")).unwrap()).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let result = body(response).await;
    assert_eq!(result["refresh"], true);
    assert_eq!(result["result"]["ok"], false);
    assert!(result["result"]["started"].is_null());
    assert!(result["result"]["error"].as_str().unwrap().contains("접수 여부를 확인하지 못했습니다"));
    // An uncertain commit can land or roll back. The pair is durable together.
    db.client.batch_execute("BEGIN; LOCK certificate_jobs IN SHARE MODE;").await.unwrap();
    let row = db.client.query_one(
        "SELECT (SELECT count(*) FROM certificate_jobs WHERE certificate_id='c'),(SELECT count(*) FROM audit_logs WHERE target='c' AND action='cert:renew')",
        &[],
    ).await.unwrap();
    db.client.batch_execute("COMMIT").await.unwrap();
    assert_eq!(row.get::<_, i64>(0), row.get::<_, i64>(1));
    assert!(row.get::<_, i64>(0) <= 1);
}

/// A renewable certificate behind the lock that an apply, a rollback and the deployment of a certificate keep until
/// they end (`lock_tables` in `publisher/apply.rs`). `COMMIT` on `client` ends it.
async fn renewal_behind_a_table_lock() -> auth_support::TestDb {
    let db = auth_support::test_db().await;
    auth_support::insert_user(&db.client, auth_support::UserRow::default(), None).await;
    let directory = nwui_api::certificates::protocol::resolve_directory_url(false, db.state.config.acme_directory_url.as_deref());
    db.client.execute("INSERT INTO acme_accounts(id,email,directory_url,account_key_pem) VALUES('a','owner@example.test',$1,'account-key')", &[&directory]).await.unwrap();
    db.client.batch_execute(r#"INSERT INTO certificates(id,domains,status) VALUES('c','["example.test"]','issued')"#).await.unwrap();
    // On its own: a statement in front of `BEGIN` in the same batch belongs to that transaction, and the API would not see the row.
    db.client.batch_execute("BEGIN; LOCK TABLE certificates IN SHARE MODE").await.unwrap();
    db
}
/// 「지금 갱신」: the status, `Retry-After` and the answer.
async fn press_renew(db: &auth_support::TestDb) -> (StatusCode, Option<String>, Value) {
    let request = Request::builder().method("POST").uri("/api/ui/v1/forms/certificates.renewCertificate")
        .header("host", "admin.example.test").header("origin", "http://admin.example.test")
        .header("cookie", cookie()).header("content-type", "application/x-www-form-urlencoded")
        .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000))))
        .body(Body::from("id=c&_apiArgs=%5B%5D")).unwrap();
    let response = tokio::time::timeout(std::time::Duration::from_secs(8), nwui_api::server::router(db.state.clone()).oneshot(request))
        .await.expect("the browser must not wait for the apply").unwrap();
    let retry_after = response.headers().get("retry-after").map(|value| value.to_str().unwrap().to_owned());
    (response.status(), retry_after, body(response).await)
}
async fn renewals_and_their_audit_rows(db: &auth_support::TestDb) -> (i64, i64) {
    let row = db.client.query_one("SELECT (SELECT count(*) FROM certificate_jobs WHERE certificate_id='c'),(SELECT count(*) FROM audit_logs WHERE target='c' AND action='cert:renew')", &[]).await.unwrap();
    (row.get(0), row.get(1))
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn a_local_renewal_behind_an_apply_names_the_other_work_and_queues_nothing() {
    let db = renewal_behind_a_table_lock().await;
    let apply = db.state.runtime.apply_lock.lock().await;
    let (status, retry_after, answer) = press_renew(&db).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{answer}");
    assert_eq!(answer["error"]["code"], "config_busy");
    // The words of a save during an apply (`control/resources.rs`).
    assert_eq!(answer["error"]["message"], "다른 설정 작업을 처리 중입니다. 잠시 후 다시 시도하세요.");
    assert_eq!(retry_after.as_deref(), Some("1"));
    drop(apply);
    db.client.batch_execute("COMMIT").await.unwrap();
    assert_eq!(renewals_and_their_audit_rows(&db).await, (0, 0));
}

/// The same wait without an operation of this API: nobody can say that it is one.
#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn a_local_renewal_behind_an_unknown_lock_keeps_the_words_about_the_database() {
    let db = renewal_behind_a_table_lock().await;
    let (status, retry_after, answer) = press_renew(&db).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{answer}");
    assert_eq!(answer["error"]["code"], "service_unavailable");
    assert_eq!(answer["error"]["message"], "데이터베이스를 사용할 수 없습니다. 잠시 후 다시 시도하세요.");
    assert_eq!(retry_after, None);
    // It looked at the lock and did not keep it.
    assert!(db.state.runtime.apply_lock.try_lock().is_ok());
    db.client.batch_execute("COMMIT").await.unwrap();
    assert_eq!(renewals_and_their_audit_rows(&db).await, (0, 0));
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn a_local_renewal_pressed_again_after_the_apply_queues_one_job() {
    let db = renewal_behind_a_table_lock().await;
    let apply = db.state.runtime.apply_lock.lock().await;
    assert_eq!(press_renew(&db).await.2["error"]["code"], "config_busy");
    // The table is free first. `apply_lock` alone, as during a save of a server, stops no renewal.
    db.client.batch_execute("COMMIT").await.unwrap();
    let (status, _, answer) = press_renew(&db).await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    assert_eq!(answer["result"], json!({"ok":false,"started":true}));
    drop(apply);
    assert_eq!(renewals_and_their_audit_rows(&db).await, (1, 1));
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn lost_commit_of_a_dns_submission_refreshes_the_browser_form_only() {
    let user_token = format!("nwu_u_{}", "A".repeat(43));
    let form = || Request::builder()
        .method("POST").uri("/api/ui/v1/forms/certificates.submitDnsChallengeAction")
        .header("host", "admin.example.test")
        .header("content-type", "application/x-www-form-urlencoded")
        .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000))));
    // A database each: the lost connection must not reach the next request through the pool.
    for caller in ["browser", "node", "token"] {
        let db = auth_support::test_db().await;
        auth_support::insert_user(&db.client, auth_support::UserRow { totp_enabled: caller == "token", ..Default::default() }, None).await;
        auth_support::gateway_issuer(&db.client).await;
        db.client.execute("INSERT INTO gateway_tokens(id,name,role,token_hash,created_by_user_id) VALUES('editor','editor','editor',$1,'q3-gateway-issuer')", &[&nwui_api::auth::token_digest("editor")]).await.unwrap();
        db.client.execute("INSERT INTO access_tokens(id,kind,owner_user_id,name,token_hash,token_suffix,scopes) VALUES('t','user','u1','fixture',$1,'AAAA','[\"config:write\"]')", &[&nwui_api::auth::token_digest(&user_token)]).await.unwrap();
        let directory = nwui_api::certificates::protocol::resolve_directory_url(false, db.state.config.acme_directory_url.as_deref());
        db.client.execute("INSERT INTO acme_accounts(id,email,directory_url,account_key_pem) VALUES('a','owner@example.test',$1,'account-key')", &[&directory]).await.unwrap();
        // The sequence keeps its value after a rollback and shows that the commit was reached.
        db.client.batch_execute(r#"
            INSERT INTO certificates(id,domains,status,challenge_type,dns_order)
            VALUES('c','["example.test"]','awaiting-dns','dns-01','{"order":{"url":"https://ca.test/1"},"records":[]}');
            CREATE SEQUENCE commits_reached;
            CREATE FUNCTION lose_submit_commit() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN PERFORM nextval('commits_reached'); PERFORM pg_terminate_backend(pg_backend_pid()); PERFORM pg_sleep(1); RETURN NEW; END $$;
            CREATE CONSTRAINT TRIGGER lose_submit_commit AFTER INSERT ON certificate_jobs
            DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION lose_submit_commit();
        "#).await.unwrap();
        let request = match caller {
            "browser" => form().header("origin", "http://admin.example.test").header("cookie", cookie())
                .body(Body::from("id=c&_apiArgs=%5B%5D")).unwrap(),
            "token" => form().header("authorization", format!("Bearer {user_token}"))
                .body(Body::from("id=c&_apiArgs=%5B%5D")).unwrap(),
            _ => node_request(&db.state, "POST", "/api/v1/certificates/c/dns-challenge", "editor", json!({})),
        };
        let response = nwui_api::server::router(db.state.clone()).oneshot(request).await.unwrap();
        let status = response.status();
        let result = body(response).await;
        assert!(db.client.query_one("SELECT is_called FROM commits_reached", &[]).await.unwrap().get::<_, bool>(0), "{caller}: {result}");
        if caller == "browser" {
            assert_eq!(status, StatusCode::OK, "{result}");
            assert_eq!(result["refresh"], true);
            assert_eq!(result["result"]["ok"], false);
            assert!(result["result"]["error"].as_str().unwrap().contains("접수 여부를 확인하지 못했습니다"));
        } else {
            assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{caller}: {result}");
            assert_eq!(result["error"]["code"], "service_unavailable", "{caller}: {result}");
        }
        // Whether the commit landed or not, the job and its audit row belong together.
        let row = db.client.query_one(
            "SELECT (SELECT count(*) FROM certificate_jobs WHERE certificate_id='c'),(SELECT count(*) FROM audit_logs WHERE target='c' AND action='cert:dns-submit')",
            &[],
        ).await.unwrap();
        assert_eq!(row.get::<_, i64>(0), row.get::<_, i64>(1), "{caller}");
        assert!(row.get::<_, i64>(0) <= 1, "{caller}");
    }
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn a_dns_submission_that_fails_before_its_commit_is_an_error_without_refresh() {
    let db = auth_support::test_db().await;
    auth_support::insert_user(&db.client, auth_support::UserRow::default(), None).await;
    let directory = nwui_api::certificates::protocol::resolve_directory_url(false, db.state.config.acme_directory_url.as_deref());
    db.client.execute("INSERT INTO acme_accounts(id,email,directory_url,account_key_pem) VALUES('a','owner@example.test',$1,'account-key')", &[&directory]).await.unwrap();
    // Not deferred: the insert itself fails. The sequence keeps its value after the rollback.
    db.client.batch_execute(r#"
        INSERT INTO certificates(id,domains,status,challenge_type,dns_order)
        VALUES('c','["example.test"]','awaiting-dns','dns-01','{"order":{"url":"https://ca.test/1"},"records":[]}');
        CREATE SEQUENCE inserts_refused;
        CREATE FUNCTION refuse_submit() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM nextval('inserts_refused'); RAISE EXCEPTION 'fixture'; END $$;
        CREATE TRIGGER refuse_submit AFTER INSERT ON certificate_jobs
        FOR EACH ROW EXECUTE FUNCTION refuse_submit();
    "#).await.unwrap();
    // The second round is the control: the same request without the fault is queued.
    for refused in [true, false] {
        if !refused {
            db.client.batch_execute("DROP TRIGGER refuse_submit ON certificate_jobs").await.unwrap();
        }
        let response = nwui_api::server::router(db.state.clone()).oneshot(Request::builder()
            .method("POST").uri("/api/ui/v1/forms/certificates.submitDnsChallengeAction")
            .header("host", "admin.example.test").header("origin", "http://admin.example.test")
            .header("cookie", cookie()).header("content-type", "application/x-www-form-urlencoded")
            .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000))))
            .body(Body::from("id=c&_apiArgs=%5B%5D")).unwrap()).await.unwrap();
        let status = response.status();
        let result = body(response).await;
        assert!(db.client.query_one("SELECT is_called FROM inserts_refused", &[]).await.unwrap().get::<_, bool>(0), "{result}");
        if refused {
            assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{result}");
            assert_eq!(result["error"]["code"], "service_unavailable", "{result}");
            assert!(result.get("refresh").is_none() && result.get("result").is_none(), "{result}");
        } else {
            assert_eq!(status, StatusCode::OK, "{result}");
            assert_eq!((&result["refresh"], &result["result"]["ok"]), (&json!(true), &json!(true)), "{result}");
        }
        let row = db.client.query_one(
            "SELECT (SELECT count(*) FROM certificate_jobs WHERE certificate_id='c'),
                    (SELECT count(*) FROM audit_logs WHERE target='c' AND action='cert:dns-submit'),
                    status::text,dns_order ? 'submittedAt' FROM certificates WHERE id='c'",
            &[],
        ).await.unwrap();
        let queued = i64::from(!refused);
        assert_eq!((row.get::<_, i64>(0), row.get::<_, i64>(1)), (queued, queued), "refused={refused}");
        assert_eq!((row.get::<_, &str>(2), row.get::<_, bool>(3)), (if refused { "awaiting-dns" } else { "issuing" }, !refused));
    }
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn busy_manual_replacement_is_saved_with_refresh_or_existing_node_apply_failure() {
    use nwui_api::publisher::protocol::OpResult;
    use nwui_api::publisher_client::{Client, fake::{Script, Server}};
    let mut db = auth_support::test_db().await;
    auth_support::insert_user(&db.client, auth_support::UserRow::default(), None).await;
    auth_support::gateway_issuer(&db.client).await;
    db.client.execute("INSERT INTO gateway_tokens(id,name,role,token_hash,created_by_user_id) VALUES('editor','editor','editor',$1,'q3-gateway-issuer')",&[&nwui_api::auth::token_digest("editor")]).await.unwrap();
    let publisher = Server::start([
        Script::Reply(OpResult::Busy),
        Script::Reply(OpResult::Busy),
        Script::Reply(OpResult::Unavailable),
        Script::CloseAfterRead,
        Script::Reply(OpResult::Unknown),
        Script::CloseAfterRead,
        Script::Reply(OpResult::Unknown),
        Script::Reply(OpResult::Failed { code: "publish_failed".into(), output: "nginx: [emerg] fixture\n".into() }),
        Script::Reply(OpResult::Failed { code: "publish_failed".into(), output: "nginx: [emerg] fixture\n".into() }),
        Script::Reply(OpResult::StaleMaterial),
    ]).await.unwrap();
    let mut runtime = nwui_api::state::RuntimeState::default();
    runtime.publisher = Client::socket_for_tests(publisher.path().into(), Default::default());
    db.state.runtime = std::sync::Arc::new(runtime);
    let app = nwui_api::app::with_request_context(
        nwui_api::certificates::routes::router().with_state(db.state.clone()), None,
    );
    let initial = rcgen::generate_simple_self_signed(vec!["initial.test".into()]).unwrap();
    let imported = app.clone().oneshot(node_request(&db.state, "POST", "/api/v1/certificates/import", "editor",
        json!({"certPem":initial.cert.pem(),"keyPem":initial.signing_key.serialize_pem()}))).await.unwrap();
    assert_eq!(imported.status(), StatusCode::CREATED);
    let id = body(imported).await["certificate"]["id"].as_str().unwrap().to_owned();
    let not_applied = "인증서는 저장됐지만 아직 nginx에 적용되지 않았습니다. 자동으로 다시 적용합니다.";
    let unconfirmed = "인증서는 저장됐지만 적용 결과를 확인하지 못했습니다. 자동으로 다시 확인합니다.";
    let rejected = "인증서는 저장됐지만 아직 nginx에 적용되지 않았습니다. 자동으로 다시 적용합니다.\nnginx: [emerg] fixture";
    for (index, (name, manual_form, message, future)) in [
        ("busy-local.test", true, not_applied, false),
        ("busy-node.test", false, not_applied, false),
        ("unavailable.test", false, not_applied, false),
        ("unconfirmed-local.test", true, unconfirmed, true),
        ("unconfirmed-node.test", false, unconfirmed, false),
        ("rejected-local.test", true, rejected, false),
        ("rejected-node.test", false, rejected, false),
        ("stale-node.test", false, not_applied, false),
    ].into_iter().enumerate() {
        let key = rcgen::KeyPair::generate().unwrap();
        let mut params = rcgen::CertificateParams::new(vec![name.into()]).unwrap();
        params.not_before = rcgen::date_time_ymd(if future { 2099 } else { 1999 }, 1, 1);
        params.not_after = rcgen::date_time_ymd(if future { 2100 } else { 2000 }, 1, 1);
        let cert = params.self_signed(&key).unwrap().pem();
        let key = key.serialize_pem();
        let request = if manual_form {
            let fields = url::form_urlencoded::Serializer::new(String::new())
                .append_pair("id", &id).append_pair("certPem", &cert).append_pair("keyPem", &key).finish();
            Request::builder().method("POST").uri("/api/ui/v1/forms/certificates.replaceCertificate")
                .header("host", "admin.example.test").header("origin", "http://admin.example.test")
                .header("cookie", cookie()).header("content-type", "application/x-www-form-urlencoded")
                .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000))))
                .body(Body::from(fields)).unwrap()
        } else {
            node_request(&db.state, "POST", &format!("/api/v1/certificates/{id}/replace"), "editor",
                json!({"certPem":cert,"keyPem":key}))
        };
        let response = app.clone().oneshot(request).await.unwrap();
        assert!(!response.headers().contains_key("retry-after"));
        let status = response.status();
        let response = body(response).await;
        let error = if manual_form {
            assert_eq!(status, StatusCode::OK);
            assert_eq!(response["refresh"], true);
            assert_eq!(response["result"]["ok"], false);
            assert!(response.get("redirectTo").is_none());
            &response["result"]["error"]
        } else {
            assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
            assert_eq!(response["error"]["code"], "apply_failed");
            &response["error"]["message"]
        };
        let warning = error.as_str().unwrap().strip_prefix(message).unwrap();
        if future {
            assert!(warning.starts_with(" 저장된 인증서는 "));
            assert!(warning.ends_with("부터 유효합니다."));
        } else {
            assert_eq!(warning, " 만료된 인증서가 저장되었습니다. 새 인증서로 교체하세요.");
        }
        let stored = nwui_api::certificates::store::get(&db.client, &id, false).await.unwrap();
        assert_eq!(stored.names(), [name]);
        assert_eq!(db.state.secrets.open(stored.key_pem.as_deref()).as_deref(), Some(key.trim()));
        assert_eq!(auth_support::audit_rows(&db.client, "cert:replace").await.len(), index + 1);
        // Only a refusal of nginx is a failure people hear of. Without an answer the worker tries
        // soon and what it meets counts.
        if name != "stale-node.test" {
            let refusals = index.saturating_sub(4) as i64;
            let job = db.client.query_one("SELECT j.deploy_pending,j.updated_at<=now(),j.error,c.last_error,(SELECT count(*) FROM notifications WHERE type='cert.renew_failed'),(SELECT count(*) FROM certificate_jobs WHERE state='cancelled' AND NOT deploy_pending AND payload_enc='') FROM certificate_jobs j JOIN certificates c ON c.id=j.certificate_id WHERE j.certificate_id=$1 AND j.state='cleanup'", &[&id]).await.unwrap();
            assert!(job.get::<_, bool>(0) && job.get::<_, bool>(1), "{name}");
            let error = (refusals > 0).then_some("인증서 적용 대기: nginx: [emerg] fixture");
            assert_eq!(job.get::<_, Option<&str>>(2).map(str::trim_end), error, "{name}");
            assert_eq!(job.get::<_, Option<&str>>(3).map(str::trim_end), error, "{name}");
            assert_eq!(job.get::<_, i64>(4), refusals, "{name}");
            assert_eq!(job.get::<_, i64>(5), index as i64, "each new file closes the job before: {name}");
        }
    }
    assert_eq!(publisher.requests.lock().await.iter().filter(|r|
        matches!(r.op, nwui_api::publisher::protocol::Op::DeployCertificate { .. })).count(), 8);
    let reminders = db.client.query_one("SELECT count(*) FROM notifications WHERE type='cert.replacement_due'", &[]).await.unwrap();
    assert_eq!(reminders.get::<_,i64>(0), 0);
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn failed_apply_after_pem_replace_returns_422_without_claiming_material_rollback() {
    if g13_support::isolated("failed_apply_after_pem_replace_returns_422_without_claiming_material_rollback").await {return;}
    use std::os::unix::fs::PermissionsExt;
    let temp = tempfile::tempdir().unwrap();
    let bin = temp.path().join("fake-nginx");
    std::fs::write(
        &bin,
        "#!/bin/sh\nexit 0\n",
    )
    .unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o700)).unwrap();
    let paths = [
        bin.to_string_lossy().to_string(),
        temp.path().join("conf").to_string_lossy().to_string(),
        temp.path().join("stream").to_string_lossy().to_string(),
        temp.path().join("certs").to_string_lossy().to_string(),
    ];
    let mut db = auth_support::test_db_with(&[
        ("NGINX_BIN", &paths[0]),
        ("NGINX_CONF_D", &paths[1]),
        ("NGINX_STREAM_D", &paths[2]),
        ("CERTS_DIR", &paths[3]),
    ])
    .await;
    g13_support::witness(&mut db.state);
    auth_support::gateway_issuer(&db.client).await;
    db.client.execute("INSERT INTO gateway_tokens(id,name,role,token_hash,created_by_user_id) VALUES('editor','editor','editor',$1,'q3-gateway-issuer')",&[&nwui_api::auth::token_digest("editor")]).await.unwrap();
    let app = nwui_api::app::with_request_context(
        nwui_api::certificates::routes::router().with_state(db.state.clone()),
        None,
    );
    let initial = rcgen::generate_simple_self_signed(vec!["example.com".into()]).unwrap();
    let imported = app
        .clone()
        .oneshot(node_request(
            &db.state,
            "POST",
            "/api/v1/certificates/import",
            "editor",
            json!({"certPem":initial.cert.pem(),"keyPem":initial.signing_key.serialize_pem()}),
        ))
        .await
        .unwrap();
    assert_eq!(imported.status(), StatusCode::CREATED);
    let id = body(imported).await["certificate"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    db.client.execute("INSERT INTO nginx_servers(id,server_name,listen,certificate_id,config) VALUES('s','example.com',8081,$1,$2)",&[&id,&json!({"proxyPass":"http://127.0.0.1:9000"})]).await.unwrap();
    // Saved-only linkage must not publish the server or write/reload live material.
    let saved_only = rcgen::generate_simple_self_signed(vec!["example.com".into()]).unwrap();
    let saved = app.clone().oneshot(node_request(
        &db.state, "POST", &format!("/api/v1/certificates/{id}/replace"), "editor",
        json!({"certPem":saved_only.cert.pem(),"keyPem":saved_only.signing_key.serialize_pem()}),
    )).await.unwrap();
    assert_eq!(saved.status(), StatusCode::OK);
    assert!(!db.state.config.nginx_conf_dir.join("server-s.conf").exists());
    assert!(!db.state.config.certs_dir.join(&id).exists());
    assert!(!temp.path().join(".fake-nginx-active-generation").exists());
    assert_eq!(db.client.query_one("SELECT count(*) FROM applied_config", &[]).await.unwrap().get::<_, i64>(0), 0);
    assert_eq!(db.client.query_one("SELECT count(*) FROM config_snapshots", &[]).await.unwrap().get::<_, i64>(0), 0);
    // Establish a real live consumer before injecting a deploy failure.
    let applied = g13_support::baseline(&db.state).await.unwrap();
    assert!(applied.ok, "{}", applied.output);
    assert!(db.state.config.nginx_conf_dir.join("server-s.conf").exists());
    let fault=temp.path().join("fail-deploy-once");std::fs::write(&fault,"armed").unwrap();
    std::fs::write(&bin,format!("#!/bin/sh\nif [ -f '{}' ]; then rm '{}'; echo 'fixture config rejected' >&2; exit 1; fi\nif [ \"$1\" = -T ]; then printf '# configuration file %s:\\n' '{}'; fi\nexit 0\n",fault.display(),fault.display(),db.state.config.nginx_main_conf.display())).unwrap();
    let mut params = rcgen::CertificateParams::new(vec!["www.example.com".into()]).unwrap();
    params.not_before = rcgen::date_time_ymd(1999, 1, 1);
    params.not_after = rcgen::date_time_ymd(2000, 1, 1);
    let key = rcgen::KeyPair::generate().unwrap();
    let material = params.self_signed(&key).unwrap();
    let replaced = app
        .oneshot(node_request(
            &db.state,
            "POST",
            &format!("/api/v1/certificates/{id}/replace"),
            "editor",
            json!({"certPem":material.pem(),"keyPem":key.serialize_pem()}),
        ))
        .await
        .unwrap();
    assert_eq!(replaced.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let failure = body(replaced).await;
    assert_eq!(failure["error"]["code"], "apply_failed");
    let message = failure["error"]["message"].as_str().unwrap();
    assert!(message.starts_with("인증서는 저장됐지만 아직 nginx에 적용되지 않았습니다. 자동으로 다시 적용합니다.\n"));
    assert!(message.contains("fixture config rejected"));
    assert!(message.contains("만료된 인증서가 저장되었습니다."));
    assert!(!message.contains("-----BEGIN"));
    assert_eq!(db.client.query_one("SELECT count(*) FROM notifications WHERE type='cert.replacement_due'",&[]).await.unwrap().get::<_,i64>(0),0);
    let stored = nwui_api::certificates::store::get(&db.client, &id, false)
        .await
        .unwrap();
    assert_eq!(stored.names(), ["www.example.com"]);
    assert!(
        db.state.secrets.open(stored.key_pem.as_deref()).as_deref()
            == Some(key.serialize_pem().trim())
    );
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn certificate_view_projection_matches_full_row_bytes() {
    let db = auth_support::test_db().await;
    for (staging, email) in [(false, "production@example.test"), (true, "staging@example.test")] {
        let directory = nwui_api::certificates::protocol::resolve_directory_url(staging, None);
        db.client.execute("INSERT INTO acme_accounts(id,directory_url,email,account_key_pem) VALUES($1,$2,$1,'account-secret')", &[&email, &directory]).await.unwrap();
    }
    db.client.batch_execute("INSERT INTO certificates(id,domains) VALUES('nulls','[]'),('empty-token','[\"empty.test\"]'); UPDATE certificates SET dns_provider_token_enc='' WHERE id='empty-token';").await.unwrap();
    db.client.execute("INSERT INTO certificates(id,domains,alias,status,source,staging,challenge_type,dns_provider,dns_provider_token_enc,dns_order,issued_at,expires_at,last_attempt_at,renewal_notice_sent_at,created_at,last_error,failure_count,issue_log,cert_pem,key_pem) VALUES('populated','[\"example.test\",\"www.example.test\"]','edge','issued','acme',true,'dns-01','cloudflare','sealed',$1,'2026-09-01T00:00:00.123Z','2026-12-01T00:00:00Z','2026-09-02T00:00:00Z','2026-09-03T00:00:00Z','2026-09-01T01:00:00Z','attempt failed',3,$2,'pem-secret','key-secret')",&[
        &json!({"records":[{"domain":"example.test","recordName":"_acme-challenge.example.test","recordValue":"txt","extra":"secret"}],"submittedAt":"2026-09-01T00:00:00Z","extra":"secret"}),
        &json!([{"at":"2026-09-01T00:00:00Z","level":"info","msg":"ready","extra":"secret"},{"at":"2026-09-02T00:00:00Z","level":"error","msg":"failed"}]),
    ]).await.unwrap();
    let reference = db.client.query("SELECT to_jsonb(c) FROM certificates c ORDER BY created_at DESC,id DESC", &[]).await.unwrap().into_iter().map(|row| {
        let raw: Value = row.get(0);
        views::certificate_view(&raw, Some(if raw["staging"] == true { "staging@example.test" } else { "production@example.test" }))
    }).collect::<Vec<_>>();
    assert_eq!(serde_json::to_vec(&views::list(&db.state).await.unwrap()).unwrap(), serde_json::to_vec(&reference).unwrap());
    let viewer = principal(nwui_api::contracts::Role::Viewer);
    let query = std::collections::BTreeMap::new();
    let items = reference.iter().map(|c| {
        let names = c["domains"].as_array().unwrap().iter().map(|v|v.as_str().unwrap()).collect::<Vec<_>>();
        json!({"id":c["id"],"domains":{"primary":names.first(),"all":names.join(", "),"extra":names.len().saturating_sub(1)},"alias":c["alias"],"status":c["status"],"source":c["source"],"staging":c["staging"],"issuedAt":c["issuedAt"],"expiresAt":c["expiresAt"],"linkedCount":0,"held":null,"applyRetry":null})
    }).collect::<Vec<_>>();
    assert_eq!(serde_json::to_vec(&views::view(&db.state, &(viewer).clone().into(),"/certificates",&query).await.unwrap().unwrap()).unwrap(), serde_json::to_vec(&json!({"data":{"items":items},"canWrite":false})).unwrap());
    for expected in &reference {
        let id = expected["id"].as_str().unwrap();
        let raw: Value = db.client.query_one("SELECT to_jsonb(c) FROM certificates c WHERE id=$1", &[&id]).await.unwrap().get(0);
        let (email, ca) = if raw["staging"] == true {
            ("staging@example.test", "staging")
        } else {
            ("production@example.test", "production")
        };
        let mut old_detail = views::certificate_view(&raw, Some(email));
        let recorded_at: chrono::DateTime<chrono::Utc> = db.client.query_one(
            "SELECT created_at FROM acme_accounts WHERE email=$1", &[&email],
        ).await.unwrap().get(0);
        old_detail["acmeAccount"] = json!({"email":email,"ca":ca,
            "recordedAt":recorded_at.to_rfc3339_opts(chrono::SecondsFormat::Millis,true)});
        assert_eq!(serde_json::to_vec(&views::detail(&db.state,id).await.unwrap()).unwrap(), serde_json::to_vec(&old_detail).unwrap());
        let mut data = old_detail.clone();
        // Only the browser gets these seven. No job or hold exists, and the one stored order was already submitted.
        data["renewalPhase"] = Value::Null;
        data["jobMode"] = Value::Null;
        data["stopTarget"] = Value::Null;
        data["restoreHolds"] = json!([]);
        data["txtCleanupFailing"] = json!(false);
        data["afterIssue"] = Value::Null;
        data["afterIssueMode"] = Value::Null;
        let names = old_detail["domains"].as_array().unwrap().iter().map(|v|v.as_str().unwrap()).collect::<Vec<_>>();
        data["domains"] = json!({"primary":names.first(),"all":names.join(", "),"extra":names.len().saturating_sub(1)});
        data["linkedServers"] = json!([]);
        data["dnsOrder"] = if id == "populated" { json!({"phase":"verifying"}) } else { Value::Null };
        data["issueLog"] = json!(old_detail["issueLog"].as_array().unwrap().iter().map(|r|json!({"at":r["at"].as_str().unwrap().replace('T'," ").chars().take(19).collect::<String>(),"level":r["level"],"msg":r["msg"]})).collect::<Vec<_>>());
        let actual = views::view(&db.state, &(viewer).clone().into(),&format!("/certificates/{id}"),&query).await.unwrap().unwrap();
        assert_eq!(serde_json::to_vec(&actual).unwrap(), serde_json::to_vec(&json!({"data":data,"canWrite":false,"uncovered":[]})).unwrap());
    }
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn certificate_views_need_no_pem_column_privileges() {
    let db = auth_support::test_db_with(&[("API_DB_POOL_SIZE", "1")]).await;
    db.client.batch_execute("INSERT INTO certificates(id,domains,cert_pem,key_pem) VALUES('c','[\"example.test\"]','pem-secret','key-secret')").await.unwrap();
    let role = format!("nwui_cert_view_{}", uuid::Uuid::new_v4().simple());
    // Derive the grant independently of VIEW_COLUMNS so an accidental whole-row read is rejected.
    let columns: String = db.client.query_one("SELECT string_agg(quote_ident(attname),',') FROM pg_attribute WHERE attrelid='certificates'::regclass AND attnum>0 AND NOT attisdropped AND attname NOT IN ('cert_pem','key_pem')",&[]).await.unwrap().get(0);
    db.client.batch_execute(&format!("CREATE ROLE {role} NOLOGIN; GRANT USAGE ON SCHEMA public TO {role}; GRANT SELECT ({columns}) ON certificates TO {role}; GRANT SELECT ON acme_accounts,nginx_servers TO {role}; GRANT SELECT (id,certificate_id,job_id,display_name,kind,step,released_at) ON certificate_restore_holds TO {role}")).await.unwrap();
    // The sealed job payload and a hold's TXT names stay out of reach, so a detail that reads them is rejected too.
    db.client.batch_execute(&format!("GRANT SELECT (id,certificate_id,mode,state,cancel_requested,deploy_pending,error,created_at) ON certificate_jobs TO {role}")).await.unwrap();
    {
        let client = db.state.db.get().await.unwrap();
        client.batch_execute(&format!("SET ROLE {role}")).await.unwrap();
    }
    let viewer = principal(nwui_api::contracts::Role::Viewer);
    let query = std::collections::BTreeMap::new();
    let list = views::list(&db.state).await;
    let detail = views::detail(&db.state,"c").await;
    let browser_list = views::view(&db.state, &(viewer).clone().into(),"/certificates",&query).await;
    let browser_detail = views::view(&db.state, &(viewer).clone().into(),"/certificates/c",&query).await;
    let (full_row_error, store_error) = {
        let client = db.state.db.get().await.unwrap();
        let full_row_error = client.query("SELECT to_jsonb(c) FROM certificates c",&[]).await.unwrap_err();
        let store_error = nwui_api::certificates::store::get(&**client,"c",false).await.err();
        client.batch_execute("RESET ROLE").await.unwrap();
        (full_row_error, store_error)
    };
    db.client.batch_execute(&format!("DROP OWNED BY {role}; DROP ROLE {role}")).await.unwrap();
    assert_eq!(full_row_error.code(), Some(&tokio_postgres::error::SqlState::INSUFFICIENT_PRIVILEGE));
    assert_eq!(store_error.expect("store::get still requires PEM column access").code,"service_unavailable");
    assert_eq!(list.unwrap().len(),1);
    assert_eq!(detail.unwrap()["id"],"c");
    assert!(browser_list.unwrap().is_some());
    assert!(browser_detail.unwrap().is_some());
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn every_reader_sees_a_held_certificate_and_only_an_admin_session_reaches_the_hold() {
    use base64::Engine as _;
    let db = auth_support::test_db().await;
    for (id, email, role) in [
        ("viewer", "viewer@example.test", "viewer"),
        ("editor", "editor@example.test", "editor"),
        ("admin", "admin@example.test", "admin"),
    ] {
        // A token works only for an owner with a second factor.
        auth_support::insert_user(&db.client, auth_support::UserRow { id, email, role, totp_enabled: true, ..Default::default() }, None).await;
    }
    let token = format!("nwu_u_{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode([7; 32]));
    db.client.execute("INSERT INTO access_tokens(id,name,kind,owner_user_id,token_hash,token_suffix,scopes) VALUES('pat','reader','user','editor',$1,'test','[\"config:read\"]')",
        &[&nwui_api::auth::token_digest(&token)]).await.unwrap();
    let hold = "0d6c6c1e-3c52-4a3e-9a55-6d1f8f0b7a11";
    db.client.batch_execute(&format!(r#"
        INSERT INTO certificates(id,domains,status) VALUES
            ('held','["held.test"]','issued'),('released','["released.test"]','issued'),('other','["other.test"]','issued');
        INSERT INTO certificate_jobs(id,certificate_id,kind,mode,state,payload_enc,actor)
            VALUES('held-job','held','http','renew','active','','{{}}');
        INSERT INTO certificate_restore_holds(id,certificate_id,job_id,display_name,kind,step,txt_names,released_at) VALUES
            ('{hold}','held','held-job','kept hold name','http','active','["_acme-challenge.kept.test"]',NULL),
            ('0d6c6c1e-3c52-4a3e-9a55-6d1f8f0b7a12','released',NULL,'old hold name','manual_dns','awaiting-dns','[]',now());
    "#)).await.unwrap();

    let app = nwui_api::server::router(db.state.clone());
    let send = |method: &str, path: &str, credential: &(&str, String), form: &'static str| {
        let request = Request::builder().method(method).uri(path)
            .header("host", "admin.example.test").header("origin", "http://admin.example.test")
            .header(credential.0, &credential.1)
            .header("content-type", "application/x-www-form-urlencoded")
            .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000))))
            .body(Body::from(form)).unwrap();
        app.clone().oneshot(request)
    };
    let viewer = ("cookie", cookie_for("viewer"));
    let editor = ("cookie", cookie_for("editor"));
    let admin = ("cookie", cookie_for("admin"));
    let bearer = ("authorization", format!("Bearer {token}"));

    // The state of the hold, and nothing that names it.
    for (reader, can_write) in [(&viewer, false), (&editor, true), (&admin, true), (&bearer, false)] {
        let response = send("GET", "/api/ui/v1/views?path=%2Fcertificates%2Fheld", reader, "").await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let view = body(response).await;
        assert_eq!(view["data"]["restoreHolds"], json!([{"kind":"http","mode":"renew","step":"active"}]));
        assert_eq!(view["canWrite"], can_write);
        let text = view.to_string();
        for private in [hold, "held-job", "kept hold name", "_acme-challenge.kept.test"] {
            assert!(!text.contains(private), "{private}");
        }
        for id in ["released", "other"] {
            let view = body(send("GET", &format!("/api/ui/v1/views?path=%2Fcertificates%2F{id}"), reader, "").await.unwrap()).await;
            assert_eq!(view["data"]["restoreHolds"], json!([]), "{id}");
        }
    }

    // A paired gateway and the edit form get no new key.
    assert!(views::detail(&db.state, "held").await.unwrap().get("restoreHolds").is_none());
    assert!(views::list(&db.state).await.unwrap().iter().all(|row| row.get("restoreHolds").is_none() && row.get("held").is_none()));
    let edit = views::view(&db.state, &principal(nwui_api::contracts::Role::Editor).into(), "/certificates/held/edit", &Default::default()).await.unwrap().unwrap();
    assert!(edit["certificate"].get("restoreHolds").is_none());

    // The list with its ids and both actions stay with an admin's session.
    let list = "/api/ui/v1/certificates/held/restore-holds";
    let actions = ["release", "restart"].map(|operation| format!("/api/ui/v1/admin/backups/restore/holds/{hold}/{operation}"));
    for reader in [&viewer, &editor, &bearer] {
        assert_eq!(send("GET", list, reader, "").await.unwrap().status(), StatusCode::FORBIDDEN);
        for path in &actions {
            assert_eq!(send("POST", path, reader, "").await.unwrap().status(), StatusCode::FORBIDDEN, "{path}");
        }
    }
    let response = send("GET", list, &admin, "").await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let rows = body(response).await;
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["id"], hold);
    assert_eq!(rows[0]["displayName"], "kept hold name");
    let renew = body(send("POST", "/api/ui/v1/forms/certificates.renewCertificate", &editor, "id=held&_apiArgs=%5B%5D").await.unwrap()).await;
    assert_eq!(renew["result"]["ok"], false);
    assert_eq!(renew["result"]["error"], "복원된 발급 작업을 먼저 검토하세요.");
    assert_eq!(db.client.query_one("SELECT count(*) FROM certificate_jobs WHERE certificate_id='held'", &[]).await.unwrap().get::<_, i64>(0), 1);

    // The page hides 「삭제」 from an editor while held. The API keeps accepting it, and the hold outlives the certificate.
    let removed = send("POST", "/api/ui/v1/forms/certificates.deleteCertificate", &editor, "id=held&_apiArgs=%5B%5D").await.unwrap();
    assert_eq!(removed.status(), StatusCode::OK);
    assert_eq!(body(removed).await["redirectTo"], "/certificates");
    let rows = body(send("GET", "/api/ui/v1/admin/backups/restore/holds", &admin, "").await.unwrap()).await;
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["certificateId"], "held");
    assert_eq!(rows[0]["orphan"], true);
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn the_gateways_own_list_marks_what_a_restore_holds_and_the_node_list_does_not() {
    let db = auth_support::test_db().await;
    db.client.batch_execute(r#"
        INSERT INTO certificates(id,domains,status) VALUES
            ('both','["a.test"]','issued'),('cleanup','["b.test"]','issued'),('failed','["c.test"]','failed'),
            ('first','["d.test"]','issuing'),('free','["e.test"]','issued'),('released','["f.test"]','issuing'),
            ('renew','["g.test"]','issued'),('running','["h.test"]','issuing'),('txt','["i.test"]','awaiting-dns');
        INSERT INTO certificate_restore_holds(id,certificate_id,display_name,kind,step,txt_names,released_at) VALUES
            ('00000000-0000-0000-0000-000000000001','both','kept','http','cleanup','[]',NULL),
            ('00000000-0000-0000-0000-000000000002','both','kept','manual_dns','issued','[]',NULL),
            ('00000000-0000-0000-0000-000000000003','cleanup','kept','http','cleanup','[]',NULL),
            ('00000000-0000-0000-0000-000000000004','cleanup','old','http','active','[]',now()),
            ('00000000-0000-0000-0000-000000000005','failed','kept','dns_auto','cleanup','[]',NULL),
            ('00000000-0000-0000-0000-000000000006','first','kept','http','queued','[]',NULL),
            ('00000000-0000-0000-0000-000000000007','released','old','http','active','[]',now()),
            ('00000000-0000-0000-0000-000000000008','renew','kept','http','active','[]',NULL),
            ('00000000-0000-0000-0000-000000000009','txt','kept','manual_dns','awaiting-dns','[]',NULL)
    "#).await.unwrap();
    let expected = [
        ("both", json!("renew")), ("cleanup", json!("cleanup")), ("failed", json!("first")), ("first", json!("first")),
        ("free", Value::Null), ("released", Value::Null), ("renew", json!("renew")), ("running", Value::Null), ("txt", json!("first")),
    ].into_iter().map(|(id, held)| (id.to_owned(), held)).collect::<std::collections::BTreeMap<_, _>>();
    // Everybody who may read the list sees the mark.
    for role in [nwui_api::contracts::Role::Viewer, nwui_api::contracts::Role::Editor, nwui_api::contracts::Role::Admin] {
        let view = views::view(&db.state, &principal(role).into(), "/certificates", &Default::default()).await.unwrap().unwrap();
        let marks = view["data"]["items"].as_array().unwrap().iter()
            .map(|item| (item["id"].as_str().unwrap().to_owned(), item["held"].clone())).collect::<std::collections::BTreeMap<_, _>>();
        assert_eq!(marks, expected);
    }
    let node = views::list(&db.state).await.unwrap();
    assert_eq!(node.len(), expected.len());
    assert!(node.iter().all(|row| row.get("held").is_none()));
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn details_show_the_shared_account_by_resolved_directory() {
    use nwui_api::certificates::service;
    use nwui_api::contracts::Actor;
    for (override_url, staging, expected_ca) in [
        (None, false, "production"),
        (None, true, "staging"),
        (Some("https://custom.example/directory"), false, "custom"),
    ] {
        let extras = override_url.map(|url| [("ACME_DIRECTORY_URL", url)]);
        let t = auth_support::test_db_with(extras.as_ref().map_or(&[], |items| &items[..])).await;
        let input = |name, email| service::parse_input(&json!({"domains":[name],"email":email,"staging":staging})).unwrap();
        let actor = Actor { id: None, label: Some("account-fixture".into()), ip: None, via: None };
        let first = service::create(&t.state, &input("one.example", "one@example.test"), &actor).await.unwrap();
        let first_view = views::detail(&t.state, &first).await.unwrap();
        assert_eq!(first_view["acmeAccount"]["email"], "one@example.test");
        assert_eq!(first_view["acmeAccount"]["ca"], expected_ca);
        let recorded_at = &first_view["acmeAccount"]["recordedAt"];
        assert!(chrono::DateTime::parse_from_rfc3339(recorded_at.as_str().unwrap()).is_ok());
        let expected_host = override_url.map(|_| json!("custom.example")).unwrap_or(Value::Null);
        assert_eq!(first_view["acmeAccount"]["directoryHost"], expected_host);

        service::create(&t.state, &input("two.example", "two@example.test"), &actor).await.unwrap();
        let shared = views::detail(&t.state, &first).await.unwrap();
        assert_eq!(shared["acmeAccount"]["recordedAt"], *recorded_at);
        assert_eq!(shared["acmeAccount"]["email"], "two@example.test");
        assert_eq!(shared["acmeEmail"], "two@example.test");
        assert!(!shared.to_string().contains("directory_url"));
        assert!(views::list(&t.state).await.unwrap().iter().all(|row| row.get("acmeAccount").is_none()));
        t.client.execute("UPDATE certificates SET source='manual' WHERE id=$1", &[&first]).await.unwrap();
        assert_eq!(views::detail(&t.state, &first).await.unwrap()["acmeAccount"], Value::Null);
        t.client.execute("UPDATE certificates SET source='acme' WHERE id=$1", &[&first]).await.unwrap();
        t.client.execute("DELETE FROM acme_accounts", &[]).await.unwrap();
        assert_eq!(views::detail(&t.state, &first).await.unwrap()["acmeAccount"], Value::Null);
    }
}
