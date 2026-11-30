//! Advisory name checks. These answers are never used to save or apply a configuration.
use super::{internal_socket::is_unix_target, internal_targets, render, resources::Resource, self_proxy};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    net::IpAddr,
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio::sync::{Semaphore, oneshot};

const LOOKUPS_PER_READ: usize = 8;
const LIVE_LOOKUPS: usize = 16;
const CACHE_SIZE: usize = 256;
const TTL: Duration = Duration::from_secs(30);
const LOOKUP_LIMIT: Duration = Duration::from_secs(2);

type Target = (String, u16);
type AnswerMap = BTreeMap<Target, Vec<IpAddr>>;
type Cache = BTreeMap<Target, (Instant, Vec<IpAddr>)>;
static CACHE: Mutex<Cache> = Mutex::new(BTreeMap::new());
static PERMITS: Semaphore = Semaphore::const_new(LIVE_LOOKUPS);

#[derive(Debug, Serialize)]
pub(crate) struct UnresolvedTarget {
    r#where: String,
    host: String,
    port: u16,
}

#[derive(Default)]
pub(crate) struct Notices {
    pub unresolved: Vec<UnresolvedTarget>,
    pub unchecked_count: usize,
    pub unchecked_paths: BTreeSet<String>,
    pub self_proxy_unchecked_paths: BTreeSet<String>,
    pub self_proxy: bool,
}

struct StaticTargets {
    names: Vec<(Target, String)>,
    direct: Vec<Value>,
}

fn endpoint(raw: &str, http: bool) -> Option<Target> {
    if is_unix_target(raw) {
        return None;
    }
    let (url, member) = if http {
        internal_targets::target_authority(raw)?;
        (url::Url::parse(raw).ok()?, None)
    } else {
        let (host, port) = raw.split_whitespace().next()?.rsplit_once(':')?;
        (url::Url::parse(&format!("http://{host}")).ok()?, Some((host, port.parse::<u16>().ok()?)))
    };
    let url::Host::Domain(host) = url.host()? else { return None; };
    if host.contains('$') || host.trim_end_matches('.').eq_ignore_ascii_case("localhost") {
        return None;
    }
    let (host, port) = match member {
        Some(member) => member,
        None => (host, url.port_or_known_default()?),
    };
    Some((host.to_ascii_lowercase(), port))
}

fn members(names: &mut Vec<(Target, String)>, upstream: &Value, path: &str) {
    if upstream["resolveAtRuntime"] == true {
        return;
    }
    for member in upstream["servers"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        if let Some(target) = endpoint(member, false) {
            names.push((target, path.to_owned()));
        }
    }
}

fn collect(kind: Resource, row: &Value, upstreams: &[Value]) -> StaticTargets {
    let mut names = Vec::new();
    let mut direct = Vec::new();
    match kind {
        Resource::Upstream => members(&mut names, row, "멤버"),
        Resource::Stream => {
            if row["resolveAtRuntime"] != true {
                if let Some(target) = row["proxyPass"].as_str().and_then(|target| endpoint(target, false)) {
                    names.push((target, "proxy_pass".into()));
                }
            }
        }
        Resource::Server => {
            let cfg = &row["config"];
            let implicit = cfg["locations"].as_array().is_none_or(Vec::is_empty);
            for location in render::effective_locations(cfg) {
                let path = format!("location {}", location["path"].as_str().unwrap_or("/"));
                let id = if implicit { row["upstreamId"].as_str() } else { location["upstreamId"].as_str() };
                let raw = location["proxyPass"].as_str();
                if location["resolveAtRuntime"] == true {
                    if id.is_none() { direct.push(location); }
                    continue;
                }
                if let Some(upstream) = internal_targets::referenced_upstream(upstreams, id, raw) {
                    members(&mut names, upstream, &format!("{path} → Upstream {}", upstream["name"].as_str().unwrap_or("")));
                } else if id.is_none() {
                    if let Some(target) = raw.and_then(|target| endpoint(target, true)) {
                        names.push((target, path));
                    }
                    direct.push(location);
                }
            }
        }
    }
    StaticTargets { names, direct }
}

