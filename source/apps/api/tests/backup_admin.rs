mod auth_support;

use axum::{
    Router,
    body::{Body, to_bytes},
    extract::ConnectInfo,
    http::{Request, StatusCode, header},
    response::Response,
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use nwui_api::{
    auth::{self, password, principal::now_unix_ms, session, totp},
    backup::keys,
    server,
};
use serde_json::{Value, json};
use std::net::SocketAddr;
use tower::ServiceExt;
use uuid::Uuid;

const BASE: &str = "/api/ui/v1/admin/backups";
const HOST: &str = "admin.example.test";
const ORIGIN: &str = "http://admin.example.test";
const PASSWORD: &str = "test-only password";
const RAW_KEY: &str = "9898989898989898989898989898989898989898989898989898989898989898";

fn cookie(id: &str) -> String {
    signed_cookie(json!({"id":id,"sv":3,"mfaVerified":true}))
}

fn signed_cookie(claims: Value) -> String {
    let token = session::encode(
        claims.as_object().unwrap(),
        auth_support::SECRET,
        session::COOKIE_NAME_PLAIN,
        now_unix_ms() / 1000,
        3600,
    )
    .unwrap();
    format!("{}={token}", session::COOKIE_NAME_PLAIN)
}

async fn call(
    app: &Router,
    method: &str,
    path: &str,
    cookie: &str,
    input: Option<Value>,
    auth: Option<&str>,
    origin: &str,
) -> Response {
    let mut request = Request::builder()
        .method(method)
        .uri(format!("{BASE}{path}"))
        .header(header::HOST, HOST)
        .header(header::COOKIE, cookie)
        .header(header::ORIGIN, origin)
        .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 4000))));
    if let Some(auth) = auth {
        request = request.header(header::AUTHORIZATION, auth);
    }
    let body = match input {
        Some(input) if path.ends_with("/download") => {
            request = request.header(header::CONTENT_TYPE, "application/x-www-form-urlencoded");
            Body::from(format!("proofId={}", input["proofId"].as_str().unwrap()))
        }
        Some(input) => {
            request = request.header(header::CONTENT_TYPE, "application/json");
            Body::from(input.to_string())
        }
        None => Body::empty(),
    };
    app.clone()
        .oneshot(request.body(body).unwrap())
        .await
        .unwrap()
}

async fn body(response: Response) -> Value {
    let bytes = to_bytes(response.into_body(), 64 * 1024).await.unwrap();
    serde_json::from_slice(&bytes).unwrap_or_else(|_| panic!("{}", String::from_utf8_lossy(&bytes)))
}

