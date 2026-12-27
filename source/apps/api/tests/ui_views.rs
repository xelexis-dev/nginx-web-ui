mod auth_support;
use auth_support::*;
use axum::{body::Body, extract::ConnectInfo, http::{Request, StatusCode}};
use nwui_api::auth::{principal::now_unix_ms, session};
use serde_json::json;
use tower::ServiceExt;

async fn request(db: &TestDb, path: &str, claims: Option<serde_json::Value>) -> axum::response::Response {
    let mut req = Request::builder().uri(path).header("host", "admin.example.test")
        .extension(ConnectInfo("127.0.0.1:45000".parse::<std::net::SocketAddr>().unwrap()));
    if let Some(claims) = claims {
        let token = session::encode(claims.as_object().unwrap(), SECRET, session::COOKIE_NAME_PLAIN, now_unix_ms()/1000, 3600).unwrap();
        req = req.header("cookie", format!("{}={token}", session::COOKIE_NAME_PLAIN));
    }
    nwui_api::server::router(db.state.clone()).oneshot(req.body(Body::empty()).unwrap()).await.unwrap()
}

#[tokio::test]
#[ignore = "real DB: NWUI_TEST_DATABASE_URL"]
async fn views_require_fresh_session_and_mfa_before_dispatch() {
    let db = test_db().await;
    insert_user(&db.client, UserRow::default(), None).await;
    let path = "/api/ui/v1/views?path=%2Freverse-proxy%2Fupstreams";
    assert_eq!(request(&db,path,None).await.status(),StatusCode::UNAUTHORIZED);
    let claims = json!({"id":"u1","sv":3,"requires2fa":true});
    assert_eq!(request(&db,path,Some(claims)).await.status(),StatusCode::FORBIDDEN);
    let claims = json!({"id":"u1","sv":3});
    let reply = request(&db,path,Some(claims.clone())).await;
    assert_eq!(reply.status(),StatusCode::OK);
    assert!(!reply.headers().contains_key("set-cookie"));
    let body: serde_json::Value = serde_json::from_slice(&axum::body::to_bytes(reply.into_body(),4096).await.unwrap()).unwrap();
    assert_eq!(body["upstreams"],json!([]));
    assert_eq!(body["canWrite"],true);
    db.client.execute("UPDATE users SET session_version=4", &[]).await.unwrap();
    assert_eq!(request(&db,path,Some(claims)).await.status(),StatusCode::UNAUTHORIZED);
}

#[tokio::test]
#[ignore = "real DB: NWUI_TEST_DATABASE_URL"]
async fn malformed_unknown_missing_and_read_only_views_are_distinct() {
    let db = test_db().await;
    insert_user(&db.client, UserRow{role:"viewer",..UserRow::default()}, None).await;
    let claims = json!({"id":"u1","sv":3});
    for (path, status) in [
        ("/api/ui/v1/views",400),
        ("/api/ui/v1/views?path=https%3A%2F%2Fevil.test",400),
        ("/api/ui/v1/views?path=%2Funknown",404),
        ("/api/ui/v1/views?path=%2Freverse-proxy%2Fupstreams%2Fmissing",404),
        ("/api/ui/v1/views?path=%2Freverse-proxy%2Fupstreams%2Fnew",403),
    ] { assert_eq!(request(&db,path,Some(claims.clone())).await.status().as_u16(),status,"{path}"); }
}

