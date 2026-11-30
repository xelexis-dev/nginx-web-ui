//! Flat wire fields and a lossless partial-save boundary for reverse proxies.
use super::resources::{expected_version, field_error};
use crate::{contracts::FormInput, error::ApiError};
use axum::http::StatusCode;
use serde_json::{Map, Value, json};

const TLS_FIELDS: &[&str] = &["tlsPort", "redirectHttp", "tlsOptions"];
const CONFIG_FIELDS: &[&str] = &["ipAccess", "realIp", "cache", "gzip"];
const FORBIDDEN_FIELDS: &[&str] = &[
    "serverName", "listen", "targetMode", "mode", "proxyPass", "upstreamId",
    "locations", "locationDirectives", "serverDirectives", "resolveAtRuntime", "tls",
];

#[derive(Debug)]
pub(crate) struct ServerPatch {
    values: Map<String, Value>,
    version: Option<i64>,
    ignored: Vec<String>,
}

impl ServerPatch {
    pub(super) fn from_form(form: &FormInput) -> Result<Self, ApiError> {
        let mut values = Map::new();
        for (name, items) in &form.fields {
            let [raw] = items.as_slice() else {
                return Err(field_error("_patch", "각 항목은 한 번만 제출하세요."));
            };
            if matches!(name.as_str(), "id" | "nodeVersionFamily") {
                continue;
            }
            let value = match name.as_str() {
                "certificateId" if raw.trim().is_empty() => Value::Null,
                "certificateId" | "version" => json!(raw),
                name if patch_field(name) && !raw.trim().is_empty() => {
                    serde_json::from_str(raw.trim()).map_err(|_| invalid(name))?
                },
                _ => Value::Null,
            };
            values.insert(name.clone(), value);
        }
        Self::parse(&Value::Object(values))
    }

    pub fn parse(raw: &Value) -> Result<Self, ApiError> {
        let mut values = Map::new();
        let mut ignored = Vec::new();
        let fields = raw.as_object().ok_or_else(|| invalid("_patch"))?;
        for (name, value) in fields {
            if FORBIDDEN_FIELDS.contains(&name.as_str()) {
                return Err(field_error(name, "부분 수정으로 바꿀 수 없는 항목입니다. 전체 수정(updateServer)을 쓰세요."));
            }
            let valid = match name.as_str() {
                "version" => true,
                "certificateId" => value.is_null() || value.as_str().is_some_and(|id| !id.trim_matches(super::whitespace).is_empty()),
                "tlsPort" => value.as_u64().is_some_and(|port| (1..=65535).contains(&port)),
                "redirectHttp" | "enabled" => value.is_boolean(),
                name if patch_field(name) => value.is_null() || value.is_object(),
                _ => {
                    if name.chars().any(char::is_control) {
                        return Err(invalid("_patch"));
                    }
                    ignored.push(name.clone());
                    continue;
                }
            };
            if !valid {
                return Err(invalid(name));
            }
            values.insert(name.clone(), value.clone());
        }
        if !values.keys().any(|name| patch_field(name)) {
            return Err(field_error("_patch", "부분 수정할 항목을 입력하세요."));
        }
        let value = Value::Object(values);
        super::resources::object(&value)?;
        let version = expected_version(&value)?;
        let Value::Object(values) = value else { unreachable!("validated patch map") };
        Ok(Self { values, version, ignored })
    }

    pub fn version(&self) -> Option<i64> {
        self.version
    }

    pub(super) fn into_form_body(self) -> (Value, Vec<String>) {
        (Value::Object(self.values), self.ignored)
    }

    pub fn enabled(&self, before: &Value) -> bool {
        self.values.get("enabled").unwrap_or(&before["enabled"]) == true
    }

    pub fn enabled_only(&self) -> bool {
        self.values.contains_key("enabled") && self.values.keys().all(|name| matches!(name.as_str(), "enabled" | "version"))
    }

