//! OIDC sign-in, linking and unlinking through the root boundary, on a real PostgreSQL database
//! with an in-process identity provider behind the `OidcTransport` seam.
//!
//!     NWUI_TEST_DATABASE_URL=postgres://user:pass@host:5432/postgres cargo test --test auth_oidc -- --include-ignored

mod auth_support;

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use auth_support::{TestDb, UserRow, audit_rows, ctx, insert_user, test_db};
use axum::Router;
use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{Request, StatusCode, header};
use base64::Engine as _;
use josekit::jws::{JwsHeader, RS256};
use josekit::jwt::{self, JwtPayload};
use nwui_api::auth::oidc::{self, BoxFuture, HttpReply, OidcTransport};
use nwui_api::admin::oauth as providers;
use nwui_api::auth::principal::{SessionPrincipal, now_unix_ms};
use nwui_api::auth::session;
use nwui_api::auth::throttle::MAX_IP_FAILURES;
use nwui_api::contracts::Role;
use serde_json::{Value, json};
use tower::ServiceExt as _;

const ISSUER: &str = "https://idp.test";
const START_SIGN_IN: &str = "/api/ui/v1/forms/login.oauthSignIn";
const START_LINK: &str = "/api/ui/v1/forms/account.startLink";
const LINKED: &str = "/account/linked-logins?linked=1";
const PASSWORD: &str = "FixturePassword1";
const LINK_FORM: &str = "providerId=kc&currentPassword=FixturePassword1";
const WAIT: Duration = Duration::from_secs(5);

struct Grant {
    sub: String,
    nonce: String,
    challenge: String,
    redirect_uri: String,
}

struct FakeIdp {
    signer: josekit::jws::alg::rsassa::RsassaJwsSigner,
    jwks: Vec<u8>,
    discovery: Mutex<Value>,
    discovery_calls: Mutex<usize>,
    email_verified: Mutex<Option<Value>>,
    grants: Mutex<HashMap<String, Grant>>,
    token_calls: Mutex<usize>,
    token_barrier: Mutex<Option<(Arc<tokio::sync::Notify>, Arc<tokio::sync::Notify>)>>,
}

impl FakeIdp {
    fn new() -> Arc<Self> {
        let pair = RS256.generate_key_pair(2048).unwrap();
        let mut private = pair.to_jwk_private_key();
        private.set_key_id("k1");
        let mut public = pair.to_jwk_public_key();
        public.set_key_id("k1");
        Arc::new(Self {
            signer: RS256.signer_from_jwk(&private).unwrap(),
            jwks: serde_json::to_vec(&json!({"keys": [serde_json::to_value(public.as_ref()).unwrap()]})).unwrap(),
            discovery: Mutex::new(json!({
                "issuer": ISSUER,
                "authorization_endpoint": "https://idp.test/auth?tenant=t1",
                "token_endpoint": "https://idp.test/token",
                "jwks_uri": "https://idp.test/jwks",
                "id_token_signing_alg_values_supported": ["RS256"],
            })),
            discovery_calls: Mutex::new(0),
            email_verified: Mutex::new(Some(json!(true))),
            grants: Mutex::new(HashMap::new()),
            token_calls: Mutex::new(0),
            token_barrier: Mutex::new(None),
        })
    }

    fn reply(status: u16, body: Value) -> Result<HttpReply, String> {
        Ok(HttpReply { status, body: serde_json::to_vec(&body).unwrap() })
    }
}

fn form_fields(body: &str) -> HashMap<String, String> {
    url::form_urlencoded::parse(body.as_bytes()).into_owned().collect()
}

impl OidcTransport for FakeIdp {
    fn get<'a>(&'a self, url: &'a str) -> BoxFuture<'a, Result<HttpReply, String>> {
        Box::pin(async move {
            match url {
                "https://idp.test/.well-known/openid-configuration" => { *self.discovery_calls.lock().unwrap() += 1; Self::reply(200, self.discovery.lock().unwrap().clone()) },
                "https://idp.test/jwks" => Ok(HttpReply { status: 200, body: self.jwks.clone() }),
                _ => Self::reply(404, json!({})),
            }
        })
    }

    fn post_form<'a>(&'a self, url: &'a str, authorization: &'a str, body: &'a str) -> BoxFuture<'a, Result<HttpReply, String>> {
        Box::pin(async move {
            *self.token_calls.lock().unwrap() += 1;
            assert_eq!(url, "https://idp.test/token");
            // RFC 6749 §2.3.1: form-encoded, then base64.
            let expected = format!("Basic {}", base64::engine::general_purpose::STANDARD.encode("cid:s%26c%3Dret"));
            if authorization != expected {
                return Self::reply(401, json!({"error": "invalid_client"}));
            }
            let fields = form_fields(body);
            let Some(grant) = fields.get("code").and_then(|code| self.grants.lock().unwrap().remove(code)) else {
                return Self::reply(400, json!({"error": "invalid_grant"}));
            };
            if fields.get("grant_type").map(String::as_str) != Some("authorization_code")
                || fields.get("redirect_uri") != Some(&grant.redirect_uri)
                || fields.get("code_verifier").map(|v| oidc::pkce_challenge(v)) != Some(grant.challenge.clone())
            {
                return Self::reply(400, json!({"error": "invalid_grant"}));
            }
            let barrier = self.token_barrier.lock().unwrap().clone();
            if let Some((entered, resume)) = barrier {
                entered.notify_one();
                resume.notified().await;
            }
            let now = nwui_api::auth::principal::now_unix_ms() / 1000;
            let mut claims = json!({"iss": ISSUER, "aud": "cid", "sub": grant.sub, "nonce": grant.nonce, "iat": now, "exp": now + 300, "name": "Kim", "email": "kim@idp.test"});
            if let Some(verified) = self.email_verified.lock().unwrap().clone() { claims["email_verified"] = verified; }
            let mut header = JwsHeader::new();
            header.set_token_type("JWT");
            let id_token = jwt::encode_with_signer(&JwtPayload::from_map(claims.as_object().unwrap().clone()).unwrap(), &header, &self.signer).unwrap();
            Self::reply(200, json!({"access_token": "at", "token_type": "Bearer", "id_token": id_token}))
        })
    }
}

struct Harness {
    db: TestDb,
    idp: Arc<FakeIdp>,
    app: Router,
}

async fn harness() -> Harness {
    let db = test_db().await;
    let secret = db.state.secrets.seal("s&c=ret").unwrap();
    db.client
        .execute("INSERT INTO oauth_providers (id, name, issuer, client_id, client_secret_enc) VALUES ('kc', 'Keycloak', $1, 'cid', $2)", &[&ISSUER, &secret])
        .await
        .unwrap();
    let idp = FakeIdp::new();
    let app = nwui_api::app::with_request_context(oidc::router(idp.clone()).with_state(db.state.clone()), None);
    Harness { db, idp, app }
}

fn session_cookie(id: &str) -> String {
    sign_session(json!({"sub": id, "id": id, "sv": 3, "requires2fa": false}))
}

fn sign_session(claims: Value) -> String {
    let now = nwui_api::auth::principal::now_unix_ms() / 1000;
    let token = session::encode(claims.as_object().unwrap(), auth_support::SECRET, session::COOKIE_NAME_PLAIN, now, 3600).unwrap();
    format!("{}={token}", session::COOKIE_NAME_PLAIN)
}

async fn password_user(h: &Harness, user: UserRow<'_>) -> String {
    let hash = h.db.state.passwords.hash(PASSWORD.into()).await.unwrap();
    let cookie = session_cookie(user.id);
    insert_user(&h.db.client, user, Some(&hash)).await;
    cookie
}

struct Reply {
    status: StatusCode,
    location: Option<String>,
    cookies: Vec<String>,
    body: Value,
}

impl Reply {
    fn cookie(&self, name: &str) -> Option<String> {
        self.cookies.iter().find_map(|c| c.strip_prefix(&format!("{name}=")).map(|rest| rest.split(';').next().unwrap().to_owned()))
    }
}

async fn send(app: &Router, method: &str, path: &str, cookie: &str, form: Option<&str>) -> Reply {
    send_at(app,method,path,cookie,form,"203.0.113.20").await
}

async fn send_at(app: &Router, method: &str, path: &str, cookie: &str, form: Option<&str>, ip: &str) -> Reply {
    let mut builder = Request::builder()
        .method(method)
        .uri(path)
        .header("host", "admin.example.test")
        .header("x-real-ip", ip)
        .header("cookie", cookie)
        .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40_000))));
    if form.is_some() {
        builder = builder.header("origin", "http://admin.example.test").header("content-type", "application/x-www-form-urlencoded");
    }
    let response = app.clone().oneshot(builder.body(Body::from(form.unwrap_or("").to_owned())).unwrap()).await.unwrap();
    let status = response.status();
    let location = response.headers().get(header::LOCATION).map(|v| v.to_str().unwrap().to_owned());
    let cookies = response.headers().get_all(header::SET_COOKIE).iter().map(|v| v.to_str().unwrap().to_owned()).collect();
    let bytes = axum::body::to_bytes(response.into_body(), 1 << 20).await.unwrap();
    let body = if bytes.is_empty() { Value::Null } else { serde_json::from_slice(&bytes).unwrap() };
    Reply { status, location, cookies, body }
}

/// Starts a sign-in (or a link with `session`), lets the provider grant `sub`, and returns the
/// callback path and the cookie header to send with it.
async fn authorize(h: &Harness, command: &str, session: &str, sub: &str) -> (String, String) {
    let form = if command == "account.startLink" { LINK_FORM } else { "providerId=kc" };
    let start = send(&h.app, "POST", &format!("/api/ui/v1/forms/{command}"), session, Some(form)).await;
    authorize_started(h, start, session, sub)
}

fn authorize_started(h: &Harness, start: Reply, session: &str, sub: &str) -> (String, String) {
    assert_eq!(start.status, StatusCode::OK, "{}", start.body);
    let to = url::Url::parse(start.body["redirectTo"].as_str().unwrap()).unwrap();
    let query: HashMap<String, String> = to.query_pairs().into_owned().collect();
    let tx = start.cookie(oidc::TX_COOKIE_PLAIN).unwrap();
    let code = if session.is_empty() { format!("code-{sub}") } else { format!("code-{sub}-{}", query["state"]) };
    h.idp.grants.lock().unwrap().insert(
        code.clone(),
        Grant { sub: sub.into(), nonce: query["nonce"].clone(), challenge: query["code_challenge"].clone(), redirect_uri: query["redirect_uri"].clone() },
    );
    let callback = format!("/api/auth/callback/kc?code={code}&state={}", query["state"]);
    let cookie = if session.is_empty() { format!("{}={tx}", oidc::TX_COOKIE_PLAIN) } else { format!("{session}; {}={tx}", oidc::TX_COOKIE_PLAIN) };
    (callback, cookie)
}