#[tokio::test]
#[ignore = "real PostgreSQL and a mock paired node"]
async fn paired_node_history_view_preserves_snapshot_and_comparison_states() {
    use axum::{Json, Router, extract::State, http::Uri, response::IntoResponse};
    use serde_json::Value;
    use std::{collections::{BTreeMap, VecDeque}, sync::{Arc, Mutex}, time::{Duration, Instant}};

    #[derive(Default)]
    struct Remote {
        calls: Vec<String>,
        responses: BTreeMap<String, Value>,
        next: BTreeMap<String, VecDeque<Option<Value>>>,
        delays: BTreeMap<String, Duration>,
    }
    let remote = Arc::new(Mutex::new(Remote::default()));
    let app = Router::new().fallback(
        |State(remote): State<Arc<Mutex<Remote>>>, uri: Uri| async move {
            let (response, delay) = {
                let mut remote = remote.lock().unwrap();
                let path = uri.path();
                remote.calls.push(path.to_owned());
                let next = remote.next.get_mut(path).and_then(VecDeque::pop_front);
                let response = next.unwrap_or_else(|| remote.responses.get(path).cloned());
                (response, remote.delays.get(path).copied())
            };
            if let Some(delay) = delay { tokio::time::sleep(delay).await; }
            let headers = [("x-node-version", "2.0.3")];
            match response {
                Some(value) => (headers, Json(value)).into_response(),
                None => (StatusCode::NOT_FOUND, headers, Json(json!({"error":{"code":"not_found"}}))).into_response(),
            }
        }
    ).with_state(remote.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let db = test_db().await;
    insert_user(&db.client, UserRow::default(), None).await;
    let sealed = db.state.secrets.seal("fixture-node-token").unwrap();
    db.client.execute(
        "INSERT INTO nodes(id,name,base_url,token_enc,token_role,instance_id,last_version)
         VALUES('n','Target',$1,$2,'editor','target-instance','2.0.3')",
        &[&address, &sealed],
    ).await.unwrap();
    let snapshot = |id, hour, address| json!({"snapshot":{
        "id":id,"createdAt":format!("2026-11-21T{hour:02}:00:00Z"),"label":"fixture",
        "actorId":"private-node-user",
        "data":{"upstreams":[{"id":"up","name":"backend","servers":[address],"version":"1"}],
                "servers":[],"streams":[]}
    }});
    let previous = snapshot("previous", 0, "192.0.2.1:8080");
    let current = snapshot("current", 1, "192.0.2.2:8080");
    let newer = snapshot("newer", 2, "192.0.2.3:8080");
    for row in [&previous, &current, &newer] {
        let row = &row["snapshot"];
        db.client.execute(
            "INSERT INTO config_snapshots(id,created_at,data,label) VALUES($1,$2::text::timestamptz,$3,'fixture')",
            &[&row["id"].as_str().unwrap(), &row["createdAt"].as_str().unwrap(), &row["data"]],
        ).await.unwrap();
    }
    let list_path = "/api/v1/history";
    let current_path = "/api/v1/history/current";
    let previous_path = "/api/v1/history/previous";
    let newer_path = "/api/v1/history/newer";
    let set_list = |ids: &[&str]| {
        remote.lock().unwrap().responses.insert(list_path.into(),
            json!({"snapshots":ids.iter().map(|id| json!({"id":id})).collect::<Vec<_>>()}));
    };
    remote.lock().unwrap().responses.extend([
        (current_path.into(), current.clone()),
        (previous_path.into(), previous.clone()),
        (newer_path.into(), newer),
    ]);

    let get = |path: &str| {
        let mut query = url::form_urlencoded::Serializer::new(String::new());
        query.append_pair("path", path);
        let uri = format!("/api/ui/v1/views?{}", query.finish());
        let db = &db;
        async move {
            let r = request(db, &uri, Some(json!({"id":"u1","sv":3}))).await;
            assert_eq!(r.status(), StatusCode::OK);
            let bytes = axum::body::to_bytes(r.into_body(), 2 << 20).await.unwrap();
            serde_json::from_slice::<Value>(&bytes).unwrap()
        }
    };
    let path = "/nodes/n/history/current";
    set_list(&["newer", "current", "previous"]);
    assert_eq!(get("/nodes/n/history").await["data"]["snapshots"].as_array().unwrap().len(), 3);
    assert_eq!(std::mem::take(&mut remote.lock().unwrap().calls), [list_path]);

    let local = get("/history/current").await;
    let node = get(path).await;
    let calls = std::mem::take(&mut remote.lock().unwrap().calls);
    assert_eq!(calls.len(), 3);
    assert!(calls[..2].contains(&current_path.to_owned()) && calls[..2].contains(&list_path.to_owned()));
    assert_eq!(calls[2], previous_path);
    assert_eq!(node["data"]["comparison"], "compared");
    assert_eq!(node["data"]["canRollback"], true);
    assert_eq!(node["data"]["diff"], local["diff"]);
    assert_eq!(node["data"]["diff"]["hasChanges"], true);
    assert_eq!(node["data"]["upstreams"], local["upstreams"]);
    assert_eq!(node["data"]["snapshot"], json!({"id":"current","label":"fixture"}));

    let doc: Value = serde_json::from_str(include_str!("../../../packages/contracts/openapi.json")).unwrap();
    let schema = json!({"$ref":"#/components/schemas/NodeHistoryDetailView","components":doc["components"]});
    let checker = jsonschema::draft202012::options().build(&schema).unwrap();
    assert!(checker.is_valid(&node), "{node}");

    let mut same = previous.clone();
    same["snapshot"]["data"] = current["snapshot"]["data"].clone();
    remote.lock().unwrap().responses.insert(previous_path.into(), same);
    assert_eq!(get(path).await["data"]["diff"]["hasChanges"], false);

    remote.lock().unwrap().responses.remove(previous_path);
    let missing_previous = get(path).await;
    assert_eq!(missing_previous["data"]["comparison"], "previous_deleted");
    assert_eq!(missing_previous["data"]["canRollback"], true);

    let newer_ids = (0..99).map(|i| format!("newer-{i}")).collect::<Vec<_>>();
    let mut ids = newer_ids.iter().map(String::as_str).collect::<Vec<_>>();
    ids.push("current");
    set_list(&ids);
    assert_eq!(get(path).await["data"]["comparison"], "outside_recent");
    set_list(&ids[..99]);
    let unexpected = "노드가 예상과 다른 응답을 보냈습니다.";
    let inconsistent = get(path).await;
    assert_eq!(inconsistent["nodeError"]["nodeErrorTitle"], unexpected);
    assert!(checker.is_valid(&inconsistent), "{inconsistent}");

    remote.lock().unwrap().next.insert(current_path.into(), [Some(current.clone()), None].into());
    let removed = get(path).await;
    assert_eq!(removed["nodeError"]["failure"]["kind"], "not_found");
    assert_eq!(removed["nodeError"]["subject"], "그 스냅샷을");

    remote.lock().unwrap().next.insert(list_path.into(), [
        Some(json!({"snapshots":[{"id":"newer"}]})),
        Some(json!({"snapshots":[{"id":"current"},{"id":"previous"}]})),
    ].into());
    remote.lock().unwrap().responses.insert(previous_path.into(), previous.clone());
    let reconciled = get(path).await;
    assert_eq!(reconciled["data"]["diff"], local["diff"]);
    assert!(checker.is_valid(&reconciled), "{reconciled}");

    set_list(&["current", "previous"]);
    for (snapshot_path, valid) in [(current_path, &current), (previous_path, &previous)] {
        for data in [Value::Null, json!({"servers":[null]}), json!({"upstreams":[{"id":"bad"}]})] {
            let mut invalid = valid.clone();
            invalid["snapshot"]["data"] = data;
            remote.lock().unwrap().responses.insert(snapshot_path.into(), invalid);
            let result = get(path).await;
            assert_eq!(result["nodeError"]["nodeErrorTitle"], unexpected);
            assert!(checker.is_valid(&result), "{result}");
        }
        remote.lock().unwrap().responses.insert(snapshot_path.into(), valid.clone());
    }
    let mut historical = previous.clone();
    historical["snapshot"]["data"].as_object_mut().unwrap().remove("streams");
    historical["snapshot"]["data"]["upstreams"][0].as_object_mut().unwrap().remove("version");
    remote.lock().unwrap().responses.insert(previous_path.into(), historical);
    let compared = get(path).await;
    assert_eq!(compared["data"]["diff"], local["diff"]);
    assert!(checker.is_valid(&compared), "{compared}");

    set_list(&["newer", "current"]);
    assert_eq!(get(path).await["data"]["comparison"], "first");

    db.client.execute("UPDATE nodes SET token_role='viewer' WHERE id='n'", &[]).await.unwrap();
    assert_eq!(get(path).await["data"]["canRollback"], false);

    db.client.batch_execute("BEGIN; SELECT id FROM nodes WHERE id='n' FOR NO KEY UPDATE").await.unwrap();
    let held = tokio::time::timeout(Duration::from_secs(1), get(path)).await;
    db.client.batch_execute("ROLLBACK").await.unwrap();
    assert_eq!(held.expect("metadata row must not block the detail")["ok"], true);

    let info_path = "/api/v1/info";
    db.client.execute("UPDATE nodes SET last_version=NULL WHERE id='n'", &[]).await.unwrap();
    {
        let mut remote = remote.lock().unwrap();
        remote.calls.clear();
        remote.responses.insert(info_path.into(), json!({"instanceId":"different-instance","semver":"2.0.3"}));
    }
    for path in ["/nodes/n/history/current", "/nodes/n/history"] {
        let failure = get(path).await;
        assert_eq!(failure["nodeError"]["nodeErrorTitle"], "노드의 버전 또는 식별 정보를 확인할 수 없습니다.");
        assert_eq!(std::mem::take(&mut remote.lock().unwrap().calls), [info_path]);
    }
    let version: Option<String> = db.client.query_one("SELECT last_version FROM nodes WHERE id='n'", &[]).await.unwrap().get(0);
    assert!(version.is_none());

    {
        let mut remote = remote.lock().unwrap();
        remote.responses.insert(info_path.into(), json!({"instanceId":"target-instance","semver":"2.0.3"}));
        remote.delays.extend([
            (info_path.into(), Duration::from_secs(2)),
            (current_path.into(), Duration::from_millis(9500)),
        ]);
    }
    let started = Instant::now();
    let timed_out = get(path).await;
    let elapsed = started.elapsed();
    assert_eq!(timed_out["nodeError"]["failure"]["kind"], "unreachable");
    assert!((Duration::from_secs(9)..Duration::from_secs(11)).contains(&elapsed), "{elapsed:?}");
    println!("node history shared deadline {elapsed:?}");
    remote.lock().unwrap().delays.clear();
    db.client.execute("UPDATE nodes SET last_version='2.0.3' WHERE id='n'", &[]).await.unwrap();

    let mut large = current.clone();
    large["snapshot"]["data"]["padding"] = json!("x".repeat(1024 * 1024));
    remote.lock().unwrap().responses.insert(current_path.into(), large);
    let oversize = get(path).await;
    assert_eq!(oversize["nodeError"]["nodeErrorTitle"], "스냅샷 응답이 1 MiB를 초과해 열 수 없습니다.");
    assert!(checker.is_valid(&oversize), "{oversize}");

    remote.lock().unwrap().responses.remove(current_path);
    let gone = get(path).await;
    assert_eq!(gone["nodeError"]["failure"]["kind"], "not_found");
    assert_eq!(gone["nodeError"]["subject"], "그 스냅샷을");
    assert_eq!(gone["nodeError"]["listHref"], "/nodes/n/history");
    assert!(checker.is_valid(&gone), "{gone}");

    server.abort();
    let _ = server.await;
    let unreachable = get(path).await;
    assert_eq!(unreachable["nodeError"]["failure"]["kind"], "unreachable");
    assert_eq!(unreachable["nodeError"]["retryHref"], path);
}

#[tokio::test]
#[ignore = "real DB: NWUI_TEST_DATABASE_URL"]
async fn reverse_proxy_list_echoes_only_applied_filters() {
    let db = test_db().await;
    insert_user(&db.client, UserRow::default(), None).await;
    db.client.batch_execute(
        "INSERT INTO nginx_servers(id,server_name,listen,config,enabled)
         VALUES('one','main.test WWW.test.',8080,'{}',false),('two','www.test',8081,'{}',true);"
    ).await.unwrap();
    let claims = json!({"id":"u1","sv":3});
    for (query, status, ids, echo) in [
        ("", 200, &["one", "two"][..], None),
        ("&serverName=www.test&port=8081", 200, &["two"], Some(json!({"serverName":"www.test","port":8081}))),
        ("&serverName=missing.test", 200, &[], Some(json!({"serverName":"missing.test"}))),
        ("&port=8080&port=8081", 400, &[], None),
    ] {
        let url = format!("/api/ui/v1/views?path=%2Freverse-proxy{query}");
        let reply = request(&db, &url, Some(claims.clone())).await;
        assert_eq!(reply.status(), status);
        let body:serde_json::Value = serde_json::from_slice(&axum::body::to_bytes(reply.into_body(), 1 << 20).await.unwrap()).unwrap();
        assert_eq!(body.get("filter"), echo.as_ref());
        if status == 200 {
            let mut actual = body["servers"].as_array().unwrap().iter().map(|r| r["id"].as_str().unwrap()).collect::<Vec<_>>();
            actual.sort_unstable();
            assert_eq!(actual, ids);
            assert!(body["pending"].is_object());
        } else {
            assert_eq!(body["error"]["code"], "invalid_query");
            assert!(body["error"]["fieldErrors"]["port"].is_string());
        }
    }
}

/// The Stream list names what holds a port from this answer. Servers and Streams have their own
/// maps, because one port can hold both.
#[tokio::test]
#[ignore = "real DB: NWUI_TEST_DATABASE_URL"]
async fn the_stream_list_tells_what_holds_each_port() {
    let db = test_db().await;
    insert_user(&db.client, UserRow{role:"viewer",..UserRow::default()}, None).await;
    db.client.batch_execute(
        "INSERT INTO nginx_servers(id,server_name,listen,config,enabled) VALUES('server','shop.example.com',8081,'{}',true);
         INSERT INTO nginx_streams(id,listen,protocol,proxy_pass)
         VALUES('tcp',8081,'tcp','192.0.2.10:5432'),('udp',15353,'udp','192.0.2.10:53');"
    ).await.unwrap();
    let reply = request(&db, "/api/ui/v1/views?path=%2Fstream", Some(json!({"id":"u1","sv":3}))).await;
    assert_eq!(reply.status(), StatusCode::OK);
    let body: serde_json::Value = serde_json::from_slice(&axum::body::to_bytes(reply.into_body(), 1 << 20).await.unwrap()).unwrap();
    let ports = &body["reservedPorts"];
    assert_eq!(ports["owners"]["80"], json!({"kind":"nginx"}));
    assert_eq!(ports["owners"][db.state.config.web_port.to_string()], json!({"kind":"admin"}));
    assert_eq!(ports["owners"]["8081"], json!({"kind":"server","name":"shop.example.com"}));
    assert_eq!(ports["streamOwners"], json!({"8081":{"kind":"stream","name":"192.0.2.10:5432"}}), "a UDP Stream holds no TCP port");

    let doc: serde_json::Value = serde_json::from_str(include_str!("../../../packages/contracts/openapi.json")).unwrap();
    let schema = json!({"$ref":"#/components/schemas/StreamListView","components":doc["components"]});
    let checker = jsonschema::draft202012::options().build(&schema).unwrap();
    assert!(checker.is_valid(&body), "{body}");
    let mut as_text = body.clone();
    as_text["reservedPorts"]["owners"]["8081"] = json!("리버스 프록시 shop.example.com");
    assert!(!checker.is_valid(&as_text), "a holder is an object, not a sentence");
}

#[tokio::test]
#[ignore = "real PostgreSQL and a temporary nginx access log"]
async fn recent_clients_uses_applied_server_name_and_ports_with_a_read_only_session() {
    use chrono::Utc;
    let directory = tempfile::tempdir().unwrap();
    let access_log = directory.path().join("access.log");
    let path = "/api/ui/v1/views?path=%2Freverse-proxy%2Fs%2Frecent-clients";
    let db = test_db_with(&[("NGINX_ACCESS_LOG", access_log.to_str().unwrap())]).await;
    insert_user(&db.client, UserRow { role: "viewer", ..UserRow::default() }, None).await;
    db.client.batch_execute(
        "INSERT INTO nginx_servers(id, server_name, listen) VALUES('s','saved.test',8080);
         INSERT INTO applied_config(id,data) VALUES ('current','{\"servers\":[
           {\"id\":\"s\",\"serverName\":\".applied.test\",\"listen\":80,\"enabled\":true}
         ]}');"
    ).await.unwrap();
    let stamp = Utc::now().format("%d/%b/%Y:%H:%M:%S %z");
    std::fs::write(&access_log, format!(
        "192.0.2.1 - - [{stamp}] \"GET / HTTP/2.0\" 200 48 \"-\" \"fixture\" \"other.test\" nv=1 rt=0.000 rid=00000000000000000000000000000000 sn=applied.test sp=80 peer=192.0.2.50 us=- uct=- urt=- ua=-\n"
    )).unwrap();

    assert_eq!(request(&db, path, None).await.status(), StatusCode::UNAUTHORIZED);
    let claims = json!({"id":"u1","sv":3});
    let response = request(&db, path, Some(claims.clone())).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let body = recent_body(response).await;
    assert_eq!(body["basis"], json!({"name":"applied.test","ports":[80]}));
    assert_eq!(body["savedBasis"], json!({"name":"saved.test","ports":[8080]}));
    assert_eq!(body["clients"][0]["address"], "192.0.2.1");
    assert_eq!(body["clients"][0]["peers"], json!(["192.0.2.50"]));
    let doc: serde_json::Value = serde_json::from_str(include_str!("../../../packages/contracts/openapi.json")).unwrap();
    let schema = json!({"$ref":"#/components/schemas/RecentClients","components":doc["components"]});
    let checker = jsonschema::draft202012::options().build(&schema).unwrap();
    assert!(checker.is_valid(&body), "{body}");

    db.client.execute("UPDATE applied_config SET data='{}',updated_at=now() WHERE id='current'", &[]).await.unwrap();
    let body = recent_body(request(&db, path, Some(claims)).await).await;
    assert_eq!(body["reason"], "not_found");
    assert_eq!(body["savedBasis"], json!({"name":"saved.test","ports":[8080]}));
    assert!(checker.is_valid(&body), "{body}");
}

async fn recent_body(response: axum::response::Response) -> serde_json::Value {
    assert_eq!(response.status(), StatusCode::OK);
    serde_json::from_slice(&axum::body::to_bytes(response.into_body(), 64 * 1024).await.unwrap()).unwrap()
}

#[tokio::test]
#[ignore = "real PostgreSQL and a mock paired node"]
async fn recent_clients_relays_only_to_supported_nodes_and_differentiates_missing_servers() {
    use axum::{Json, Router, extract::State, http::{HeaderMap, HeaderValue, Uri}, response::IntoResponse};
    use std::sync::{Arc, Mutex};
    struct Node {
        version: Option<&'static str>,
        server_present: bool,
        calls: Vec<String>,
    }
    let node = Arc::new(Mutex::new(Node { version: Some("2.2.1"), server_present: false, calls: vec![] }));
    let app = Router::new().fallback(
        |State(node): State<Arc<Mutex<Node>>>, uri: Uri, headers: HeaderMap| async move {
            assert_eq!(headers["x-gateway-version"], "2.3.0");
            assert_eq!(headers["authorization"], "Bearer fixture-only");
            let mut node = node.lock().unwrap();
            node.calls.push(uri.path().into());
            let mut headers = HeaderMap::new();
            if let Some(version) = node.version {
                headers.insert("x-node-version", HeaderValue::from_static(version));
            }
            let (status, body) = match uri.path() {
                "/api/v1/info" => (StatusCode::OK, json!({"instanceId":"target-instance","semver":node.version})),
                "/api/v1/servers/s/recent-clients"
                | "/api/v1/servers/s%3A%2F%252F%ED%95%9C/recent-clients" if node.server_present => (
                    StatusCode::OK,
                    json!({"basis":{"name":"node.test","ports":[443]},"savedBasis":null,"status":"unavailable","nodeVersion":null,"reason":"no_log"}),
                ),
                _ => (StatusCode::NOT_FOUND, json!({"error":{"code":"not_found"}})),
            };
            (status, headers, Json(body)).into_response()
        }
    ).with_state(node.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let mut db = test_db().await;
    db.state.node_http = nwui_api::nodes::client::NodeHttp::new("2.3.0", &db.state.config).unwrap();
    insert_user(&db.client, UserRow { role: "viewer", ..UserRow::default() }, None).await;
    let sealed = db.state.secrets.seal("fixture-only").unwrap();
    db.client.execute(
        "INSERT INTO nodes(id,name,base_url,token_enc,token_role,instance_id,last_version)
         VALUES('n','Target',$1,$2,'viewer','target-instance','2.2.1')",
        &[&address, &sealed],
    ).await.unwrap();
    let path = "/api/ui/v1/views?path=%2Fnodes%2Fn%2Freverse-proxy%2Fs%2Frecent-clients";
    let query = || async { recent_body(request(&db, path, Some(json!({"id":"u1","sv":3}))).await).await };
    let calls = || std::mem::take(&mut node.lock().unwrap().calls);
    assert_eq!(query().await["reason"], "node_too_old");
    assert_eq!(calls(), ["/api/v1/info"]);

    node.lock().unwrap().version = Some("2.3.0");
    assert_eq!(query().await["reason"], "not_found");
    assert_eq!(calls(), ["/api/v1/info", "/api/v1/servers/s/recent-clients"]);

    db.client.execute("UPDATE nodes SET last_version='2.3.0' WHERE id='n'", &[]).await.unwrap();
    node.lock().unwrap().server_present = true;
    assert_eq!(query().await["basis"]["name"], "node.test");
    assert_eq!(calls(), ["/api/v1/servers/s/recent-clients"]);

    // The views query encodes the pathname, which itself contains one encoded ID segment.
    let encoded_path = "/api/ui/v1/views?path=%2Fnodes%2Fn%2Freverse-proxy%2Fs%253A%252F%25252F%25ED%2595%259C%2Frecent-clients";
    let response = request(&db, encoded_path, Some(json!({"id":"u1","sv":3}))).await;
    assert_eq!(recent_body(response).await["basis"]["name"], "node.test");
    assert_eq!(calls(), ["/api/v1/servers/s%3A%2F%252F%ED%95%9C/recent-clients"]);

    let invalid_path = "/api/ui/v1/views?path=%2Fnodes%2Fn%2Freverse-proxy%2F%2500%2Frecent-clients";
    let response = request(&db, invalid_path, Some(json!({"id":"u1","sv":3}))).await;
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert!(calls().is_empty());

    node.lock().unwrap().server_present = false;
    node.lock().unwrap().version = Some("2.2.1");
    assert_eq!(query().await["reason"], "node_too_old");
    assert_eq!(calls(), ["/api/v1/servers/s/recent-clients"]);

    node.lock().unwrap().version = None;
    assert_eq!(query().await["reason"], "unreadable");
    assert_eq!(calls(), ["/api/v1/servers/s/recent-clients"]);
    server.abort();
}
