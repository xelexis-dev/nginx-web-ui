mod outbound_support;
use nwui_api::{contracts::FormInput, nodes::relay};
use serde_json::{Value, json};

fn product_version()->String {serde_json::from_str::<serde_json::Value>(include_str!("../../web/package.json")).unwrap()["version"].as_str().unwrap().to_owned()}

#[test]
fn command_registry_encodes_ids_keeps_secrets_out_of_audit_and_rejects_arbitrary_targets() {
    let mut form = FormInput::default();
    form.fields.insert("id".into(), vec!["a/b?x=1".into()]);
    form.fields
        .insert("certPem".into(), vec!["private cert".into()]);
    form.fields
        .insert("keyPem".into(), vec!["private key".into()]);
    let cmd = relay::command("node.replaceNodeCertificate", "node-1", &form).unwrap();
    assert_eq!(cmd.path, "/api/v1/certificates/a%2Fb%3Fx%3D1/replace");
    assert!(!cmd.detail.to_string().contains("private"));
    assert_eq!(cmd.body.unwrap()["keyPem"], "private key");
    assert!(relay::command("node.proxy", "node-1", &form).is_err());
    form.fields.insert("id".into(), vec!["..".into()]);
    assert!(relay::command("node.deleteNodeServer", "n", &form).is_err());
    form.args = vec!["node-1".into(), "https://attacker.test".into()];
    assert!(relay::command("node.applyNodeConfig", "node-1", &form).is_err());
    form.args[1] = "/nodes/node-1/stream".into();
    assert!(relay::command("node.applyNodeConfig", "node-1", &form).is_ok());
}