fn tx_cleared(reply: &Reply) -> bool {
    reply.cookies.iter().any(|c| c.starts_with(&format!("{}=;", oidc::TX_COOKIE_PLAIN)) && c.contains("Max-Age=0") && c.contains("Path=/api/auth/callback"))
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn the_authorization_request_carries_state_nonce_and_pkce() {
    let h = harness().await;
    let start = send(&h.app, "POST", "/api/ui/v1/forms/login.oauthSignIn", "", Some("providerId=kc")).await;
    assert_eq!(start.status, StatusCode::OK);
    let to = url::Url::parse(start.body["redirectTo"].as_str().unwrap()).unwrap();
    assert_eq!((to.scheme(), to.host_str(), to.path()), ("https", Some("idp.test"), "/auth"));
    let q: HashMap<String, String> = to.query_pairs().into_owned().collect();
    assert_eq!(q["tenant"], "t1", "the endpoint's own query is kept");
    assert_eq!((q["response_type"].as_str(), q["client_id"].as_str(), q["scope"].as_str()), ("code", "cid", "openid email profile"));
    assert_eq!((q["redirect_uri"].as_str(), q["code_challenge_method"].as_str()), ("http://admin.example.test/api/auth/callback/kc", "S256"));
    assert!(q["state"].len() >= 43 && q["nonce"].len() >= 43 && q["code_challenge"].len() == 43);
    let set = start.cookies.iter().find(|c| c.starts_with("nwui-oauth-tx=")).unwrap();
    assert!(set.contains("Path=/api/auth/callback") && set.contains("HttpOnly") && set.contains("SameSite=Lax") && set.contains("Max-Age=600"), "{set}");
    let raw = start.cookie(oidc::TX_COOKIE_PLAIN).unwrap();
    assert!(!raw.contains(&q["nonce"]) && !raw.contains(&q["state"]), "the transaction is encrypted");

    // The public base URL, when set, is the registered callback.
    h.db.client.execute("INSERT INTO app_settings (id, public_base_url) VALUES ('current', 'https://nginx.example.test/') ON CONFLICT (id) DO UPDATE SET public_base_url = EXCLUDED.public_base_url", &[]).await.unwrap();
    let start = send(&h.app, "POST", "/api/ui/v1/forms/login.oauthSignIn", "", Some("providerId=kc")).await;
    let to = url::Url::parse(start.body["redirectTo"].as_str().unwrap()).unwrap();
    assert!(to.query_pairs().any(|(k, v)| k == "redirect_uri" && v == "https://nginx.example.test/api/auth/callback/kc"));

    assert_eq!(send(&h.app, "POST", "/api/ui/v1/forms/login.oauthSignIn", "", Some("providerId=nope")).await.status, StatusCode::NOT_FOUND);
    h.db.client.execute("UPDATE oauth_providers SET enabled = false", &[]).await.unwrap();
    assert_eq!(send(&h.app, "POST", "/api/ui/v1/forms/login.oauthSignIn", "", Some("providerId=kc")).await.status, StatusCode::NOT_FOUND);
    h.db.client.execute("UPDATE oauth_providers SET enabled = true", &[]).await.unwrap();
    h.idp.discovery.lock().unwrap()["issuer"] = json!("https://evil.test");
    let failed = send(&h.app, "POST", "/api/ui/v1/forms/login.oauthSignIn", "", Some("providerId=kc")).await;
    assert_eq!((failed.status, failed.body["error"]["code"].as_str()), (StatusCode::BAD_GATEWAY, Some("upstream_failed")));
    assert!(failed.cookies.is_empty());
    // Unauthenticated callers learn that the provider failed, not what it or the network said.
    assert!(!failed.body.to_string().contains("evil.test"), "{}", failed.body);
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_new_identity_waits_for_approval_then_signs_in() {
    let h = harness().await;
    let throttle = &h.db.state.runtime.login_throttle;
    for _ in 1..MAX_IP_FAILURES {
        throttle.record_ip_failure("203.0.113.20", now_unix_ms());
    }
    let (callback, cookie) = authorize(&h, "login.oauthSignIn", "", "alice").await;
    let reply = send(&h.app, "GET", &callback, &cookie, None).await;
    assert_eq!((reply.status, reply.location.as_deref()), (StatusCode::FOUND, Some("/login?pending=1")));
    assert!(tx_cleared(&reply) && reply.cookie(session::COOKIE_NAME_PLAIN).is_none(), "no session before approval");
    let user = h.db.client.query_one("SELECT u.id, u.role::text, u.approved, u.email, a.display_name, a.email FROM oauth_accounts a JOIN users u ON u.id = a.user_id WHERE a.provider_id = 'kc' AND a.subject = 'alice'", &[]).await.unwrap();
    let id: String = user.get(0);
    assert_eq!(auth_support::last_seen(&h.db, &id).await, None);
    assert_eq!((user.get::<_, String>(1).as_str(), user.get::<_, bool>(2), user.get::<_, Option<String>>(3)), ("viewer", false, None), "never matched or created by email");
    assert_eq!((user.get::<_, Option<String>>(4).as_deref(), user.get::<_, Option<String>>(5).as_deref()), (Some("Kim"), Some("kim@idp.test")));
    assert_eq!(audit_rows(&h.db.client, "account:oauth-signup").await.len(), 1);

    // Replaying the same callback: the code is single-use at the provider.
    let replay = send(&h.app, "GET", &callback, &cookie, None).await;
    assert_eq!(replay.location.as_deref(), Some(oidc::LOGIN_FAILED));
    // Signing in again before approval still opens nothing.
    let (callback, cookie) = authorize(&h, "login.oauthSignIn", "", "alice").await;
    let reply = send(&h.app, "GET", &callback, &cookie, None).await;
    assert_eq!(reply.location.as_deref(), Some("/login?pending=1"));
    assert!(reply.cookie(session::COOKIE_NAME_PLAIN).is_none());
    assert_eq!(audit_rows(&h.db.client, "account:oauth-signup").await.len(), 1, "no second account");

    h.db.client.execute("UPDATE users SET approved = true WHERE id = $1", &[&id]).await.unwrap();
    let epoch = uuid::Uuid::new_v4();
    h.db.client.execute("INSERT INTO app_settings (id, require_2fa_oauth, restore_epoch) VALUES ('current', true, $1)
        ON CONFLICT (id) DO UPDATE SET require_2fa_oauth = true, restore_epoch = $1", &[&epoch]).await.unwrap();
    let (callback, cookie) = authorize(&h, "login.oauthSignIn", "", "alice").await;
    let reply = send(&h.app, "GET", &callback, &cookie, None).await;
    assert_eq!(reply.location.as_deref(), Some("/"));
    assert!(tx_cleared(&reply));
    let token = reply.cookie(session::COOKIE_NAME_PLAIN).unwrap();
    let now = nwui_api::auth::principal::now_unix_ms() / 1000;
    let claims = session::decode(&token, &[auth_support::SECRET], session::COOKIE_NAME_PLAIN, now).unwrap();
    assert_eq!(claims["restoreEpoch"], json!(epoch));
    assert_eq!((claims["id"].as_str(), claims["role"].as_str(), &claims["requires2fa"]), (Some(id.as_str()), Some("viewer"), &json!(true)), "the OAuth 2FA switch, not the role");
    assert_eq!(h.db.client.query_one("SELECT count(*) FROM users", &[]).await.unwrap().get::<_, i64>(0), 1, "the same identity is the same account");
    assert_eq!(audit_rows(&h.db.client, "login").await[0].get::<_, Option<String>>("actor_id").as_deref(), Some(id.as_str()));

    h.db.client.execute("UPDATE users SET enabled = false WHERE id = $1", &[&id]).await.unwrap();
    let (callback, cookie) = authorize(&h, "login.oauthSignIn", "", "alice").await;
    let reply = send(&h.app, "GET", &callback, &cookie, None).await;
    assert_eq!(reply.location.as_deref(), Some("/login?error=disabled"));
    assert!(reply.cookie(session::COOKIE_NAME_PLAIN).is_none());
    assert!(throttle.begin_ip("203.0.113.20", now_unix_ms()).is_some());
    assert!(audit_rows(&h.db.client, "auth:ip-locked").await.is_empty());
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn an_enrolled_oauth_user_must_still_pass_this_apps_second_factor_when_required() {
    let h = harness().await;
    insert_user(&h.db.client, UserRow { id: "u", email: "u@example.test", totp_enabled: true, ..Default::default() }, None).await;
    h.db.client.execute("INSERT INTO oauth_accounts (provider_id, subject, user_id) VALUES ('kc', 'alice', 'u')", &[]).await.unwrap();
    h.db.client.execute("INSERT INTO app_settings (id, require_2fa_oauth) VALUES ('current', true)", &[]).await.unwrap();
    let (callback, cookie) = authorize(&h, "login.oauthSignIn", "", "alice").await;
    let reply = send(&h.app, "GET", &callback, &cookie, None).await;
    assert_eq!(reply.location.as_deref(), Some("/"));
    assert_eq!(auth_support::last_seen(&h.db, "u").await, None, "restricted OAuth must not record access");
    let token = reply.cookie(session::COOKIE_NAME_PLAIN).unwrap();
    let now = nwui_api::auth::principal::now_unix_ms() / 1000;
    let claims = session::decode(&token, &[auth_support::SECRET], session::COOKIE_NAME_PLAIN, now).unwrap();
    assert_eq!((&claims["requires2fa"], claims.get("mfaVerified")), (&json!(true), Some(&json!(false))), "the provider's login is not this app's factor");
    let guarded = nwui_api::auth::principal::require_user(
        &h.db.state,
        &{
            let mut headers = axum::http::HeaderMap::new();
            headers.insert(header::COOKIE, format!("{}={token}", session::COOKIE_NAME_PLAIN).parse().unwrap());
            headers
        },
        &auth_support::ctx(),
        None,
        nwui_api::auth::principal::TwoFactorGate::Enforce, nwui_api::auth::principal::Use::SessionOnly)
    .await;
    assert_eq!(guarded.unwrap_err().code, "two_factor_required");
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn passwordless_sensitive_actions_require_fresh_sign_in_through_cookie_rotation() {
    use nwui_api::auth::{principal::now_unix_ms, totp};

    let h = harness().await;
    insert_user(&h.db.client, UserRow { id: "u", email: "u@example.test", role: "admin", ..Default::default() }, None).await;
    h.db.client.execute("INSERT INTO oauth_accounts (provider_id, subject, user_id) VALUES ('kc', 'alice', 'u')", &[]).await.unwrap();
    h.db.client.execute("INSERT INTO app_settings (id, require_2fa_admin) VALUES ('current', true) ON CONFLICT (id) DO UPDATE SET require_2fa_admin=true", &[]).await.unwrap();
    let app = nwui_api::server::router(h.db.state.clone());

    let (callback, tx) = authorize(&h, "login.oauthSignIn", "", "alice").await;
    let login = send(&h.app, "GET", &callback, &tx, None).await;
    assert_eq!(login.status, StatusCode::FOUND);
    let token = login.cookie(session::COOKIE_NAME_PLAIN).unwrap();
    let now = now_unix_ms() / 1000;
    let jwt = |token: &str| session::decode(token, &[auth_support::SECRET], session::COOKIE_NAME_PLAIN, now_unix_ms() / 1000).unwrap();
    let sign = |claims: &session::Claims| {
        let token = session::encode(claims, auth_support::SECRET, session::COOKIE_NAME_PLAIN, now, 60).unwrap();
        format!("{}={token}", session::COOKIE_NAME_PLAIN)
    };
    let cookie = |reply: &Reply| format!("{}={}", session::COOKIE_NAME_PLAIN, reply.cookie(session::COOKIE_NAME_PLAIN).unwrap());
    let claims = jwt(&token);
    let sign_in_time = claims["signedInAt"].as_i64().unwrap();
    assert!((now - 5..=now).contains(&sign_in_time));
    let fresh = format!("{}={token}", session::COOKIE_NAME_PLAIN);
    assert_eq!(send(&app, "GET", "/api/ui/v1/account", &fresh, None).await.status, StatusCode::FORBIDDEN);

    let refresh = "/api/ui/v1/session/refresh";
    let enable = "/api/ui/v1/forms/account.enableTwoFactor";
    let finish = "/api/ui/v1/forms/account.finishTwoFactorSetup";
    let verify = "/api/ui/v1/forms/account.verifyTwoFactor";
    let secret = totp::generate_secret();
    let code = totp::code_at(&totp::decode_secret(&secret).unwrap(), now_unix_ms() as u64);
    let enrollment = format!("secret={secret}&code={code}");
    let mut stale = claims.clone();
    stale.insert("signedInAt".into(), json!(now - 11 * 60));
    let mut legacy = claims.clone();
    legacy.remove("signedInAt");

    let rotated = send(&app, "POST", refresh, &sign(&claims), Some("")).await;
    let rotated_token = rotated.cookie(session::COOKIE_NAME_PLAIN).unwrap();
    let rotated_claims = jwt(&rotated_token);
    assert_eq!(rotated_claims["signedInAt"], sign_in_time);
    assert_ne!(rotated_claims["jti"], claims["jti"]);
    assert_eq!(rotated_claims["sessionId"], claims["sessionId"]);
    let old_refresh = send(&app, "POST", refresh, &sign(&legacy), Some("")).await;
    assert!(jwt(&old_refresh.cookie(session::COOKIE_NAME_PLAIN).unwrap()).get("signedInAt").is_none());

    let refused_message = "본인 확인을 위해 로그아웃 후 다시 로그인하고 10분 안에 진행하세요.";
    for old in [sign(&stale), cookie(&old_refresh)] {
        let denied = send(&app, "POST", enable, &old, Some(&enrollment)).await;
        assert_eq!(denied.status, StatusCode::CONFLICT);
        assert_eq!(denied.body["error"]["message"], refused_message);
    }
    let enrolled = send(&app, "POST", enable, &cookie(&rotated), Some(&enrollment)).await;
    assert_eq!(enrolled.status, StatusCode::OK, "{}", enrolled.body);
    let enrolled_claims = jwt(&enrolled.cookie(session::COOKIE_NAME_PLAIN).unwrap());
    assert_eq!(enrolled_claims["signedInAt"], sign_in_time);

    let mut pending = enrolled_claims.clone();
    pending.insert("mfaVerified".into(), json!(false));
    let backup = enrolled.body["result"]["backupCodes"][0].as_str().unwrap();
    let verified = send(&app, "POST", verify, &sign(&pending), Some(&format!("code={backup}"))).await;
    assert_eq!(verified.status, StatusCode::OK, "{}", verified.body);
    assert_eq!(jwt(&verified.cookie(session::COOKIE_NAME_PLAIN).unwrap())["signedInAt"], sign_in_time);
    let own_password = send(&app, "POST", "/api/ui/v1/forms/account.changePassword", &cookie(&verified),
        Some("currentPassword=x&newPassword=New-passw0rd&confirmPassword=New-passw0rd")).await;
    assert_eq!(own_password.status, StatusCode::CONFLICT);
    assert_eq!(own_password.body["error"]["message"], "이 계정은 비밀번호를 사용하지 않습니다.");

    let mut stale = enrolled_claims.clone();
    stale.insert("signedInAt".into(), json!(now - 11 * 60));
    let mut legacy = enrolled_claims;
    legacy.remove("signedInAt");
    let refreshed = send(&app, "POST", refresh, &sign(&legacy), Some("")).await;
    let reissued = send(&app, "POST", finish, &cookie(&refreshed), Some("")).await;
    assert!(jwt(&reissued.cookie(session::COOKIE_NAME_PLAIN).unwrap()).get("signedInAt").is_none());
    for (issue, scope, prefix) in [
        ("account.tokens.issue", "config%3Aread", "nwu_u_"),
        ("admin.tokens.issue", "node%3Apair", "nwu_s_"),
    ] {
        let path = format!("/api/ui/v1/forms/{issue}");
        let form = format!("name=ci&scopes={scope}&expiry=30d");
        for old in [sign(&stale), cookie(&reissued)] {
            let denied = send(&app, "POST", &path, &old, Some(&form)).await;
            assert_eq!(denied.status, StatusCode::CONFLICT);
            assert_eq!(denied.body["error"]["message"], refused_message);
            assert!(denied.body.get("result").is_none());
        }
        let issued = send(&app, "POST", &path, &cookie(&verified), Some(&form)).await;
        assert_eq!(issued.status, StatusCode::OK, "{issue}: {}", issued.body);
        assert!(issued.body["result"]["token"].as_str().unwrap().starts_with(prefix));
    }
    assert_eq!(audit_rows(&h.db.client, "token:issue").await.len(), 2);
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn callbacks_that_do_not_match_their_request_are_refused_before_the_token_call() {
    let h = harness().await;
    // A second provider at the same issuer: a transaction for one must not complete at the other
    // (mix-up, RFC 9700 §4.4).
    let secret = h.db.state.secrets.seal("s&c=ret").unwrap();
    h.db.client
        .execute("INSERT INTO oauth_providers (id, name, issuer, client_id, client_secret_enc) VALUES ('other', 'Other', $1, 'cid', $2)", &[&ISSUER, &secret])
        .await
        .unwrap();
    let throttle = &h.db.state.runtime.login_throttle;
    for _ in 1..MAX_IP_FAILURES {
        throttle.record_ip_failure("203.0.113.20", now_unix_ms());
    }
    let (callback, cookie) = authorize(&h, "login.oauthSignIn", "", "alice").await;
    for (name, path, cookie) in [
        ("no cookie", callback.clone(), String::new()),
        ("forged cookie", callback.clone(), format!("{}=x.y.z.w.v", oidc::TX_COOKIE_PLAIN)),
        ("other state", callback.replace("state=", "state=x"), cookie.clone()),
        ("no code", callback.replace("code=code-alice&", ""), cookie.clone()),
        ("other provider", callback.replace("/kc?", "/other?"), cookie.clone()),
    ] {
        let reply = send(&h.app, "GET", &path, &cookie, None).await;
        assert_eq!((reply.status, reply.location.as_deref()), (StatusCode::FOUND, Some(oidc::LOGIN_FAILED)), "{name}");
        assert!(tx_cleared(&reply), "{name}");
    }
    assert_eq!(*h.idp.token_calls.lock().unwrap(), 0);
    for (error, destination) in [
        ("access_denied", oidc::LOGIN_FAILED),
        ("server_error", oidc::LOGIN_FAILED),
        ("temporarily_unavailable", oidc::LOGIN_FAILED),
        ("unknown_provider_error", oidc::LOGIN_FAILED),
    ] {
        let (_, cookie) = authorize(&h, "login.oauthSignIn", "", "alice").await;
        let path = format!("/api/auth/callback/kc?error={error}&state=x");
        let reply = send(&h.app, "GET", &path, &cookie, None).await;
        assert_eq!(reply.location.as_deref(), Some(destination), "{error}");
        assert!(tx_cleared(&reply), "{error}");
    }
    assert_eq!(*h.idp.token_calls.lock().unwrap(), 0);
    let (callback, cookie) = authorize(&h, "login.oauthSignIn", "", "alice").await;
    let failed_exchange = send(&h.app, "GET", &callback.replace("code=code-alice", "code=unknown"), &cookie, None).await;
    assert_eq!(failed_exchange.location.as_deref(), Some(oidc::LOGIN_FAILED));
    assert!(tx_cleared(&failed_exchange));
    assert!(throttle.begin_ip("203.0.113.20", now_unix_ms()).is_some());
    // A new authorization still works after a provider error.
    let (callback, cookie) = authorize(&h, "login.oauthSignIn", "", "alice").await;
    assert_eq!(send(&h.app, "GET", &callback, &cookie, None).await.location.as_deref(), Some("/login?pending=1"));
    assert_eq!(*h.idp.token_calls.lock().unwrap(), 2);
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn callback_emits_only_fixed_or_bound_provider_reasons() {
    const CHILD: &str = "NWUI_CALLBACK_LOG_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = tokio::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "callback_emits_only_fixed_or_bound_provider_reasons", "--include-ignored", "--nocapture"])
            .env(CHILD, "1").kill_on_drop(true).output().await.unwrap();
        assert!(output.status.success(), "callback fixture child failed");
        let stderr = String::from_utf8(output.stderr).unwrap();
        let logs: Vec<_> = stderr.lines().filter(|line| line.starts_with("[oidc] callback failed")).collect();
        assert_eq!(logs, [
            "[oidc] callback failed for provider invalid: invalid_path",
            "[oidc] callback failed for provider kc: invalid_query",
            "[oidc] callback failed for provider kc: missing_transaction",
            "[oidc] callback failed for provider kc: unverified_provider_error",
            "[oidc] callback failed for provider kc: expired_transaction",
            "[oidc] callback failed for provider kc: unverified_provider_error",
            "[oidc] callback failed for provider kc: access_denied",
            "[oidc] callback failed for provider kc: server_error",
            "[oidc] callback failed for provider kc: other",
            "[oidc] callback failed for provider kc: transaction_mismatch",
        ]);
        assert!(!stderr.contains("raw-log-marker"));
        return;
    }
    let h = harness().await;
    for path in [
        "/api/auth/callback/%FF?error=raw-log-marker",
        "/api/auth/callback/kc?state=raw-log-marker&state=duplicate",
    ] {
        let request = Request::builder().uri(path).header("host", "admin.example.test")
            .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40_000))))
            .body(Body::empty()).unwrap();
        let rejected = h.app.clone().oneshot(request).await.unwrap();
        assert_eq!(rejected.status(), StatusCode::BAD_REQUEST);
        assert!(!rejected.headers().contains_key(header::SET_COOKIE));
    }
    let denial = "/api/auth/callback/kc?error=access_denied";
    let reply = send(&h.app, "GET", denial, "", None).await;
    assert_eq!(reply.location.as_deref(), Some(oidc::LOGIN_FAILED));
    let (_, cookie) = authorize(&h, "login.oauthSignIn", "", "alice").await;
    for _ in 0..2 {
        let reply = send(&h.app, "GET", denial, &cookie, None).await;
        assert_eq!(reply.location.as_deref(), Some(oidc::LOGIN_FAILED));
        assert!(tx_cleared(&reply));
    }
    for (error, bound, location) in [
        ("access_denied", false, oidc::LOGIN_FAILED),
        ("access_denied", true, oidc::LOGIN_DENIED),
        ("server_error", true, oidc::LOGIN_FAILED),
        ("raw-log-marker%0Aignored", true, oidc::LOGIN_FAILED),
    ] {
        let (callback, cookie) = authorize(&h, "login.oauthSignIn", "", "alice").await;
        let state = if bound { callback.split_once("state=").unwrap().1 } else { "raw-log-marker" };
        let path = format!("/api/auth/callback/kc?error={error}&state={state}");
        let reply = send(&h.app, "GET", &path, &cookie, None).await;
        assert_eq!(reply.location.as_deref(), Some(location));
        assert!(tx_cleared(&reply));
        assert!(reply.cookie(session::COOKIE_NAME_PLAIN).is_none());
    }
    let (callback, cookie) = authorize(&h, "login.oauthSignIn", "", "alice").await;
    let path = callback.replace("/kc?code=code-alice", "/raw-log-marker?error=access_denied");
    let reply = send(&h.app, "GET", &path, &cookie, None).await;
    assert_eq!(reply.location.as_deref(), Some(oidc::LOGIN_FAILED));
    assert!(tx_cleared(&reply));
    assert_eq!(*h.idp.token_calls.lock().unwrap(), 0);
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn linking_attaches_an_identity_to_the_signed_in_user_only() {
    let h = harness().await;
    let u = password_user(&h, UserRow { id: "u", email: "u@example.test", ..Default::default() }).await;
    let v = password_user(&h, UserRow { id: "v", email: "v@example.test", ..Default::default() }).await;

    assert_eq!(send(&h.app, "POST", "/api/ui/v1/forms/account.startLink", "", Some("providerId=kc")).await.status, StatusCode::UNAUTHORIZED);
    for _ in 0..MAX_IP_FAILURES {
        h.db.state.runtime.login_throttle.record_ip_failure("203.0.113.20", now_unix_ms());
    }
    let (callback, cookie) = authorize(&h, "account.startLink", &u, "bob").await;
    let reply = send(&h.app, "GET", &callback, &cookie, None).await;
    assert_eq!(reply.location.as_deref(), Some("/account/linked-logins?linked=1"));
    assert!(tx_cleared(&reply) && reply.cookie(session::COOKIE_NAME_PLAIN).is_none(), "the session stays as it was");
    let owner: String = h.db.client.query_one("SELECT user_id FROM oauth_accounts WHERE provider_id = 'kc' AND subject = 'bob'", &[]).await.unwrap().get(0);
    assert_eq!(owner, "u");
    assert_eq!(audit_rows(&h.db.client, "account:oauth-link").await.len(), 1);
    *h.idp.email_verified.lock().unwrap() = Some(json!(false));
    let (callback, cookie) = authorize(&h, "account.startLink", &u, "bob").await;
    assert_eq!(send(&h.app, "GET", &callback, &cookie, None).await.location.as_deref(), Some("/account/linked-logins?linked=1"), "linking what is mine again is harmless");
    assert!(!h.db.client.query_one("SELECT email_verified FROM oauth_accounts WHERE provider_id='kc' AND subject='bob'",&[]).await.unwrap().get::<_,bool>(0));
    *h.idp.email_verified.lock().unwrap() = Some(json!(true));
    let (callback,cookie)=authorize(&h,"account.startLink",&u,"bob").await;
    assert_eq!(send(&h.app,"GET",&callback,&cookie,None).await.location.as_deref(),Some("/account/linked-logins?linked=1"));
    assert!(h.db.client.query_one("SELECT email_verified FROM oauth_accounts WHERE provider_id='kc' AND subject='bob'",&[]).await.unwrap().get::<_,bool>(0));
    assert_eq!(audit_rows(&h.db.client, "account:oauth-link").await.len(), 1);

    let (callback, cookie) = authorize(&h, "account.startLink", &v, "bob").await;
    assert_eq!(send(&h.app, "GET", &callback, &cookie, None).await.location.as_deref(), Some(oidc::LINK_TAKEN));
    // The link intent is for the user who started it: no session, or another one, is refused.
    let (callback, cookie) = authorize(&h, "account.startLink", &v, "carol").await;
    let tx_only = cookie.split("; ").find(|c| c.starts_with(oidc::TX_COOKIE_PLAIN)).unwrap().to_owned();
    assert_eq!(send(&h.app, "GET", &callback, &tx_only, None).await.location.as_deref(), Some(oidc::LINK_FAILED));
    let (callback, cookie) = authorize(&h, "account.startLink", &v, "carol").await;
    let swapped = cookie.replace(&v, &u);
    assert_eq!(send(&h.app, "GET", &callback, &swapped, None).await.location.as_deref(), Some(oidc::LINK_FAILED));
    assert_eq!(h.db.client.query_one("SELECT count(*) FROM oauth_accounts WHERE subject = 'carol'", &[]).await.unwrap().get::<_, i64>(0), 0);
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn link_start_checks_the_current_password_and_bounds_failures() {
    let h = harness().await;
    let session = password_user(&h, UserRow::default()).await;
    let missing = send(&h.app, "POST", START_LINK, &session, Some("providerId=kc")).await;
    assert_eq!(missing.status, StatusCode::BAD_REQUEST);
    assert_eq!(missing.body["error"]["fieldErrors"]["currentPassword"], "현재 비밀번호를 입력하세요.");

    for _ in 0..10 {
        let wrong = send(&h.app, "POST", START_LINK, &session, Some("providerId=kc&currentPassword=wrong")).await;
        assert_eq!(wrong.status, StatusCode::BAD_REQUEST);
        assert_eq!(wrong.body["error"]["fieldErrors"]["currentPassword"], "현재 비밀번호가 올바르지 않습니다.");
    }
    let limited = send(&h.app, "POST", START_LINK, &session, Some(LINK_FORM)).await;
    assert_eq!(limited.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(limited.body["error"]["message"], "실패가 잦아 잠시 차단되었습니다. 15분 뒤에 다시 시도하세요.");
    assert_eq!(*h.idp.discovery_calls.lock().unwrap(), 0);

    let control = password_user(&h, UserRow { id: "control", email: "control@example.test", ..Default::default() }).await;
    let correct = send(&h.app, "POST", START_LINK, &control, Some(LINK_FORM)).await;
    assert_eq!(correct.status, StatusCode::OK);
    let cookie = correct.cookie(oidc::TX_COOKIE_PLAIN).unwrap();
    let now = nwui_api::auth::principal::now_unix_ms() / 1000;
    let claims = session::decode(&cookie, &[auth_support::SECRET], oidc::TX_COOKIE_PLAIN, now).unwrap();
    let mut keys: Vec<&str> = claims.keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(keys, ["authTime", "exp", "iat", "jti", "linkUserId", "nonce", "provider", "redirectUri", "sessionId", "state", "verifier"]);
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn link_callback_accepts_cookie_refresh_and_requires_the_starting_session_and_mfa() {
    let h = harness().await;
    let session = password_user(&h, UserRow::default()).await;
    let other = session_cookie("u1");
    let app = nwui_api::server::router(h.db.state.clone());

    let (callback, cookies) = authorize(&h, "account.startLink", &session, "other-session").await;
    let different = cookies.replacen(&session, &other, 1);
    let refused = send(&h.app, "GET", &callback, &different, None).await;
    assert_eq!(refused.location.as_deref(), Some(oidc::LINK_FAILED));

    let (callback, cookies) = authorize(&h, "account.startLink", &session, "refresh").await;
    let refresh = send(&app, "POST", "/api/ui/v1/session/refresh", &session, Some("")).await;
    let refreshed_token = refresh.cookie(session::COOKIE_NAME_PLAIN).unwrap();
    let refreshed = format!("{}={refreshed_token}", session::COOKIE_NAME_PLAIN);
    assert_ne!(refreshed, session);
    let cookies = cookies.replacen(&session, &refreshed, 1);
    assert_eq!(send(&h.app, "GET", &callback, &cookies, None).await.location.as_deref(), Some(LINKED));
    assert_eq!(send(&h.app, "GET", &callback, &cookies, None).await.location.as_deref(), Some(oidc::LINK_FAILED));

    let (callback, cookies) = authorize(&h, "account.startLink", &session, "require-mfa").await;
    h.db.client.execute("UPDATE users SET totp_enabled=true WHERE id='u1'", &[]).await.unwrap();
    let refused = send(&h.app, "GET", &callback, &cookies, None).await;
    assert_eq!(refused.location.as_deref(), Some(oidc::LINK_FAILED));

    let verified = sign_session(json!({"sub": "u1", "id": "u1", "sv": 3, "mfaVerified": true}));
    let (callback, cookies) = authorize(&h, "account.startLink", &verified, "verified-mfa").await;
    assert_eq!(send(&h.app, "GET", &callback, &cookies, None).await.location.as_deref(), Some(LINKED));

    let (callback, cookies) = authorize(&h, "account.startLink", &verified, "new-runtime").await;
    let replacement = nwui_api::state::AppState::new((*h.db.state.config).clone()).unwrap();
    let restarted = nwui_api::app::with_request_context(oidc::router(h.idp.clone()).with_state(replacement), None);
    let refused = send(&restarted, "GET", &callback, &cookies, None).await;
    assert_eq!(refused.location.as_deref(), Some(oidc::LINK_FAILED));
    assert!(tx_cleared(&refused));
    assert_eq!(audit_rows(&h.db.client, "account:oauth-link").await.len(), 2);
    assert_eq!(h.db.client.query_one("SELECT count(*) FROM oauth_accounts", &[]).await.unwrap().get::<_, i64>(0), 2);
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn passwordless_link_requires_recent_sign_in_and_rechecks_no_password_at_write() {
    let h = harness().await;
    insert_user(&h.db.client, UserRow::default(), None).await;
    h.db.client.execute("INSERT INTO oauth_accounts (provider_id, subject, user_id) VALUES ('kc', 'first', 'u1')", &[]).await.unwrap();
    let (callback, cookies) = authorize(&h, "login.oauthSignIn", "", "first").await;
    let login = send(&h.app, "GET", &callback, &cookies, None).await;
    assert_eq!(login.location.as_deref(), Some("/"));
    let fresh = format!("{}={}", session::COOKIE_NAME_PLAIN, login.cookie(session::COOKIE_NAME_PLAIN).unwrap());

    let now = nwui_api::auth::principal::now_unix_ms() / 1000;
    let stale = sign_session(json!({"id": "u1", "sv": 3, "signedInAt": now - 11 * 60}));
    let app = nwui_api::server::router(h.db.state.clone());
    let rotated = send(&app, "POST", "/api/ui/v1/session/refresh", &session_cookie("u1"), Some("")).await;
    let legacy = format!("{}={}", session::COOKIE_NAME_PLAIN, rotated.cookie(session::COOKIE_NAME_PLAIN).unwrap());
    for old in [stale, legacy] {
        let denied = send(&h.app, "POST", START_LINK, &old, Some("providerId=kc")).await;
        assert_eq!(denied.status, StatusCode::CONFLICT);
        assert_eq!(denied.body["error"]["message"], "본인 확인을 위해 로그아웃 후 다시 로그인하고 10분 안에 진행하세요.");
    }
    let start = send(&h.app, "POST", START_LINK, &fresh, Some("providerId=kc")).await;
    let (callback, cookies) = authorize_started(&h, start, &fresh, "fresh");
    assert_eq!(send(&h.app, "GET", &callback, &cookies, None).await.location.as_deref(), Some(LINKED));

    let start = send(&h.app, "POST", START_LINK, &fresh, Some("providerId=kc")).await;
    let (callback, cookies) = authorize_started(&h, start, &fresh, "password-added");
    let hash = h.db.state.passwords.hash(PASSWORD.into()).await.unwrap();
    h.db.client.execute("UPDATE users SET password_hash=$1 WHERE id='u1'", &[&hash]).await.unwrap();
    assert_eq!(send(&h.app, "GET", &callback, &cookies, None).await.location.as_deref(), Some(oidc::LINK_FAILED));
    assert_eq!(audit_rows(&h.db.client, "account:oauth-link").await.len(), 1);
    assert_eq!(h.db.client.query_one("SELECT count(*) FROM oauth_accounts", &[]).await.unwrap().get::<_, i64>(0), 2);
}

async fn wait_for_blocker(db: &TestDb, pid: i32) -> i32 {
    tokio::time::timeout(WAIT, async {
        loop {
            if let Some(row) = db.client.query_opt(
                "SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid)) LIMIT 1",
                &[&pid],
            ).await.unwrap() {
                return row.get(0);
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.expect("expected PostgreSQL row-lock wait")
}

fn spawn_callback(h: &Harness, callback: String, cookies: String) -> tokio::task::JoinHandle<Reply> {
    let app = h.app.clone();
    tokio::spawn(async move { send(&app, "GET", &callback, &cookies, None).await })
}

async fn assert_no_link(h: &Harness) {
    assert!(audit_rows(&h.db.client, "account:oauth-link").await.is_empty());
    assert_eq!(h.db.client.query_one("SELECT count(*) FROM oauth_accounts", &[]).await.unwrap().get::<_, i64>(0), 0);
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn linking_refuses_provider_update_toggle_and_delete_while_the_row_is_locked() {
    for modification in [
        "UPDATE oauth_providers SET name='Updated' WHERE id='kc'",
        "UPDATE oauth_providers SET enabled=false WHERE id='kc'",
        "DELETE FROM oauth_providers WHERE id='kc'",
    ] {
        let h = harness().await;
        let session = password_user(&h, UserRow::default()).await;
        let (callback, cookies) = authorize(&h, "account.startLink", &session, "contended").await;
        let mut writer = h.db.state.db.get().await.unwrap();
        let tx = writer.transaction().await.unwrap();
        tx.execute(modification, &[]).await.unwrap();
        let refused = tokio::time::timeout(WAIT, send(&h.app, "GET", &callback, &cookies, None))
            .await.expect("linking must finish while the provider writer still holds its lock");
        assert_eq!(refused.location.as_deref(), Some(oidc::LINK_FAILED), "{modification}");
        tx.rollback().await.unwrap();
        assert_no_link(&h).await;

        let (callback, cookies) = authorize(&h, "account.startLink", &session, "uncontended").await;
        assert_eq!(send(&h.app, "GET", &callback, &cookies, None).await.location.as_deref(), Some(LINKED));
    }
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn linking_rechecks_user_deletion_and_session_changes_after_waiting_for_the_user() {
    for modification in [
        "DELETE FROM users WHERE id='u1'",
        "UPDATE users SET password_hash='changed', session_version=session_version+1 WHERE id='u1'",
        "UPDATE users SET session_version=session_version+1 WHERE id='u1'",
    ] {
        let h = harness().await;
        let session = password_user(&h, UserRow::default()).await;
        let (callback, cookies) = authorize(&h, "account.startLink", &session, "user-change").await;
        let mut writer = h.db.state.db.get().await.unwrap();
        let tx = writer.transaction().await.unwrap();
        tx.query_one("SELECT id FROM users WHERE id='u1' FOR UPDATE", &[]).await.unwrap();
        let pid = tx.query_one("SELECT pg_backend_pid()", &[]).await.unwrap().get(0);

        let linking = spawn_callback(&h, callback, cookies);
        wait_for_blocker(&h.db, pid).await;
        tx.execute(modification, &[]).await.unwrap();
        tx.commit().await.unwrap();
        let reply = tokio::time::timeout(WAIT, linking).await.unwrap().unwrap();
        assert_eq!(reply.location.as_deref(), Some(oidc::LINK_FAILED), "{modification}");
        assert_no_link(&h).await;
    }
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn writers_wait_for_a_link_that_already_holds_the_user_and_provider() {
    for modification in [
        "UPDATE oauth_providers SET name='Updated' WHERE id='kc'",
        "UPDATE oauth_providers SET enabled=false WHERE id='kc'",
        "DELETE FROM oauth_providers WHERE id='kc'",
        "DELETE FROM users WHERE id='u1'",
        "UPDATE users SET password_hash='reset', session_version=session_version+1 WHERE id='u1'",
    ] {
        let h = harness().await;
        let session = password_user(&h, UserRow::default()).await;
        h.db.client.execute("INSERT INTO oauth_accounts (provider_id, subject, user_id) VALUES ('kc', 'existing', 'u1')", &[]).await.unwrap();
        let (callback, cookies) = authorize(&h, "account.startLink", &session, "existing").await;
        let mut locker = h.db.state.db.get().await.unwrap();
        let tx = locker.transaction().await.unwrap();
        tx.query_one("SELECT subject FROM oauth_accounts WHERE provider_id='kc' AND subject='existing' FOR UPDATE", &[]).await.unwrap();
        let pid = tx.query_one("SELECT pg_backend_pid()", &[]).await.unwrap().get(0);
        let linking = spawn_callback(&h, callback, cookies);
        let linking_pid = wait_for_blocker(&h.db, pid).await;

        let state = h.db.state.clone();
        let writer = tokio::spawn(async move {
            let client = state.db.get().await.unwrap();
            client.execute(modification, &[]).await.unwrap()
        });
        wait_for_blocker(&h.db, linking_pid).await;
        tx.commit().await.unwrap();
        let reply = tokio::time::timeout(WAIT, linking).await.unwrap().unwrap();
        assert_eq!(reply.location.as_deref(), Some(LINKED), "{modification}");
        assert_eq!(tokio::time::timeout(WAIT, writer).await.unwrap().unwrap(), 1, "{modification}");
        assert!(audit_rows(&h.db.client, "account:oauth-link").await.is_empty(), "an existing link only updates metadata");
    }
}

/// An admin with a password who is not linked: the one who stops or deletes the provider.
async fn provider_admin(h: &Harness) -> SessionPrincipal {
    insert_user(&h.db.client, UserRow { id: "boss", email: "boss@example.test", role: "admin", ..Default::default() }, Some("x")).await;
    SessionPrincipal {
        user_id: "boss".into(), email: None, name: None, role: Role::Admin, session_version: 3,
        totp_enabled: true, requires_2fa: false, mfa_verified: true, signed_in_at: None, expires_at: 0,
    }
}

/// The sign-in read the person first and holds the provider; the switch-off waits for it. The cookie
/// it answers with carries the version from before.
#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn sign_in_returning_during_switch_off_is_dead() {
    let h = harness().await;
    let boss = provider_admin(&h).await;
    insert_user(&h.db.client, UserRow::default(), None).await;
    h.db.client.execute("INSERT INTO oauth_accounts (provider_id, subject, user_id) VALUES ('kc', 'existing', 'u1'), ('kc', 'late', 'u1')", &[]).await.unwrap();
    let (callback, cookies) = authorize(&h, "login.oauthSignIn", "", "existing").await;
    let (late_callback, late_cookies) = authorize(&h, "login.oauthSignIn", "", "late").await;

    let mut locker = h.db.state.db.get().await.unwrap();
    let tx = locker.transaction().await.unwrap();
    tx.query_one("SELECT subject FROM oauth_accounts WHERE provider_id='kc' AND subject='existing' FOR UPDATE", &[]).await.unwrap();
    let pid = tx.query_one("SELECT pg_backend_pid()", &[]).await.unwrap().get(0);
    let signing_in = spawn_callback(&h, callback, cookies);
    let sign_in_pid = wait_for_blocker(&h.db, pid).await;
    let state = h.db.state.clone();
    let stopping = tokio::spawn(async move { providers::toggle(&state, &boss, &ctx(), "kc", Some(false)).await });
    wait_for_blocker(&h.db, sign_in_pid).await;
    tx.commit().await.unwrap();

    let reply = tokio::time::timeout(WAIT, signing_in).await.unwrap().unwrap();
    assert!(!tokio::time::timeout(WAIT, stopping).await.unwrap().unwrap().unwrap(), "boss is not linked");
    assert_eq!(reply.location.as_deref(), Some("/"));
    let cookie = format!("{0}={1}", session::COOKIE_NAME_PLAIN, reply.cookie(session::COOKIE_NAME_PLAIN).unwrap());
    let next = send(&h.app, "POST", "/api/ui/v1/forms/account.unlink", &cookie, Some("providerId=kc")).await;
    assert_eq!(next.status, StatusCode::UNAUTHORIZED, "the cookie is refused at its first request");

    // Coming back after the switch-off gets no session at all.
    let late = send(&h.app, "GET", &late_callback, &late_cookies, None).await;
    assert_ne!(late.location.as_deref(), Some("/"));
    assert_eq!(late.cookie(session::COOKIE_NAME_PLAIN), None);
}

/// The delete holds the provider and waits for the link of somebody else, which it is about to take away.
#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn link_returning_during_delete_fails() {
    let h = harness().await;
    let boss = provider_admin(&h).await;
    let session = password_user(&h, UserRow::default()).await;
    insert_user(&h.db.client, UserRow { id: "u2", email: "u2@example.test", ..Default::default() }, None).await;
    h.db.client.execute("INSERT INTO oauth_accounts (provider_id, subject, user_id) VALUES ('kc', 'other', 'u2')", &[]).await.unwrap();
    let (callback, cookies) = authorize(&h, "account.startLink", &session, "mine").await;

    let mut locker = h.db.state.db.get().await.unwrap();
    let tx = locker.transaction().await.unwrap();
    tx.query_one("SELECT subject FROM oauth_accounts WHERE provider_id='kc' AND subject='other' FOR UPDATE", &[]).await.unwrap();
    let pid = tx.query_one("SELECT pg_backend_pid()", &[]).await.unwrap().get(0);
    let state = h.db.state.clone();
    let deleting = tokio::spawn(async move { providers::delete(&state, &boss, &ctx(), "kc").await });
    wait_for_blocker(&h.db, pid).await;

    let reply = tokio::time::timeout(WAIT, send(&h.app, "GET", &callback, &cookies, None)).await.expect("linking does not wait for the provider");
    assert_eq!(reply.location.as_deref(), Some(oidc::LINK_FAILED));
    tx.commit().await.unwrap();
    tokio::time::timeout(WAIT, deleting).await.unwrap().unwrap().unwrap();
    assert_no_link(&h).await;
    let versions = h.db.client.query("SELECT session_version FROM users WHERE id IN ('u1', 'u2') ORDER BY id", &[]).await.unwrap();
    assert_eq!(versions.iter().map(|row| row.get(0)).collect::<Vec<i32>>(), [3, 4], "only the linked person is signed out");
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn link_and_unlink_serialize_in_both_orders() {
    for link_first in [false, true] {
        let h = harness().await;
        let session = password_user(&h, UserRow::default()).await;
        h.db.client.execute("INSERT INTO oauth_accounts (provider_id, subject, user_id) VALUES ('kc', 'first', 'u1')", &[]).await.unwrap();
        let (callback, cookies) = authorize(&h, "account.startLink", &session, "first").await;

        let mut locker = h.db.state.db.get().await.unwrap();
        let tx = locker.transaction().await.unwrap();
        let pid = tx.query_one("SELECT pg_backend_pid()", &[]).await.unwrap().get(0);
        if link_first {
            tx.query_one("SELECT subject FROM oauth_accounts WHERE provider_id='kc' AND subject='first' FOR UPDATE", &[]).await.unwrap();
        } else {
            tx.query_one("SELECT id FROM users WHERE id='u1' FOR UPDATE", &[]).await.unwrap();
        }
        let linking = spawn_callback(&h, callback, cookies);
        let linking_pid = wait_for_blocker(&h.db, pid).await;
        let unlinking = if link_first {
            let app = h.app.clone();
            let session = session.clone();
            let unlinking = tokio::spawn(async move {
                send(&app, "POST", "/api/ui/v1/forms/account.unlink", &session, Some("providerId=kc")).await
            });
            wait_for_blocker(&h.db, linking_pid).await;
            Some(unlinking)
        } else {
            tx.execute("DELETE FROM oauth_accounts WHERE provider_id='kc' AND user_id='u1'", &[]).await.unwrap();
            None
        };
        tx.commit().await.unwrap();
        assert_eq!(tokio::time::timeout(WAIT, linking).await.unwrap().unwrap().location.as_deref(), Some(LINKED));
        if let Some(unlinking) = unlinking {
            assert_eq!(tokio::time::timeout(WAIT, unlinking).await.unwrap().unwrap().status, StatusCode::OK);
        }
        let remaining = h.db.client.query_one("SELECT count(*) FROM oauth_accounts", &[]).await.unwrap().get::<_, i64>(0);
        assert_eq!(remaining, i64::from(!link_first));
        assert_eq!(audit_rows(&h.db.client, "account:oauth-link").await.len(), usize::from(!link_first));
    }
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn linking_and_ordinary_sign_in_can_share_the_provider_lock() {
    for link_first in [false, true] {
        let h = harness().await;
        let session = password_user(&h, UserRow::default()).await;
        h.db.client.execute("INSERT INTO oauth_accounts (provider_id, subject, user_id) VALUES ('kc', 'existing', 'u1')", &[]).await.unwrap();
        let (link_path, link_cookies) = authorize(&h, "account.startLink", &session, "existing").await;
        let (sign_in_path, sign_in_cookies) = authorize(&h, "login.oauthSignIn", "", "existing").await;

        let mut locker = h.db.state.db.get().await.unwrap();
        let tx = locker.transaction().await.unwrap();
        tx.query_one("SELECT subject FROM oauth_accounts WHERE provider_id='kc' AND subject='existing' FOR UPDATE", &[]).await.unwrap();
        let pid = tx.query_one("SELECT pg_backend_pid()", &[]).await.unwrap().get(0);
        let (first, second_callback) = if link_first {
            (spawn_callback(&h, link_path, link_cookies), (sign_in_path, sign_in_cookies))
        } else {
            (spawn_callback(&h, sign_in_path, sign_in_cookies), (link_path, link_cookies))
        };
        let first_pid = wait_for_blocker(&h.db, pid).await;

        let (callback, cookies) = authorize(&h, "login.oauthSignIn", "", "new").await;
        let reply = tokio::time::timeout(WAIT, send(&h.app, "GET", &callback, &cookies, None)).await.unwrap();
        assert_eq!(reply.location.as_deref(), Some("/login?pending=1"));

        let second = spawn_callback(&h, second_callback.0, second_callback.1);
        // Both can reach the account write while the provider row is shared.
        wait_for_blocker(&h.db, first_pid).await;

        tx.commit().await.unwrap();
        let first = tokio::time::timeout(WAIT, first).await.unwrap().unwrap();
        let second = tokio::time::timeout(WAIT, second).await.unwrap().unwrap();
        let (link, sign_in) = if link_first { (first, second) } else { (second, first) };
        assert_eq!(link.location.as_deref(), Some(LINKED));
        assert_eq!(sign_in.location.as_deref(), Some("/"));
    }
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn concurrent_linking_of_one_subject_keeps_one_owner_and_audit() {
    let h = harness().await;
    let first = password_user(&h, UserRow::default()).await;
    let second = password_user(&h, UserRow { id: "other", email: "other@example.test", ..Default::default() }).await;
    let (first_callback, first_cookies) = authorize(&h, "account.startLink", &first, "same").await;
    let (second_callback, second_cookies) = authorize(&h, "account.startLink", &second, "same").await;
    let first = spawn_callback(&h, first_callback, first_cookies);
    let second = spawn_callback(&h, second_callback, second_cookies);
    let (first, second) = tokio::time::timeout(WAIT, async { tokio::join!(first, second) }).await.unwrap();
    let locations = [first.unwrap().location.unwrap(), second.unwrap().location.unwrap()];
    assert!(locations.iter().any(|location| location == LINKED));
    assert!(locations.iter().any(|location| location == oidc::LINK_TAKEN));
    let owner: String = h.db.client.query_one("SELECT user_id FROM oauth_accounts WHERE subject='same'", &[]).await.unwrap().get(0);
    let audits = audit_rows(&h.db.client, "account:oauth-link").await;
    assert_eq!(audits.len(), 1);
    assert_eq!(audits[0].get::<_, String>("actor_id"), owner);
    assert_eq!(owner == "u1", locations[0] == LINKED);
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn provider_contention_releases_link_user_lock_for_queued_deletion() {
    let h = harness().await;
    let session = password_user(&h, UserRow { role: "admin", ..Default::default() }).await;
    insert_user(&h.db.client, UserRow { id: "a", email: "a@example.test", role: "admin", ..Default::default() }, None).await;
    let (callback, cookies) = authorize(&h, "account.startLink", &session, "three-party").await;

    // Queue linking for the user row first, then queue deletion in the order used by lock_with_admins.
    let mut gate = h.db.state.db.get().await.unwrap();
    let waiting = gate.transaction().await.unwrap();
    waiting.query_one("SELECT id FROM users WHERE id='u1' FOR UPDATE", &[]).await.unwrap();
    let gate_pid = waiting.query_one("SELECT pg_backend_pid()", &[]).await.unwrap().get(0);
    let linking = spawn_callback(&h, callback, cookies);
    let linking_pid = wait_for_blocker(&h.db, gate_pid).await;

    let state = h.db.state.clone();
    let (ready, deletion_pid) = tokio::sync::oneshot::channel();
    let delete_user = tokio::spawn(async move {
        let mut deletion = state.db.get().await.unwrap();
        let delete_user = deletion.transaction().await.unwrap();
        delete_user.query_one("SELECT id FROM users WHERE id='a' FOR UPDATE", &[]).await.unwrap();
        ready.send(delete_user.query_one("SELECT pg_backend_pid()", &[]).await.unwrap().get::<_, i32>(0)).unwrap();
        delete_user.query_one("SELECT id FROM users WHERE id='u1' FOR UPDATE", &[]).await.unwrap();
        delete_user.execute("DELETE FROM users WHERE id='u1'", &[]).await.unwrap();
        delete_user.commit().await.unwrap();
    });
    let deletion_pid = tokio::time::timeout(WAIT, deletion_pid).await.unwrap().unwrap();
    assert_eq!(wait_for_blocker(&h.db, linking_pid).await, deletion_pid);

    let state = h.db.state.clone();
    let provider = tokio::spawn(async move {
        let mut writer = state.db.get().await.unwrap();
        let provider = writer.transaction().await.unwrap();
        provider.query_one("SELECT id FROM oauth_providers WHERE id='kc' FOR UPDATE", &[]).await.unwrap();
        provider.execute("UPDATE oauth_providers SET name='Updated', actor_id='a' WHERE id='kc'", &[]).await.unwrap();
        provider.commit().await.unwrap();
    });
    wait_for_blocker(&h.db, deletion_pid).await;

    waiting.commit().await.unwrap();
    let reply = tokio::time::timeout(WAIT, linking).await.unwrap().unwrap();
    assert_eq!(reply.location.as_deref(), Some(oidc::LINK_FAILED));
    tokio::time::timeout(WAIT, delete_user).await.unwrap().unwrap();
    tokio::time::timeout(WAIT, provider).await.unwrap().unwrap();
    assert_no_link(&h).await;
}

/// `gh`, usable like `kc`: enabled, with a secret that opens.
async fn second_provider(h: &Harness) {
    let secret = h.db.state.secrets.seal("other").unwrap();
    h.db.client
        .execute("INSERT INTO oauth_providers (id, name, issuer, client_id, client_secret_enc) VALUES ('gh', 'Other', 'https://other.test', 'cid', $1)", &[&secret])
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn unlinking_never_removes_the_last_way_in() {
    let h = harness().await;
    second_provider(&h).await;
    insert_user(&h.db.client, UserRow { id: "pw", email: "pw@example.test", ..Default::default() }, Some("x")).await;
    insert_user(&h.db.client, UserRow { id: "only", email: "only@example.test", ..Default::default() }, None).await;
    h.db.client
        .batch_execute("INSERT INTO oauth_accounts (provider_id, subject, user_id) VALUES ('kc', 'a', 'pw'), ('kc', 'b', 'only'), ('gh', 'c', 'only')")
        .await
        .unwrap();
    let unlink = "/api/ui/v1/forms/account.unlink";

    let reply = send(&h.app, "POST", unlink, &session_cookie("pw"), Some("providerId=kc")).await;
    assert_eq!((reply.status, &reply.body), (StatusCode::OK, &json!({"redirectTo": "/account/linked-logins?unlinked=1&provider=kc"})));
    assert_eq!(audit_rows(&h.db.client, "account:oauth-unlink").await.len(), 1);

    let only = session_cookie("only");
    let reply = send(&h.app, "POST", unlink, &only, Some("providerId=kc")).await;
    assert_eq!(reply.status, StatusCode::OK, "another provider remains");
    let only = renewed(&reply);
    let reply = send(&h.app, "POST", unlink, &only, Some("providerId=gh")).await;
    assert_eq!((reply.status, reply.body["error"]["message"].as_str()), (StatusCode::CONFLICT, Some(oidc::LAST_LOGIN_METHOD)));
    assert_eq!(h.db.client.query_one("SELECT count(*) FROM oauth_accounts WHERE user_id = 'only'", &[]).await.unwrap().get::<_, i64>(0), 1);
    let reply = send(&h.app, "POST", unlink, &only, Some("providerId=kc")).await;
    assert_eq!(reply.status, StatusCode::OK, "nothing linked for that provider is nothing to refuse");
    assert_eq!(audit_rows(&h.db.client, "account:oauth-unlink").await.len(), 2);
}

/// The session cookie an answer hands out, as the browser sends it back.
fn renewed(reply: &Reply) -> String {
    format!("{0}={1}", session::COOKIE_NAME_PLAIN, reply.cookie(session::COOKIE_NAME_PLAIN).expect("a new session cookie"))
}

const UNLINK: &str = "/api/ui/v1/forms/account.unlink";

/// `u1` with a password, linked to `kc`.
async fn linked_user(h: &Harness, totp_enabled: bool) {
    insert_user(&h.db.client, UserRow { totp_enabled, ..Default::default() }, Some("x")).await;
    h.db.client.execute("INSERT INTO oauth_accounts (provider_id, subject, user_id) VALUES ('kc', 'mine', 'u1')", &[]).await.unwrap();
}

/// Session version, links and unlink records of `u1`.
async fn unlink_state(h: &Harness) -> (i32, i64, usize) {
    let row = h.db.client.query_one("SELECT session_version, (SELECT count(*) FROM oauth_accounts WHERE user_id = 'u1') FROM users WHERE id = 'u1'", &[]).await.unwrap();
    (row.get(0), row.get(1), audit_rows(&h.db.client, "account:oauth-unlink").await.len())
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn unlink_ends_other_sessions_and_keeps_this_one() {
    let h = harness().await;
    linked_user(&h, true).await;
    let claims = json!({"sub": "u1", "id": "u1", "sv": 3, "requires2fa": true, "mfaVerified": true});
    let (this, other) = (sign_session(claims.clone()), sign_session(claims));

    let reply = send(&h.app, "POST", UNLINK, &this, Some("providerId=kc")).await;
    assert_eq!((reply.status, &reply.body), (StatusCode::OK, &json!({"redirectTo": "/account/linked-logins?unlinked=1&provider=kc"})));
    assert_eq!(unlink_state(&h).await, (4, 0, 1));

    // Nothing is linked any more, so a second unlink only shows who still has a session.
    assert_eq!(send(&h.app, "POST", UNLINK, &other, Some("providerId=kc")).await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(send(&h.app, "POST", UNLINK, &this, Some("providerId=kc")).await.status, StatusCode::UNAUTHORIZED, "the old cookie of this browser too");
    let kept = send(&h.app, "POST", UNLINK, &renewed(&reply), Some("providerId=kc")).await;
    assert_eq!(kept.status, StatusCode::OK, "the second factor stays proved: {}", kept.body);
}

/// The request passed the gate, then something ended its session while it waited for the user.
#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn unlink_from_an_ended_session_gets_no_cookie() {
    let h = harness().await;
    linked_user(&h, false).await;
    let mut locker = h.db.state.db.get().await.unwrap();
    let tx = locker.transaction().await.unwrap();
    tx.execute("UPDATE users SET session_version = session_version + 1 WHERE id = 'u1'", &[]).await.unwrap();
    let pid = tx.query_one("SELECT pg_backend_pid()", &[]).await.unwrap().get(0);
    let app = h.app.clone();
    let unlinking = tokio::spawn(async move { send(&app, "POST", UNLINK, &session_cookie("u1"), Some("providerId=kc")).await });
    wait_for_blocker(&h.db, pid).await;
    tx.commit().await.unwrap();

    let reply = tokio::time::timeout(WAIT, unlinking).await.unwrap().unwrap();
    assert_eq!(reply.status, StatusCode::CONFLICT, "{}", reply.body);
    assert!(reply.cookies.is_empty());
    assert_eq!(unlink_state(&h).await, (4, 1, 0), "the link stays, and nothing stepped the version again");
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn unlink_of_a_missing_link_steps_nothing() {
    let h = harness().await;
    linked_user(&h, false).await;
    second_provider(&h).await;
    for provider in ["gh", "gone", ""] {
        let reply = send(&h.app, "POST", UNLINK, &session_cookie("u1"), Some(&format!("providerId={provider}"))).await;
        assert_eq!((reply.status, &reply.body), (StatusCode::OK, &json!({"redirectTo": "/account/linked-logins"})), "{provider:?}: no claim of a sign-out");
        assert!(reply.cookies.is_empty(), "{provider:?}");
        assert_eq!(unlink_state(&h).await, (3, 1, 0), "{provider:?}");
    }
}

/// A password cookie from before the claim passes the gate when no policy asks for 2FA.
#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn unlink_without_a_proved_second_factor_asks_for_a_new_sign_in() {
    let h = harness().await;
    linked_user(&h, true).await;
    let reply = send(&h.app, "POST", UNLINK, &session_cookie("u1"), Some("providerId=kc")).await;
    assert_eq!(
        (reply.status, reply.body["error"]["message"].as_str()),
        (StatusCode::CONFLICT, Some("본인 확인을 위해 로그아웃 후 다시 로그인하고 10분 안에 진행하세요."))
    );
    assert!(reply.cookies.is_empty());
    assert_eq!(unlink_state(&h).await, (3, 1, 0));
}

/// Two links are left, but only `kc` can be used: `gh` is off, or its secret does not open.
#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn unlink_refuses_when_the_other_provider_is_off() {
    for broken in ["UPDATE oauth_providers SET enabled = false WHERE id = 'gh'", "UPDATE oauth_providers SET client_secret_enc = 'enc:v1:x' WHERE id = 'gh'"] {
        let h = harness().await;
        second_provider(&h).await;
        insert_user(&h.db.client, UserRow { id: "only", email: "only@example.test", ..Default::default() }, None).await;
        insert_user(&h.db.client, UserRow { id: "pw", email: "pw@example.test", ..Default::default() }, Some("x")).await;
        h.db.client
            .batch_execute("INSERT INTO oauth_accounts (provider_id, subject, user_id) VALUES ('kc', 'a', 'only'), ('gh', 'b', 'only'), ('kc', 'c', 'pw'), ('gh', 'd', 'pw')")
            .await
            .unwrap();
        h.db.client.execute(broken, &[]).await.unwrap();
        let unlink = "/api/ui/v1/forms/account.unlink";

        let reply = send(&h.app, "POST", unlink, &session_cookie("only"), Some("providerId=kc")).await;
        assert_eq!((reply.status, reply.body["error"]["message"].as_str()), (StatusCode::CONFLICT, Some(oidc::LAST_LOGIN_METHOD)), "{broken}");
        assert_eq!(h.db.client.query_one("SELECT count(*) FROM oauth_accounts WHERE user_id = 'only'", &[]).await.unwrap().get::<_, i64>(0), 2, "{broken}");
        assert!(audit_rows(&h.db.client, "account:oauth-unlink").await.is_empty(), "{broken}");

        assert_eq!(send(&h.app, "POST", unlink, &session_cookie("only"), Some("providerId=gh")).await.status, StatusCode::OK, "the unusable link may go: {broken}");
        assert_eq!(send(&h.app, "POST", unlink, &session_cookie("pw"), Some("providerId=kc")).await.status, StatusCode::OK, "a password remains: {broken}");
    }
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn concurrent_unlinks_cannot_strand_an_account() {
    let h = harness().await;
    second_provider(&h).await;
    for round in 0..5 {
        let user = format!("only{round}");
        insert_user(&h.db.client, UserRow { id: &user, email: &format!("{user}@example.test"), ..Default::default() }, None).await;
        h.db.client
            .execute("INSERT INTO oauth_accounts (provider_id, subject, user_id) VALUES ('kc', $1, $1), ('gh', $1, $1)", &[&user])
            .await
            .unwrap();
        let cookie = session_cookie(&user);
        let (a, b) = tokio::join!(
            send(&h.app, "POST", "/api/ui/v1/forms/account.unlink", &cookie, Some("providerId=kc")),
            send(&h.app, "POST", "/api/ui/v1/forms/account.unlink", &cookie, Some("providerId=gh")),
        );
        let left: i64 = h.db.client.query_one("SELECT count(*) FROM oauth_accounts WHERE user_id = $1", &[&user]).await.unwrap().get(0);
        assert_eq!(left, 1, "round {round}: {:?} {:?}", a.status, b.status);
    }
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn oauth_sign_in_follows_the_role_policy_and_the_users_own_enrollment() {
    // The provider's login is not this app's factor. Besides the OAuth switch, the role's 2FA
    // policy and a TOTP the user enrolled themselves also apply, as they do for a password
    // sign-in — otherwise a taken-over IdP account is a full admin session.
    let h = harness().await;
    insert_user(&h.db.client, UserRow { id: "admin", email: "admin@example.test", role: "admin", ..Default::default() }, None).await;
    insert_user(&h.db.client, UserRow { id: "enrolled", email: "enrolled@example.test", totp_enabled: true, ..Default::default() }, None).await;
    insert_user(&h.db.client, UserRow { id: "plain", email: "plain@example.test", ..Default::default() }, None).await;
    for (subject, user) in [("a", "admin"), ("e", "enrolled"), ("p", "plain")] {
        h.db.client.execute("INSERT INTO oauth_accounts (provider_id, subject, user_id) VALUES ('kc', $1, $2)", &[&subject, &user]).await.unwrap();
    }
    h.db.client.execute("INSERT INTO app_settings (id, require_2fa_oauth, require_2fa_admin, require_2fa_user) VALUES ('current', false, true, false)", &[]).await.unwrap();
    let claims_for = |subject: &'static str| {
        let h = &h;
        async move {
            let (callback, cookie) = authorize(h, "login.oauthSignIn", "", subject).await;
            let reply = send(&h.app, "GET", &callback, &cookie, None).await;
            assert_eq!(reply.location.as_deref(), Some("/"), "{subject}");
            let token = reply.cookie(session::COOKIE_NAME_PLAIN).unwrap();
            let now = nwui_api::auth::principal::now_unix_ms() / 1000;
            session::decode(&token, &[auth_support::SECRET], session::COOKIE_NAME_PLAIN, now).unwrap()
        }
    };
    let guard = |claims: serde_json::Map<String, serde_json::Value>| {
        let h = &h;
        async move {
            let now = nwui_api::auth::principal::now_unix_ms() / 1000;
            let token = session::encode(&claims, auth_support::SECRET, session::COOKIE_NAME_PLAIN, now, 3600).unwrap();
            let mut headers = axum::http::HeaderMap::new();
            headers.insert(header::COOKIE, format!("{}={token}", session::COOKIE_NAME_PLAIN).parse().unwrap());
            nwui_api::auth::principal::require_user(&h.db.state, &headers, &auth_support::ctx(), None, nwui_api::auth::principal::TwoFactorGate::Enforce, nwui_api::auth::principal::Use::SessionOnly)
                .await
                .map(|_| ())
                .map_err(|e| e.code)
        }
    };
    assert_eq!(claims_for("a").await["requires2fa"], json!(true), "the admin role policy applies to OAuth too");

    assert_eq!(auth_support::last_seen(&h.db, "admin").await, None);
    let enrolled = claims_for("e").await;
    assert_eq!(auth_support::last_seen(&h.db, "enrolled").await, None);
    assert_eq!(enrolled["requires2fa"], json!(false), "requires2fa carries policy only");
    assert_eq!(guard(enrolled.clone()).await, Err("two_factor_required".into()), "an enrolled user proves the code");
    let secret = nwui_api::auth::totp::generate_secret();
    let sealed = h.db.state.secrets.seal(&secret).unwrap();
    h.db.client.execute("UPDATE users SET totp_secret=$1 WHERE id='enrolled'", &[&sealed]).await.unwrap();
    let now = nwui_api::auth::principal::now_unix_ms();
    let code = nwui_api::auth::totp::code_at(&nwui_api::auth::totp::decode_secret(&secret).unwrap(), now as u64);
    let token = session::encode(&enrolled, auth_support::SECRET, session::COOKIE_NAME_PLAIN, now / 1000, 3600).unwrap();
    let account = nwui_api::app::with_request_context(nwui_api::auth::account::router().with_state(h.db.state.clone()), None);
    let verified = send(&account, "POST", "/api/ui/v1/forms/account.verifyTwoFactor",
        &format!("authjs.session-token={token}"), Some(&format!("code={code}"))).await;
    assert_eq!(verified.status, StatusCode::OK, "{}", verified.body);
    assert!(verified.cookie(session::COOKIE_NAME_PLAIN).is_some());
    assert!(auth_support::last_seen(&h.db, "enrolled").await.is_some());
    // Disabling 2FA later must not trap the same session in forced enrollment.
    h.db.client.execute("UPDATE users SET totp_enabled = false WHERE id = 'enrolled'", &[]).await.unwrap();
    assert_eq!(guard(enrolled).await, Ok(()));

    let plain = claims_for("p").await;
    assert!(auth_support::last_seen(&h.db, "plain").await.is_some());
    assert_eq!(plain["requires2fa"], json!(false));
    assert_eq!(guard(plain).await, Ok(()), "no policy and not enrolled: nothing to ask");
}

async fn issuer_change_during_exchange_is_refused(link: bool) {
    let h = harness().await;
    let session = if link { password_user(&h, UserRow::default()).await } else { String::new() };
    let (callback, cookie) = authorize(&h, if link { "account.startLink" } else { "login.oauthSignIn" }, &session, "old-subject").await;
    let entered = Arc::new(tokio::sync::Notify::new());
    let resume = Arc::new(tokio::sync::Notify::new());
    *h.idp.token_barrier.lock().unwrap() = Some((entered.clone(), resume.clone()));
    let app = h.app.clone();
    let pending = tokio::spawn(async move { send(&app, "GET", &callback, &cookie, None).await });
    tokio::time::timeout(std::time::Duration::from_secs(3), entered.notified()).await.unwrap();
    h.db.client.execute("UPDATE oauth_providers SET issuer='https://new.example.test' WHERE id='kc'", &[]).await.unwrap();
    resume.notify_one();
    let reply = pending.await.unwrap();
    assert_eq!(reply.location.as_deref(), Some(if link { oidc::LINK_FAILED } else { oidc::LOGIN_FAILED }), "a callback verified against the old issuer must not attach or resolve an identity under the new one");
    assert!(tx_cleared(&reply));
    assert_eq!(h.db.client.query_one("SELECT count(*) FROM oauth_accounts", &[]).await.unwrap().get::<_, i64>(0), 0);
    assert_eq!(h.db.client.query_one("SELECT count(*) FROM users", &[]).await.unwrap().get::<_, i64>(0), if link { 1 } else { 0 });
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn audit_s5_inflight_signin_cannot_cross_an_issuer_change() {
    issuer_change_during_exchange_is_refused(false).await;
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn audit_s5_inflight_link_cannot_cross_an_issuer_change() {
    issuer_change_during_exchange_is_refused(true).await;
}

#[tokio::test]
#[ignore = "real PostgreSQL"]
async fn anonymous_oidc_discovery_is_bounded_per_ip() {
    let h = harness().await;
    let mut jobs = tokio::task::JoinSet::new();
    for _ in 0..35 {
        let app = h.app.clone();
        jobs.spawn(async move { send(&app,"POST","/api/ui/v1/forms/login.oauthSignIn","",Some("providerId=kc")).await.status });
    }
    let mut limited = 0;
    while let Some(result) = jobs.join_next().await { if result.unwrap() == StatusCode::TOO_MANY_REQUESTS { limited += 1; } }
    assert_eq!(limited, 5);
    assert_eq!(*h.idp.discovery_calls.lock().unwrap(), 30);
    assert_eq!(send_at(&h.app,"POST","/api/ui/v1/forms/login.oauthSignIn","",Some("providerId=kc"),"203.0.113.21").await.status,StatusCode::OK);
    assert!(h.db.state.runtime.login_throttle.begin_ip("203.0.113.20",nwui_api::auth::principal::now_unix_ms()).is_some(),"OIDC must not consume password attempts");
    h.idp.discovery.lock().unwrap()["issuer"] = json!("https://wrong.test");
    for _ in 0..30 {
        assert_eq!(send_at(&h.app,"POST","/api/ui/v1/forms/login.oauthSignIn","",Some("providerId=kc"),"2001:db8::22").await.status,StatusCode::BAD_GATEWAY);
    }
    assert_eq!(send_at(&h.app,"POST","/api/ui/v1/forms/login.oauthSignIn","",Some("providerId=kc"),"2001:db8::22").await.status,StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(send_at(&h.app, "POST", START_SIGN_IN, "", Some("providerId=kc"), "2001:db8::23").await.status, StatusCode::BAD_GATEWAY);
    assert_eq!(*h.idp.discovery_calls.lock().unwrap(), 62);
}

#[tokio::test]
#[ignore = "real PostgreSQL"]
async fn shared_ipv6_lock_blocks_oidc_before_discovery_and_callback_exchange() {
    let h = harness().await;
    let address = "2001:db8:1::2";
    let (path, cookie) = authorize(&h, "login.oauthSignIn", "", "alice").await;
    for _ in 0..MAX_IP_FAILURES {
        h.db.state.runtime.login_throttle.record_ip_failure("2001:db8:1::1", now_unix_ms());
    }
    let start = send_at(&h.app, "POST", START_SIGN_IN, "", Some("providerId=kc"), address).await;
    assert_eq!(start.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(start.body["error"]["code"], "rate_limited");
    let callback = send_at(&h.app, "GET", &path, &cookie, None, address).await;
    assert_eq!(callback.location.as_deref(), Some(oidc::LOGIN_FAILED));
    assert!(tx_cleared(&callback));
    assert_eq!(*h.idp.discovery_calls.lock().unwrap(), 1);
    assert_eq!(*h.idp.token_calls.lock().unwrap(), 0);
    assert_eq!(send(&h.app, "GET", &path, &cookie, None).await.location.as_deref(), Some(oidc::LOGIN_FAILED));
    assert!(audit_rows(&h.db.client, "auth:ip-locked").await.is_empty());
    let log = std::fs::read_to_string(&h.db.auth_log).unwrap();
    assert_eq!(log.lines().count(), 2);
    assert!(log.lines().all(|line| line.ends_with("ip=2001:db8:1::2 reason=ip_throttled")));
}

#[tokio::test]
#[ignore = "real PostgreSQL"]
async fn oidc_rechecks_capacity_after_exchange_without_reserving_during_it() {
    let h = harness().await;
    let throttle = &h.db.state.runtime.login_throttle;
    for _ in 1..MAX_IP_FAILURES {
        throttle.record_ip_failure("203.0.113.20", now_unix_ms());
    }
    let (callback, cookie) = authorize(&h, "login.oauthSignIn", "", "alice").await;
    let entered = Arc::new(tokio::sync::Notify::new());
    let resume = Arc::new(tokio::sync::Notify::new());
    *h.idp.token_barrier.lock().unwrap() = Some((entered.clone(), resume.clone()));
    let app = h.app.clone();
    let request = tokio::spawn(async move { send(&app, "GET", &callback, &cookie, None).await });
    tokio::time::timeout(WAIT, entered.notified()).await.unwrap();
    let last_slot = throttle.begin_ip("203.0.113.20", now_unix_ms()).unwrap();
    resume.notify_one();
    let reply = request.await.unwrap();
    assert_eq!(reply.location.as_deref(), Some(oidc::LOGIN_FAILED));
    assert!(tx_cleared(&reply));
    assert!(audit_rows(&h.db.client, "auth:ip-locked").await.is_empty());
    assert!(audit_rows(&h.db.client, "account:oauth-signup").await.is_empty());
    assert!(!h.db.auth_log.exists());
    drop(last_slot);
    assert!(throttle.begin_ip("203.0.113.20", now_unix_ms()).is_some());
}

#[tokio::test]
#[ignore = "real PostgreSQL"]
async fn oidc_email_display_tracks_verified_callbacks() {
    let h = harness().await;
    for verified in [false, true, false] {
        *h.idp.email_verified.lock().unwrap() = Some(json!(verified));
        let (path,cookie) = authorize(&h,"login.oauthSignIn","","verified-sub").await;
        let reply = send(&h.app,"GET",&path,&cookie,None).await;
        assert_eq!(reply.status, StatusCode::FOUND);
        let users = nwui_api::admin::users::list(&h.db.state).await.unwrap();
        assert_eq!(users.len(),1);
        assert_eq!(users[0].email.as_deref(), if verified {Some("kim@idp.test")} else {None});
        assert!(!users[0].approved);
    }
    let row=h.db.client.query_one("SELECT u.email, a.email, a.email_verified FROM users u JOIN oauth_accounts a ON a.user_id=u.id",&[]).await.unwrap();
    assert!(row.get::<_,Option<String>>(0).is_none());
    assert_eq!(row.get::<_,Option<String>>(1).as_deref(),Some("kim@idp.test"));
    assert!(!row.get::<_,bool>(2));
}


#[tokio::test]
#[ignore = "real DB"]
async fn q3_i2_first_callback_consumes_even_a_failed_transaction() {
    let h=harness().await;
    let (callback,cookie)=authorize(&h,"login.oauthSignIn","","replay").await;
    let cancelled=send(&h.app,"GET","/api/auth/callback/kc?error=access_denied",&cookie,None).await;
    assert_eq!(cancelled.location.as_deref(), Some(oidc::LOGIN_FAILED));
    assert!(tx_cleared(&cancelled));
    let replay=send(&h.app,"GET",&callback,&cookie,None).await;
    assert_eq!(replay.location.as_deref(),Some(oidc::LOGIN_FAILED));
    assert!(h.db.client.query_opt("SELECT id FROM users WHERE email='replay@example.test'",&[]).await.unwrap().is_none());
}

#[tokio::test]
#[ignore = "real DB"]
async fn q3_w14_secure_transaction_cookie_is_host_only() {
    let h=harness().await;
    let req=Request::builder().method("POST").uri("/api/ui/v1/forms/login.oauthSignIn")
        .header("host","admin.example.test").header("x-forwarded-proto","https")
        .header("origin","https://admin.example.test").header("content-type","application/x-www-form-urlencoded")
        .extension(ConnectInfo(SocketAddr::from(([127,0,0,1],40000))))
        .body(Body::from("providerId=kc")).unwrap();
    let response=h.app.clone().oneshot(req).await.unwrap();
    assert_eq!(response.status(),StatusCode::OK);
    let cookie=response.headers().get("set-cookie").unwrap().to_str().unwrap();
    assert!(cookie.starts_with("__Host-nwui-oauth-tx="),"{cookie}");
    assert!(cookie.contains("Path=/;") && cookie.contains("; Secure") && !cookie.contains("Domain="));
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn an_external_sign_in_passes_while_app_codes_are_closed() {
    let h = harness().await;
    password_user(&h, UserRow { id: "u1", email: "u1@example.test", totp_enabled: true, ..Default::default() }).await;
    let secret = h.db.state.secrets.seal(&nwui_api::auth::totp::generate_secret()).unwrap();
    h.db.client.execute("UPDATE users SET totp_secret = $1 WHERE id = 'u1'", &[&secret]).await.unwrap();
    h.db.client.execute("INSERT INTO oauth_accounts (provider_id, subject, user_id) VALUES ('kc', 's1', 'u1')", &[]).await.unwrap();
    h.db.client.execute("INSERT INTO app_settings (id, require_2fa_oauth, require_2fa_admin, require_2fa_user) VALUES ('current', false, false, false)", &[]).await.unwrap();
    let key = auth_support::wrong_app_codes(&h.db, "u1", nwui_api::auth::throttle::MAX_FAILURES - 1).await;
    // A callback without its request is refused and is not a wrong app code.
    let (callback, _) = authorize(&h, "login.oauthSignIn", "", "s1").await;
    let refused = send(&h.app, "GET", &callback, "", None).await;
    assert_ne!(refused.location.as_deref(), Some("/"));
    assert!(!auth_support::app_codes_closed(&h.db, &key));
    auth_support::wrong_app_codes(&h.db, "u1", 1).await;
    assert!(auth_support::app_codes_closed(&h.db, &key));
    let (callback, cookie) = authorize(&h, "login.oauthSignIn", "", "s1").await;
    let reply = send(&h.app, "GET", &callback, &cookie, None).await;
    assert_eq!(reply.location.as_deref(), Some("/"));
    assert!(reply.cookie(session::COOKIE_NAME_PLAIN).is_some());
    assert!(auth_support::app_codes_closed(&h.db, &key), "signing in opens nothing");
}
