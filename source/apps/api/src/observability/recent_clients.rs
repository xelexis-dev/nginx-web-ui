use super::parser::{access_suffix_text, parse_access_line, parse_access_suffix};
use crate::{
    auth::principal::db_unavailable,
    control::{model, resources},
    error::ApiError,
    state::AppState,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{HashMap, VecDeque},
    fs::OpenOptions,
    io::{self, Read, Seek, SeekFrom},
    net::IpAddr,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};

const BYTE_LIMIT: u64 = 4 * 1024 * 1024;
const ADDRESS_LIMIT: usize = 1_000;
const TOP_CLIENTS: usize = 20;
const PEER_LIMIT: usize = 3;
const SCAN_BUDGET: Duration = Duration::from_secs(2);
const CACHE_TTL: Duration = Duration::from_secs(15);
const CACHE_LIMIT: usize = 128;
const WINDOW: chrono::TimeDelta = chrono::TimeDelta::days(7);

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct Basis {
    name: String,
    ports: Vec<u16>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    NoLog,
    Unreadable,
    NodeTooOld,
    NotFound,
    Ambiguous,
    Busy,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentClients {
    basis: Option<Basis>,
    saved_basis: Option<Basis>,
    #[serde(flatten)]
    sample: Sample,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "status", rename_all = "snake_case", rename_all_fields = "camelCase")]