async fn resolve_names(
    names: impl IntoIterator<Item = Target>,
    permits: &'static Semaphore,
    cache: &'static Mutex<Cache>,
    raw: fn(&str, u16) -> Vec<IpAddr>,
    limit: Duration,
) -> AnswerMap {
    let mut answers = BTreeMap::new();
    let mut seen = BTreeSet::new();
    let mut pending = Vec::new();
    let deadline = tokio::time::Instant::now() + limit;
    for target in names {
        if seen.len() == LOOKUPS_PER_READ {
            break;
        }
        if !seen.insert(target.clone()) {
            continue;
        }
        let cached = cache.lock().unwrap().get(&target)
            .filter(|(at, _)| at.elapsed() < TTL).map(|(_, answer)| answer.clone());
        if let Some(answer) = cached {
            answers.insert(target, answer);
            continue;
        }
        let Ok(permit) = permits.try_acquire() else { continue; };
        let (tx, rx) = oneshot::channel();
        let lookup = target.clone();
        if std::thread::Builder::new().spawn(move || {
            let answer = raw(&lookup.0, lookup.1);
            let mut cache = cache.lock().unwrap();
            if cache.len() == CACHE_SIZE && !cache.contains_key(&lookup) {
                if let Some(oldest) = cache.iter().min_by_key(|(_, (at, _))| *at).map(|(key, _)| key.clone()) {
                    cache.remove(&oldest);
                }
            }
            cache.insert(lookup, (Instant::now(), answer.clone()));
            drop(cache);
            drop(permit);
            let _ = tx.send(answer);
        }).is_ok() {
            pending.push((target, rx));
        }
    }
    for (target, rx) in pending {
        match tokio::time::timeout_at(deadline, rx).await {
            Ok(Ok(addresses)) => { answers.insert(target, addresses); }
            Err(_) => { answers.insert(target, Vec::new()); }
            Ok(Err(_)) => {}
        }
    }
    answers
}

