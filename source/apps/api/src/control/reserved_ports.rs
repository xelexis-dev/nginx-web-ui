use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ListenContext {
    Http,
    StreamTcp,
    StreamUdp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PortHolderKind {
    Admin,
    Database,
    Dns,
    Nginx,
    Server,
    Stream,
}

/// What keeps a port. It only names the port in a sentence; no decision reads it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PortHolder {
    pub kind: PortHolderKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

impl PortHolder {
    pub(crate) fn new(kind: PortHolderKind) -> Self {
        Self { kind, name: None }
    }
    fn named(kind: PortHolderKind, name: Option<&str>) -> Self {
        Self {
            kind,
            name: name.filter(|s| !s.is_empty()).map(str::to_owned),
        }
    }
    pub(crate) fn server(row: &serde_json::Value) -> Self {
        Self::named(PortHolderKind::Server, row["serverName"].as_str())
    }
    pub(crate) fn stream(row: &serde_json::Value) -> Self {
        Self::named(PortHolderKind::Stream, row["proxyPass"].as_str())
    }
    /// 「N은 … 포트라 (대상으로) 사용할 수 없습니다.」 without what follows it. `packages/presentation`
    /// holds the same sentences for the Stream list.
    pub(crate) fn refusal(&self, port: &str, use_as: &str) -> String {
        let place = |place: &str| match &self.name {
            Some(name) => format!("{place} 「{name}」에서"),
            None => format!("{place}에서"),
        };
        let holder = match self.kind {
            PortHolderKind::Admin => "관리 화면이".into(),
            PortHolderKind::Database => "관리 화면의 데이터베이스가".into(),
            PortHolderKind::Dns => "「실행 중에 이름 확인」이".into(),
            PortHolderKind::Nginx => "nginx가 기본으로".into(),
            PortHolderKind::Server => place("리버스 프록시"),
            PortHolderKind::Stream => place("Stream"),
        };
        format!(
            "{port}{} {holder} 쓰는 포트라 {use_as}사용할 수 없습니다.",
            topic(port)
        )
    }
}

/// 은 or 는 after a port as it is read aloud; a protocol after it (`15432/TCP`) takes 는.
pub(crate) fn topic(port: &str) -> &'static str {
    if port.ends_with(['0', '1', '3', '6', '7', '8']) {
        "은"
    } else {
        "는"
    }
}