#[tokio::test]
#[ignore = "real PostgreSQL"]
async fn backup_proofs_and_key_export_are_single_use_session_bound_and_audited() {
    let db = auth_support::test_db().await;
    let hash = password::hash_password(PASSWORD).unwrap();
    for (id, role, hash, enrolled) in [
        ("admin", "admin", Some(hash.as_str()), false),
        ("totp-admin", "admin", Some(hash.as_str()), true),
        ("oidc", "admin", None, false),
        ("viewer", "viewer", None, false),
    ] {
        let email = format!("{id}@example.test");
        auth_support::insert_user(
            &db.client,
            auth_support::UserRow {
                id,
                email: &email,
                role,
                totp_enabled: enrolled,
                ..Default::default()
            },
            hash,
        )
        .await;
    }
    let secret = totp::generate_secret();
    db.client
        .execute(
            "UPDATE users SET totp_secret=$1 WHERE id='totp-admin'",
            &[&secret],
        )
        .await
        .unwrap();
    let key = uuid::Uuid::new_v4();
    let sealed = db.state.secrets.seal(RAW_KEY).unwrap();
    db.client
        .execute(
            "INSERT INTO backup_keys(id,sealed_key,is_current) VALUES($1,$2,true)",
            &[&key, &sealed],
        )
        .await
        .unwrap();
    let archive = uuid::Uuid::new_v4();
    db.client
        .execute(
            "INSERT INTO backup_catalog(id,file_name,kind,key_id,created_at,result,historical)
        VALUES($1,'historical-file.nwbk','scheduled',$2,now(),'verified',true)",
            &[&archive, &key],
        )
        .await
        .unwrap();

    let app = server::router(db.state.clone());
    let regular = cookie("admin");
    let second_session = cookie("admin");
    let enrolled = cookie("totp-admin");
    let oidc = cookie("oidc");
    let issue = json!({"method":"authenticator","currentPassword":PASSWORD,"command":{"action":"export","id":key}});
    let export = format!("/keys/{key}/export");
    let reveal = format!("{export}/reveal");
    let download = format!("{export}/download");
    let confirm = format!("{export}/confirm");

    for bearer in ["Bearer fixture-node", "Bearer fixture-gateway"] {
        assert_eq!(
            call(&app, "GET", "", &regular, None, Some(bearer), ORIGIN)
                .await
                .status(),
            StatusCode::FORBIDDEN
        );
    }
    let credential = format!("nwu_u_{}", URL_SAFE_NO_PAD.encode([7; 32]));
    db.client
        .execute(
            "INSERT INTO access_tokens(id,name,kind,owner_user_id,token_hash,token_suffix,scopes)
        VALUES('pat','backup test','user','admin',$1,'test','[\"user:manage\"]')",
            &[&auth::token_digest(&credential)],
        )
        .await
        .unwrap();
    assert_eq!(
        call(
            &app,
            "GET",
            "",
            &regular,
            None,
            Some(&format!("Bearer {credential}")),
            ORIGIN
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        call(&app, "GET", "", &cookie("viewer"), None, None, ORIGIN)
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    let relayed = format!("/api/v1/admin/backups");
    let request = Request::builder()
        .uri(relayed)
        .header(header::HOST, HOST)
        .header(header::COOKIE, &regular)
        .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 4000))))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(request).await.unwrap().status(),
        StatusCode::NOT_FOUND
    );
    let list = body(call(&app, "GET", "", &regular, None, None, ORIGIN).await).await;
    assert_eq!(list["archives"][0]["historical"], true);
    assert_eq!(list["archives"][0]["filePresent"], false);

    let refused = call(
        &app,
        "POST",
        "/proof",
        &oidc,
        Some(issue.clone()),
        None,
        ORIGIN,
    )
    .await;
    assert_eq!(refused.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        body(refused).await["error"]["code"],
        "backup_proof_unavailable"
    );
    for code in [Value::Null, json!("abcde-12345")] {
        let mut input = issue.clone();
        input["code"] = code;
        let response = call(&app, "POST", "/proof", &enrolled, Some(input), None, ORIGIN).await;
        assert!(!response.status().is_success());
        assert!(body(response).await["error"]["fieldErrors"]["code"].is_string());
    }
    // Every blank is named at once, and no blank counts as a wrong password or code.
    for _ in 0..=auth::throttle::MAX_FAILURES {
        let mut input = issue.clone();
        input["currentPassword"] = json!("");
        let response = call(&app, "POST", "/proof", &enrolled, Some(input), None, ORIGIN).await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        assert_eq!(
            body(response).await["error"]["fieldErrors"],
            json!({"code": "인증 앱의 6자리 코드를 입력하세요.", "currentPassword": "현재 비밀번호를 입력하세요."})
        );
    }
    // Nor does a code that is not complete: the right one below is still accepted.
    for _ in 0..=auth::throttle::MAX_FAILURES {
        let mut input = issue.clone();
        input["code"] = json!("123");
        let response = call(&app, "POST", "/proof", &enrolled, Some(input), None, ORIGIN).await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        assert_eq!(
            body(response).await["error"]["fieldErrors"],
            json!({"code": "코드가 올바르지 않습니다. 인증 앱의 6자리 코드를 다시 입력하세요."})
        );
    }
    let password_only = call(
        &app,
        "POST",
        "/proof",
        &regular,
        Some(issue.clone()),
        None,
        ORIGIN,
    )
    .await;
    assert_eq!(password_only.status(), StatusCode::OK);
    let expired = body(password_only).await;
    let expired_id = expired["id"]
        .as_str()
        .unwrap()
        .parse::<uuid::Uuid>()
        .unwrap();
    db.client
        .execute(
            "UPDATE backup_operation_proofs SET expires_at=now()-interval '1 second' WHERE id=$1",
            &[&expired_id],
        )
        .await
        .unwrap();
    let expired = call(
        &app,
        "POST",
        &reveal,
        &regular,
        Some(json!({"proofId":expired_id})),
        None,
        ORIGIN,
    )
    .await;
    assert_eq!(body(expired).await["error"]["code"], "backup_proof_expired");

    let code = totp::code_at(&totp::decode_secret(&secret).unwrap(), now_unix_ms() as u64);
    let mut issue_totp = issue.clone();
    issue_totp["code"] = json!(code);
    let response = call(
        &app,
        "POST",
        "/proof",
        &enrolled,
        Some(issue_totp.clone()),
        None,
        ORIGIN,
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    let proof = body(response).await;
    let used_step = call(
        &app,
        "POST",
        "/proof",
        &enrolled,
        Some(issue_totp),
        None,
        ORIGIN,
    )
    .await;
    assert!(!used_step.status().is_success());
    let input = json!({"proofId":proof["id"]});
    let refreshed = app
        .clone()
        .oneshot(
            Request::post("/api/ui/v1/session/refresh")
                .header(header::HOST, HOST)
                .header(header::ORIGIN, ORIGIN)
                .header(header::COOKIE, &enrolled)
                .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 4000))))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(refreshed.status(), StatusCode::OK);
    let enrolled = refreshed
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .map(|cookie| cookie.to_str().unwrap())
        .find(|cookie| cookie.starts_with("authjs.session-token="))
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned();
    let other_key = format!("/keys/{}/export/reveal", uuid::Uuid::new_v4());
    for (path, session) in [(&reveal, &second_session), (&other_key, &enrolled)] {
        assert_eq!(
            body(
                call(
                    &app,
                    "POST",
                    path,
                    session,
                    Some(input.clone()),
                    None,
                    ORIGIN
                )
                .await
            )
            .await["error"]["code"],
            "backup_proof_invalid"
        );
    }
    let rotate = call(
        &app,
        "POST",
        "/keys/rotate",
        &enrolled,
        Some(input.clone()),
        None,
        ORIGIN,
    )
    .await;
    assert_eq!(body(rotate).await["error"]["code"], "backup_proof_invalid");

    db.client.batch_execute("ALTER TABLE audit_logs ADD CONSTRAINT backup_export_refused CHECK (action <> 'backup.key.export')").await.unwrap();
    let fail_closed = call(
        &app,
        "POST",
        &reveal,
        &enrolled,
        Some(input.clone()),
        None,
        ORIGIN,
    )
    .await;
    let fail_closed = body(fail_closed).await;
    assert_eq!(fail_closed["error"]["code"], "backup_export_failed");
    assert!(!fail_closed.to_string().contains(RAW_KEY));
    assert!(keys::list(&db.client).await.unwrap()[0].shown_at.is_none());
    db.client
        .batch_execute("ALTER TABLE audit_logs DROP CONSTRAINT backup_export_refused")
        .await
        .unwrap();

    let view = body(
        call(
            &app,
            "POST",
            &reveal,
            &enrolled,
            Some(input.clone()),
            None,
            ORIGIN,
        )
        .await,
    )
    .await;
    assert_eq!(view["text"], format!("{key}:{RAW_KEY}\n"));
    assert!(view["shownAt"].as_str().is_some());
    let repeat = body(
        call(
            &app,
            "POST",
            &reveal,
            &enrolled,
            Some(input.clone()),
            None,
            ORIGIN,
        )
        .await,
    )
    .await;
    assert_eq!(repeat["error"]["code"], "backup_proof_used");
    assert!(!repeat.to_string().contains(RAW_KEY));

    let csrf = call(
        &app,
        "POST",
        &download,
        &enrolled,
        Some(input.clone()),
        None,
        "http://elsewhere.example.test",
    )
    .await;
    assert_eq!(csrf.status(), StatusCode::FORBIDDEN);
    let native = call(
        &app,
        "POST",
        &download,
        &enrolled,
        Some(input.clone()),
        None,
        ORIGIN,
    )
    .await;
    assert_eq!(native.status(), StatusCode::OK);
    assert_eq!(native.headers()[header::CACHE_CONTROL], "no-store");
    assert_eq!(
        native.headers()[header::CONTENT_TYPE],
        "text/plain; charset=utf-8"
    );
    assert_eq!(
        native.headers()[header::CONTENT_DISPOSITION],
        format!("attachment; filename=\"nwui-backup-key-{key}.txt\"").as_str()
    );
    let status_path = format!("{export}/{}", proof["id"].as_str().unwrap());
    let status = body(call(&app, "GET", &status_path, &enrolled, None, None, ORIGIN).await).await;
    assert_eq!(status["downloaded"], true);
    assert!(status["downloadedAt"].as_str().is_some());
    assert_eq!(status["expiresAt"], view["expiresAt"]);
    assert_eq!(
        auth_support::audit_rows(&db.client, "backup.key.download")
            .await
            .len(),
        1
    );
    drop(native); // A cancelled browser download consumes its one allowance without saving the key.
    assert!(keys::list(&db.client).await.unwrap()[0].saved_at.is_none());
    let duplicate = body(
        call(
            &app,
            "POST",
            &download,
            &enrolled,
            Some(input.clone()),
            None,
            ORIGIN,
        )
        .await,
    )
    .await;
    assert_eq!(duplicate["error"]["code"], "backup_proof_used");
    assert!(!duplicate.to_string().contains(RAW_KEY));
    assert_eq!(
        auth_support::audit_rows(&db.client, "backup.key.export")
            .await
            .len(),
        1
    );

    let proof_id = proof["id"].as_str().unwrap().parse::<uuid::Uuid>().unwrap();
    db.client
        .execute(
            "UPDATE backup_operation_proofs SET expires_at=now()-interval '1 second',
             proved_at=now()-interval '30 minutes 1 second' WHERE id=$1",
            &[&proof_id],
        )
        .await
        .unwrap();
    let too_late = call(&app, "POST", &confirm, &enrolled, Some(input.clone()), None, ORIGIN).await;
    assert_eq!(body(too_late).await["error"]["code"], "backup_proof_expired");
    assert!(keys::list(&db.client).await.unwrap()[0].saved_at.is_none());
    db.client.execute(
        "UPDATE backup_operation_proofs SET proved_at=now()-interval '29 minutes 50 seconds' WHERE id=$1",
        &[&proof_id],
    ).await.unwrap();
    assert_eq!(
        call(&app, "POST", &confirm, &enrolled, Some(input), None, ORIGIN)
            .await
            .status(),
        StatusCode::OK
    );
    assert!(keys::list(&db.client).await.unwrap()[0].saved_at.is_some());
}

