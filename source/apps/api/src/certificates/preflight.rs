use super::store::{DnsCheckOptions, Trigger};
use hickory_resolver::{
    TokioResolver,
    config::{NameServerConfig, ResolveHosts, ResolverConfig},
    net::{DnsError, NetError, runtime::TokioRuntimeProvider},
    proto::{
        op::ResponseCode,
        rr::{RData, RecordType},
    },
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashSet, net::IpAddr, time::Duration};
use tokio::{task::JoinSet, time::Instant};

const QUERY_TIMEOUT: Duration = Duration::from_secs(5);
const CHECK_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Status {
    Found,
    NxDomain,
    NoData,
    Inconclusive,
    NotChecked,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Family {
    status: Status,
    count: usize,
    addresses: Vec<IpAddr>,
    #[serde(skip_serializing_if = "Option::is_none")]
    negative_ttl_seconds: Option<u32>,
}
impl Family {
    fn empty(status: Status, negative_ttl_seconds: Option<u32>) -> Self {
        Self { status, count: 0, addresses: vec![], negative_ttl_seconds }
    }

    fn missing(&self) -> bool {
        matches!(self.status, Status::NxDomain | Status::NoData)
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Classification {
    Found,
    None,
    Inconclusive,
}

fn classify(a: &Family, aaaa: &Family) -> Classification {
    if a.status == Status::Found || aaaa.status == Status::Found {
        Classification::Found
    } else if a.missing() && aaaa.missing() {
        Classification::None
    } else {
        Classification::Inconclusive
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct NameCheck {
    name: String,
    a: Family,
    aaaa: Family,
    classification: Classification,
}

fn resolver(override_servers: Option<&str>) -> anyhow::Result<TokioResolver> {
    let mut builder = match override_servers {
        Some(raw) => {
            let servers = crate::dns_guard::upstream::parse_override(raw, "NWUI_ACME_DNS_CHECK_SERVERS")?
                .into_iter()
                .map(|endpoint| {
                    let mut config = NameServerConfig::udp_and_tcp(endpoint.ip());
                    for connection in &mut config.connections {
                        connection.port = endpoint.port();
                    }
                    config
                })
                .collect();
            TokioResolver::builder_with_config(
                ResolverConfig::from_name_servers(servers),
                TokioRuntimeProvider::default(),
            )
        }
        None => TokioResolver::builder_tokio()?,
    };
    let options = builder.options_mut();
    options.cache_size = 0;
    options.timeout = QUERY_TIMEOUT;
    options.use_hosts_file = ResolveHosts::Never;
    Ok(builder.build()?)
}

async fn query(resolver: TokioResolver, name: String, family: RecordType) -> Family {
    match tokio::time::timeout(QUERY_TIMEOUT, resolver.lookup(name, family)).await {
        Ok(Ok(answer)) => {
            let addresses: HashSet<_> = answer.answers().iter().filter_map(|record| {
                match (&record.data, family) {
                    (RData::A(a), RecordType::A) => Some(IpAddr::V4(a.0)),
                    (RData::AAAA(a), RecordType::AAAA) => Some(IpAddr::V6(a.0)),
                    _ => None,
                }
            }).collect();
            if addresses.is_empty() {
                return Family::empty(Status::Inconclusive, None);
            }
            let count = addresses.len();
            let mut addresses: Vec<_> = addresses.into_iter().collect();
            addresses.sort_unstable();
            addresses.truncate(8);
            Family { status: Status::Found, count, addresses, negative_ttl_seconds: None }
        }
        Ok(Err(NetError::Dns(DnsError::NoRecordsFound(negative)))) => {
            let status = match negative.response_code {
                ResponseCode::NXDomain => Status::NxDomain,
                ResponseCode::NoError => Status::NoData,
                _ => Status::Inconclusive,
            };
            Family::empty(status, negative.negative_ttl)
        }
        _ => Family::empty(Status::Inconclusive, None),
    }
}

async fn inspect(domains: &[String], override_servers: Option<&str>) -> Vec<NameCheck> {
    let mut seen = HashSet::new();
    let mut names: Vec<_> = domains.iter().filter_map(|domain| {
        let name = domain.trim_end_matches('.').to_ascii_lowercase();
        seen.insert(name.clone()).then(|| NameCheck {
            name,
            a: Family::empty(Status::NotChecked, None),
            aaaa: Family::empty(Status::NotChecked, None),
            classification: Classification::Inconclusive,
        })
    }).collect();
    if let Ok(resolver) = resolver(override_servers) {
        let deadline = Instant::now() + CHECK_TIMEOUT;
        let mut queries = JoinSet::new();
        let mut remaining = (0..names.len()).flat_map(|i| [(i, RecordType::A), (i, RecordType::AAAA)]);
        loop {
            while queries.len() < 4 && Instant::now() < deadline {
                let Some((i, family)) = remaining.next() else { break };
                let absolute = format!("{}.", names[i].name);
                let resolver = resolver.clone();
                queries.spawn(async move { (i, family, query(resolver, absolute, family).await) });
            }
            match tokio::time::timeout_at(deadline, queries.join_next()).await {
                Ok(Some(Ok((i, RecordType::A, answer)))) => names[i].a = answer,
                Ok(Some(Ok((i, _, answer)))) => names[i].aaaa = answer,
                Ok(Some(Err(_))) => continue,
                _ => break,
            }
        }
    }
    for name in &mut names {
        name.classification = classify(&name.a, &name.aaaa);
    }
    names
}

pub(super) struct Report {
    pub entries: Vec<Value>,
    pub refusal: Option<String>,
}

fn should_stop(mode: &str, options: &DnsCheckOptions, names: &[NameCheck]) -> bool {
    (mode != "renew" || matches!(options.trigger, Trigger::Manual))
        && names.iter().any(|name| name.classification == Classification::None)
}

fn refusal_message(names: &[NameCheck]) -> String {
    let ttl = names.iter()
        .filter(|name| name.classification == Classification::None)
        .flat_map(|name| [&name.a, &name.aaaa])
        .filter_map(|family| family.negative_ttl_seconds)
        .max();
    let wait = ttl.map_or("잠시".into(), |ttl| {
        if ttl < 60 { format!("약 {ttl}초") } else { format!("약 {}분", ttl.div_ceil(60)) }
    });
    format!("레코드를 방금 만들었다면 {wait} 뒤에 다시 발급하세요.")
}

pub(super) async fn check(
    domains: &[String],
    mode: &str,
    options: &DnsCheckOptions,
    override_servers: Option<&str>,
) -> Report {
    let entry = |level: &str, msg: String| json!({"at":chrono::Utc::now(),"level":level,"msg":msg});
    if options.skip_dns_check {
        return Report {
            entries: vec![entry("info", "DNS 확인을 건너뛰었습니다 — 이번 한 번, 사용자 요청".into())],
            refusal: None,
        };
    }
    let names = inspect(domains, override_servers).await;
    let stopped = should_stop(mode, options, &names);
    let mut entries = Vec::new();
    for name in &names {
        let count = |family: &Family| match family.status {
            Status::Found => format!("{}개", family.count),
            Status::NxDomain | Status::NoData => "없음".into(),
            _ => "미확인".into(),
        };
        let (level, result) = match name.classification {
            Classification::Found => ("info", format!("주소 있음 (IPv4 {}, IPv6 {}) · 이 서버의 DNS 기준", count(&name.a), count(&name.aaaa))),
            Classification::None => (if stopped { "error" } else { "info" }, if stopped {
                "주소 없음 (IPv4·IPv6 모두 없음)".into()
            } else {
                "주소 없음. 자동 갱신이라 멈추지 않고 인증기관에 요청합니다.".into()
            }),
            Classification::Inconclusive => ("info", format!("확인하지 못함 (IPv4 {}, IPv6 {}). DNS 문제로 멈추지 않고 계속합니다.", count(&name.a), count(&name.aaaa))),
        };
        entries.push(entry(level, format!("DNS 확인 — {}: {result}", name.name)));
        if name.aaaa.status == Status::Found {
            entries.push(entry("info", "IPv6 주소가 있어 인증기관이 IPv6로 접속할 수 있습니다. 이 서버가 IPv6로도 80번 포트에 응답하는지 확인하세요.".into()));
        }
    }
    if let Some(first) = entries.first_mut() {
        first["detail"] = json!({"schemaVersion":1,"kind":"dnsCheck","names":names,"stopped":stopped});
    }
    let refusal = stopped.then(|| refusal_message(&names));
    Report { entries, refusal }
}

pub(super) fn project(detail: &Value) -> Option<Value> {
    let rows = detail["names"].as_array()?;
    let stopped = detail["stopped"].as_bool()?;
    let names = rows.iter().filter_map(|row| {
        let name: NameCheck = serde_json::from_value(row.clone()).ok()?;
        super::validation::validate_domain(&name.name, false).ok()?;
        for (family, ipv4) in [(&name.a, true), (&name.aaaa, false)] {
            if family.addresses.len() > 8
                || family.addresses.iter().any(|ip| ip.is_ipv4() != ipv4)
                || family.addresses.len() > family.count
                || (family.status == Status::Found) != !family.addresses.is_empty()
                || (family.status != Status::Found && family.count != 0) {
                return None;
            }
        }
        (classify(&name.a, &name.aaaa) == name.classification).then_some(name)
    }).collect::<Vec<_>>();
    (!names.is_empty() && (!stopped || names.iter().any(|name| name.classification == Classification::None)))
        .then(|| json!({"schemaVersion":1,"kind":"dnsCheck","names":names,"stopped":stopped}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn positive(address: &str) -> Family {
        Family { status: Status::Found, count: 1, addresses: vec![address.parse().unwrap()], negative_ttl_seconds: None }
    }

    #[test]
    fn classification_requires_a_negative_answer_for_both_families() {
        let a = positive("192.0.2.1");
        let aaaa = positive("2001:db8::1");
        let nx = Family::empty(Status::NxDomain, Some(120));
        let nodata = Family::empty(Status::NoData, None);
        let bad = Family::empty(Status::Inconclusive, None);
        let unchecked = Family::empty(Status::NotChecked, None);
        for (v4, v6, want) in [
            (&a, &nodata, Classification::Found),
            (&nx, &aaaa, Classification::Found),
            (&a, &aaaa, Classification::Found),
            (&nx, &nx, Classification::None),
            (&nodata, &nodata, Classification::None),
            (&nx, &bad, Classification::Inconclusive),
            (&bad, &bad, Classification::Inconclusive),
            (&nx, &unchecked, Classification::Inconclusive),
        ] {
            assert_eq!(classify(v4, v6), want);
        }
    }

    #[test]
    fn manual_and_initial_stop_and_legacy_renewals_continue() {
        let names = ["first.example", "second.example"].map(|name| NameCheck {
            name: name.into(),
            a: Family::empty(Status::NxDomain, None),
            aaaa: Family::empty(Status::NoData, None),
            classification: if name.starts_with("first") { Classification::Inconclusive } else { Classification::None },
        });
        let manual = DnsCheckOptions { trigger: Trigger::Manual, skip_dns_check: false };
        let legacy: DnsCheckOptions = serde_json::from_str("{}").unwrap();
        assert!(should_stop("initial", &legacy, &names));
        assert!(should_stop("initial", &manual, &names));
        assert!(should_stop("renew", &manual, &names));
        assert!(!should_stop("renew", &legacy, &names));
        assert!(!should_stop("initial", &manual, &names[..1]));
    }

    #[test]
    fn refusal_tells_the_operator_when_to_try_again() {
        let name = |ttl| NameCheck {
            name: "missing.example".into(),
            a: Family::empty(Status::NxDomain, ttl),
            aaaa: Family::empty(Status::NoData, None),
            classification: Classification::None,
        };
        for (ttl, wait) in [(None, "잠시"), (Some(45), "약 45초"), (Some(61), "약 2분")] {
            assert_eq!(refusal_message(&[name(ttl)]), format!("레코드를 방금 만들었다면 {wait} 뒤에 다시 발급하세요."));
        }
    }

    #[tokio::test]
    async fn resolves_an_absolute_cname_without_treating_ipv4_as_ipv6() {
        use hickory_resolver::proto::{
            op::{Message, OpCode},
            rr::{Name, Record, rdata::{A, CNAME}},
        };
        let socket = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let server = socket.local_addr().unwrap().to_string();
        let dns = tokio::spawn(async move {
            let mut bytes = [0; 4096];
            while let Ok((size, peer)) = socket.recv_from(&mut bytes).await {
                let request = Message::from_vec(&bytes[..size]).unwrap();
                let mut reply = Message::response(request.id, OpCode::Query);
                reply.metadata.recursion_available = true;
                let query = &request.queries[0];
                assert!(query.name.is_fqdn());
                let target = Name::from_ascii("target.example.").unwrap();
                if query.query_type == RecordType::A {
                    let data = if query.name == target {
                        RData::A(A("192.0.2.4".parse().unwrap()))
                    } else {
                        RData::CNAME(CNAME(target))
                    };
                    reply.answers.push(Record::from_rdata(query.name.clone(), 60, data));
                }
                reply.queries = request.queries;
                socket.send_to(&reply.to_vec().unwrap(), peer).await.unwrap();
            }
        });
        let names = inspect(&["alias.example".into(), "alias.example".into()], Some(&server)).await;
        assert_eq!(names.len(), 1);
        assert_eq!(names[0].classification, Classification::Found);
        assert_eq!(names[0].a.addresses, vec!["192.0.2.4".parse::<IpAddr>().unwrap()]);
        assert!(names[0].aaaa.addresses.is_empty());
        dns.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn task_budget_leaves_unstarted_queries_unchecked() {
        let socket = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let server = socket.local_addr().unwrap().to_string();
        let names: Vec<_> = (0..16).map(|i| format!("name{i}.example")).collect();
        let start = Instant::now();
        let result = inspect(&names, Some(&server)).await;
        assert!(start.elapsed() <= CHECK_TIMEOUT);
        assert!(result.iter().all(|name| name.classification == Classification::Inconclusive));
        assert!(result[15].a.status == Status::NotChecked && result[15].aaaa.status == Status::NotChecked);
    }
}