/// The product's own ports. Callers add the stored rows after them, so a row that sits on one
/// of these ports never takes over its name.
pub(crate) fn own_holders(web: u16, api: u16, database: u16) -> BTreeMap<u16, PortHolder> {
    let mut owners: BTreeMap<_, _> = NGINX_BASE_LISTEN_PORTS
        .into_iter()
        .map(|port| (port, PortHolder::new(PortHolderKind::Nginx)))
        .collect();
    owners.insert(database, PortHolder::new(PortHolderKind::Database));
    for port in [web, api, super::self_proxy::ADMIN_UI_PORT] {
        owners.insert(port, PortHolder::new(PortHolderKind::Admin));
    }
    owners
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReservedPorts {
    pub process: Vec<u16>,
    #[serde(default)]
    pub process_udp: Vec<u16>,
    pub http: Vec<u16>,
    #[serde(skip)]
    pub http_plain: Vec<u16>,
    #[serde(skip)]
    pub http_tls: Vec<u16>,
    pub stream_tcp: Vec<u16>,
    #[serde(default)]
    pub owners: BTreeMap<u16, PortHolder>,
    /// Streams have their own map: a port can hold a server and a Stream at once, and the
    /// sentence has to name the one that is the reason.
    #[serde(default)]
    pub stream_owners: BTreeMap<u16, PortHolder>,
}

pub const NGINX_BASE_LISTEN_PORTS: [u16; 3] = [80, 443, super::self_proxy::ADMIN_UI_PORT];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReservedPortKind {
    Process,
    Http,
    Stream,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct ReservedPortError {
    pub port: u16,
    pub kind: ReservedPortKind,
    pub message: String,
}

pub fn find_reserved_port_conflict(
    port: u16,
    context: ListenContext,
    reserved: &ReservedPorts,
) -> Option<ReservedPortError> {
    if context == ListenContext::StreamUdp && !reserved.process_udp.contains(&port) {
        return None;
    }
    let holder = |owners: &BTreeMap<u16, PortHolder>, unknown| {
        owners
            .get(&port)
            .cloned()
            .unwrap_or_else(|| PortHolder::new(unknown))
    };
    let (kind, holder) =
        if context == ListenContext::Http && port == super::self_proxy::ADMIN_UI_PORT {
            (
                ReservedPortKind::Http,
                PortHolder::new(PortHolderKind::Admin),
            )
        } else if reserved.process.contains(&port)
            || (context == ListenContext::StreamUdp && reserved.process_udp.contains(&port))
        {
            (
                ReservedPortKind::Process,
                holder(&reserved.owners, PortHolderKind::Admin),
            )
        } else if context == ListenContext::StreamTcp && reserved.http.contains(&port) {
            (
                ReservedPortKind::Http,
                holder(&reserved.owners, PortHolderKind::Server),
            )
        } else if context == ListenContext::Http && reserved.stream_tcp.contains(&port) {
            (
                ReservedPortKind::Stream,
                holder(&reserved.stream_owners, PortHolderKind::Stream),
            )
        } else {
            return None;
        };
    let message = holder.refusal(&port.to_string(), "");
    Some(ReservedPortError {
        port,
        kind,
        message,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn table() -> Value {
        serde_json::from_str(include_str!(
            "../../../../packages/presentation/src/nginx/reserved-ports.cases.json"
        ))
        .unwrap()
    }

    /// The Stream list reads the same table, so both say the same sentence.
    #[test]
    fn the_sentence_names_what_uses_the_port() {
        let table = table();
        let reserved: ReservedPorts = serde_json::from_value(table["reserved"].clone()).unwrap();
        for case in table["cases"].as_array().unwrap() {
            let conflict = find_reserved_port_conflict(
                case["port"].as_u64().unwrap() as u16,
                serde_json::from_value(case["context"].clone()).unwrap(),
                &reserved,
            );
            let actual = json!({
                "kind": conflict.as_ref().map(|e| e.kind),
                "message": conflict.as_ref().map(|e| &e.message),
            });
            let expected = json!({"kind": case["kind"], "message": case["message"]});
            assert_eq!(actual, expected, "{case}");
        }
    }

    #[test]
    fn a_stored_stream_names_its_own_port_and_never_one_of_the_products() {
        let stored: ReservedPorts = serde_json::from_value(table()["reserved"].clone()).unwrap();
        let without = ReservedPorts {
            stream_tcp: vec![],
            stream_owners: BTreeMap::new(),
            ..stored.clone()
        };
        assert!(find_reserved_port_conflict(15432, ListenContext::Http, &without).is_none());
        for context in [ListenContext::Http, ListenContext::StreamTcp] {
            assert_eq!(
                find_reserved_port_conflict(3000, context, &without),
                find_reserved_port_conflict(3000, context, &stored)
            );
        }
    }

    #[test]
    fn the_admin_port_is_refused_for_servers_even_without_a_name() {
        let conflict =
            find_reserved_port_conflict(8080, ListenContext::Http, &ReservedPorts::default());
        assert_eq!(
            conflict.unwrap().message,
            "8080은 관리 화면이 쓰는 포트라 사용할 수 없습니다."
        );
        assert!(
            find_reserved_port_conflict(8081, ListenContext::Http, &ReservedPorts::default())
                .is_none()
        );
    }

    #[test]
    fn own_ports_keep_their_names_over_rows() {
        let mut owners = own_holders(3000, 3001, 5432);
        let row = json!({"serverName":"shop.example.com"});
        for port in [80, 3000, 3001, 5432, 8080, 8443] {
            owners
                .entry(port)
                .or_insert_with(|| PortHolder::server(&row));
        }
        let kinds: Vec<_> = owners
            .iter()
            .map(|(port, holder)| (*port, holder.kind))
            .collect();
        assert_eq!(
            kinds,
            [
                (80, PortHolderKind::Nginx),
                (443, PortHolderKind::Nginx),
                (3000, PortHolderKind::Admin),
                (3001, PortHolderKind::Admin),
                (5432, PortHolderKind::Database),
                (8080, PortHolderKind::Admin),
                (8443, PortHolderKind::Server),
            ]
        );
    }
}