#[tokio::test]
#[ignore = "real PostgreSQL and Linux archive ownership"]
async fn streamed_archive_requires_fd_and_committed_audit() {
    use chrono::Utc;
    use nwui_api::backup::{
        files,
        format::{Header, Manifest, Writer},
    };
    use std::{
        fs::{OpenOptions, Permissions, read},
        os::{
            fd::AsRawFd,
            unix::{
                fs::{OpenOptionsExt, PermissionsExt},
                process::CommandExt,
            },
        },
        process::Command,
    };

    // Use an exec'd test process so assigning the product's inherited FD cannot clobber the harness.
    let marker = "NWUI_BACKUP_TEST_FD_DIR";
    let path = if let Some(path) = std::env::var_os(marker) {
        std::path::PathBuf::from(path)
    } else {
        if unsafe { libc::geteuid() } != 0 {
            return;
        }
        let temporary = tempfile::tempdir().unwrap();
        let dir = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY)
            .open(temporary.path())
            .unwrap();
        let fd = dir.as_raw_fd();
        let mut test = Command::new(std::env::current_exe().unwrap());
        test.args([
            "--ignored",
            "--exact",
            "streamed_archive_requires_fd_and_committed_audit",
        ])
        .env(marker, temporary.path())
        .env("NWUI_BACKUP_FD", "5");
        unsafe {
            test.pre_exec(move || {
                let target = files::BACKUP_FD;
                if libc::dup2(fd, target) < 0 || libc::fcntl(target, libc::F_SETFD, 0) < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        assert!(test.status().unwrap().success());
        return;
    };
    let fd = files::BACKUP_FD;
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    assert_ne!(flags & libc::O_DIRECTORY, 0);
    assert_eq!(flags & libc::O_ACCMODE, libc::O_RDONLY);

    let db = auth_support::test_db().await;
    let hash = password::hash_password(PASSWORD).unwrap();
    auth_support::insert_user(
        &db.client,
        auth_support::UserRow {
            id: "admin",
            role: "admin",
            ..Default::default()
        },
        Some(&hash),
    )
    .await;
    let id = uuid::Uuid::new_v4();
    let key_id = uuid::Uuid::new_v4();
    let key_material = [47; 32];
    let sealed = db.state.secrets.seal(&hex::encode(key_material)).unwrap();
    db.client.execute("INSERT INTO backup_keys(id,sealed_key,is_current) VALUES($1,$2,true)", &[&key_id, &sealed]).await.unwrap();

    let created_at = Utc::now();
    let header = Header {
        archive_id: id,
        key_id,
        created_at,
        size_bytes: 0,
    };
    let name = files::name(&header, files::Kind::Manual);
    let archive = path.join(&name);
    let file = OpenOptions::new()
        .create_new(true)
        .read(true)
        .write(true)
        .mode(0o640)
        .open(&archive)
        .unwrap();
    assert_eq!(unsafe { libc::fchown(file.as_raw_fd(), 0, 10001) }, 0);
    file.set_permissions(Permissions::from_mode(0o640)).unwrap();
    let manifest: Manifest = serde_json::from_value(json!({
        "productVersion":"2.3.0","productSha":"fixture","minReaderVersion":"2.3.0","architecture":"arm64",
        "pgMajor":17,"migrationJournal":[],"schemaSha256":"fixture","tableRowCounts":{},
        "sealedBrokenSha256":"fixture","sealedBrokenCounts":{},"runtimeSettings":{},
        "dumpSha256":"","keyBundleSha256":"","runtimeSettingsSha256":"","captured":[],"excluded":[]
    })).unwrap();
    let mut writer = Writer::new(file, header, &key_material).unwrap();
    writer.dump_chunk(&mut vec![37; 128 * 1024]).unwrap();
    let (file, header, _) = writer.finish(&[79; 32], manifest).unwrap();
    file.sync_all().unwrap();

    db.client
        .execute(
            "INSERT INTO backup_catalog(id,file_name,kind,key_id,created_at,verified_at,result)
        VALUES($1,$2,'manual',$3,$4,$4,'verified')",
            &[&id, &name, &key_id, &created_at],
        )
        .await
        .unwrap();
    let app = server::router(db.state.clone());
    let admin = cookie("admin");
    db.client.execute("UPDATE backup_settings SET enabled=false, retry_at=$1", &[&created_at]).await.unwrap();
    let detail = body(call(&app, "GET", &format!("/{id}"), &admin, None, None, ORIGIN).await).await;
    assert_eq!(detail["filePresent"], true);
    assert_eq!(detail["retryAt"], Value::Null);
    assert_eq!(detail["protection"], "newest");
    assert_eq!(detail["details"]["productVersion"], "2.3.0");
    assert!(detail["details"].get("runtimeSettings").is_none());
    let proof_for = |action| json!({"method":"authenticator","currentPassword":PASSWORD,"command":{"action":action,"id":id}});
    let proof = body(
        call(
            &app,
            "POST",
            "/proof",
            &admin,
            Some(proof_for("download")),
            None,
            ORIGIN,
        )
        .await,
    )
    .await;
    let input = json!({"proofId":proof["id"]});
    let download = format!("/{id}/download");
    db.client.batch_execute("ALTER TABLE audit_logs ADD CONSTRAINT backup_archive_refused CHECK (action <> 'backup.download')").await.unwrap();
    let response = call(
        &app,
        "POST",
        &download,
        &admin,
        Some(input.clone()),
        None,
        ORIGIN,
    )
    .await;
    assert!(!response.status().is_success());
    assert_eq!(body(response).await["error"]["code"], "service_unavailable");
    db.client
        .batch_execute("ALTER TABLE audit_logs DROP CONSTRAINT backup_archive_refused")
        .await
        .unwrap();

    let response = call(&app, "POST", &download, &admin, Some(input), None, ORIGIN).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    assert_eq!(
        response.headers()[header::CONTENT_LENGTH],
        header.size_bytes.to_string().as_str()
    );
    assert_eq!(
        auth_support::audit_rows(&db.client, "backup.download")
            .await
            .len(),
        1
    );
    assert_eq!(
        to_bytes(response.into_body(), 256 * 1024)
            .await
            .unwrap()
            .as_ref(),
        read(&archive).unwrap().as_slice()
    );

    let proof = body(
        call(
            &app,
            "POST",
            "/proof",
            &admin,
            Some(proof_for("delete")),
            None,
            ORIGIN,
        )
        .await,
    )
    .await;
    let submitted = call(
        &app,
        "POST",
        &format!("/{id}/delete"),
        &admin,
        Some(json!({"proofId":proof["id"]})),
        None,
        ORIGIN,
    )
    .await;
    assert_eq!(submitted.status(), StatusCode::ACCEPTED);
    let request = body(submitted).await["id"]
        .as_str()
        .unwrap()
        .parse::<uuid::Uuid>()
        .unwrap();
    db.client.execute("UPDATE backup_requests SET finished_at=now(),result='backup_delete_protected' WHERE id=$1", &[&request]).await.unwrap();
    let result = body(
        call(
            &app,
            "GET",
            &format!("/requests/{request}"),
            &admin,
            None,
            None,
            ORIGIN,
        )
        .await,
    )
    .await;
    assert_eq!(result["result"], "backup_delete_protected");
    let retry_at = Utc::now() + chrono::TimeDelta::minutes(42);
    db.client
        .execute(
            "UPDATE backup_requests SET result='backup_delete_rate_limited' WHERE id=$1",
            &[&request],
        )
        .await
        .unwrap();
    auth::audit::write(
        &db.client,
        &auth::audit::AuditEntry {
            action: "backup.delete.rate_limited".into(),
            target: Some(request.to_string()),
            after: Some(json!({"retryAt":retry_at})),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let result = body(
        call(
            &app,
            "GET",
            &format!("/requests/{request}"),
            &admin,
            None,
            None,
            ORIGIN,
        )
        .await,
    )
    .await;
    assert_eq!(result["result"], "backup_delete_rate_limited");
    assert_eq!(result["retryMinutes"], 42);
    assert!(archive.exists());
}

async fn proof(app: &Router, cookie: &str, command: Value) -> Value {
    let input = json!({"method":"authenticator","currentPassword":PASSWORD,"command":command});
    let response = call(app, "POST", "/proof", cookie, Some(input), None, ORIGIN).await;
    let status = response.status();
    let response = body(response).await;
    assert_eq!(status, StatusCode::OK, "{response}");
    response["id"].clone()
}

async fn session_request(
    app: &Router,
    method: &str,
    path: &str,
    cookie: &str,
    form: &str,
) -> Response {
    app.clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .header(header::HOST, HOST)
                .header(header::ORIGIN, ORIGIN)
                .header(header::COOKIE, cookie)
                .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 4000))))
                .body(Body::from(form.to_owned()))
                .unwrap(),
        )
        .await
        .unwrap()
}

