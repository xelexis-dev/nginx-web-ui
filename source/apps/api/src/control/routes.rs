use super::{resources::{self, Mutation, Resource}, server_patch};
use crate::{
    auth::{
        principal::{TwoFactorGate, db_unavailable, require_gateway, require_user},
        rbac::Action,
    },
    contracts::FormResult,
    error::ApiError,
    http_policy::{form_arity_error, read_control_form},
    request_context::RequestContext,
    state::AppState,
};
use axum::{
    Extension, Json, Router,
    extract::{Request, State},
    http::{Method, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use serde_json::{Value, json};

const FORMS: &[(&str, Resource, Mutation)] = &[
    ("upstreams.createUpstream", Resource::Upstream, Mutation::Create),
    ("upstreams.updateUpstream", Resource::Upstream, Mutation::Update),
    ("upstreams.deleteUpstream", Resource::Upstream, Mutation::Delete),
    ("reverse-proxy.createServer", Resource::Server, Mutation::Create),
    ("reverse-proxy.updateServer", Resource::Server, Mutation::Update),
    ("reverse-proxy.patchServer", Resource::Server, Mutation::PatchServer),
    ("reverse-proxy.deleteServer", Resource::Server, Mutation::Delete),
    ("reverse-proxy.toggleServer", Resource::Server, Mutation::Toggle),
    ("stream.createStream", Resource::Stream, Mutation::Create),
    ("stream.updateStream", Resource::Stream, Mutation::Update),
    ("stream.deleteStream", Resource::Stream, Mutation::Delete),
    ("stream.toggleStream", Resource::Stream, Mutation::Toggle),
];

pub fn form_ids() -> impl Iterator<Item = &'static str> {
    FORMS.iter().map(|(name, _, _)| *name)
}

pub fn router() -> Router<AppState> {
    let mut router = Router::new();
    for kind in [Resource::Upstream, Resource::Server, Resource::Stream] {
        let base = format!("/api/v1/{}", kind.plural());
        router = router.route(&base, get(node).post(node)).route(
            &format!("{base}/{{id}}"),
            get(node).patch(node).delete(node),
        );
        if kind != Resource::Upstream {
            router = router.route(&format!("{base}/{{id}}/toggle"), post(node));
        }
    }
    router = router.route("/api/v1/servers/{id}/fields", patch(node));
    for id in form_ids() {
        router = router.route(&format!("/api/ui/v1/forms/{id}"), post(form));
    }
    router.route("/api/v1/servers/{id}/recent-clients", get(node))
}
async fn json_body(request: Request) -> Result<Value, ApiError> {
    let content_type = request
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim();
    if !content_type.eq_ignore_ascii_case("application/json") {
        return Err(ApiError::new(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported_media_type",
            "JSON 본문이 필요합니다.",
        ));
    }
    let bytes = axum::body::to_bytes(request.into_body(), 2 * 1024 * 1024)
        .await
        .map_err(|_| {
            ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "payload_too_large",
                "요청 크기가 너무 큽니다.",
            )
        })?;
    serde_json::from_slice(&bytes).map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "bad_request",
            "JSON 본문을 읽을 수 없습니다.",
        )
    })
}
async fn node(
    State(state): State<AppState>,
    Extension(ctx): Extension<RequestContext>,
    request: Request,
) -> Result<Response, ApiError> {
    let method = request.method().clone();
    // Explicitly authenticate before reading JSON, including version gate before Bearer lookup.
    let gateway = require_gateway(
        &state,
        request.headers(),
        &ctx,
        &[if method == Method::GET || method == Method::HEAD {
            Action::ConfigRead
        } else {
            Action::ConfigWrite
        }],
    )
    .await?;
    let path = request.uri().path().to_owned();
    let parts: Vec<&str> = path.trim_start_matches("/api/v1/").split('/').collect();
    let kind = match parts[0] {
        "upstreams" => Resource::Upstream,
        "servers" => Resource::Server,
        "streams" => Resource::Stream,
        _ => return Err(ApiError::not_found()),
    };
    let decoded = parts
        .get(1)
        .map(|id| {
            percent_encoding::percent_decode_str(id)
                .decode_utf8()
                .map(|s| s.into_owned())
        })
        .transpose()
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "bad_request", "잘못된 경로입니다."))?;
    let id = decoded.as_deref();
    if parts.get(2) == Some(&"recent-clients") {
        let id = id.ok_or_else(ApiError::not_found)?;
        return Ok(Json(crate::observability::recent_clients::read(&state, id).await?).into_response());
    }
    if method == Method::GET || method == Method::HEAD {
        let client = state.db.get().await.map_err(|_| db_unavailable())?;
        let upstreams=if kind==Resource::Server{resources::list(&**client,Resource::Upstream).await?}else{vec![]};
        let names=super::location_refs::upstream_names(&upstreams);
        let mut body = if let Some(id) = id {
            let mut row = resources::get(&**client, kind, id).await?;
            if kind==Resource::Server{row=super::location_refs::project_for_read(&row,&names);}
            json!({kind.singular():row})
        } else {
            let rows=resources::list(&**client,kind).await?;
            json!({kind.plural():if kind==Resource::Server{rows.iter().map(|row|super::location_refs::project_for_read(row,&names)).collect::<Vec<_>>()}else{rows}})
        };
        let diagnostics = method == Method::GET && id.is_some()
            && !request.uri().query().is_some_and(|query| {
                url::form_urlencoded::parse(query.as_bytes()).any(|(key, value)| key == "settingsOnly" && value == "true")
            });
        let excluded = if diagnostics && kind == Resource::Server {
            super::views::metrics_excludes(&**client, &body["server"]).await?
        } else {
            false
        };
        let certificates = if id.is_some() && kind != Resource::Upstream {
            Some(super::views::preview_certificates(&**client,kind,&body[kind.singular()]).await?)
        } else { None };
        drop(client);
        if diagnostics {
            super::views::add_target_notices(&mut body, kind, &upstreams, excluded).await;
        }
        if let Some(certificates) = certificates {
            body["preview"] = super::views::preview_with_upstreams(&state,kind,&body[kind.singular()],&upstreams,&certificates).await?;
        }
        return Ok(Json(body).into_response());
    }
    let operation = node_mutation(kind, &method, &parts)?;
    let raw = if matches!(operation, Mutation::Create | Mutation::Update | Mutation::PatchServer) {
        json_body(request).await?
    } else {
        Value::Null
    };
    let value = resources::mutate(&state, kind, operation, id, raw, &gateway.actor(&ctx)).await
        .map_err(|mut error| {
            if error.status == StatusCode::INSUFFICIENT_STORAGE && error.code == "insufficient_storage" {
                error.status = StatusCode::CONFLICT;
            }
            error
        })?;
    let body = if matches!(operation, Mutation::Delete | Mutation::Toggle) {
        value
    } else {
        json!({kind.singular():value})
    };
    Ok((
        if operation == Mutation::Create {
            StatusCode::CREATED
        } else {
            StatusCode::OK
        },
        Json(body),
    )
        .into_response())
}
fn node_mutation(kind: Resource, method: &Method, parts: &[&str]) -> Result<Mutation, ApiError> {
    match parts {
        [_, _, "fields"] if kind == Resource::Server && method == Method::PATCH => Ok(Mutation::PatchServer),
        [_, _, "toggle"] if kind != Resource::Upstream && method == Method::POST => Ok(Mutation::Toggle),
        [_, _] if method == Method::DELETE => Ok(Mutation::Delete),
        [_, _] if method == Method::PATCH => Ok(Mutation::Update),
        [_] if method == Method::POST => Ok(Mutation::Create),
        _ => Err(ApiError::not_found()),
    }
}

