mod auth_support;
use axum::{body::Body, extract::ConnectInfo, http::Request};
use serde_json::{Value, json};
use std::net::SocketAddr;
use tower::ServiceExt;

fn document() -> Value {
    serde_json::from_str(include_str!("../../../packages/contracts/openapi.json")).unwrap()
}
#[test]
fn openapi_version_matches_product_version() {
    let product: Value =
        serde_json::from_str(include_str!("../../web/package.json")).unwrap();
    assert_eq!(
        document()["info"]["version"],
        product["version"],
        "OpenAPI info.version must move with the web product version"
    );
}

#[test]
fn documented_form_examples_pass_the_real_parsers() {
    use nwui_api::{
        auth::route_policy::ROUTES,
        certificates::service::{form_input, parse_input, parse_pem_input},
        control::{
            reserved_ports::ReservedPorts,
            resources::{self, Resource},
        },
        http_policy::parse_urlencoded_form,
        nodes::relay,
    };

    let doc = document();
    for route in ROUTES.iter().filter(|r| r.path.starts_with("/api/ui/v1/forms/")) {
        let name = route.path.rsplit('/').next().unwrap();
        let operation = &doc["paths"][route.path]["post"];
        let request = &operation["requestBody"]["content"];
        let urlencoded = &request["application/x-www-form-urlencoded"]["examples"];
        let response = &operation["responses"]["200"]["content"]["application/json"]["examples"];
        if route.usage == nwui_api::auth::principal::Use::SessionOnly {
            assert!(operation["description"].as_str().unwrap().contains("Browser workflow only"), "{name}");
            continue;
        }
        assert_eq!(urlencoded, &request["multipart/form-data"]["examples"], "{name}");
        assert!(urlencoded["valid"]["value"].is_object(), "{name} needs a request example");
        assert!(response["success"]["value"].is_object(), "{name} needs a success example");

        for (case, example) in urlencoded.as_object().unwrap() {
            let fields = example["value"].as_object().unwrap();
            let mut body = url::form_urlencoded::Serializer::new(String::new());
            for (key, values) in fields {
                for value in values.as_array().map_or(std::slice::from_ref(values), Vec::as_slice) {
                    body.append_pair(key, value.as_str().unwrap_or_else(|| panic!("{name}/{case}: {key} must be text")));
                }
            }
            let input = parse_urlencoded_form(body.finish().as_bytes()).unwrap();
            let args = operation["x-command-arguments"].as_array().unwrap();
            if name == "node.applyNodeConfig" && case == "defaultPath" {
                assert_eq!(input.args.len(), 1);
            } else if !matches!(name, "apply.applyConfig" | "history.rollback") || case == "valid" {
                assert_eq!(input.args.len(), args.len(), "{name}/{case}: argument count");
                assert!(input.args.iter().all(|s| !s.is_empty()), "{name}/{case}: empty argument");
            }
            let node_command = if name.starts_with("node.") {
                match relay::command(name, &input.args[0], &input) {
                    Ok(command) => Some(command),
                    Err(err) => {
                        assert_eq!(case, "invalid", "{name}/{case}: {}", err.message);
                        assert_eq!(json!(err.message), response["invalid"]["value"]["result"]["error"], "{name}");
                        assert_eq!(json!(err.field_errors), response["invalid"]["value"]["result"]["fieldErrors"], "{name}");
                        continue;
                    }
                }
            } else {
                None
            };

            let parsed = match name {
                "reverse-proxy.createServer" | "reverse-proxy.updateServer"
                | "node.createNodeServer" | "node.updateNodeServer" => {
                    let raw = match &node_command {
                        Some(command) => Ok(command.body.clone().unwrap()),
                        None => resources::form_body(Resource::Server, &input),
                    };
                    raw.and_then(|value| resources::parse_server(&value, &ReservedPorts::default()))
                        .map(|server| {
                            assert_eq!(server["serverName"], "app.example.test", "{name}");
                            assert_eq!(
                                server["config"]["locations"][0]["resolveAtRuntime"], true, "{name}"
                            );
                            if name.contains("update") {
                                assert_eq!(server["certificateId"], "cert-1", "{name}");
                                assert_eq!(server["config"]["ipAccess"]["mode"], "whitelist", "{name}");
                                let tls = &server["config"]["tlsOptions"];
                                assert_eq!(tls["http2"], true, "{name}: parsed HTTP/2");
                                assert_eq!(tls["hsts"]["enabled"], true, "{name}: parsed HSTS");
                                assert_eq!(tls["hsts"]["maxAge"].as_f64(), Some(31536000.0), "{name}: parsed HSTS max-age");
                            }
                        })
                }
                "certificates.createCertificate" | "certificates.updateCertificate"
                | "node.createNodeCertificate" | "node.updateNodeCertificate" => {
                    let raw = node_command.as_ref().map_or_else(|| form_input(&input), |cmd| cmd.body.clone().unwrap());
                    parse_input(&raw).map(|cert| {
                        assert_eq!(cert.domains, ["app.example.test"], "{name}");
                        assert_eq!(cert.email, "operator@example.test", "{name}");
                        assert!(cert.staging, "{name}");
                    })
                }
                "certificates.importCertificate" | "certificates.replaceCertificate"
                | "node.importNodeCertificate" | "node.replaceNodeCertificate" => {
                    let raw = node_command.as_ref().map_or_else(
                        || json!({"certPem":input.get("certPem"),"keyPem":input.get("keyPem")}),
                        |cmd| cmd.body.clone().unwrap(),
                    );
                    // Only the form parser is exercised. The documented PEM values are placeholders.
                    parse_pem_input(&raw).map(|_| ())
                }
                "reverse-proxy.patchServer" | "node.patchNodeServer" => {
                    resources::patch_server_form(&input).map(|(body, ignored)| {
                        assert_eq!(body, json!({"enabled":false,"version":"12"}));
                        assert_eq!(ignored, ["futureOption"]);
                        if let Some(command) = node_command {
                            assert_eq!(command.path, "/api/v1/servers/server-1/fields");
                            assert_eq!(command.body, Some(body));
                        }
                    })
                }
                "node.applyNodeConfig" => {
                    let command = node_command.unwrap();
                    assert_eq!(command.path, "/api/v1/apply");
                    assert_eq!(command.retry, input.args.get(1).map_or("/nodes/node-1/reverse-proxy", String::as_str));
                    Ok(())
                }
                _ => continue,
            };

            match case.as_str() {
                "invalid" => {
                    let err = parsed.expect_err(&format!("{name}: invalid example was accepted"));
                    let expected = &response["invalid"]["value"]["result"];
                    assert_eq!(json!(err.message), expected["error"], "{name}");
                    assert_eq!(json!(err.field_errors), expected["fieldErrors"], "{name}");
                }
                _ => parsed.unwrap_or_else(|err| {
                    panic!("{name}/{case}: documented request rejected: {:?}", err.field_errors)
                }),
            }
        }
    }
}