fn issued_cookie(response: &Response) -> &str {
    response.headers().get_all(header::SET_COOKIE).iter()
        .map(|cookie| cookie.to_str().unwrap())
        .find(|cookie| cookie.starts_with("authjs.session-token="))
        .unwrap().split(';').next().unwrap()
}

#[tokio::test]
#[ignore = "real PostgreSQL"]
async fn an_open_key_rotation_answers_the_next_one_of_the_same_admin() {
    let (db, app, epoch) = restored_admin().await;
    let signed_in = |id: &str| signed_cookie(json!({"id":id,"sv":3,"sessionId":format!("{id}-session"),"restoreEpoch":epoch}));
    let (session, other) = (signed_in("u1"), signed_in("other-admin"));
    auth_support::insert_user(
        &db.client, auth_support::UserRow { id: "other-admin", email: "other@example.test", role: "admin", ..Default::default() },
        Some(&password::hash_password(PASSWORD).unwrap()),
    ).await;
    let command = || json!({"action":"rotate"});
    let rotate = async |cookie: &str, proof: Value| {
        let response = call(&app, "POST", "/keys/rotate", cookie, Some(json!({"proofId":proof})), None, ORIGIN).await;
        assert_eq!(response.status(), StatusCode::ACCEPTED);
        let answer = body(response).await;
        assert_eq!(answer.as_object().unwrap().len(), 1, "{answer}");
        answer["id"].as_str().unwrap().parse::<Uuid>().unwrap()
    };
    let recorded = async || -> (i64, i64) {
        let row = db.client.query_one("SELECT (SELECT count(*) FROM backup_requests WHERE kind='key_rotate'),
            (SELECT count(*) FROM audit_logs WHERE action='backup.request' AND after->>'kind'='key_rotate')", &[]).await.unwrap();
        (row.get(0), row.get(1))
    };

    // Two at the same moment, each with its own proof.
    let (one, two) = (proof(&app, &session, command()).await, proof(&app, &session, command()).await);
    let mut connection = db.state.db.get().await.unwrap();
    let held = connection.transaction().await.unwrap();
    held.query_one("SELECT id FROM users WHERE id='u1' FOR UPDATE", &[]).await.unwrap();
    let release = async {
        auth_support::wait_for_two_at_a_lock(&db, "").await;
        held.commit().await.unwrap();
    };
    let (first, second, ()) = tokio::join!(rotate(&session, one), rotate(&session, two), release);
    assert_eq!(first, second);
    assert_eq!(recorded().await, (1, 1));

    // Still the same request while the worker is at it.
    db.client.execute("UPDATE backup_requests SET started_at=now() WHERE id=$1", &[&first]).await.unwrap();
    assert_eq!(rotate(&session, proof(&app, &session, command()).await).await, first);
    assert_eq!(recorded().await, (1, 1));

    // Only its own admin can read a request, so another one gets a request of their own.
    let others = rotate(&other, proof(&app, &other, command()).await).await;
    assert_ne!(others, first);
    assert_eq!(recorded().await, (2, 2));

    // A finished request is not an answer any more.
    db.client.execute("UPDATE backup_requests SET finished_at=now(),result='ok' WHERE id=$1", &[&first]).await.unwrap();
    assert_ne!(rotate(&session, proof(&app, &session, command()).await).await, first);
    assert_eq!(recorded().await, (3, 3));
}

/// 「새 키 만들기」 follows the request it is answered with, so an open backup must not stand in for it.
#[tokio::test]
#[ignore = "real PostgreSQL"]
async fn an_open_request_of_another_kind_does_not_answer_a_key_rotation() {
    let (db, app, epoch) = restored_admin().await;
    let session = signed_cookie(json!({"id":"u1","sv":3,"sessionId":"u1-session","restoreEpoch":epoch}));
    // Older than the rotation and of the same admin, one that waits and one that runs of each kind.
    let mut open = Vec::new();
    for kind in ["create", "delete", "key_retire"] {
        for started in [None, Some("1 minute")] {
            let id = Uuid::new_v4();
            db.client.execute(
                "INSERT INTO backup_requests(id,kind,actor_id,created_at,started_at)
                 VALUES($1,$2,'u1',now()-interval '1 hour',now()-$3::text::interval)", &[&id, &kind, &started],
            ).await.unwrap();
            open.push(id);
        }
    }
    let proof = proof(&app, &session, json!({"action":"rotate"})).await;
    let response = call(&app, "POST", "/keys/rotate", &session, Some(json!({"proofId":proof})), None, ORIGIN).await;
    assert_eq!(response.status(), StatusCode::ACCEPTED);
    let id = body(response).await["id"].as_str().unwrap().parse::<Uuid>().unwrap();
    assert!(!open.contains(&id));
    let row = db.client.query_one("SELECT kind,actor_id,finished_at IS NULL FROM backup_requests WHERE id=$1", &[&id]).await.unwrap();
    assert_eq!((row.get::<_, &str>(0), row.get::<_, Option<&str>>(1), row.get::<_, bool>(2)), ("key_rotate", Some("u1"), true));
}

async fn restored_admin() -> (auth_support::TestDb, Router, Uuid) {
    let db = auth_support::test_db().await;
    auth_support::insert_user(
        &db.client, auth_support::UserRow { role: "admin", ..Default::default() },
        Some(&password::hash_password(PASSWORD).unwrap()),
    ).await;
    let epoch = Uuid::new_v4();
    db.client.execute("INSERT INTO app_settings(id,restore_epoch) VALUES('current',$1)", &[&epoch])
        .await.unwrap();
    let app = server::router(db.state.clone());
    (db, app, epoch)
}

#[tokio::test]
#[ignore = "real PostgreSQL"]
async fn proof_generation_follows_restore_epoch_and_credential_version() {
    let (db, app, first) = restored_admin().await;
    let key = Uuid::new_v4();
    let sealed = db.state.secrets.seal(RAW_KEY).unwrap();
    db.client.execute(
        "INSERT INTO backup_keys(id,sealed_key,is_current) VALUES($1,$2,true)", &[&key,&sealed],
    ).await.unwrap();
    let cookie = |epoch| signed_cookie(json!({
        "id":"u1","sv":3,"sessionId":"stable-fixture-id","restoreEpoch":epoch
    }));
    let command = json!({"action":"export","id":key});
    let old_proof = proof(&app, &cookie(first), command.clone()).await;
    let second = Uuid::new_v4();
    db.client.execute("UPDATE app_settings SET restore_epoch=$1 WHERE id='current'", &[&second])
        .await.unwrap();
    let current = cookie(second);
    let reveal = format!("/keys/{key}/export/reveal");
    let response = call(&app, "POST", &reveal, &current, Some(json!({"proofId":old_proof})), None, ORIGIN).await;
    assert_eq!(body(response).await["error"]["code"], "backup_proof_invalid", "same ID in a different epoch");

    let before_enrollment = proof(&app, &current, command).await;
    let status = format!("/keys/{key}/export/{}", before_enrollment.as_str().unwrap());
    let refresh = session_request(&app, "POST", "/api/ui/v1/session/refresh", &current, "").await;
    assert_eq!(refresh.status(), StatusCode::OK);
    let renewed = issued_cookie(&refresh);
    assert_eq!(call(&app, "GET", &status, renewed, None, None, ORIGIN).await.status(), StatusCode::OK);

    let pending = session_request(&app, "GET", "/api/ui/v1/account/2fa", renewed, "").await;
    let pending = body(pending).await;
    let secret = pending["pending"]["secret"].as_str().unwrap();
    let code = totp::code_at(&totp::decode_secret(secret).unwrap(), now_unix_ms() as u64);
    let enrollment = session_request(&app, "POST", "/api/ui/v1/forms/account.enableTwoFactor",
        renewed, &format!("secret={secret}&code={code}&currentPassword={PASSWORD}")).await;
    assert_eq!(enrollment.status(), StatusCode::OK);
    let reissued = issued_cookie(&enrollment);
    let (_, token) = reissued.split_once('=').unwrap();
    let claims = session::decode(token, &[auth_support::SECRET], session::COOKIE_NAME_PLAIN, now_unix_ms() / 1000).unwrap();
    assert_eq!(claims["sessionId"], "stable-fixture-id");
    assert_eq!(claims["sv"], 4);
    let response = call(&app, "GET", &status, reissued, None, None, ORIGIN).await;
    assert_eq!(body(response).await["error"]["code"], "backup_proof_invalid");
    let response = call(&app, "POST", &reveal, reissued, Some(json!({"proofId":before_enrollment})), None, ORIGIN).await;
    assert_eq!(body(response).await["error"]["code"], "backup_proof_invalid", "same ID after 2FA enrollment");
}

#[tokio::test]
#[ignore = "real PostgreSQL"]
async fn enabling_a_restored_schedule_requires_confirmation_and_fresh_proof() {
    let (db, app, epoch) = restored_admin().await;
    let first_key = Uuid::new_v4();
    let second_key = Uuid::new_v4();
    db.client.execute(
        "INSERT INTO backup_keys(id,sealed_key,is_current,shown_at,saved_at)
            VALUES($1,'fixture',true,now(),now()),($2,'fixture',false,now(),now())",
        &[&first_key,&second_key],
    ).await.unwrap();
    let admin = signed_cookie(json!({"id":"u1","sv":3,"restoreEpoch":epoch}));
    let command = |enabled| json!({"action":"settings","enabled":enabled,"localTime":"03:00","keepScheduled":7});
    let settings = |proof_id, enabled| json!({"proofId":proof_id,"enabled":enabled,"localTime":"03:00","keepScheduled":7});
    let confirmation = |key| json!({"epoch":epoch,"keyId":key,"location":"internal"});

    let response = call(&app, "GET", "/settings", &admin, None, None, ORIGIN).await;
    assert_eq!(body(response).await["restoreScheduleConfirmationRequired"], true);
    let proof_id = proof(&app, &admin, command(true)).await;
    let response = call(&app, "PUT", "/settings", &admin, Some(settings(proof_id.clone(), true)), None, ORIGIN).await;
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(body(response).await["error"]["code"], "restore_schedule_confirmation_required");

    let response = call(&app, "POST", "/restore/confirm-schedule", &admin, Some(confirmation(first_key)), None, ORIGIN).await;
    assert_eq!(response.status(), StatusCode::OK);
    let response = call(&app, "PUT", "/settings", &admin, Some(settings(json!(Uuid::new_v4()), true)), None, ORIGIN).await;
    assert_eq!(body(response).await["error"]["code"], "backup_proof_invalid");
    let response = call(&app, "PUT", "/settings", &admin, Some(settings(proof_id, true)), None, ORIGIN).await;
    assert_eq!(response.status(), StatusCode::OK);
    let result = body(response).await;
    assert_eq!(result["enabled"], true);
    assert_eq!(result["restoreScheduleConfirmationRequired"], false);

    let retry = chrono::Utc::now() + chrono::TimeDelta::minutes(20);
    db.client.execute("UPDATE backup_settings SET retry_at=$1", &[&retry]).await.unwrap();
    let response = call(&app, "GET", "/settings", &admin, None, None, ORIGIN).await;
    assert!(body(response).await["retryAt"].is_string());
    for enabled in [false, true] {
        let proof_id = proof(&app, &admin, command(enabled)).await;
        let response = call(&app, "PUT", "/settings", &admin, Some(settings(proof_id, enabled)), None, ORIGIN).await;
        assert_eq!(response.status(), StatusCode::OK);
        let result = body(response).await;
        assert_eq!(result["enabled"], enabled);
        assert_eq!(result["restoreScheduleConfirmationRequired"], false);
        assert_eq!(result["retryAt"], Value::Null);
        let response = call(&app, "GET", "/settings", &admin, None, None, ORIGIN).await;
        assert_eq!(body(response).await["retryAt"], Value::Null);
    }

    db.client.execute("UPDATE backup_keys SET is_current=false WHERE id=$1", &[&first_key]).await.unwrap();
    db.client.execute("UPDATE backup_keys SET is_current=true WHERE id=$1", &[&second_key]).await.unwrap();
    let response = call(&app, "POST", "/restore/confirm-schedule", &admin, Some(confirmation(second_key)), None, ORIGIN).await;
    assert_eq!(response.status(), StatusCode::OK);
    let response = call(&app, "GET", "/settings", &admin, None, None, ORIGIN).await;
    assert_eq!(body(response).await["enabled"], true);
}
