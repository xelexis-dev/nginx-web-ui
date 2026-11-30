use super::{resources::listener_ports, validation::SERVER_NAME_TOKEN_BYTES};
use crate::error::ApiError;
use axum::http::StatusCode;
use serde::Serialize;
use serde_json::Value;

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ServerFilter {
    #[serde(skip_serializing_if = "Option::is_none")]
    server_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    port: Option<u16>,
}

impl ServerFilter {
    pub fn parse(query: &str) -> Result<Option<Self>, ApiError> {
        let mut filter = Self::default();
        for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
            match key.as_ref() {
                "serverName" => {
                    if filter.server_name.is_some() {
                        return Err(invalid("serverName", "서버 이름은 한 번만 지정하세요."));
                    }
                    let name = value.trim();
                    let normalized = name.strip_suffix('.').unwrap_or(name);
                    if normalized.is_empty() || name.len() > SERVER_NAME_TOKEN_BYTES
                        || name.chars().any(|c| c.is_whitespace() || c.is_control())
                    {
                        return Err(invalid("serverName", "서버 이름을 공백 없이 253바이트 이내로 입력하세요."));
                    }
                    filter.server_name = Some(normalized.to_ascii_lowercase());
                }
                "port" => {
                    if filter.port.is_some() {
                        return Err(invalid("port", "포트는 한 번만 지정하세요."));
                    }
                    filter.port = Some(value.parse::<u16>().ok()
                        .filter(|port| *port != 0 && value.bytes().all(|b| b.is_ascii_digit()))
                        .ok_or_else(|| invalid("port", "1-65535 사이의 포트 번호를 입력하세요."))?);
                }
                _ => {}
            }
        }
        Ok((filter.server_name.is_some() || filter.port.is_some()).then_some(filter))
    }

    pub fn apply(&self, rows: &mut Vec<Value>) {
        rows.retain(|row| {
            self.server_name.as_ref().is_none_or(|name| {
                row["serverName"].as_str().unwrap_or_default().split_whitespace()
                    .any(|token| token.strip_suffix('.').unwrap_or(token).eq_ignore_ascii_case(name))
            }) && self.port.is_none_or(|port| {
                listener_ports(row).iter().any(|(_, row_port)| *row_port == Some(u64::from(port)))
            })
        });
    }
}

fn invalid(field: &str, message: &str) -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, "invalid_query", "검색 조건이 올바르지 않습니다.")
        .with_field(field, message)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn exact_tokens_ports_and_literal_names() {
        let rows = vec![
            json!({"id":"first","serverName":"primary.test WWW.test.","listen":80,"enabled":false}),
            json!({"id":"second","serverName":"www.test","listen":8080,"certificateId":"c","config":{"tlsPort":8443}}),
            json!({"id":"wild","serverName":"*.test","listen":80,"certificateId":"c","config":{}}),
            json!({"id":"regex","serverName":"~^www\\.test$","listen":80}),
            json!({"id":"plain","serverName":"plain.test","listen":80,"config":{"tlsPort":8443}}),
        ];
        for (query, expected) in [
            ("serverName=%20WWW.Test.%20", &["first", "second"][..]),
            ("serverName=www.test&port=8443", &["second"]),
            ("serverName=www.test&port=81", &[]),
            ("serverName=other.test", &[]),
            ("serverName=*.test&port=443", &["wild"]),
            ("serverName=~%5Ewww%5C.test%24", &["regex"]),
            ("port=8443", &["second"]),
        ] {
            let mut filtered = rows.clone();
            ServerFilter::parse(query).unwrap().unwrap().apply(&mut filtered);
            assert_eq!(filtered.iter().map(|row| row["id"].as_str().unwrap()).collect::<Vec<_>>(), expected, "{query}");
        }
    }

    #[test]
    fn filter_presence_and_errors() {
        assert!(ServerFilter::parse("path=%2Freverse-proxy").unwrap().is_none());
        let filter = ServerFilter::parse("serverName=WWW.Test.&port=443").unwrap().unwrap();
        assert_eq!(json!(filter), json!({"serverName":"www.test","port":443}));
        for (field, query) in [
            ("serverName", "serverName="), ("serverName", "serverName=a+b"),
            ("serverName", "serverName=test&server%4Eame=test"),
            ("port", "port=1&port=2"), ("port", "port=0"), ("port", "port=65536"), ("port", "port=+443"),
        ] {
            let error = ServerFilter::parse(query).unwrap_err();
            assert_eq!(error.code, "invalid_query");
            assert!(error.field_errors.unwrap().contains_key(field));
        }
        let query = format!("serverName={}", "x".repeat(254));
        assert!(ServerFilter::parse(&query).is_err());
    }
}