fn validator(name: &str) -> jsonschema::Validator {
    let doc = document();
    let schema = json!({"$schema":"https://json-schema.org/draft/2020-12/schema", "$ref":format!("#/components/schemas/{name}"),"components":doc["components"]});
    jsonschema::draft202012::options().should_validate_formats(true).build(&schema).unwrap()
}
#[test]
fn every_published_response_schema_compiles_without_external_resolution() {
    for name in document()["components"]["schemas"].as_object().unwrap().keys() {
        validator(name);
    }
}
#[test]
fn public_contracts_reject_secret_fields_and_invalid_dates() {
    let valid = json!({"id":"u","email":null,"displayName":null,"role":"viewer","enabled":true,"approved":true,"hasPassword":false,"totpEnabled":false,"createdAt":"2026-09-23T00:00:00Z", "lastSeenAt":null});
    let schema = validator("AdminUserView");
    assert!(schema.is_valid(&valid));
    let mut missing = valid.clone();
    missing.as_object_mut().unwrap().remove("displayName");
    assert!(!schema.is_valid(&missing));
    for name in ["passwordHash", "totpSecret", "tokenEnc", "clientSecretEnc"] {
        let mut leaked = valid.clone(); leaked[name] = json!("must-not-leak");
        assert!(!schema.is_valid(&leaked));
    }
    for field in ["createdAt", "lastSeenAt"] {
        let mut bad = valid.clone();
        bad[field] = json!("yesterday");
        assert!(!schema.is_valid(&bad));
    }
}