async fn form(
    State(state): State<AppState>,
    Extension(ctx): Extension<RequestContext>,
    request: Request,
) -> Result<Json<FormResult>, ApiError> {
    let session = require_user(
        &state,
        request.headers(),
        &ctx,
        Some(Action::ConfigWrite),
        TwoFactorGate::Enforce, crate::auth::principal::Use::SessionOrToken)
    .await?;
    session.check_origin(request.headers(), &ctx)?;
    let command = request
        .uri()
        .path()
        .rsplit('/')
        .next()
        .unwrap_or("")
        .to_owned();
    let &(_, kind, operation) = FORMS.iter().find(|(name, _, _)| *name == command)
        .ok_or_else(ApiError::not_found)?;
    let partial = operation == Mutation::PatchServer;
    let detailed = session.is_token() || partial;
    let input = read_control_form(request, detailed).await?;
    if !input.args.is_empty() {
        return Err(form_arity_error(
            ApiError::new(StatusCode::BAD_REQUEST, "bad_request", "잘못된 폼 인자입니다."),
            &command, &[0], detailed,
        ));
    }
    let mut ignored = Vec::new();
    let id = input.get("id").map(str::trim);
    let raw = if detailed && operation != Mutation::Create && id.is_none_or(str::is_empty) {
        let error = ApiError::new(StatusCode::BAD_REQUEST, "bad_request", "잘못된 요청입니다.");
        Err(if partial { resources::field_error("id", "대상 ID를 입력하세요.") }
            else { error.with_field("id", "대상 ID를 입력하세요.") })
    } else {
        match operation {
            Mutation::PatchServer => resources::patch_server_form(&input).map(|(body, ignored_fields)| {
                ignored = ignored_fields;
                body
            }),
            Mutation::Create | Mutation::Update => resources::form_body(kind, &input),
            _ => Ok(Value::Null),
        }
    };
    let outcome = match raw {
        Ok(raw) => {
            resources::mutate(
                &state,
                kind,
                operation,
                id,
                raw,
                &session.actor(&ctx),
            )
            .await
        }
        Err(e) => Err(e),
    };
    match outcome {
        Ok(value) => {
            let redirect = match operation {
                Mutation::Create | Mutation::Update | Mutation::PatchServer => Some(format!(
                    "{}/{}",
                    kind.base(),
                    if partial { crate::nodes::views::segment(value["id"].as_str().unwrap_or("")) }
                    else { value["id"].as_str().unwrap_or("").into() }
                )),
                Mutation::Delete => Some(kind.base().into()),
                Mutation::Toggle => None,
            };
            Ok(Json(FormResult {
                result: Some(if partial { server_patch::success(&value, ignored) } else { json!({"ok":true}) }),
                redirect_to: redirect,
                refresh: Some(true),
            }))
        }
        Err(e)
            if matches!(
                e.status,
                StatusCode::BAD_REQUEST | StatusCode::CONFLICT | StatusCode::NOT_FOUND
            ) =>
        {
            let mut result = json!({"ok":false,"error":e.message});
            if detailed {
                result["code"] = json!(e.code);
            }
            if let Some(fields) = e.field_errors {
                result["fieldErrors"] = json!(fields);
            }
            Ok(Json(FormResult {
                result: Some(result),
                ..Default::default()
            }))
        }
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod gateway_projection_tests {
    use super::*;
    #[test]
    fn fields_route_only_dispatches_a_partial_server_update() {
        let fields = ["servers", "s", "fields"];
        assert_eq!(node_mutation(Resource::Server, &Method::PATCH, &fields).unwrap(), Mutation::PatchServer);
        assert_eq!(node_mutation(Resource::Server, &Method::PATCH, &fields[..2]).unwrap(), Mutation::Update);
        assert_eq!(node_mutation(Resource::Server, &Method::POST, &["servers", "s", "toggle"]).unwrap(), Mutation::Toggle);
        assert!(node_mutation(Resource::Server, &Method::POST, &fields).is_err());
        assert!(node_mutation(Resource::Upstream, &Method::PATCH, &fields).is_err());
        assert!(node_mutation(Resource::Server, &Method::PATCH, &["servers", "s", "unknown"]).is_err());
        for &(id, _, mutation) in FORMS {
            let name = id.split_once('.').unwrap().1;
            let expected = match mutation {
                Mutation::Create => "create",
                Mutation::Update => "update",
                Mutation::Delete => "delete",
                Mutation::Toggle => "toggle",
                Mutation::PatchServer => "patch",
            };
            assert!(name.starts_with(expected), "{id} is registered for the wrong operation");
        }
    }
    #[test]
    fn modern_projection_preserves_upstream_ids_and_direct_targets() {
        let names = std::collections::BTreeMap::from([("u".into(), "backend".into())]);
        let row = json!({"config":{"locations":[{"path":"/","upstreamId":"u"},{"path":"/direct","proxyPass":"http://app.test:9000"}]}});
        let modern = super::super::location_refs::project_for_read(&row,&names);
        assert_eq!(modern["config"]["locations"][0],json!({"path":"/","upstreamId":"u","upstreamName":"backend"}));
        assert_eq!(modern["config"]["locations"][1],row["config"]["locations"][1]);
        assert_eq!(row["config"]["locations"][0]["upstreamId"],"u");
    }
}