    pub fn input(&self, before: &Value) -> Result<Value, ApiError> {
        let config = &before["config"];
        let old_cert = &before["certificateId"];
        let cert = self.values.get("certificateId").unwrap_or(old_cert);
        let tls_submitted = TLS_FIELDS.iter().find(|&&name| self.values.contains_key(name));
        if cert.is_null() && let Some(name) = tls_submitted {
            return Err(field_error(name, "HTTPS 설정을 변경하려면 인증서를 선택하세요."));
        }
        let locations = config["locations"].as_array().filter(|rows| !rows.is_empty()).ok_or_else(unsafe_patch)?;
        let locations = locations.iter().map(|row| {
            let mut input = row.as_object().cloned().ok_or_else(unsafe_patch)?;
            let mode = match (row["proxyPass"].is_string(), row["upstreamId"].is_string()) {
                (true, false) => "direct",
                (false, true) => "upstream",
                _ => return Err(unsafe_patch()),
            };
            input.entry("directives").or_insert(Value::Null);
            input.insert("mode".into(), json!(mode));
            Ok(Value::Object(input))
        }).collect::<Result<Vec<_>, ApiError>>()?;

        let mut raw = json!({
            "serverName": before["serverName"], "listen": before["listen"],
            "targetMode": "locations", "locations": locations, "certificateId": cert,
        });
        for &name in CONFIG_FIELDS {
            if let Some(value) = self.values.get(name).or_else(|| config.get(name)) {
                raw[name] = value.clone();
            }
        }
        if let Some(directives) = config.get("serverDirectives") {
            raw["serverDirectives"] = directives.clone();
        }
        if !cert.is_null() {
            let mut tls = Map::new();
            for &name in TLS_FIELDS {
                if let Some(value) = self.values.get(name).or_else(|| (!old_cert.is_null()).then(|| config.get(name)).flatten()) {
                    tls.insert(name.into(), value.clone());
                }
            }
            raw["tls"] = Value::Object(tls);
        }
        Ok(raw)
    }

    pub fn preserve(&self, before: &Value, built: &mut Value) -> Result<(), ApiError> {
        let mut expected = canonical(before);
        let mut actual = canonical(built);
        let attached = before["certificateId"].is_null() && !built["certificateId"].is_null();
        let detached = self.values.get("certificateId") == Some(&Value::Null);
        if attached {
            expected["config"]["tlsPort"] = json!(443);
            expected["config"]["redirectHttp"] = json!(true);
        }
        if self.values.contains_key("certificateId") {
            expected.as_object_mut().unwrap().remove("certificateId");
            actual.as_object_mut().unwrap().remove("certificateId");
        }
        for &name in TLS_FIELDS.iter().chain(CONFIG_FIELDS) {
            if self.values.contains_key(name) || (detached && TLS_FIELDS.contains(&name)) {
                expected["config"].as_object_mut().unwrap().remove(name);
                actual["config"].as_object_mut().unwrap().remove(name);
            }
        }
        if expected != actual {
            return Err(unsafe_patch());
        }
        // Keep omitted stored keys byte-for-byte, including implicit TLS defaults.
        if !attached && !detached {
            for &name in TLS_FIELDS {
                if !self.values.contains_key(name) && before["config"].get(name).is_none() {
                    built["config"].as_object_mut().unwrap().remove(name);
                }
            }
        }
        Ok(())
    }
}

fn canonical(row: &Value) -> Value {
    let mut row = row.clone();
    let fields = row.as_object_mut().unwrap();
    for name in ["id", "version", "enabled"] {
        fields.remove(name);
    }
    if !row["certificateId"].is_null() {
        row["config"].as_object_mut().unwrap().entry("tlsPort").or_insert(json!(443));
        row["config"].as_object_mut().unwrap().entry("redirectHttp").or_insert(json!(true));
    }
    row
}

fn patch_field(name: &str) -> bool {
    matches!(name, "certificateId" | "enabled") || TLS_FIELDS.contains(&name) || CONFIG_FIELDS.contains(&name)
}

fn invalid(name: &str) -> ApiError {
    field_error(name, "부분 수정 값의 형식이 올바르지 않습니다.")
}

fn unsafe_patch() -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "partial_update_unsafe",
        "부분 수정으로 다른 설정까지 바뀔 수 있습니다. 전체 수정(updateServer)을 쓰세요.")
}

pub(crate) fn success(row: &Value, ignored: Vec<String>) -> Value {
    let mut result = json!({"ok":true,"id":row["id"],"version":row["version"]});
    if !ignored.is_empty() {
        result["ignoredFields"] = json!(ignored);
    }
    result
}
