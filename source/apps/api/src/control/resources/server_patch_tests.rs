use super::*;

fn parse(raw: &Value, before: Option<&Value>) -> Result<Value, ApiError> {
    parse_server_with(raw, &ReservedPorts::default(), &|_| Ok(()), before)
}

fn candidate(before: &Value, raw: Value) -> Result<Value, ApiError> {
    let patch = ServerPatch::parse(&raw)?;
    let mut built = parse(&patch.input(before)?, Some(before))?;
    patch.preserve(before, &mut built)?;
    built["enabled"] = json!(patch.enabled(before));
    Ok(built)
}

fn example() -> Value {
    let mut row = parse(&json!({
        "serverName":"app.example.test www.example.test", "listen":8081,
        "targetMode":"locations",
        "locations":[
            {"mode":"direct","path":"/","proxyPass":"http://app.test:9000","directives":null,"gzipEnabled":false},
            {"mode":"direct","path":"/files","proxyPass":"http://files.test:9000","directives":[],
             "cacheEnabled":true,"ipAccess":{"mode":"blacklist","entries":["192.0.2.10"]}},
        ],
        "serverDirectives":[{"name":"add_header","args":["X-Other","unchanged"]}],
        "certificateId":"cert","tls":{"tlsPort":8443,"redirectHttp":false,"tlsOptions":{"http2":true}},
        "realIp":{"preset":"cloudflare"},"cache":{"enabled":true},"gzip":{"enabled":true},
        "ipAccess":{"mode":"whitelist","entries":["198.51.100.0/24"]},
    }), None).unwrap();
    row["enabled"] = json!(true);
    row
}

pub(super) fn assert_conversion_matrix_row(row: &Value) {
    let mut before = row.clone();
    before["enabled"] = json!(true);
    let scenarios = [
        ("certificateId", json!("matrix-replacement")),
        ("tlsPort", json!(9443)),
        ("redirectHttp", json!(true)),
        ("tlsOptions", json!({"http2":true})),
        ("ipAccess", json!({"mode":"blacklist","entries":["192.0.2.10"]})),
        ("enabled", json!(false)),
        ("realIp", json!({"preset":"cloudflare"})),
        ("cache", json!({"enabled":true})),
        ("gzip", json!({"enabled":true})),
    ];
    for (field, value) in scenarios {
        if before["certificateId"].is_null()
            && matches!(field, "tlsPort" | "redirectHttp" | "tlsOptions")
        {
            continue;
        }
        let result = candidate(&before, json!({(field):value})).unwrap_or_else(|error| {
            panic!("matrix patch for {field} failed: {error:?} ({before})")
        });
        let mut expected = before.clone();
        if field == "certificateId" || field == "enabled" {
            expected[field] = result[field].clone();
            if field == "certificateId" && before["certificateId"].is_null() {
                expected["config"]["tlsPort"] = json!(443);
                expected["config"]["redirectHttp"] = json!(true);
            }
        } else {
            expected["config"][field] = result["config"][field].clone();
        }
        assert_eq!(result, expected, "{field}");
    }
}

#[test]
fn patch_value_matrix_and_known_fields() {
    let valid = [
        ("certificateId", json!("cert-2"), true), ("tlsPort", json!(9443), false),
        ("redirectHttp", json!(true), false), ("tlsOptions", json!({"sslProtocols":"modern"}), true),
        ("ipAccess", json!({"mode":"none"}), true), ("enabled", json!(false), false),
        ("realIp", json!({"preset":"none"}), true), ("cache", json!({"enabled":false}), true),
        ("gzip", json!({"enabled":false}), true),
    ];
    for (field, value, clears) in valid {
        assert!(ServerPatch::parse(&json!({(field): value})).is_ok(), "{field}");
        assert_eq!(ServerPatch::parse(&json!({(field):null})).is_ok(), clears, "{field}");
        assert!(ServerPatch::parse(&json!({(field):[]})).unwrap_err().field_errors.unwrap().contains_key(field));
        let mut form = FormInput::default();
        form.fields.insert(field.into(), vec![String::new()]);
        assert_eq!(patch_server_form(&form).is_ok(), clears, "{field}");
    }
    for field in ["serverName", "listen", "targetMode", "mode", "proxyPass", "upstreamId",
        "locations", "locationDirectives", "serverDirectives", "resolveAtRuntime", "tls"]
    {
        assert!(ServerPatch::parse(&json!({"enabled":true,(field):null}))
            .unwrap_err().field_errors.unwrap().contains_key(field), "{field}");
    }
    for raw in [json!({}), json!({"version":"2"}), json!({"enabeld":true})] {
        assert!(ServerPatch::parse(&raw).unwrap_err().field_errors.unwrap().contains_key("_patch"));
    }
    let form = crate::http_policy::parse_urlencoded_form(b"id=s&enabled=false&future=not-returned").unwrap();
    assert_eq!(patch_server_form(&form).unwrap(), (json!({"enabled":false}), vec![String::from("future")]));
    let repeat = crate::http_policy::parse_urlencoded_form(b"enabled=false&enabled=false").unwrap();
    assert!(patch_server_form(&repeat).is_err());
}

