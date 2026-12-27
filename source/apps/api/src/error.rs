use axum::{
    Json,
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::Serialize;
use std::collections::BTreeMap;

/// Another request of this API holds `apply_lock`: an apply, a rollback, the deployment of a certificate
/// or a save.
pub(crate) const OTHER_CONFIG_WORK: &str =
    "다른 설정 작업을 처리 중입니다. 잠시 후 다시 시도하세요.";

#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
    pub field_errors: Option<BTreeMap<String, String>>,
    challenge: &'static str,
    retry_after: Option<u64>,
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for ApiError {}

impl ApiError {
    pub fn unauthorized() -> Self {
        Self::new(
            StatusCode::UNAUTHORIZED,
            "unauthorized",
            "인증이 필요합니다.",
        )
    }

    pub(crate) fn config_busy(message: impl Into<String>) -> Self {
        Self::new(StatusCode::SERVICE_UNAVAILABLE, "config_busy", message)
    }

    pub fn internal() -> Self {
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal_error",
            "요청을 처리하지 못했습니다.",
        )
    }

    /// Private browser-session authentication scheme; does not accept gateway Bearer tokens.
    pub fn session_required() -> Self {
        let mut error = Self::unauthorized();
        error.challenge = "Session realm=\"nginx-web-ui\"";
        error
    }

    pub fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
            field_errors: None,
            challenge: "Bearer realm=\"nginx-web-ui\"",
            retry_after: None,
        }
    }

    pub fn invalid_user_token() -> Self {
        let mut error = Self::new(StatusCode::UNAUTHORIZED, "invalid_token", "토큰이 유효하지 않거나 해지되었습니다.");
        error.challenge = "Bearer realm=\"nginx-web-ui\", error=\"invalid_token\"";
        error
    }
    pub(crate) fn with_field(mut self, field: &str, message: &str) -> Self {
        self.field_errors = Some(BTreeMap::from([(field.into(), message.into())]));
        self
    }

    pub fn with_retry_after(mut self, seconds: u64) -> Self { self.retry_after = Some(seconds.max(1)); self }

    pub fn not_found() -> Self {
        Self::new(
            StatusCode::NOT_FOUND,
            "not_found",
            "대상을 찾을 수 없습니다.",
        )
    }

    pub fn forbidden() -> Self {
        Self::new(
            StatusCode::FORBIDDEN,
            "forbidden",
            "이 동작을 수행할 권한이 없습니다.",
        )
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ErrorBody {
    code: &'static str,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    field_errors: Option<BTreeMap<String, String>>,
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut response = (
            self.status,
            Json(serde_json::json!({"error": ErrorBody {
                code: self.code, message: self.message, field_errors: self.field_errors,
            }})),
        )
            .into_response();
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        if self.status == StatusCode::UNAUTHORIZED {
            response.headers_mut().insert(
                header::WWW_AUTHENTICATE,
                HeaderValue::from_static(self.challenge),
            );
        }
        if let Some(seconds) = self.retry_after {
            response.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from_str(&seconds.to_string()).expect("numeric retry interval"));
        }
        if self.code == "config_busy" {
            response.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from_static("1"));
        }
        response
    }
}