#[tokio::test]
#[ignore = "real PostgreSQL"]
async fn browser_api_responses_match_the_generated_client_contract() {
    let db = auth_support::test_db().await;
    auth_support::insert_user(&db.client, auth_support::UserRow {id:"contract-admin",role:"admin",email:"contract@example.test",totp_enabled:true,..Default::default()}, Some("hash-for-test")).await;
    db.client.execute("INSERT INTO oauth_providers(id,name,issuer,client_id,client_secret_enc) VALUES('contract','Contract','https://identity.example.test','cid','sealed-test-value')",&[]).await.unwrap();
    db.client.execute("INSERT INTO notifications(id,type,severity,title) VALUES('contract','cert.issued','success','issued')",&[]).await.unwrap();
    let now = nwui_api::auth::principal::now_unix_ms()/1000;
    let claims = json!({"sub":"contract-admin","id":"contract-admin","sv":3});
    let token=nwui_api::auth::session::encode(claims.as_object().unwrap(),auth_support::SECRET,nwui_api::auth::session::COOKIE_NAME_PLAIN,now,3600).unwrap();
    db.client.execute("UPDATE users SET last_seen_at='2026-11-01T09:30:00Z' WHERE id='contract-admin'", &[]).await.unwrap();
    let app=nwui_api::server::router(db.state.clone());
    for (path,name) in [
        ("/api/ui/v1/session","SessionView"),
        ("/api/ui/v1/account","AccountView"),
        ("/api/ui/v1/account/2fa","TwoFactorView"),
        ("/api/ui/v1/admin/users","AdminUserListItem"),
        ("/api/ui/v1/admin/users/contract-admin","AdminUserView"),
        ("/api/ui/v1/admin/security","SecurityView"),
        ("/api/ui/v1/admin/oauth/contract","ProviderDetail"),
        ("/api/ui/v1/admin/settings/general","GeneralSettingsView"),
        ("/api/ui/v1/account/tokens","TokenApiList"),
        ("/api/ui/v1/admin/tokens","TokenApiList"),
        ("/api/ui/v1/notifications","NotificationFeed"),
        ("/api/ui/v1/admin/settings/smtp","SmtpView"),
    ] {
        let response=app.clone().oneshot(Request::builder().uri(path).header("host","ui.example.test").header("cookie",format!("authjs.session-token={token}")).extension(ConnectInfo(SocketAddr::from(([127,0,0,1],12345)))).body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(response.status(),200,"{path}");
        let body=axum::body::to_bytes(response.into_body(),1<<20).await.unwrap();
        let value:Value=serde_json::from_slice(&body).unwrap();
        let value = if name == "AdminUserListItem" {
            assert_eq!(value.as_array().unwrap().len(), 1);
            value[0].clone()
        } else { value };
        let schema=validator(name);
        let errors:Vec<_>=schema.iter_errors(&value).map(|e|e.to_string()).collect();
        assert!(errors.is_empty(),"{path} violates {name}: {errors:?}");
        if matches!(name, "AdminUserView" | "AdminUserListItem") {
            assert_eq!(value["lastSeenAt"], "2026-11-01T09:30:00.000Z");
            let mut missing = value.clone();
            missing.as_object_mut().unwrap().remove("lastSeenAt");
            assert!(!schema.is_valid(&missing));
        }
        if name == "AdminUserView" {
            assert_eq!(value["totpEnabled"], true);
            let mut missing = value.clone(); missing.as_object_mut().unwrap().remove("totpEnabled");
            assert!(!schema.is_valid(&missing), "the factor state is required by the admin detail");
        }
    }
}

#[tokio::test]
#[ignore = "real PostgreSQL"]
async fn registered_local_page_projections_match_the_schema_with_real_rows() {
    let db = auth_support::test_db().await;
    auth_support::insert_user(&db.client, auth_support::UserRow {role:"admin",..Default::default()}, None).await;
    db.client.batch_execute(r#"
      INSERT INTO upstreams(id,name,servers) VALUES('item','backend','["127.0.0.1:9000"]');
      INSERT INTO certificates(id,domains,alias,status,source,cert_pem,key_pem,issue_log)
        VALUES('item','["example.test"]','Contract certificate','issued','manual','PRIVATE_CERT','PRIVATE_KEY','[{"at":"2026-09-23T00:00:00Z","level":"info","msg":"issued"}]');
      INSERT INTO certificate_jobs(id,certificate_id,kind,mode,state,payload_enc,actor)
        VALUES('PRIVATE_JOB','item','http','renew','active','PRIVATE_PAYLOAD','{}');
      INSERT INTO certificate_restore_holds(id,certificate_id,job_id,display_name,kind,step,txt_names) VALUES
        ('0d6c6c1e-3c52-4a3e-9a55-6d1f8f0b7a21','item','PRIVATE_JOB','PRIVATE_HOLD_A','http','active','["PRIVATE_TXT"]'),
        ('0d6c6c1e-3c52-4a3e-9a55-6d1f8f0b7a22','item',NULL,'PRIVATE_HOLD_B','manual_dns','awaiting-dns','["PRIVATE_TXT"]');
      INSERT INTO nginx_servers(id,server_name,listen,upstream_id,certificate_id,config)
        VALUES('item','example.test',8081,'item','item','{"tlsPort":8443}');
      INSERT INTO nginx_streams(id,listen,protocol,proxy_pass) VALUES('item',9001,'tcp','127.0.0.1:9000');
      INSERT INTO audit_logs(id,action,target,via) VALUES('item','contract:test','item','{"kind":"token","id":"fixture","name":"<automation>"}');
      INSERT INTO config_snapshots(id,label,data) VALUES('item','contract','{"upstreams":[],"servers":[],"streams":[]}');
      INSERT INTO nodes(id,name,base_url,token_enc,token_role,instance_id) VALUES('node','Test node','http://127.0.0.1:1','unreadable','admin','contract-instance');
    "#).await.unwrap();
    let claims=json!({"id":"u1","sv":3});
    let token=nwui_api::auth::session::encode(claims.as_object().unwrap(),auth_support::SECRET,nwui_api::auth::session::COOKIE_NAME_PLAIN,nwui_api::auth::principal::now_unix_ms()/1000,3600).unwrap();
    let app=nwui_api::server::router(db.state.clone());
    let doc=document();
    let registry=doc["x-view-registry"].as_object().expect("published view registry");
    assert!(registry.len()>=50);
    let mut held_seen=false;
    let mut held_list_seen=false;
    for (pattern,entry) in registry {
        let path=pattern.replace("{nodeId}","node").replace("{id}","item");
        let uri=format!("/api/ui/v1/views?{}",url::form_urlencoded::Serializer::new(String::new()).append_pair("path",&path).finish());
        let response=app.clone().oneshot(Request::builder().uri(uri).header("host","ui.example.test").header("cookie",format!("authjs.session-token={token}")).extension(ConnectInfo(SocketAddr::from(([127,0,0,1],12345)))).body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(response.status(),200,"{pattern}: {path}");
        let bytes=axum::body::to_bytes(response.into_body(),1<<20).await.unwrap();
        let body:Value=serde_json::from_slice(&bytes).unwrap();
        let schema=json!({"$schema":"https://json-schema.org/draft/2020-12/schema","allOf":[entry["schema"]],"components":doc["components"]});
        let checker=jsonschema::draft202012::options().should_validate_formats(true).build(&schema).unwrap();
        let errors:Vec<_>=checker.iter_errors(&body).map(|e|e.to_string()).collect();
        assert!(errors.is_empty(),"{pattern}: {errors:?}; body={body}");
        assert!(!String::from_utf8_lossy(&bytes).contains("PRIVATE_"),"secret leak at {path}");
        if pattern == "/certificates" {
            held_list_seen = true;
            assert_eq!(body["data"]["items"][0]["held"], "renew");
            let mut missing = body.clone();
            missing["data"]["items"][0].as_object_mut().unwrap().remove("held");
            assert!(!checker.is_valid(&missing), "a forgotten mark must not read as not held");
        }
        if pattern == "/certificates/{id}" {
            held_seen = true;
            // One hold of a job and one without: both branches of `mode` meet the schema.
            assert_eq!(body["data"]["restoreHolds"], json!([
                {"kind":"http","mode":"renew","step":"active"},
                {"kind":"manual_dns","mode":null,"step":"awaiting-dns"}
            ]));
            let mut leaked = body.clone();
            leaked["data"]["restoreHolds"][0]["txtNames"] = json!([]);
            assert!(!checker.is_valid(&leaked), "a hold carries no TXT name");
            let mut missing = body.clone();
            missing["data"].as_object_mut().unwrap().remove("restoreHolds");
            assert!(!checker.is_valid(&missing), "a forgotten field must not read as not held");
        }
    }
    assert!(held_seen && held_list_seen, "the certificate pages are registered");
    nwui_api::nodes::service::ensure_instance_id(&db.state).await.unwrap();
    auth_support::gateway_issuer(&db.client).await;
    db.client.execute("INSERT INTO gateway_tokens(id,name,token_hash,role,created_by_user_id) VALUES('schema-gateway','Schema test',$1,'admin','q3-gateway-issuer')",&[&nwui_api::auth::token_digest("schema-test-token")]).await.unwrap();
    for (pattern,operations) in doc["paths"].as_object().unwrap() {
        if !pattern.starts_with("/api/v1/") { continue; }
        let Some(schema)=operations.pointer("/get/responses/200/content/application~1json/schema") else { continue; };
        let path=pattern.replace("{id}","item");
        let response=app.clone().oneshot(Request::builder().uri(&path).header("host","ui.example.test")
            .header("authorization","Bearer schema-test-token").header("x-gateway-version",&db.state.config.version)
            .extension(ConnectInfo(SocketAddr::from(([127,0,0,1],12345)))).body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(response.status(),200,"node {path}");
        let bytes=axum::body::to_bytes(response.into_body(),1<<20).await.unwrap();
        let body:Value=serde_json::from_slice(&bytes).unwrap();
        let wrapped=json!({"$schema":"https://json-schema.org/draft/2020-12/schema","allOf":[schema],"components":doc["components"]});
        let checker=jsonschema::draft202012::options().should_validate_formats(true).build(&wrapped).unwrap();
        let errors:Vec<_>=checker.iter_errors(&body).map(|e|e.to_string()).collect();
        assert!(errors.is_empty(),"node {pattern}: {errors:?}; body={body}");
        assert!(!String::from_utf8_lossy(&bytes).contains("PRIVATE_"),"secret leak at {path}");
    }
}

const BROWSER_AUDIT_PATHS: [(&str, &str, &str); 7] = [
    ("/api/ui/v1/metrics", "get", "application/json"),
    ("/api/nodes/{id}/metrics", "get", "application/json"),
    ("/api/ui/v1/logs/stream", "get", "text/event-stream"),
    ("/api/nodes/{id}/logs/stream", "get", "text/event-stream"),
    ("/api/certificates/{id}/cancel", "post", "application/json"),
    ("/api/ui/v1/certificates/{id}/cancel", "post", "application/json"),
    ("/api/nodes/{id}/certificates/{cid}/cancel", "post", "application/json"),
];

fn response_validator(schema: &Value) -> jsonschema::Validator {
    let doc = document();
    let wrapped = json!({"$schema":"https://json-schema.org/draft/2020-12/schema", "allOf":[schema], "components":doc["components"]});
    jsonschema::draft202012::options().should_validate_formats(true).build(&wrapped).unwrap()
}

#[test]
fn browser_metrics_logs_and_cancel_routes_are_contractual() {
    let doc = document();
    let mut operation_ids = std::collections::HashSet::new();
    for (path, method, content_type) in BROWSER_AUDIT_PATHS {
        let operation = &doc["paths"][path][method];
        assert!(operation.is_object(), "browser endpoint missing from OpenAPI: {method} {path}");
        let id = operation["operationId"].as_str().expect("generated client operation name");
        assert!(operation_ids.insert(id), "distinct browser operations: {id}");
        assert_eq!(operation["security"], json!([{"browserSession":[]},{"userToken":[]}]), "{path}");
        let success = &operation["responses"]["200"]["content"][content_type]["schema"];
        assert!(success.is_object(), "missing {content_type} response for {path}");
        if method == "post" {
            let success = response_validator(success);
            assert!(success.is_valid(&json!({"ok":true})), "browser cancel uses ok, not the node cancelled envelope");
            assert!(!success.is_valid(&json!({"cancelled":true})));
            let failure = response_validator(&operation["responses"]["default"]["content"]["application/json"]["schema"]);
            for body in [json!({"ok":false,"error":"refused"}), json!({"ok":false,"error":"offline","code":"unreachable"}), json!({"error":{"code":"session_required","message":"sign in"}})] {
                assert!(failure.is_valid(&body), "{path} must type every real error envelope: {body}");
            }
        } else if content_type == "text/event-stream" {
            assert_eq!(success["type"], "string", "SSE carries raw log data, not a JSON response");
        } else {
            assert_eq!(success["$ref"], "#/components/schemas/MetricsResponse");
        }
    }
}

#[tokio::test]
#[ignore = "real PostgreSQL"]
async fn browser_stream_and_cancel_errors_match_the_documented_envelopes() {
    let db = auth_support::test_db().await;
    let app = nwui_api::server::router(db.state.clone());
    let doc = document();
    for (pattern, method, _) in BROWSER_AUDIT_PATHS {
        let path = pattern.replace("{id}", "unknown-node").replace("{cid}", "unknown-cert");
        let response = app.clone().oneshot(Request::builder().method(method.to_uppercase().as_str()).uri(path)
            .header("host", "ui.example.test").header("origin", "http://ui.example.test")
            .extension(ConnectInfo(SocketAddr::from(([127,0,0,1],12345)))).body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(response.status(), 401, "{method} {pattern} must require a browser session");
        let bytes = axum::body::to_bytes(response.into_body(), 1 << 20).await.unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        let response = &doc["paths"][pattern][method]["responses"]["default"];
        let response = response["$ref"].as_str().map_or(response, |reference| doc.pointer(reference.strip_prefix('#').unwrap()).unwrap());
        let schema = &response["content"]["application/json"]["schema"];
        assert!(schema.is_object(), "missing browser error contract for {pattern}");
        assert!(response_validator(schema).is_valid(&body), "{pattern}: {body}");
    }
}

#[test]
fn http2_contract_is_optional_strict_boolean_in_tls_options() {
    let options=validator("NodeTlsOptions");
    for value in [json!({}),json!({"http2":true}),json!({"http2":false})] {assert!(options.is_valid(&value));}
    for value in [Value::Null,json!(0),json!("true"),json!({}),json!([])] {assert!(!options.is_valid(&json!({"http2":value})));}
    for name in ["NodeServerInput","NodeServerConfig"] {
        assert!(document()["components"]["schemas"][name].to_string().contains("NodeTlsOptions"));
    }
}

#[test]
fn audit_provenance_accepts_old_browser_rows_and_rejects_unknown_token_fields() {
    for name in ["AuditRowView","AuditRecordView","NodeAuditRow","NodeAuditDetail"] {
        let schema=validator(name);
        let mut row=json!({"id":"audit","createdAt":"2026-11-17T00:00:00Z","action":"config:write","target":null,"actorEmail":"owner@example.test","actorLabel":"owner@example.test","ip":null});
        if matches!(name,"AuditRecordView"|"NodeAuditDetail") { row["before"]=Value::Null; row["after"]=Value::Null; }
        assert!(schema.is_valid(&row),"{name}: older rows may omit via");
        row["via"]=Value::Null; assert!(schema.is_valid(&row),"{name}: browser via is null");
        row["via"]=json!({"kind":"token","id":"id","name":"<token>"}); assert!(schema.is_valid(&row),"{name}: token via");
        row["via"]["rawToken"]=json!("must-not-appear"); assert!(!schema.is_valid(&row),"{name}: extra via fields rejected");
    }
}

#[test]
fn null_tls_server_input_contract_preserves_plain_server_requests() {
    let schema=&document()["components"]["schemas"]["NodeServerInput"]["properties"]["tls"];
    let doc=document();let full=json!({"$ref":"#/components/schemas/NodeServerInput","components":doc["components"]});
    let check=jsonschema::validator_for(&full).unwrap();
    let base=json!({"serverName":"plain.test","listen":18080,"proxyPass":"http://127.0.0.1:9000","tls":null});
    assert!(check.is_valid(&base),"{schema}");
    for bad in [json!(5),json!("x"),json!([])] {let mut value=base.clone();value["tls"]=bad;assert!(!check.is_valid(&value));}
}

#[tokio::test]
#[ignore = "real PostgreSQL"]
async fn retention_settings_use_browser_admin_authority_and_validate_both_fields() {
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};

    let db = auth_support::test_db().await;
    for role in ["admin", "editor", "viewer"] {
        let email = format!("{role}@example.test");
        auth_support::insert_user(&db.client, auth_support::UserRow {
            id: role, role, email: &email, totp_enabled: true, ..Default::default()
        }, None).await;
    }
    let credential = format!("nwu_u_{}", URL_SAFE_NO_PAD.encode([7; 32]));
    db.client.execute(
        "INSERT INTO access_tokens(id,name,kind,owner_user_id,token_hash,token_suffix,scopes)
         VALUES('pat','contract fixture','user','admin',$1,'test','[\"user:manage\"]')",
        &[&nwui_api::auth::token_digest(&credential)],
    ).await.unwrap();

    let router = nwui_api::server::router(db.state.clone());
    let endpoint = "/api/ui/v1/admin/settings/retention";
    let request = |method, uri: String, role: &'static str, origin, input: String| {
        let mut request = Request::builder().method(method).uri(uri).header("host", "ui.example.test")
            .header("origin", origin).header("content-type", "application/x-www-form-urlencoded")
            .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 12345))));
        if role == "token" {
            request = request.header("authorization", format!("Bearer {credential}"));
        } else {
            let claims = json!({"id":role,"sv":3});
            let cookie = nwui_api::auth::session::encode(
                claims.as_object().unwrap(), auth_support::SECRET, nwui_api::auth::session::COOKIE_NAME_PLAIN,
                nwui_api::auth::principal::now_unix_ms()/1000, 3600,
            ).unwrap();
            request = request.header("cookie", format!("authjs.session-token={cookie}"));
        }
        router.clone().oneshot(request.body(Body::from(input)).unwrap())
    };
    let origin = "http://ui.example.test";
    let fields = |audit, history| url::form_urlencoded::Serializer::new(String::new())
        .append_pair("auditRetentionDays", audit).append_pair("historyRetentionDays", history).finish();
    for role in ["viewer", "editor", "token"] {
        for (method, path, body) in [
            ("GET", endpoint.to_owned(), String::new()),
            ("PUT", endpoint.to_owned(), fields("90", "30")),
            ("GET", format!("{endpoint}/estimate?{}", fields("90", "30")), String::new()),
        ] {
            assert_eq!(request(method, path, role, origin, body).await.unwrap().status(), 403);
        }
    }
    assert_eq!(
        request("PUT", endpoint.into(), "admin", "https://foreign.example.test", fields("90", "30")).await.unwrap().status(), 403,
    );
    for (field, invalid) in [
        ("auditRetentionDays", ["0", "89", "3651", "-90", "90.0", "90d"]),
        ("historyRetentionDays", ["0", "29", "3651", "-30", "30.0", "30d"]),
    ] {
        for value in invalid {
            let body = if field.starts_with("audit") { fields(value, "30") } else { fields("90", value) };
            let response = request("PUT", endpoint.into(), "admin", origin, body).await.unwrap();
            assert_eq!(response.status(), 400, "{field}={value}");
            let response: Value = serde_json::from_slice(&axum::body::to_bytes(response.into_body(), 1<<20).await.unwrap()).unwrap();
            assert!(response["error"]["fieldErrors"][field].is_string());
        }
    }
    let missing = format!("{}&expectedAuditRetentionDays=", fields("90", "30"));
    let response = request("PUT", endpoint.into(), "admin", origin, missing).await.unwrap();
    assert_eq!(response.status(), 400);
    let missing_error: Value = serde_json::from_slice(&axum::body::to_bytes(response.into_body(), 1<<20).await.unwrap()).unwrap();
    assert!(missing_error["error"]["fieldErrors"]["expectedHistoryRetentionDays"].is_string());
    for (method, path, body, schema) in [
        ("GET", endpoint.into(), String::new(), "RetentionSettingsView"),
        ("GET", format!("{endpoint}/estimate?{}", fields("90", "30")), String::new(), "RetentionEstimates"),
        ("PUT", endpoint.into(), format!("{}&expectedAuditRetentionDays=&expectedHistoryRetentionDays=", fields("90", "30")), "RetentionSettingsSaved"),
    ] {
        let response = request(method, path, "admin", origin, body).await.unwrap();
        assert_eq!(response.status(), 200);
        let value = serde_json::from_slice(&axum::body::to_bytes(response.into_body(), 1<<20).await.unwrap()).unwrap();
        assert!(validator(schema).is_valid(&value), "{schema}: {value}");
    }
    let stale = format!("{}&expectedAuditRetentionDays=&expectedHistoryRetentionDays=", fields("", "45"));
    assert_eq!(request("PUT", endpoint.into(), "admin", origin, stale).await.unwrap().status(), 409);
    let unchanged = db.client.query_one("SELECT audit_retention_days, history_retention_days FROM app_settings WHERE id='current'", &[]).await.unwrap();
    assert_eq!(unchanged.get::<_, i32>(0), 90);
    assert_eq!(unchanged.get::<_, i32>(1), 30);
}