#[test]
fn patch_preserves_complex_rows_and_tls_defaults() {
    let before = example();
    for (name, value) in [
        ("certificateId", json!("replacement")), ("tlsPort", json!(9443)),
        ("redirectHttp", json!(true)), ("tlsOptions", Value::Null),
        ("ipAccess", Value::Null), ("enabled", json!(false)), ("realIp", Value::Null),
        ("cache", Value::Null), ("gzip", Value::Null),
    ] {
        let result = candidate(&before, json!({(name):value})).unwrap();
        let mut other = result.clone();
        if matches!(name, "enabled" | "certificateId") {
            other[name] = before[name].clone();
        } else {
            other["config"][name] = before["config"][name].clone();
        }
        assert_eq!(other, before, "{name}");
    }
    let mut implicit = before.clone();
    let cfg = implicit["config"].as_object_mut().unwrap();
    cfg.remove("tlsPort");
    cfg.remove("redirectHttp");
    let result = candidate(&implicit, json!({"ipAccess":null})).unwrap();
    assert!(result["config"].get("tlsPort").is_none());
    assert!(result["config"].get("redirectHttp").is_none());
    let detached = candidate(&before, json!({"certificateId":null})).unwrap();
    for name in ["tlsPort", "redirectHttp", "tlsOptions"] {
        assert!(detached["config"].get(name).is_none(), "{name}");
        for (row, changes) in [(&before, json!({"certificateId":null,(name):null})), (&detached, json!({(name):null}))] {
            assert!(candidate(row, changes).is_err(), "{name}");
        }
    }
    let attached = candidate(&detached, json!({"certificateId":"new"})).unwrap();
    assert_eq!(attached["config"]["tlsPort"], 443);
    assert_eq!(attached["config"]["redirectHttp"], true);
    let attached = candidate(&detached, json!({"certificateId":"new","tlsPort":9443,"redirectHttp":false})).unwrap();
    assert_eq!(attached["config"]["tlsPort"], 9443);
    assert_eq!(attached["config"]["redirectHttp"], false);
}

#[test]
fn patch_distinguishes_unchanged_real_ip_and_prevents_rewrites() {
    let mut before = example();
    let legacy = json!({"preset":"custom","trustedRanges":["192.0.2.0/24"],"header":"old-header","recursive":"false"});
    before["config"]["realIp"] = legacy.clone();
    for patch in [json!({"redirectHttp":true}), json!({"realIp":legacy})] {
        assert_eq!(candidate(&before, patch).unwrap()["config"]["realIp"], legacy);
    }
    for (field, value) in [
        ("realIp", json!({"preset":"custom","trustedRanges":["192.0.2.0/24"],"header":"old-header"})),
        ("ipAccess", json!({"mode":"whitelist","entries":[]})),
        ("cache", json!({"enabled":"yes"})), ("gzip", json!({"enabled":"yes"})),
    ] {
        let error = candidate(&before, json!({(field):value})).unwrap_err();
        assert!(error.field_errors.unwrap().contains_key(field), "{field}");
    }
    let patch = ServerPatch::parse(&json!({"redirectHttp":true})).unwrap();
    let mut parsed = parse(&patch.input(&before).unwrap(), Some(&before)).unwrap();
    for field in ["tlsOptions", "tlsPort"] {
        let mut dropped = parsed.clone();
        dropped["config"].as_object_mut().unwrap().remove(field);
        assert_eq!(patch.preserve(&before, &mut dropped).unwrap_err().code, "partial_update_unsafe");
    }
    parsed["config"]["locations"][0]["upstreamId"] = json!("other");
    assert_eq!(patch.preserve(&before, &mut parsed).unwrap_err().code, "partial_update_unsafe");
    before["config"] = json!({"proxyPass":"http://legacy.test"});
    assert_eq!(candidate(&before, json!({"ipAccess":null})).unwrap_err().code, "partial_update_unsafe");
}

#[test]
fn changing_tls_port_leaves_other_rendered_directives_unchanged() {
    let mut before = example();
    before["id"] = json!("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    let mut after = candidate(&before, json!({"tlsPort":9443})).unwrap();
    after["id"] = before["id"].clone();
    let config = crate::config::RuntimeConfig::read(|key| match key {
        "DATABASE_URL" => Some("postgres://test@localhost/test".into()),
        "AUTH_SECRET" => Some("partial-render-fixture".into()),
        _ => None,
    }).unwrap();
    let render = |row: &Value| {
        let result = super::super::views::render_preview(
            &config, Resource::Server, row, &[], &[json!({"id":"cert","tlsReady":true})],
        );
        result["config"].as_str().unwrap_or_else(|| panic!("{result}")).to_owned()
    };
    let before = render(&before);
    assert!(before.contains("listen 8443 ssl;"));
    assert_eq!(render(&after), before.replace("listen 8443 ssl;", "listen 9443 ssl;"));
}