enum Sample {
    Available { clients: Vec<Client>, coverage: Coverage, dropped_requests: u64 },
    Unavailable { reason: Reason, node_version: Option<String> },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Client {
    address: IpAddr,
    requests: u64,
    last_seen: DateTime<Utc>,
    statuses: StatusCounts,
    private: bool,
    peers: Vec<IpAddr>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
struct StatusCounts {
    #[serde(rename = "1xx")]
    s1xx: u64,
    #[serde(rename = "2xx")]
    s2xx: u64,
    #[serde(rename = "3xx")]
    s3xx: u64,
    #[serde(rename = "4xx")]
    s4xx: u64,
    #[serde(rename = "5xx")]
    s5xx: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Coverage {
    from: Option<DateTime<Utc>>,
    to: Option<DateTime<Utc>>,
    lines_scanned: usize,
    bytes_scanned: usize,
    matched_lines: usize,
    truncated: bool,
    attribution: Attribution,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Attribution {
    NamePort,
    Host,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct AttributionKey {
    basis: Basis,
    exact_hosts: Vec<String>,
}

#[derive(PartialEq, Eq)]
struct CacheKey {
    path: PathBuf,
    revision: DateTime<Utc>,
    attribution: AttributionKey,
}

type Cache = VecDeque<(CacheKey, Instant, Sample)>;
static CACHE: Mutex<Cache> = Mutex::new(VecDeque::new());
static SCAN: LazyLock<Arc<tokio::sync::Mutex<()>>> =
    LazyLock::new(|| Arc::new(tokio::sync::Mutex::new(())));

impl RecentClients {
    pub fn unavailable(reason: Reason, node_version: Option<String>) -> Self {
        Self { basis: None, saved_basis: None, sample: Sample::Unavailable { reason, node_version } }
    }
}

impl Sample {
    fn unavailable(reason: Reason) -> Self {
        Self::Unavailable { reason, node_version: None }
    }
}

fn basis(server: &Value) -> Option<Basis> {
    let name = server["serverName"].as_str()?.split_ascii_whitespace().next()?;
    let name = name.strip_prefix('.').unwrap_or(name).to_ascii_lowercase();
    let mut ports: Vec<_> = resources::listener_ports(server)
        .into_iter()
        .filter_map(|(_, port)| u16::try_from(port?).ok().filter(|port| *port != 0))
        .collect();
    ports.dedup();
    (!ports.is_empty()).then_some(Basis { name, ports })
}

fn select(
    servers: &[Value],
    id: &str,
) -> Result<AttributionKey, (Reason, Option<Basis>)> {
    let mut active = servers.iter().filter(|row| row["enabled"] == true);
    let server = active.clone().find(|row| row["id"].as_str() == Some(id));
    let Some((server, basis)) = server.and_then(|row| basis(row).map(|basis| (row, basis))) else {
        return Err((Reason::NotFound, None));
    };
    if active.any(|other| other["id"].as_str() != Some(id) && self::basis(other).is_some_and(|other| {
        other.name == basis.name && other.ports.iter().any(|port| basis.ports.contains(port))
    })) {
        return Err((Reason::Ambiguous, Some(basis)));
    }
    let exact_hosts = server["serverName"].as_str().unwrap_or_default()
        .split_ascii_whitespace()
        .filter(|name| !name.contains('*'))
        .map(|name| name.strip_prefix('.').unwrap_or(name).to_ascii_lowercase())
        .collect();
    Ok(AttributionKey { basis, exact_hosts })
}

pub async fn read(state: &AppState, id: &str) -> Result<RecentClients, ApiError> {
    let db = state.db.get().await.map_err(|_| db_unavailable())?;
    let row = db.query_opt(
        "SELECT jsonb_build_object('serverName', server_name, 'listen', listen, 'certificateId', certificate_id, 'config', jsonb_build_object('tlsPort', config->'tlsPort')) AS saved,
                applied.data, applied.updated_at
         FROM nginx_servers LEFT JOIN applied_config applied ON applied.id = 'current'
         WHERE nginx_servers.id = $1",
        &[&id],
    ).await.map_err(|_| db_unavailable())?;
    drop(db);
    let Some(row) = row else { return Err(ApiError::not_found()); };
    let data: Option<Value> = row.get("data");
    let revision: Option<DateTime<Utc>> = row.get("updated_at");
    let saved_basis = basis(&row.get("saved"));
    let selected = select(data.as_ref().and_then(|v| v["servers"].as_array()).map(Vec::as_slice).unwrap_or_default(), id);
    let (basis, sample) = match selected {
        Err((reason, basis)) => (basis, Sample::unavailable(reason)),
        Ok(attribution) => {
            let basis = Some(attribution.basis.clone());
            let sample = if let Some(revision) = revision.filter(|_| data.is_some()) {
                if model::apply_uncertain(&state.config).await {
                    Sample::unavailable(Reason::Busy)
                } else {
                    cached_scan(CacheKey { path: state.config.nginx_access_log.clone(), revision, attribution }).await
                }
            } else {
                Sample::unavailable(Reason::NotFound)
            };
            (basis, sample)
        }
    };
    Ok(RecentClients { saved_basis: saved_basis.filter(|saved| Some(saved) != basis.as_ref()), basis, sample })
}

fn cached(key: &CacheKey) -> Option<Sample> {
    let mut cache = CACHE.lock().unwrap();
    cache.retain(|(_, at, _)| at.elapsed() < CACHE_TTL);
    cache.iter().find(|(entry, _, _)| entry == key).map(|(_, _, sample)| sample.clone())
}

async fn cached_scan(key: CacheKey) -> Sample {
    if let Some(sample) = cached(&key) {
        return sample;
    }
    let Ok(guard) = tokio::time::timeout(SCAN_BUDGET, SCAN.clone().lock_owned()).await else {
        return Sample::unavailable(Reason::Busy);
    };
    if let Some(sample) = cached(&key) {
        return sample;
    }
    let started = Instant::now();
    let work = tokio::task::spawn_blocking(move || {
        // Keep the lock even if the request times out while a filesystem call is pending.
        let _guard = guard;
        let sample = read_tail(&key.path, &key.attribution, started, Utc::now())
            .unwrap_or_else(Sample::unavailable);
        if !matches!(sample, Sample::Unavailable { reason: Reason::Busy, .. }) {
            let mut cache = CACHE.lock().unwrap();
            if cache.len() >= CACHE_LIMIT {
                cache.pop_front();
            }
            cache.push_back((key, Instant::now(), sample.clone()));
        }
        sample
    });
    match tokio::time::timeout(SCAN_BUDGET.saturating_sub(started.elapsed()), work).await {
        Ok(Ok(sample)) => sample,
        Ok(Err(_)) => Sample::unavailable(Reason::Unreadable),
        Err(_) => Sample::unavailable(Reason::Busy),
    }
}

fn read_tail(path: &Path, key: &AttributionKey, started: Instant, now: DateTime<Utc>) -> Result<Sample, Reason> {
    fn read_error(error: io::Error) -> Reason {
        if error.kind() == io::ErrorKind::NotFound { Reason::NoLog } else { Reason::Unreadable }
    }
    let mut file = OpenOptions::new().read(true).custom_flags(libc::O_NONBLOCK)
        .open(path).map_err(read_error)?;
    let metadata = file.metadata().map_err(read_error)?;
    if !metadata.is_file() {
        return Err(Reason::Unreadable);
    }
    let length = metadata.len();
    let truncated_start = length > BYTE_LIMIT;
    let start = if truncated_start { length - BYTE_LIMIT + 1 } else { 0 };
    let mut partial = false;
    if truncated_start {
        file.seek(SeekFrom::Start(start - 1)).map_err(read_error)?;
        let mut previous = [0];
        partial = file.read(&mut previous).map_err(read_error)? != 1 || previous[0] != b'\n';
    }
    file.seek(SeekFrom::Start(start)).map_err(read_error)?;
    let mut bytes = Vec::with_capacity((length - start) as usize);
    let mut reader = file.take(length - start);
    let mut buffer = [0; 32 * 1024];
    loop {
        if started.elapsed() >= SCAN_BUDGET {
            return Err(Reason::Busy);
        }
        let count = reader.read(&mut buffer).map_err(read_error)?;
        if count == 0 { break; }
        bytes.extend_from_slice(&buffer[..count]);
    }
    let truncated = truncated_start || bytes.len() as u64 != length - start
        || bytes.last().is_some_and(|last| *last != b'\n');
    scan(&bytes, partial, truncated, key, now, started)
}

fn scan(
    bytes: &[u8],
    partial: bool,
    truncated: bool,
    key: &AttributionKey,
    now: DateTime<Utc>,
    started: Instant,
) -> Result<Sample, Reason> {
    let mut coverage = Coverage {
        from: None, to: None, lines_scanned: 0, bytes_scanned: bytes.len(),
        matched_lines: 0, truncated, attribution: Attribution::NamePort,
    };
    let mut clients = HashMap::<IpAddr, Client>::new();
    let mut dropped_requests = 0;
    for raw in bytes.split_inclusive(|byte| *byte == b'\n').skip(usize::from(partial)) {
        if started.elapsed() >= SCAN_BUDGET {
            return Err(Reason::Busy);
        }
        let Some(raw) = raw.strip_suffix(b"\n") else { break; };
        coverage.lines_scanned += 1;
        let Ok(line) = std::str::from_utf8(raw.strip_suffix(b"\r").unwrap_or(raw)) else { continue; };
        let Some(entry) = parse_access_line(line) else { continue; };
        let Some(at) = DateTime::from_timestamp_millis(entry.time_ms) else { continue; };
        if at < now - WINDOW || at > now { continue; }
        coverage.from = Some(coverage.from.map_or(at, |from| from.min(at)));
        coverage.to = Some(coverage.to.map_or(at, |to| to.max(at)));
        let peer = match parse_access_suffix(line) {
            Some(suffix) if suffix.sn == key.basis.name && key.basis.ports.contains(&suffix.sp) =>
                suffix.peer.and_then(|peer| peer.parse::<IpAddr>().ok()),
            None if access_suffix_text(line) == Some("") && key.exact_hosts.contains(&entry.host) => {
                coverage.attribution = Attribution::Host;
                None
            }
            _ => continue,
        };
        let Some(addr) = line.split_ascii_whitespace().next().and_then(|s| s.parse::<IpAddr>().ok()) else { continue; };
        coverage.matched_lines += 1;
        if !clients.contains_key(&addr) && clients.len() >= ADDRESS_LIMIT {
            dropped_requests += 1;
            coverage.truncated = true;
            continue;
        }
        let client = clients.entry(addr).or_insert_with(|| Client {
            address: addr, requests: 0, last_seen: at, statuses: StatusCounts::default(),
            private: private(addr), peers: Vec::new(),
        });
        client.requests += 1;
        client.last_seen = client.last_seen.max(at);
        match entry.status / 100 {
            1 => client.statuses.s1xx += 1,
            2 => client.statuses.s2xx += 1,
            3 => client.statuses.s3xx += 1,
            4 => client.statuses.s4xx += 1,
            5 => client.statuses.s5xx += 1,
            _ => {}
        }
        if let Some(peer) = peer.filter(|peer| *peer != addr) {
            if client.peers.len() < PEER_LIMIT && !client.peers.contains(&peer) {
                client.peers.push(peer);
            }
        }
    }
    let mut clients: Vec<_> = clients.into_values().collect();
    clients.sort_unstable_by(|a, b| b.requests.cmp(&a.requests).then(a.address.cmp(&b.address)));
    clients.truncate(TOP_CLIENTS);
    Ok(Sample::Available { clients, coverage, dropped_requests })
}

fn private(address: IpAddr) -> bool {
    match address.to_canonical() {
        IpAddr::V4(addr) => {
            let [first, second, ..] = addr.octets();
            addr.is_private() || addr.is_loopback() || addr.is_link_local()
                || (first == 100 && (64..=127).contains(&second))
        }
        IpAddr::V6(addr) => addr.is_unique_local() || addr.is_loopback() || addr.is_unicast_link_local(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn row(id: &str, name: &str, listen: u16, tls: Option<u16>) -> Value {
        json!({"id":id,"serverName":name,"listen":listen,"enabled":true,
            "certificateId":tls.map(|_| "cert"),"config":{"tlsPort":tls}})
    }

    fn line(at: DateTime<Utc>, addr: &str, status: u16, suffix: &str) -> String {
        format!("{addr} - - [{}] \"GET / HTTP/2.0\" {status} 48 \"-\" \"fixture\" \"example.test\"{suffix}\n",
            at.format("%d/%b/%Y:%H:%M:%S %z"))
    }

    fn suffix(port: u16, peer: &str) -> String {
        format!(" nv=1 rt=0.000 rid=00000000000000000000000000000000 sn=example.test sp={port} peer={peer} us=- uct=- urt=- ua=-")
    }

    #[test]
    fn attributes_tls_and_http_by_applied_first_name_and_port_with_an_old_host_fallback() {
        let now = Utc::now();
        let rows = [row("a", ".EXAMPLE.TEST alias.test", 80, Some(443)), row("b", "example.test", 8443, None)];
        let key = select(&rows, "a").unwrap();
        assert_eq!(key.basis, Basis { name: "example.test".into(), ports: vec![80, 443] });
        let updated = basis(&row("a", "saved.test", 8080, None)).unwrap();
        assert_ne!(updated, key.basis);
        let log = [
            line(now, "192.0.2.4", 200, &suffix(80, "192.0.2.1")),
            line(now, "192.0.2.4", 502, &suffix(443, "192.0.2.2")),
            line(now, "192.0.2.4", 403, &suffix(443, "192.0.2.3")),
            line(now, "192.0.2.4", 304, &suffix(80, "192.0.2.5")),
            line(now, "192.0.2.4", 100, &suffix(80, "192.0.2.1")),
            line(now, "192.0.2.4", 200, &suffix(8443, "192.0.2.4")),
            line(now, "192.0.2.4", 200, &suffix(80, "192.0.2.4").replace("sn=example", "sn=other")),
            line(now - chrono::TimeDelta::days(8), "192.0.2.4", 200, &suffix(80, "192.0.2.4")),
            line(now + chrono::TimeDelta::days(1), "192.0.2.4", 200, &suffix(80, "192.0.2.4")),
            line(now, "100.64.1.1", 200, "").replace("\"example.test\"", "\"alias.test\""),
            line(now, "192.0.2.4", 200, &suffix(80, "192.0.2.4").replace("nv=1", "nv=2")),
        ].concat();
        let parsed = scan(log.as_bytes(), false, false, &key, now, Instant::now()).unwrap();
        let Sample::Available { clients, coverage, dropped_requests } = parsed else { panic!() };
        assert_eq!(coverage.attribution, Attribution::Host);
        assert_eq!(coverage.lines_scanned, 11);
        assert_eq!(coverage.matched_lines, 6);
        assert_eq!(dropped_requests, 0);
        assert_eq!(clients.len(), 2);
        assert_eq!(clients[0].requests, 5);
        assert_eq!(clients[0].peers.iter().map(ToString::to_string).collect::<Vec<_>>(),
            ["192.0.2.1", "192.0.2.2", "192.0.2.3"]);
        assert_eq!(serde_json::to_value(&clients[0].statuses).unwrap(), json!({"1xx":1,"2xx":1,"3xx":1,"4xx":1,"5xx":1}));
        assert!(clients[1].private);
        assert!(clients[1].peers.is_empty());
    }

    #[test]
    fn overlapping_applied_rows_are_ambiguous_but_recreating_an_applied_name_keeps_its_basis() {
        let a = row("a", ".Example.Test", 80, Some(443));
        let b = row("b", "example.test", 443, None);
        assert!(matches!(select(&[a.clone(), b], "a"), Err((Reason::Ambiguous, Some(_)))));
        assert!(matches!(select(std::slice::from_ref(&a), "gone"), Err((Reason::NotFound, None))));
        let recreated = row("new", ".Example.Test", 80, Some(443));
        assert_eq!(select(&[a], "a").unwrap(), select(&[recreated], "new").unwrap());
    }

    #[test]
    fn file_scan_skips_partial_lines_and_caps_bytes_and_addresses() {
        let now = Utc::now();
        let selected = select(&[row("a", "example.test", 80, None)], "a").unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("access.log");
        let tail = (0..1002).map(|i| line(now, &format!("2001:db8::{:x}", i + 1), 200, &suffix(80, "192.0.2.1"))).collect::<String>();
        let first = line(now, "192.0.2.2", 200, &suffix(80, "192.0.2.2"));
        let ending = line(now, "192.0.2.2", 200, &suffix(80, "192.0.2.2"));
        let garbage = "x".repeat(BYTE_LIMIT as usize - tail.len() - ending.len());
        std::fs::write(&path, format!("{first}{garbage}\n{tail}{}", ending.trim_end())).unwrap();
        let Sample::Available { clients, coverage, dropped_requests } =
            read_tail(&path, &selected, Instant::now(), now).unwrap() else { panic!() };
        assert!(coverage.truncated);
        assert!(coverage.bytes_scanned <= BYTE_LIMIT as usize);
        assert_eq!(coverage.matched_lines, 1002);
        assert_eq!(coverage.lines_scanned, 1002);
        assert_eq!(dropped_requests, 2);
        assert_eq!(clients.len(), TOP_CLIENTS);
        assert!(matches!(read_tail(tmp.path(), &selected, Instant::now(), now), Err(Reason::Unreadable)));
        assert!(matches!(read_tail(&tmp.path().join("missing"), &selected, Instant::now(), now), Err(Reason::NoLog)));
        assert!(matches!(read_tail(&path, &selected, Instant::now() - SCAN_BUDGET, now), Err(Reason::Busy)));
    }

    #[test]
    fn tags_only_private_cgnat_loopback_and_link_local_ranges() {
        for addr in ["10.1.2.3", "172.16.1.1", "192.168.1.1", "100.127.0.0", "127.1.1.1", "169.254.1.1",
            "fc00::1", "fe80::1", "::1", "::ffff:10.1.2.3"] {
            assert!(private(addr.parse().unwrap()), "{addr}");
        }
        for addr in ["192.0.2.1", "100.128.0.0", "2001:db8::1", "0.0.0.0", "::"] {
            assert!(!private(addr.parse().unwrap()), "{addr}");
        }
    }

    #[tokio::test]
    async fn cache_keeps_a_sample_for_the_applied_revision_and_one_blocking_scan() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("access.log");
        let attribution = select(&[row("a", "example.test", 80, None)], "a").unwrap();
        let revision = Utc::now();
        let key = || CacheKey { path: path.clone(), revision, attribution: attribution.clone() };
        let Sample::Unavailable { reason: Reason::NoLog, .. } = cached_scan(key()).await else { panic!() };
        std::fs::write(&path, line(revision, "192.0.2.4", 200, &suffix(80, "192.0.2.4"))).unwrap();
        assert!(matches!(cached_scan(key()).await, Sample::Unavailable { reason: Reason::NoLog, .. }));
        let next = CacheKey { revision: revision + chrono::TimeDelta::seconds(1), ..key() };
        let Sample::Available { clients, coverage, .. } = cached_scan(next).await else { panic!() };
        assert_eq!(clients.len(), 1);
        assert_eq!(coverage.attribution, Attribution::NamePort);
        assert!(clients[0].peers.is_empty());
        let guard = SCAN.lock().await;
        let next = CacheKey { revision: revision + chrono::TimeDelta::seconds(2), ..key() };
        assert!(matches!(cached_scan(next).await, Sample::Unavailable { reason: Reason::Busy, .. }));
        drop(guard);
    }
}
