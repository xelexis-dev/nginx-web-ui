use nwui_api::nodes::views;
use std::collections::BTreeMap;

#[test]
fn static_reads_choose_paths_roles_and_never_accept_caller_api_paths() {
    let plan = views::remote_plan(&["reverse-proxy", "sid", "edit"], &BTreeMap::new()).unwrap();
    assert_eq!(
        plan.requests
            .iter()
            .map(|r| r.path.as_str())
            .collect::<Vec<_>>(),
        [
            "/api/v1/servers/sid",
            "/api/v1/upstreams",
            "/api/v1/certificates"
        ]
    );
    assert!(views::remote_plan(&["api", "v1", "secrets"], &BTreeMap::new()).is_none());
    assert!(views::remote_plan(&["stream", "x", "delete"], &BTreeMap::new()).is_none());
    let plan = views::remote_plan(
        &["audit"],
        &BTreeMap::from([
            ("page".into(), "2&path=/api/v1/pair".into()),
            ("path".into(), "/api/v1/pair".into()),
        ]),
    )
    .unwrap();
    assert!(plan.requests[0].path.starts_with("/api/v1/audit?page="));
    assert!(!plan.requests[0].path.contains("&path="));
}

#[test]
fn node_history_detail_plans_only_the_list_and_encoded_snapshot() {
    use nwui_api::auth::rbac::Action;
    let query = BTreeMap::new();
    let plan = views::remote_plan(&["history", "a%2Fb%3F"], &query).unwrap();
    assert_eq!(plan.action, Action::ConfigRead);
    assert_eq!(plan.list_suffix, "/history");
    assert_eq!(
        plan.requests.iter().map(|r| r.path.as_str()).collect::<Vec<_>>(),
        ["/api/v1/history/a%2Fb%3F", "/api/v1/history"]
    );
    for id in ["", ".", "..", "%2E%2E"] {
        assert!(views::remote_plan(&["history", id], &query).is_none());
    }
    assert!(views::remote_plan(&["history", "s", "extra"], &query).is_none());
}

#[test]
fn node_resource_paths_decode_one_segment_before_forwarding() {
    let routes: &[(&[&str], &[&str], &str)] = &[
        (&["audit"], &[], "audit"),
        (&["reverse-proxy"], &[], "servers"),
        (&["reverse-proxy"], &["edit"], "servers"),
        (&["reverse-proxy", "upstreams"], &[], "upstreams"),
        (&["reverse-proxy", "upstreams"], &["edit"], "upstreams"),
        (&["stream"], &[], "streams"),
        (&["stream"], &["edit"], "streams"),
        (&["certificates"], &[], "certificates"),
        (&["certificates"], &["edit"], "certificates"),
        (&["certificates"], &["replace"], "certificates"),
        (&["history"], &[], "history"),
    ];
    let query = BTreeMap::new();
    for &(prefix, suffix, resource) in routes {
        let parts = |id| [prefix, &[id], suffix].concat();
        for (id, expected) in [
            ("resource-1", "resource-1"),
            ("part:1", "part%3A1"),
            ("part%3A1", "part%3A1"),
            ("part%2F1", "part%2F1"),
            ("part%", "part%25"),
            ("part%25", "part%25"),
            ("part%252F1", "part%252F1"),
            ("%ED%95%9C%EA%B8%80", "%ED%95%9C%EA%B8%80"),
        ] {
            let plan = views::remote_plan(&parts(id), &query).unwrap();
            assert_eq!(plan.requests[0].path, format!("/api/v1/{resource}/{expected}"));
        }
        for invalid in ["", ".", "..", "%2e", "%2E%2E", "%00", "%0A", "%C2%85", "%FF"] {
            assert!(views::remote_plan(&parts(invalid), &query).is_none(), "{resource}: {invalid}");
        }
    }
}