fn project(targets: StaticTargets, answers: &AnswerMap) -> Notices {
    let mut notices = Notices::default();
    let mut unchecked = BTreeSet::new();
    let mut uses = BTreeSet::new();
    for ((host, port), path) in targets.names {
        if !uses.insert((host.clone(), port, path.clone())) {
            continue;
        }
        match answers.get(&(host.clone(), port)) {
            Some(addresses) if addresses.is_empty() => notices.unresolved.push(UnresolvedTarget { r#where: path, host, port }),
            Some(_) => {}
            None => {
                unchecked.insert((host, port));
                notices.unchecked_paths.insert(path);
            }
        }
    }
    notices.unchecked_count = unchecked.len();
    let resolve = |host: &str, port| {
        if host.trim_end_matches('.').eq_ignore_ascii_case("localhost") {
            return vec![std::net::Ipv4Addr::LOCALHOST.into()];
        }
        answers.get(&(host.to_ascii_lowercase(), port)).cloned().unwrap_or_default()
    };
    for location in &targets.direct {
        notices.self_proxy |= self_proxy::points_at_admin_ui_for_location(location, &resolve).unwrap_or(false);
        if location["resolveAtRuntime"] != true && location["proxyPass"].as_str()
            .and_then(|raw| endpoint(raw, true))
            .is_some_and(|target| target.1 == self_proxy::ADMIN_UI_PORT && !answers.contains_key(&target))
        {
            notices.self_proxy_unchecked_paths.insert(location["path"].as_str().unwrap_or("/").to_owned());
        }
    }
    notices
}

pub(crate) async fn read(kind: Resource, row: &Value, upstreams: &[Value]) -> Notices {
    let targets = collect(kind, row, upstreams);
    let answers = resolve_names(targets.names.iter().map(|(target, _)| target.clone()),
        &PERMITS, &CACHE, internal_targets::system_resolve_raw, LOOKUP_LIMIT).await;
    project(targets, &answers)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn collection_uses_effective_locations_and_excludes_dynamic_and_local_literals() {
        let server = json!({"upstreamId":"ignored","config":{"proxyPass":"http://ignored.test","locations":[
            {"path":"/direct","proxyPass":"http://down.test:8080"},
            {"path":"/also","proxyPass":"http://down.test:8080"},
            {"path":"/self","proxyPass":"http://admin.test:8080"},
            {"path":"/ip","proxyPass":"http://127.1:8080"},
            {"path":"/unix","proxyPass":"http://unix:/tmp/a.sock"},
            {"path":"/local","proxyPass":"http://localhost.:9000"},
            {"path":"/runtime","proxyPass":"http://runtime.test:9000","resolveAtRuntime":true},
            {"path":"/group","upstreamId":"static"},
            {"path":"/dynamic-group","proxyPass":"http://dynamic_pool"},
        ]}});
        let upstreams = [
            json!({"id":"static","name":"pool","servers":["member.test:8000 weight=2","127.1:9000","unix:/tmp/pool"]}),
            json!({"id":"dynamic","name":"dynamic_pool","servers":["runtime.test:8080"],"resolveAtRuntime":true}),
        ];
        let targets = collect(Resource::Server, &server, &upstreams);
        assert_eq!(targets.names.iter().map(|((host, _), _)| host.as_str()).collect::<Vec<_>>(),
            ["down.test", "down.test", "admin.test", "member.test"]);
        assert_eq!(targets.names[3].1, "location /group → Upstream pool");
        let answers = BTreeMap::from([
            (("down.test".into(), 8080), vec![]),
            (("admin.test".into(), 8080), vec!["127.0.0.1".parse().unwrap()]),
        ]);
        let result = project(targets, &answers);
        assert!(result.self_proxy);
        assert_eq!(result.unresolved.len(), 2);
        assert_eq!(result.unchecked_count, 1);
        assert_eq!(result.unchecked_paths, BTreeSet::from(["location /group → Upstream pool".into()]));

        let implicit = json!({"upstreamId":"static","config":{"proxyPass":"http://shadowed.test"}});
        assert_eq!(collect(Resource::Server, &implicit, &upstreams).names[0].0.0, "member.test");
        assert_eq!(collect(Resource::Upstream, &upstreams[0], &[]).names.len(), 1);
        assert_eq!(collect(Resource::Stream, &json!({"proxyPass":"stream.test:80"}), &[]).names[0].0.1, 80);
        assert!(collect(Resource::Stream, &json!({"proxyPass":"stream.test:80","resolveAtRuntime":true}), &[]).names.is_empty());
    }

    #[tokio::test]
    async fn reads_eight_distinct_targets_concurrently_and_reuses_the_cache() {
        static POOL: Semaphore = Semaphore::const_new(LIVE_LOOKUPS);
        static ANSWERS: Mutex<Cache> = Mutex::new(BTreeMap::new());
        static STARTED: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        fn slow(_: &str, _: u16) -> Vec<IpAddr> {
            STARTED.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(120));
            vec!["192.0.2.1".parse().unwrap()]
        }
        let targets: Vec<_> = (0..11).flat_map(|i| [(format!("name-{i}"), 80), (format!("name-{i}"), 80)]).collect();
        let started = Instant::now();
        let answers = resolve_names(targets.clone(), &POOL, &ANSWERS, slow, Duration::from_secs(2)).await;
        assert!(started.elapsed() < Duration::from_millis(800), "the eight lookups must overlap");
        assert_eq!(answers.len(), 8);
        assert!(answers.values().all(|answer| !answer.is_empty()));
        assert_eq!(STARTED.load(std::sync::atomic::Ordering::SeqCst), 8);
        let cached = resolve_names(targets, &POOL, &ANSWERS,
            |_, _| panic!("an unexpired answer must be reused"), Duration::from_secs(1)).await;
        assert_eq!(answers, cached);
    }

    #[tokio::test]
    async fn timed_out_lookups_keep_their_slots_and_saturation_skips_immediately() {
        static POOL: Semaphore = Semaphore::const_new(LIVE_LOOKUPS);
        static ANSWERS: Mutex<Cache> = Mutex::new(BTreeMap::new());
        static RELEASE: (Mutex<bool>, std::sync::Condvar) = (Mutex::new(false), std::sync::Condvar::new());
        fn blocked(_: &str, _: u16) -> Vec<IpAddr> {
            drop(RELEASE.1.wait_while(RELEASE.0.lock().unwrap(), |open| !*open).unwrap());
            Vec::new()
        }
        for start in [0, 8] {
            let targets = (start..start + 8).map(|i| (format!("blocked-{i}"), 80));
            let timed_out = resolve_names(targets, &POOL, &ANSWERS, blocked, Duration::from_millis(10)).await;
            assert_eq!(timed_out.len(), 8);
            assert!(timed_out.values().all(Vec::is_empty));
        }
        let slots = POOL.available_permits();
        let outcome = resolve_names([("saturated".into(), 80)], &POOL, &ANSWERS,
            |_, _| panic!("saturation cannot start another lookup"), Duration::from_millis(10)).await;
        *RELEASE.0.lock().unwrap() = true;
        RELEASE.1.notify_all();
        assert_eq!(slots, 0);
        assert!(outcome.is_empty());
    }
}