#[path = "auth_support/mod.rs"]
mod auth_support;
use axum::{
    Json, Router,
    body::Body,
    extract::{ConnectInfo, State},
    http::{Request, StatusCode},
    routing::post,
};
use std::{
    net::SocketAddr,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
};
use tower::ServiceExt;
fn cookie() -> String {
    let now = nwui_api::auth::principal::now_unix_ms() / 1000;
    let claims = json!({"id":"u1","sub":"u1","role":"admin","sv":3,"requires2fa":false});
    let token = nwui_api::auth::session::encode(
        claims.as_object().unwrap(),
        auth_support::SECRET,
        nwui_api::auth::session::COOKIE_NAME_PLAIN,
        now,
        3600,
    )
    .unwrap();
    format!("authjs.session-token={token}")
}
fn form_request(command: &str, fields: &[(&str, &str)]) -> Request<Body> {
    let mut body = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in fields {
        body.append_pair(k, v);
    }
    Request::builder()
        .method("POST")
        .uri(format!("/api/ui/v1/forms/{command}"))
        .header("host", "admin.example.test")
        .header("origin", "http://admin.example.test")
        .header("cookie", cookie())
        .header("content-type", "application/x-www-form-urlencoded")
        .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000))))
        .body(Body::from(body.finish()))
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
#[ignore = "requires NWUI_TEST_DATABASE_URL"]
async fn remote_write_uses_fresh_min_role_and_preserves_success_probe_on_malformed_payload() {
    let count = Arc::new(AtomicUsize::new(0));
    let upstream = Router::new()
        .route(
            "/api/v1/upstreams",
            post(|State(count): State<Arc<AtomicUsize>>| async move {
                count.fetch_add(1, Ordering::SeqCst);
                (
                    [("x-node-version", "1.17.0")],
                    Json(json!({"upstream":{"id":{}}})),
                )
            }),
        )
        .with_state(count.clone());
    let listener = tokio::net::TcpListener::bind((outbound_support::peer_ip(),0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let task = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    let db = auth_support::test_db().await;
    auth_support::insert_user(
        &db.client,
        auth_support::UserRow {
            role: "admin",
            ..Default::default()
        },
        None,
    )
    .await;
    let sealed = db.state.secrets.seal("remote-token").unwrap();
    db.client.execute("INSERT INTO nodes(id,name,base_url,token_enc,token_role,instance_id) VALUES('n','remote',$1,$2,'viewer','remote-instance')",&[&format!("http://{addr}"),&sealed]).await.unwrap();
    db.client.execute("UPDATE nodes SET last_version='1.17.0' WHERE id='n'",&[]).await.unwrap();
    let app =
        nwui_api::app::with_request_context(relay::router().with_state(db.state.clone()), None);
    let fields = [
        ("_apiArgs", r#"["n"]"#),
        ("name", "pool"),
        ("servers", "127.0.0.1:80"),
    ];
    let r = app
        .clone()
        .oneshot(form_request("node.createNodeUpstream", &fields))
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(
        body(r).await["result"]["nodeError"]["failure"]["kind"],
        "forbidden"
    );
    assert_eq!(count.load(Ordering::SeqCst), 0);
    db.client
        .execute("UPDATE nodes SET token_role='admin' WHERE id='n'", &[])
        .await
        .unwrap();
    db.client
        .execute("UPDATE users SET role='viewer' WHERE id='u1'", &[])
        .await
        .unwrap();
    let r = app
        .clone()
        .oneshot(form_request("node.createNodeUpstream", &fields))
        .await
        .unwrap();
    assert_eq!(
        body(r).await["result"]["nodeError"]["failure"]["kind"],
        "forbidden"
    );
    assert_eq!(count.load(Ordering::SeqCst), 0);
    db.client
        .execute("UPDATE users SET role='editor' WHERE id='u1'", &[])
        .await
        .unwrap();
    let r = app
        .oneshot(form_request("node.createNodeUpstream", &fields))
        .await
        .unwrap();
    let result = body(r).await;
    assert_eq!(
        result["result"]["nodeError"]["failure"]["kind"],
        "node_error"
    );
    assert_eq!(result["refresh"], true);
    assert_eq!(count.load(Ordering::SeqCst), 1);
    let node = nwui_api::nodes::service::get(&db.state, "n").await.unwrap();
    assert_eq!(node.last_status.as_deref(), Some("ok"));
    assert_eq!(
        auth_support::audit_rows(&db.client, "node:upstream:create")
            .await
            .len(),
        1
    );
    task.abort();
}

#[tokio::test]
async fn downstream_drop_closes_upstream_stream() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind((outbound_support::peer_ip(),0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let upstream = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut buf = [0u8; 4096];
        socket.read(&mut buf).await.unwrap();
        socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n").await.unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(3), socket.read(&mut buf))
            .await
            .unwrap()
            .unwrap()
    });
    let response = reqwest::get(format!("http://{address}")).await.unwrap();
    let (_shutdown, receiver) = tokio::sync::watch::channel(false);
    let body = relay::stream_body(response, receiver);
    drop(body);
    assert_eq!(upstream.await.unwrap(), 0);
}

#[tokio::test]
async fn shutdown_finishes_relay_and_server_with_connected_downstream() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let remote = tokio::net::TcpListener::bind((outbound_support::peer_ip(),0)).await.unwrap();
    let remote_addr = remote.local_addr().unwrap();
    let upstream = tokio::spawn(async move {
        let (mut socket, _) = remote.accept().await.unwrap();
        let mut buf = [0; 4096];
        socket.read(&mut buf).await.unwrap();
        socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n").await.unwrap();
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        socket.write_all(b"5\r\n:hi\n\n\r\n").await.unwrap();
        socket.read(&mut buf).await.unwrap()
    });
    let (shutdown, mut stopped) = tokio::sync::watch::channel(false);
    let relay_shutdown = shutdown.subscribe();
    let app = Router::new().route(
        "/",
        axum::routing::get(move || {
            let relay_shutdown = relay_shutdown.clone();
            async move {
                let response = reqwest::get(format!("http://{remote_addr}")).await.unwrap();
                relay::stream_body(response, relay_shutdown)
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind((outbound_support::peer_ip(),0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                stopped.wait_for(|v| *v).await.unwrap();
            })
            .await
            .unwrap();
    });
    let (mut downstream, first) = tokio::time::timeout(std::time::Duration::from_secs(1), async {
        let mut downstream = reqwest::get(format!("http://{addr}")).await.unwrap();
        let first = downstream.chunk().await.unwrap().unwrap();
        (downstream, first)
    }).await.expect("relay must send its own initial comment before the quiet node writes");
    assert_eq!(first.as_ref(), b": keepalive\n\n");
    let next = tokio::time::timeout(std::time::Duration::from_secs(3), downstream.chunk())
        .await.expect("the node chunk must follow the first comment").unwrap().unwrap();
    assert_eq!(next.as_ref(), b":hi\n\n");
    shutdown.send(true).unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(2), server)
        .await
        .expect("connected remote SSE must not block server shutdown")
        .unwrap();
    assert!(downstream.chunk().await.unwrap().is_none());
    assert_eq!(upstream.await.unwrap(), 0);
}

#[tokio::test]
async fn shutdown_closes_upstream_even_when_downstream_is_not_reading() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind((outbound_support::peer_ip(),0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let (ready, written) = tokio::sync::oneshot::channel();
    let upstream = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut buf = [0; 4096];
        socket.read(&mut buf).await.unwrap();
        socket
            .write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n")
            .await
            .unwrap();
        for _ in 0..8 {
            socket.write_all(b"1\r\na\r\n").await.unwrap();
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        ready.send(()).unwrap();
        socket.read(&mut buf).await.unwrap()
    });
    let response = reqwest::get(format!("http://{address}")).await.unwrap();
    let (shutdown, receiver) = tokio::sync::watch::channel(false);
    let body = relay::stream_body(response, receiver);
    written.await.unwrap();
    shutdown.send(true).unwrap();
    // Do not consume or drop the body: shutdown must interrupt the blocked send.
    assert_eq!(
        tokio::time::timeout(std::time::Duration::from_secs(2), upstream)
            .await
            .unwrap()
            .unwrap(),
        0
    );
    drop(body);
}

#[test]
fn only_config_apply_and_rollback_receive_the_three_hundred_second_reload_budget() {
    use std::time::Duration;
    let mut form=FormInput::default();
    form.fields.insert("id".into(),vec!["snapshot-1".into()]);
    form.args=vec!["n".into(),"/nodes/n/stream".into()];
    for id in ["node.applyNodeConfig","node.rollbackNodeSnapshot"] {
        assert_eq!(relay::command(id,"n",&form).unwrap().timeout,Duration::from_secs(300));
    }
    assert_eq!(relay::command("node.replaceNodeCertificate","n",&form).unwrap().timeout,Duration::from_secs(120));
    assert_eq!(relay::command("node.deleteNodeServer","n",&form).unwrap().timeout,Duration::from_secs(10));
}

#[test]
fn audit_concurrency_local_and_node_forms_forward_the_optional_version_exactly() {
    use nwui_api::control::resources::{self, Resource};
    for (kind, command) in [(Resource::Server,"node.updateNodeServer"), (Resource::Upstream,"node.updateNodeUpstream"), (Resource::Stream,"node.updateNodeStream")] {
        let mut form = FormInput::default();
        for (name, value) in [("id","row-1"),("name","backend"),("servers","127.0.0.1:9000"),("serverName","example.test"),("listen","19000"),("protocol","tcp"),("mode","direct"),("proxyPass","http://127.0.0.1:9000")] {
            form.fields.insert(name.into(), vec![value.into()]);
        }
        assert!(resources::form_body(kind, &form).unwrap().get("version").is_none());
        assert!(relay::command(command, "n", &form).unwrap().body.unwrap().get("version").is_none());
        form.fields.insert("version".into(), vec!["9007199254740993".into()]);
        assert_eq!(resources::form_body(kind, &form).unwrap()["version"], "9007199254740993");
        assert_eq!(relay::command(command, "n", &form).unwrap().body.unwrap()["version"], "9007199254740993");
    }
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn log_relay_accepts_headers_after_sixteen_seconds_but_times_out_before_twenty_one() {
    use axum::extract::Query;
    use http_body_util::BodyExt;
    use std::{collections::BTreeMap, time::Duration};

    let db = auth_support::test_db().await;
    auth_support::insert_user(&db.client, auth_support::UserRow::default(), None).await;
    let listener = tokio::net::TcpListener::bind((outbound_support::peer_ip(), 0))
        .await.unwrap();
    let addr = listener.local_addr().unwrap();
    let upstream = Router::new().route(
        "/api/v1/logs/stream",
        axum::routing::get(|Query(query): Query<BTreeMap<String, String>>| async move {
            let delay = match query["file"].as_str() {
                "access" => 16,
                "error" => 21,
                file => panic!("unexpected log file: {file}"),
            };
            tokio::time::sleep(Duration::from_secs(delay)).await;
            ([("content-type", "text/event-stream")], "data: old node\n\n")
        }),
    );
    let task = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    let sealed = db.state.secrets.seal("log-handshake-fixture").unwrap();
    db.client.execute(
        "INSERT INTO nodes(id,name,base_url,token_enc,token_role,instance_id,last_version) VALUES('quiet','remote',$1,$2,'admin','quiet-instance','2.0.0')",
        &[&format!("http://{addr}"), &sealed],
    ).await.unwrap();
    let router = nwui_api::app::with_request_context(relay::router().with_state(db.state.clone()), None);
    let request = |file| {
        router.clone().oneshot(Request::builder()
            .uri(format!("/api/nodes/quiet/logs/stream?file={file}"))
            .header("host", "admin.example.test")
            .header("cookie", cookie())
            .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000))))
            .body(Body::empty()).unwrap())
    };
    let (opened, timed_out) = tokio::time::timeout(Duration::from_secs(25), async {
        tokio::join!(request("access"), request("error"))
    }).await.expect("bounded relay handshake");
    task.abort();
    let mut opened = opened.unwrap();
    assert_eq!(opened.status(), StatusCode::OK);
    let first = opened.body_mut().frame().await.unwrap().unwrap().into_data().unwrap();
    assert_eq!(first.as_ref(), b": keepalive\n\n");
    let line = opened.body_mut().frame().await.unwrap().unwrap().into_data().unwrap();
    assert_eq!(line.as_ref(), b"data: old node\n\n");
    let timed_out = timed_out.unwrap();
    assert_eq!(timed_out.status(), StatusCode::BAD_GATEWAY);
    let error = body(timed_out).await;
    assert_eq!(error["error"]["code"], "unreachable");
    assert_eq!(error["error"]["message"], "노드 로그 연결 시간이 초과되었습니다.");
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn shutdown_cancels_a_log_relay_waiting_for_headers() {
    use std::time::Duration;
    use tokio::io::AsyncReadExt;

    let db = auth_support::test_db().await;
    auth_support::insert_user(&db.client, auth_support::UserRow::default(), None).await;
    let remote = tokio::net::TcpListener::bind((outbound_support::peer_ip(), 0)).await.unwrap();
    let remote_addr = remote.local_addr().unwrap();
    let (accepted, waiting) = tokio::sync::oneshot::channel();
    let upstream = tokio::spawn(async move {
        let (mut socket, _) = remote.accept().await.unwrap();
        let mut request = Vec::new();
        let mut chunk = [0; 1024];
        while !request.windows(4).any(|bytes| bytes == b"\r\n\r\n") {
            let read = socket.read(&mut chunk).await.unwrap();
            assert!(read > 0);
            request.extend_from_slice(&chunk[..read]);
            assert!(request.len() < 16 * 1024);
        }
        assert!(request.starts_with(b"GET /api/v1/logs/stream?file=access "));
        accepted.send(()).unwrap();
        socket.read(&mut [0_u8]).await.unwrap()
    });
    let sealed = db.state.secrets.seal("shutdown-stream-fixture").unwrap();
    db.client.execute(
        "INSERT INTO nodes(id,name,base_url,token_enc,token_role,instance_id,last_version) VALUES('quiet','remote',$1,$2,'admin','quiet-instance','2.0.0')",
        &[&format!("http://{remote_addr}"), &sealed],
    ).await.unwrap();

    let browser_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let browser_addr = browser_listener.local_addr().unwrap();
    let routes = nwui_api::server::router(db.state.clone());
    let (stop, stopping) = tokio::sync::oneshot::channel();
    let runtime = db.state.runtime.clone();
    let server = tokio::spawn(async move {
        nwui_api::server::serve(browser_listener, routes, async move {
            stopping.await.unwrap();
            runtime.shutdown.send_replace(true);
        }).await.unwrap();
    });
    let browser = tokio::spawn(async move {
        reqwest::Client::new().get(format!("http://{browser_addr}/api/nodes/quiet/logs/stream"))
            .header("host", "admin.example.test")
            .header("cookie", cookie())
            .send().await.unwrap()
    });

    tokio::time::timeout(Duration::from_secs(3), waiting)
        .await.expect("upstream should receive the request").unwrap();
    assert!(!browser.is_finished(), "upstream has sent no response headers");
    stop.send(()).unwrap();
    let (response, eof, drained) = tokio::time::timeout(Duration::from_secs(1), async {
        tokio::join!(browser, upstream, server)
    }).await.expect("shutdown must cancel the handshake and drain the server");
    let response = response.unwrap();
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_ne!(response.headers()["content-type"], "text/event-stream");
    assert_eq!(eof.unwrap(), 0);
    drained.unwrap();
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn audit_e6_s7_open_gateway_relay_ends_after_local_unpair() {
    use http_body_util::BodyExt;
    use tokio::io::{AsyncReadExt,AsyncWriteExt};
    use std::time::Duration;
    let db=auth_support::test_db().await;
    auth_support::insert_user(&db.client,auth_support::UserRow::default(),None).await;
    let listener=tokio::net::TcpListener::bind((outbound_support::peer_ip(),0)).await.unwrap();let addr=listener.local_addr().unwrap();let version=db.state.config.version.clone();
    let upstream=tokio::spawn(async move{let(mut socket,_)=listener.accept().await.unwrap();let mut request=Vec::new();let mut chunk=[0;4096];while !request.windows(4).any(|x|x==b"\r\n\r\n"){let n=socket.read(&mut chunk).await.unwrap();assert!(n>0);request.extend_from_slice(&chunk[..n]);assert!(request.len()<16*1024);}socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nX-Node-Version: {version}\r\nTransfer-Encoding: chunked\r\n\r\n5\r\n:hi\n\n\r\n").as_bytes()).await.unwrap();let mut byte=[0];socket.read(&mut byte).await.unwrap()});
    let sealed=db.state.secrets.seal("audit-e6-remote-token").unwrap();
    db.client.execute("INSERT INTO nodes(id,name,base_url,token_enc,token_role,instance_id) VALUES('s7','remote',$1,$2,'admin','s7-instance')",&[&format!("http://{addr}"),&sealed]).await.unwrap();
    db.client.execute("UPDATE nodes SET last_version='2.0.0' WHERE id='s7'",&[]).await.unwrap();
    let router=nwui_api::app::with_request_context(relay::router().with_state(db.state.clone()),None);
    let request=Request::builder().uri("/api/nodes/s7/logs/stream").header("host","admin.example.test").header("cookie",cookie()).extension(ConnectInfo(SocketAddr::from(([127,0,0,1],40000)))).body(Body::empty()).unwrap();
    let response=router.oneshot(request).await.unwrap();assert_eq!(response.status(),StatusCode::OK);let mut stream=response.into_body();
    auth_support::expect_log_source(&mut stream, b":hi\n\n").await;
    db.client.execute("DELETE FROM nodes WHERE id='s7'",&[]).await.unwrap();
    let ended=tokio::time::timeout(Duration::from_secs(35),async{while stream.frame().await.is_some(){}}).await.is_ok();
    drop(stream);db.state.runtime.shutdown.send_replace(true);
    assert_eq!(tokio::time::timeout(Duration::from_secs(2),upstream).await.unwrap().unwrap(),0);
    assert!(ended,"local unpair must terminate the relay even if the old upstream stays open");
}

#[test]
fn stale_form_protection_survives_resubmission_and_cross_tab_cache_refresh() {
    for command in ["node.updateNodeServer", "node.updateNodeStream", "node.updateNodeUpstream"] {
        let mut input=FormInput::default();
        input.fields.insert("nodeVersionFamily".into(),vec!["1.19".into()]);
        for previous in [Some("1.19.11"),Some("2.0.0"),Some("2.0.0")] {
            let failure=relay::check_form_version(command,&input,previous,Some("2.0.0")).unwrap_err();
            assert_eq!(serde_json::to_value(failure).unwrap()["kind"],"conflict");
        }
        input.fields.insert("nodeVersionFamily".into(),vec!["2.0".into()]);
        assert!(relay::check_form_version(command,&input,Some("1.19.11"),Some("2.0.0")).is_ok());
        input.fields.clear();
        assert!(relay::check_form_version(command,&input,Some("1.19.11"),Some("2.0.0")).is_err());
        assert!(relay::check_form_version(command,&input,Some("2.0.0"),Some("2.0.0")).is_ok());
    }
    let mut legacy=FormInput::default();
    legacy.fields.insert("nodeVersionFamily".into(),vec!["1.19".into()]);
    for command in ["node.toggleNodeServer","node.toggleNodeStream","node.deleteNodeServer","node.deleteNodeStream","node.deleteNodeUpstream","node.applyNodeConfig","node.rollbackNodeSnapshot","node.createNodeServer"] {
        assert!(relay::check_form_version(command,&legacy,Some("1.19.11"),Some("2.0.0")).is_ok(),"{command}");
    }
}

#[tokio::test]
#[ignore = "requires NWUI_TEST_DATABASE_URL"]
async fn first_actions_negotiate_before_sending_once_and_keep_stale_forms_blocked() {
    use axum::{http::HeaderMap, routing::get};
    let db=auth_support::test_db_with(&[("API_DB_POOL_SIZE","1")]).await;
    auth_support::insert_user(&db.client,auth_support::UserRow {role:"admin",..Default::default()},None).await;
    let version=Arc::new(std::sync::Mutex::new("1.19.11"));
    let observed=version.clone();
    let infos=Arc::new(AtomicUsize::new(0));let info_count=infos.clone();
    let writes=Arc::new(AtomicUsize::new(0));let count=writes.clone();
    let remote_db=db.state.clone();
    let wire_version=version.clone();
    let remote=Router::new()
        .route("/api/v1/info",get(move |headers:HeaderMap| {
            let version=*observed.lock().unwrap();let info_count=info_count.clone();
            async move {
                info_count.fetch_add(1,Ordering::SeqCst);
                assert_eq!(headers["authorization"],"Bearer paired-secret");
                assert_eq!(headers["x-gateway-version"],product_version());
                if version=="unauthorized" {return (StatusCode::UNAUTHORIZED,[("x-node-version","2.0.0")],Json(json!({})));}
                if version=="1.19.11" && headers["x-gateway-version"]!="1.19.11" {
                    return (StatusCode::CONFLICT,[("x-node-version",version)],Json(json!({"error":{"code":"version_mismatch"}})));
                }
                (StatusCode::OK,[("x-node-version",version)],Json(json!({"instanceId":"bound","semver":version})))
            }
        }))
        .fallback(move |request:Request<Body>| {
            let version=*wire_version.lock().unwrap();let count=count.clone();let state=remote_db.clone();
            async move {
                assert_ne!(version,"1.19.11","incompatible nodes must receive no writes");
                assert_eq!(request.headers()["x-gateway-version"].to_str().unwrap(),product_version());
                assert_eq!(service_version(&state).await,version,"persist before write, without holding the sole pool connection");
                if version=="2.0.0" && request.method()=="PATCH" {
                    let payload:Value=serde_json::from_slice(&axum::body::to_bytes(request.into_body(),1<<20).await.unwrap()).unwrap();
                    assert_eq!(payload["resolveAtRuntime"],true,"modern reload keeps 2.0 settings");
                }
                count.fetch_add(1,Ordering::SeqCst);
                ([("x-node-version",version)],Json(json!({"ok":true,"output":"ok","revoked":true,"upstream":{"id":"u"},"server":{"id":"s"},"stream":{"id":"s"}})))
            }
        });
    let listener=tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();let base=format!("http://{}",listener.local_addr().unwrap());
    let task=tokio::spawn(async move {axum::serve(listener,remote).await.unwrap()});
    let sealed=db.state.secrets.seal("paired-secret").unwrap();
    db.client.execute("INSERT INTO nodes(id,name,base_url,token_enc,token_role,instance_id) VALUES('n','remote',$1,$2,'admin','bound')",&[&base,&sealed]).await.unwrap();
    let router=nwui_api::app::with_request_context(relay::router().with_state(db.state.clone()),None);
    let common=[("_apiArgs",r#"["n"]"#),("id","s"),("name","pool"),("servers","127.0.0.1:9000"),("listen","19000"),("protocol","tcp"),("proxyPass","127.0.0.1:9000")];
    for remote_version in ["1.19.11","2.0.0","2.1.0"] {
        *version.lock().unwrap()=remote_version;
        for (command,args) in [("node.applyNodeConfig",r#"["n","/nodes/n/stream"]"#),("node.rollbackNodeSnapshot",r#"["n","snapshot"]"#),("node.updateNodeUpstream",r#"["n"]"#),("node.deleteNodeStream",r#"["n"]"#),("node.toggleNodeServer",r#"["n"]"#)] {
            db.client.execute("UPDATE nodes SET last_version=NULL WHERE id='n'",&[]).await.unwrap();
            let before=writes.load(Ordering::SeqCst);let probes=infos.load(Ordering::SeqCst);
            let mut fields=common.to_vec();fields[0].1=args;fields.push(("resolveAtRuntime","true"));
            let result=body(router.clone().oneshot(form_request(command,&fields)).await.unwrap()).await;
            if remote_version=="1.19.11" {
                let failure=result["result"].get("nodeError").map(|error|&error["failure"]).unwrap_or(&result["result"]);
                assert_eq!(failure["kind"],"version_mismatch","{command}: {result}");
                assert_eq!(writes.load(Ordering::SeqCst),before);
                assert!(nwui_api::nodes::service::get(&db.state,"n").await.unwrap().last_version.is_none());
            } else {
                assert_eq!(writes.load(Ordering::SeqCst),before+1,"{command}: {result}");
                assert_eq!(service_version(&db.state).await,remote_version);
            }
            assert_eq!(infos.load(Ordering::SeqCst),probes+1,"{command}: no 1.19 retry");
        }
    }
    // The cache is legacy, then the node upgrades. The old draft must remain blocked on every retry.
    *version.lock().unwrap()="2.0.0";
    db.client.execute("UPDATE nodes SET last_version='1.19.11' WHERE id='n'",&[]).await.unwrap();
    let mut fields=common.to_vec();fields.push(("nodeVersionFamily","1.19"));
    for _ in 0..3 {
        let before=writes.load(Ordering::SeqCst);
        let result=body(router.clone().oneshot(form_request("node.updateNodeUpstream",&fields)).await.unwrap()).await;
        assert_eq!(result["result"]["nodeError"]["failure"]["kind"],"conflict","{result}");
        assert_eq!(writes.load(Ordering::SeqCst),before);
        assert_eq!(service_version(&db.state).await,"2.0.0");
    }
    // A reloaded modern form proceeds, with no extra probe for a known modern cache.
    fields.last_mut().unwrap().1="2.0";fields.push(("resolveAtRuntime","true"));let probes=infos.load(Ordering::SeqCst);let before=writes.load(Ordering::SeqCst);
    router.clone().oneshot(form_request("node.updateNodeUpstream",&fields)).await.unwrap();
    assert_eq!(writes.load(Ordering::SeqCst),before+1);assert_eq!(infos.load(Ordering::SeqCst),probes);
    // Non-UI callers retain the transition conflict.
    fields.retain(|(name,_)| *name!="nodeVersionFamily");db.client.execute("UPDATE nodes SET last_version='1.19.11' WHERE id='n'",&[]).await.unwrap();
    let before=writes.load(Ordering::SeqCst);
    let result=body(router.clone().oneshot(form_request("node.updateNodeUpstream",&fields)).await.unwrap()).await;
    assert_eq!(result["result"]["nodeError"]["failure"]["kind"],"conflict");assert_eq!(writes.load(Ordering::SeqCst),before);
    for (command,args) in [("node.toggleNodeServer",r#"["n"]"#),("node.deleteNodeStream",r#"["n"]"#),("node.applyNodeConfig",r#"["n","/nodes/n/stream"]"#),("node.rollbackNodeSnapshot",r#"["n","snapshot"]"#)] {
        db.client.execute("UPDATE nodes SET last_version='1.19.11' WHERE id='n'",&[]).await.unwrap();
        let mut fields=common.to_vec();fields[0].1=args;fields.push(("nodeVersionFamily","1.19"));
        let before=writes.load(Ordering::SeqCst);
        router.clone().oneshot(form_request(command,&fields)).await.unwrap();
        assert_eq!(writes.load(Ordering::SeqCst),before+1,"{command} still sent after node upgrade");
    }
    *version.lock().unwrap()="unauthorized";
    db.client.execute("UPDATE nodes SET last_version=NULL WHERE id='n'",&[]).await.unwrap();
    let before=writes.load(Ordering::SeqCst);
    let result=body(router.clone().oneshot(form_request("node.updateNodeUpstream",&common)).await.unwrap()).await;
    assert_eq!(result["result"]["nodeError"]["failure"]["kind"],"unauthorized");assert_eq!(writes.load(Ordering::SeqCst),before);
    *version.lock().unwrap()="2.0.0";
    // Direct cancellation and remote unpair also prepare their registered target.
    db.client.execute("UPDATE nodes SET last_version=NULL WHERE id='n'",&[]).await.unwrap();
    let cancel=Request::builder().method("POST").uri("/api/nodes/n/certificates/c/cancel").header("host","admin.example.test").header("origin","http://admin.example.test").header("cookie",cookie()).extension(ConnectInfo(SocketAddr::from(([127,0,0,1],40000)))).body(Body::empty()).unwrap();
    let before=writes.load(Ordering::SeqCst);assert_eq!(router.oneshot(cancel).await.unwrap().status(),StatusCode::OK);assert_eq!(writes.load(Ordering::SeqCst),before+1);
    db.client.execute("UPDATE nodes SET last_version=NULL WHERE id='n'",&[]).await.unwrap();
    let before=writes.load(Ordering::SeqCst);
    assert!(!nwui_api::nodes::service::unpair_node(&db.state,"n",&nwui_api::contracts::Actor {via: None,id:None,label:Some("test".into()),ip:None}).await.unwrap());
    assert_eq!(writes.load(Ordering::SeqCst),before+1);
    task.abort();
}
async fn service_version(state:&nwui_api::state::AppState)->String {
    nwui_api::nodes::service::get(state,"n").await.unwrap().last_version.unwrap()
}

#[test]
fn node_form_rejects_an_unknown_version_family_before_egress() {
    let mut form=FormInput::default();
    form.fields.insert("nodeVersionFamily".into(),vec!["garbage".into()]);
    assert!(relay::command("node.applyNodeConfig","n",&form).is_err());
}

#[test]
fn http2_node_gate_refuses_unknown_and_old_and_strips_false_only() {
    for version in [None,Some("unknown"),Some("1.19.11"),Some("2.0.99")] {
        for name in ["node.createNodeServer","node.updateNodeServer"] {
            let mut on=json!({"tls":{"tlsOptions":{"http2":true,"sslProtocols":"modern"}}});
            let error=relay::check_http2_capability(name,Some(&mut on),version).unwrap_err();
            let value=serde_json::to_value(error).unwrap();assert_eq!(value["kind"],"conflict");assert!(value["fieldErrors"]["http2"].is_string());assert_eq!(on["tls"]["tlsOptions"]["http2"],true);
            let mut off=json!({"tls":{"tlsOptions":{"http2":false,"sslProtocols":"modern"}}});
            relay::check_http2_capability(name,Some(&mut off),version).unwrap();assert!(off["tls"]["tlsOptions"].get("http2").is_none());assert_eq!(off["tls"]["tlsOptions"]["sslProtocols"],"modern");
            let mut absent=json!({"tls":{}});relay::check_http2_capability(name,Some(&mut absent),version).unwrap();assert_eq!(absent,json!({"tls":{}}));
        }
    }
    for version in ["2.1.0","2.1.1","2.2.0"] {let mut on=json!({"tls":{"tlsOptions":{"http2":true}}});relay::check_http2_capability("node.createNodeServer",Some(&mut on),Some(version)).unwrap();assert_eq!(on["tls"]["tlsOptions"]["http2"],true);}
}

#[tokio::test]
#[ignore="requires NWUI_TEST_DATABASE_URL"]
async fn http2_writes_probe_in_this_request_and_gate_downgrades_and_upgrades() {
    use axum::routing::get;
    let mut db=auth_support::test_db().await;
    db.state.node_http=nwui_api::nodes::client::NodeHttp::new("2.1.0",&db.state.config).unwrap();
    auth_support::insert_user(&db.client,auth_support::UserRow{role:"admin",..Default::default()},None).await;
    let live=Arc::new(std::sync::Mutex::new("2.0.3"));let actual=live.clone();
    let probes=Arc::new(AtomicUsize::new(0));let seen_probes=probes.clone();
    let writes=Arc::new(AtomicUsize::new(0));let seen_writes=writes.clone();
    let sent=Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));let seen_bodies=sent.clone();
    let race=Arc::new(std::sync::atomic::AtomicBool::new(false));let raced=race.clone();
    let remote=Router::new().route("/api/v1/info",get(move || {
        let version=*actual.lock().unwrap();seen_probes.fetch_add(1,Ordering::SeqCst);
        async move {([("x-node-version",version)],Json(json!({"instanceId":"http2-bound","semver":version})))}
    })).route("/api/v1/servers",post(move |Json(value):Json<Value>| {
        seen_writes.fetch_add(1,Ordering::SeqCst);seen_bodies.lock().unwrap().push(value.clone());let changed=raced.load(Ordering::SeqCst);
        async move {([("x-node-version",if changed {"2.0.3"} else {"2.1.0"})],Json(if changed {json!({"server":{"id":"s","config":{}}})} else {json!({"server":{"id":"s","config":{"tlsOptions":value["tls"]["tlsOptions"]}}})}))}
    }));
    let listener=tokio::net::TcpListener::bind((outbound_support::peer_ip(),0)).await.unwrap();let address=listener.local_addr().unwrap();
    let task=tokio::spawn(async move {axum::serve(listener,remote).await.unwrap()});
    let token=db.state.secrets.seal("http2-paired-test").unwrap();
    db.client.execute("INSERT INTO nodes(id,name,base_url,token_enc,token_role,instance_id,last_version) VALUES('n','http2',$1,$2,'admin','http2-bound','2.1.0')",&[&format!("http://{address}"),&token]).await.unwrap();
    let app=nwui_api::app::with_request_context(relay::router().with_state(db.state.clone()),None);
    let mut fields=vec![("_apiArgs",r#"["n"]"#),("serverName","h2.test"),("listen","18080"),("mode","direct"),("proxyPass","http://127.0.0.1:9000"),("certificateId","cert"),("tlsOptions",r#"{"http2":true}"#)];
    let response=body(app.clone().oneshot(form_request("node.createNodeServer",&fields)).await.unwrap()).await;
    assert!(response["result"]["fieldErrors"]["http2"].is_string(),"{response}");assert_eq!(writes.load(Ordering::SeqCst),0);assert_eq!(probes.load(Ordering::SeqCst),1);
    *live.lock().unwrap()="2.1.0";
    let response=body(app.clone().oneshot(form_request("node.createNodeServer",&fields)).await.unwrap()).await;
    assert!(response["redirectTo"].is_string(),"{response}");assert_eq!(writes.load(Ordering::SeqCst),1);assert_eq!(probes.load(Ordering::SeqCst),2);assert_eq!(sent.lock().unwrap()[0]["tls"]["tlsOptions"]["http2"],true);
    // Another process may replace the node after the probe. Do not claim success.
    race.store(true,Ordering::SeqCst);
    let response=body(app.clone().oneshot(form_request("node.createNodeServer",&fields)).await.unwrap()).await;
    assert!(response["redirectTo"].is_null());assert!(response.to_string().contains("다른 설정이 저장되었을 수"));assert_eq!(writes.load(Ordering::SeqCst),2);
    *live.lock().unwrap()="2.0.3";race.store(false,Ordering::SeqCst);
    fields.last_mut().unwrap().1=r#"{"http2":false}"#;
    let before=probes.load(Ordering::SeqCst);
    let response=body(app.clone().oneshot(form_request("node.createNodeServer",&fields)).await.unwrap()).await;
    assert!(response["redirectTo"].is_string(),"{response}");assert_eq!(probes.load(Ordering::SeqCst),before);assert!(sent.lock().unwrap().last().unwrap()["tls"]["tlsOptions"].get("http2").is_none());
    *live.lock().unwrap()="unknown";fields.last_mut().unwrap().1=r#"{"http2":true}"#;
    db.client.execute("UPDATE nodes SET last_version=NULL WHERE id='n'",&[]).await.unwrap();
    let before=writes.load(Ordering::SeqCst);
    let response=body(app.oneshot(form_request("node.createNodeServer",&fields)).await.unwrap()).await;
    assert!(response["result"]["fieldErrors"]["http2"].is_string(),"{response}");assert_eq!(writes.load(Ordering::SeqCst),before);
    task.abort();
}

async fn plain_node_write_through_real_router(update:bool) {
    use axum::{extract::Request as AxumRequest,middleware::{from_fn,Next}};
    let mut gateway=auth_support::test_db().await;let mut node=auth_support::test_db().await;
    std::sync::Arc::make_mut(&mut node.state.config).version="2.1.0".into();
    gateway.state.node_http=nwui_api::nodes::client::NodeHttp::new("2.1.0",&gateway.state.config).unwrap();
    auth_support::insert_user(&gateway.client,auth_support::UserRow{role:"admin",..Default::default()},None).await;
    auth_support::gateway_issuer(&node.client).await;
    node.client.execute("INSERT INTO gateway_tokens(id,name,token_hash,role,created_by_user_id) VALUES('plain','plain',$1,'admin','q3-gateway-issuer')",&[&nwui_api::auth::token_digest("plain-node-fixture")]).await.unwrap();
    let server_id="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    if update {node.client.execute("INSERT INTO nginx_servers(id,server_name,listen,config) VALUES($1,'plain-before.test',18081,$2)",&[&server_id,&json!({"proxyPass":"http://127.0.0.1:9000"})]).await.unwrap();}
    let writes=Arc::new(AtomicUsize::new(0));let observed=writes.clone();
    let remote=nwui_api::server::router(node.state.clone()).layer(from_fn(move |request:AxumRequest,next:Next| {
        let observed=observed.clone();async move {
            let(parts,body)=request.into_parts();let bytes=axum::body::to_bytes(body,1<<20).await.unwrap();
            let payload:Value=serde_json::from_slice(&bytes).unwrap();
            assert_eq!(payload.get("tls"),Some(&Value::Null));assert_eq!(payload.get("certificateId"),Some(&Value::Null));
            observed.fetch_add(1,Ordering::SeqCst);
            next.run(axum::http::Request::from_parts(parts,Body::from(bytes))).await
        }
    }));
    let listener=tokio::net::TcpListener::bind((outbound_support::peer_ip(),0)).await.unwrap();let address=listener.local_addr().unwrap();
    let task=tokio::spawn(async move {axum::serve(listener,remote.into_make_service_with_connect_info::<SocketAddr>()).await.unwrap()});
    let sealed=gateway.state.secrets.seal("plain-node-fixture").unwrap();
    gateway.client.execute("INSERT INTO nodes(id,name,base_url,token_enc,token_role,instance_id,last_version) VALUES('n','plain',$1,$2,'admin','plain-instance','2.1.0')",&[&format!("http://{address}"),&sealed]).await.unwrap();
    let app=nwui_api::server::router(gateway.state.clone());
    let fields=[("_apiArgs",r#"["n"]"#),("id",server_id),("serverName","plain-node.test"),("listen","18080"),("mode","direct"),("proxyPass","http://127.0.0.1:9000")];
    let response=app.oneshot(form_request(if update {"node.updateNodeServer"} else {"node.createNodeServer"},&fields)).await.unwrap();
    assert_eq!(response.status(),200);let result=body(response).await;
    assert!(result["redirectTo"].is_string(),"plain server {update}: {result}");assert_eq!(writes.load(Ordering::SeqCst),1);
    let row=node.client.query_one("SELECT certificate_id,config FROM nginx_servers WHERE server_name='plain-node.test'",&[]).await.unwrap();
    assert!(row.get::<_,Option<String>>(0).is_none());let config:Value=row.get(1);assert!(config.get("tlsPort").is_none());assert!(config.get("tlsOptions").is_none());
    task.abort();
}
#[tokio::test]
#[ignore="requires NWUI_TEST_DATABASE_URL"]
async fn plain_node_create_accepts_null_tls() {plain_node_write_through_real_router(false).await;}
#[tokio::test]
#[ignore="requires NWUI_TEST_DATABASE_URL"]
async fn plain_node_update_accepts_null_tls() {plain_node_write_through_real_router(true).await;}

#[tokio::test]
#[ignore="requires NWUI_TEST_DATABASE_URL"]
async fn plain_local_browser_create_and_update_keep_tls_absent() {
    let db=auth_support::test_db().await;
    auth_support::insert_user(&db.client,auth_support::UserRow{role:"admin",..Default::default()},None).await;
    let app=nwui_api::server::router(db.state.clone());
    let mut fields=vec![("serverName","plain-local.test"),("listen","18080"),("mode","direct"),("proxyPass","http://127.0.0.1:9000")];
    let created=body(app.clone().oneshot(form_request("reverse-proxy.createServer",&fields)).await.unwrap()).await;
    assert!(created["redirectTo"].is_string(),"{created}");
    let row=db.client.query_one("SELECT id FROM nginx_servers WHERE server_name='plain-local.test'",&[]).await.unwrap();let id:String=row.get(0);
    fields.push(("id",&id));fields[0].1="plain-local-edited.test";
    let updated=body(app.oneshot(form_request("reverse-proxy.updateServer",&fields)).await.unwrap()).await;
    assert!(updated["redirectTo"].is_string(),"{updated}");
    let row=db.client.query_one("SELECT certificate_id,config FROM nginx_servers WHERE id=$1",&[&id]).await.unwrap();assert!(row.get::<_,Option<String>>(0).is_none());let config:Value=row.get(1);assert!(config.get("tlsOptions").is_none());assert!(config.get("tlsPort").is_none());
}

#[tokio::test]
#[ignore = "requires NWUI_TEST_DATABASE_URL"]
async fn patch_relay_probes_version_and_preserves_remote_codes() {
    use axum::routing::{get, patch};
    use std::sync::Mutex;

    let mut db = auth_support::test_db().await;
    db.state.node_http = nwui_api::nodes::client::NodeHttp::new("2.3.0", &db.state.config).unwrap();
    auth_support::insert_user(&db.client, auth_support::UserRow { role:"admin", ..Default::default() }, None).await;
    let live = Arc::new(Mutex::new("2.2.1"));
    let actual = live.clone();
    let writes = Arc::new(Mutex::new(Vec::<Value>::new()));
    let observed = writes.clone();
    let reply = Arc::new(Mutex::new((StatusCode::OK, "", "2.3.0")));
    let patch_reply = reply.clone();
    let remote = Router::new()
        .route("/api/v1/info", get(move || {
            let version = *actual.lock().unwrap();
            async move { ([("x-node-version",version)], Json(json!({"instanceId":"partial-node","semver":version}))) }
        }))
        .route("/api/v1/servers/app/fields", patch(move |Json(value): Json<Value>| {
            observed.lock().unwrap().push(value);
            let (status, code, version) = *patch_reply.lock().unwrap();
            async move {
                let payload = if status == StatusCode::OK {
                    json!({"server":{"id":"app","version":"13"}})
                } else {
                    json!({"error":{"code":code,"message":"node failure"}})
                };
                (status, [("x-node-version", version)], Json(payload))
            }
        }));
    let listener = tokio::net::TcpListener::bind((outbound_support::peer_ip(),0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let task = tokio::spawn(async move { axum::serve(listener, remote).await.unwrap() });
    let token = db.state.secrets.seal("patch-paired-test").unwrap();
    db.client.execute("INSERT INTO nodes(id,name,base_url,token_enc,token_role,instance_id,last_version)
          VALUES('n','patch',$1,$2,'admin','partial-node','2.3.0')",
        &[&format!("http://{address}"),&token]).await.unwrap();
    let app = nwui_api::app::with_request_context(relay::router().with_state(db.state.clone()), None);
    let fields = [("_apiArgs",r#"["n"]"#),("id","app"),("enabled","false"),("version","12"),("future","private-value")];
    let send = || app.clone().oneshot(form_request("node.patchNodeServer",&fields));

    let denied = body(send().await.unwrap()).await;
    assert_eq!(denied["result"]["code"], "conflict");
    assert!(denied["result"]["error"].as_str().unwrap().contains("2.3"));
    assert!(writes.lock().unwrap().is_empty());
    let version: String = db.client.query_one("SELECT last_version FROM nodes WHERE id='n'", &[]).await.unwrap().get(0);
    assert_eq!(version, "2.2.1");

    *live.lock().unwrap() = "2.3.0";
    let success = body(send().await.unwrap()).await;
    assert_eq!(success["result"], json!({"ok":true,"id":"app","version":"13","ignoredFields":["future"]}));
    assert_eq!(success["redirectTo"], "/nodes/n/reverse-proxy/app");
    assert_eq!(success["refresh"], true);
    assert_eq!(writes.lock().unwrap()[0], json!({"enabled":false,"version":"12"}));

    for (status, code, version, kind) in [
        (StatusCode::CONFLICT, "partial_update_unsafe", "2.3.0", "conflict"),
        (StatusCode::CONFLICT, "edit_conflict", "2.3.0", "conflict"),
        (StatusCode::SERVICE_UNAVAILABLE, "config_busy", "2.3.0", "conflict"),
        (StatusCode::NOT_FOUND, "not_found", "2.2.1", "not_found"),
    ] {
        *reply.lock().unwrap() = (status, code, version);
        let failure = body(send().await.unwrap()).await;
        assert_eq!(failure["result"]["code"], code);
        assert_eq!(failure["result"]["nodeError"]["failure"]["kind"], kind);
    }
    assert_eq!(writes.lock().unwrap().len(), 5);
    let status: String = db.client.query_one("SELECT last_status::text FROM nodes WHERE id='n'", &[]).await.unwrap().get(0);
    assert_eq!(status, "ok");
    task.abort();
}

#[tokio::test]
#[ignore = "requires NWUI_TEST_DATABASE_URL"]
async fn reverse_proxy_lookup_filters_existing_node_lists_and_rejects_truncation() {
    use axum::routing::get;
    use std::sync::atomic::AtomicBool;

    let db = auth_support::test_db().await;
    auth_support::insert_user(&db.client, auth_support::UserRow { role:"admin", ..Default::default() }, None).await;
    let truncated = Arc::new(AtomicBool::new(false));
    let send_partial = truncated.clone();
    let remote = Router::new()
        .route("/api/v1/servers", get(move |uri: axum::http::Uri| {
            assert!(uri.query().is_none());
            let status = if send_partial.load(Ordering::SeqCst) { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK };
            async move {
                (status, [("x-node-version", "2.2.1")], Json(json!({"servers":[
                    {"id":"matches","serverName":"app.test WWW.APP.TEST.","listen":8081,"enabled":false},
                    {"id":"other","serverName":"www.app.test","listen":8082,"enabled":true}
                ]})))
            }
        }))
        .route("/api/v1/upstreams", get(|| async { Json(json!({"upstreams":[]})) }))
        .route("/api/v1/pending", get(|| async { Json(json!({"count":2})) }));
    let listener = tokio::net::TcpListener::bind((outbound_support::peer_ip(),0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let task = tokio::spawn(async move { axum::serve(listener,remote).await.unwrap() });
    let token = db.state.secrets.seal("list-paired-test").unwrap();
    db.client.execute("INSERT INTO nodes(id,name,base_url,token_enc,token_role,instance_id,last_version)
        VALUES('n','list',$1,$2,'admin','list-node','2.2.1')", &[&format!("http://{address}"), &token]).await.unwrap();
    let app = nwui_api::server::router(db.state.clone());
    let send = || app.clone().oneshot(Request::builder()
        .uri("/api/ui/v1/views?path=%2Fnodes%2Fn%2Freverse-proxy&serverName=www.app.test&port=8081")
        .header("host","admin.example.test").header("cookie",cookie())
        .extension(ConnectInfo(SocketAddr::from(([127,0,0,1],40000))))
        .body(Body::empty()).unwrap());
    let success = body(send().await.unwrap()).await;
    assert_eq!(success["ok"], true);
    assert_eq!(success["filter"], json!({"serverName":"www.app.test","port":8081}));
    assert_eq!(success["data"]["servers"]["servers"], json!([
        {"id":"matches","serverName":"app.test WWW.APP.TEST.","listen":8081,"enabled":false}
    ]));
    assert_eq!(success["data"]["pending"]["count"], 2);

    truncated.store(true, Ordering::SeqCst);
    let failed = body(send().await.unwrap()).await;
    assert_eq!(failed["ok"], false);
    assert_eq!(failed["nodeError"]["failure"]["kind"], "node_error");
    assert!(failed.get("filter").is_none());
    assert!(failed.get("data").is_none());
    task.abort();
}

#[tokio::test]
#[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
async fn explicit_dns_skip_probes_first_and_never_sends_an_unflagged_write() {
    let mut db = auth_support::test_db().await;
    db.state.node_http = nwui_api::nodes::client::NodeHttp::new("2.3.0", &db.state.config).unwrap();
    auth_support::insert_user(&db.client, auth_support::UserRow { role:"admin", ..Default::default() }, None).await;
    let version = Arc::new(std::sync::Mutex::new("2.2.1"));
    let actual = version.clone();
    let probes = Arc::new(AtomicUsize::new(0));
    let observed = probes.clone();
    let writes = Arc::new(std::sync::Mutex::new(Vec::new()));
    let observed_writes = writes.clone();
    let remote = Router::new()
        .route("/api/v1/info", axum::routing::get(move || {
            let version = *actual.lock().unwrap();
            observed.fetch_add(1, Ordering::SeqCst);
            async move { ([("x-node-version", version)], Json(json!({"instanceId":"dns-bound","semver":version}))) }
        }))
        .route("/api/v1/certificates/c/retry", post(move |request: axum::extract::Request| {
            let writes = observed_writes.clone();
            async move {
                let raw = axum::body::to_bytes(request.into_body(), 1024).await.unwrap();
                writes.lock().unwrap().push(if raw.is_empty() { Value::Null } else { serde_json::from_slice(&raw).unwrap() });
                ([("x-node-version","2.3.0")], Json(json!({"retrying":true})))
            }
        }));
    let listener = tokio::net::TcpListener::bind((outbound_support::peer_ip(), 0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let task = tokio::spawn(async move { axum::serve(listener, remote).await.unwrap() });
    let token = db.state.secrets.seal("dns-relay-fixture").unwrap();
    db.client.execute("INSERT INTO nodes(id,name,base_url,token_enc,token_role,instance_id,last_version) VALUES('n','dns',$1,$2,'admin','dns-bound','2.2.1')",&[&format!("http://{address}"),&token]).await.unwrap();
    let app = nwui_api::app::with_request_context(relay::router().with_state(db.state.clone()), None);
    let fields = [("_apiArgs", r#"["n"]"#), ("id", "c"), ("skipDnsCheck", "true")];
    let response = body(app.clone().oneshot(form_request("node.retryNodeCertificate", &fields)).await.unwrap()).await;
    assert!(response.to_string().contains("건너뛰기 없이 다시 시도"), "{response}");
    assert!(writes.lock().unwrap().is_empty());

    *version.lock().unwrap() = "2.3.0";
    let response = body(app.clone().oneshot(form_request("node.retryNodeCertificate", &fields)).await.unwrap()).await;
    assert_eq!(response["result"]["ok"], true, "{response}");
    assert_eq!(*writes.lock().unwrap(), [json!({"skipDnsCheck":true})]);
    assert_eq!(probes.load(Ordering::SeqCst), 2);

    db.client.execute("UPDATE nodes SET last_version='2.2.1' WHERE id='n'", &[]).await.unwrap();
    app.oneshot(form_request("node.retryNodeCertificate", &fields[..2])).await.unwrap();
    assert_eq!(*writes.lock().unwrap(), [json!({"skipDnsCheck":true}), Value::Null]);
    assert_eq!(probes.load(Ordering::SeqCst), 2);
    task.abort();
}
