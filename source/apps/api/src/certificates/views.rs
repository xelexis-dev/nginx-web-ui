//! Certificate read projections. No raw certificate or account row crosses this boundary.
use crate::{
    auth::{
        principal::{UserPrincipal, db_unavailable},
        rbac::Action,
    },
    error::ApiError,
    state::AppState,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;

fn text(value: &Value) -> Value {
    value.as_str().map(|s| json!(s)).unwrap_or(Value::Null)
}
pub(crate) fn instant(value: &Value) -> Value {
    value
        .as_str()
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|d| {
            json!(
                d.with_timezone(&chrono::Utc)
                    .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
            )
        })
        .unwrap_or(Value::Null)
}
pub fn certificate_view(raw: &Value, email: Option<&str>) -> Value {
    project_fields(raw, email, Some(&directory_for(raw, None)))
}

fn project_fields(raw: &Value, email: Option<&str>, detail_directory: Option<&str>) -> Value {
    let mut safe = json!({});
    for (target, source) in [
        ("id", "id"),
        ("alias", "alias"),
        ("status", "status"),
        ("source", "source"),
        ("challengeType", "challenge_type"),
        ("dnsProvider", "dns_provider"),
        ("lastError", "last_error"),
    ] {
        safe[target] = text(&raw[source]);
    }
    for (target, source) in [
        ("issuedAt", "issued_at"),
        ("expiresAt", "expires_at"),
        ("lastAttemptAt", "last_attempt_at"),
        ("renewalNoticeSentAt", "renewal_notice_sent_at"),
        ("createdAt", "created_at"),
    ] {
        safe[target] = instant(&raw[source]);
    }
    safe["domains"] = json!(
        raw["domains"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
    );
    safe["staging"] = json!(raw["staging"].as_bool().unwrap_or(false));
    safe["failureCount"] = json!(raw["failure_count"].as_i64().unwrap_or(0));
    safe["hasDnsToken"] = json!(raw["dns_provider_token_enc"].is_string());
    safe["acmeEmail"] = json!(email);
    safe["dnsRecords"]=raw["dns_order"]["records"].as_array().map(|rows|json!(rows.iter().map(|r|json!({"domain":text(&r["domain"]),"recordName":text(&r["recordName"]),"recordValue":text(&r["recordValue"])})).collect::<Vec<_>>())).unwrap_or(Value::Null);
    safe["dnsSubmittedAt"] = text(&raw["dns_order"]["submittedAt"]);
    safe["issueLog"] = json!(raw["issue_log"].as_array().into_iter().flatten()
        .filter(|row| row["at"].is_string() && row["msg"].is_string()).map(|row| {
            let level = match row["level"].as_str() {
                Some("error") => "error",
                _ => "info",
            };
            let mut entry = json!({"at":row["at"],"level":level,"msg":row["msg"]});
            let detail = &row["detail"];
            if let Some(directory) = detail_directory
                && detail["schemaVersion"] == 1
                && let Some(detail) = match detail["kind"].as_str() {
                    Some("acmeValidation") => super::acme_validation::project(detail, directory),
                    Some("dnsCheck") => super::preflight::project(detail),
                    _ => None,
                }
            {
                entry["detail"] = detail;
            }
            entry
        }).collect::<Vec<_>>());
    safe
}
async fn emails(
    client: &impl tokio_postgres::GenericClient,
) -> Result<BTreeMap<String, String>, ApiError> {
    Ok(client
        .query("SELECT directory_url,email FROM acme_accounts", &[])
        .await
        .map_err(|_| db_unavailable())?
        .into_iter()
        .map(|r| (r.get(0), r.get(1)))
        .collect())
}
fn directory_for(raw: &Value, override_url: Option<&str>) -> String {
    super::protocol::resolve_directory_url(raw["staging"].as_bool().unwrap_or(false), override_url)
}

fn acme_account(directory: &str, email: &str, recorded_at: chrono::DateTime<chrono::Utc>) -> Value {
    let ca = if directory == super::protocol::resolve_directory_url(false, None) {
        "production"
    } else if directory == super::protocol::resolve_directory_url(true, None) {
        "staging"
    } else {
        "custom"
    };
    let mut account = json!({"email":email,"ca":ca,
        "recordedAt":recorded_at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)});
    if ca == "custom"
        && let Ok(url) = reqwest::Url::parse(directory)
        && let Some(host) = url.host_str()
    {
        account["directoryHost"] = json!(host);
    }
    account
}

/// Columns used by the view; the sealed DNS token is reduced to a presence marker.
pub const VIEW_COLUMNS: &str = "id,domains,alias,status,source,staging,challenge_type,dns_provider,\
CASE WHEN dns_provider_token_enc IS NOT NULL THEN '' END AS dns_provider_token_enc,CASE WHEN NOT EXISTS(SELECT 1 FROM certificate_restore_holds h WHERE h.certificate_id=certificates.id AND h.released_at IS NULL) THEN dns_order END AS dns_order,\
issued_at,expires_at,last_attempt_at,renewal_notice_sent_at,created_at,last_error,failure_count,issue_log";

pub async fn list(state: &AppState) -> Result<Vec<Value>, ApiError> {
    list_impl(state, false).await
}

/// `local` adds `held` for the gateway's own page. The node API has no such field.
/// The mode of the job whose issued certificate nginx has not taken after at least one try: the phase
/// `retrying` of `detail_impl`, for the views that show many certificates. The row of an uploaded certificate
/// has the mode of a renewal, but a person replaced its file.
pub(crate) const APPLY_RETRY: &str = "(SELECT CASE WHEN certificates.source='manual' THEN 'replace' ELSE j.mode END FROM certificate_jobs j WHERE j.certificate_id=certificates.id
    AND certificates.status='issued' AND j.state='cleanup' AND j.deploy_pending AND NOT j.cancel_requested AND j.error IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM certificate_restore_holds h WHERE h.certificate_id=certificates.id AND h.released_at IS NULL))";

async fn list_impl(state: &AppState, local: bool) -> Result<Vec<Value>, ApiError> {
    let client = state.db.get().await.map_err(|_| db_unavailable())?;
    let emails = emails(&**client).await?;
    let local_columns = if local {
        format!(",{} AS held,{APPLY_RETRY} AS apply_retry", super::restore_holds::HELD)
    } else {
        String::new()
    };
    let rows = client
        .query(
            &format!("SELECT to_jsonb(c) FROM (SELECT {VIEW_COLUMNS}{local_columns} FROM certificates) c ORDER BY created_at DESC,id DESC"),
            &[],
        )
        .await
        .map_err(|_| db_unavailable())?;
    Ok(rows
        .into_iter()
        .map(|row| {
            let raw: Value = row.get(0);
            let directory = directory_for(&raw, state.config.acme_directory_url.as_deref());
            let mut item = project_fields(&raw, emails.get(&directory).map(String::as_str), None);
            if local {
                item["held"] = raw["held"].clone();
                item["applyRetry"] = raw["apply_retry"].clone();
            }
            item
        })
        .collect())
}
pub async fn detail(state: &AppState, id: &str) -> Result<Value, ApiError> {
    detail_impl(state, id, false).await
}

async fn detail_impl(state: &AppState, id: &str, local: bool) -> Result<Value, ApiError> {
    let client = state.db.get().await.map_err(|_| db_unavailable())?;
    let progress_columns = if local {
        ", (SELECT jsonb_build_object('id',j.id,'mode',j.mode,'state',j.state,'cancel',j.cancel_requested,'deploy',j.deploy_pending,'retry',j.error IS NOT NULL,'error',j.error) FROM certificate_jobs j WHERE j.certificate_id=certificates.id AND j.state IN ('queued','active','cleanup') AND NOT EXISTS(SELECT 1 FROM certificate_restore_holds h WHERE h.certificate_id=certificates.id AND h.released_at IS NULL)) AS live_job, (SELECT j.mode FROM certificate_jobs j WHERE j.certificate_id=certificates.id AND starts_with(j.error,$2) ORDER BY j.created_at DESC,j.id DESC LIMIT 1) AS not_applied_mode"
    } else {
        ""
    };
    let hold_column = if local { super::restore_holds::VIEW_COLUMN } else { "" };
    let mut params: Vec<&(dyn tokio_postgres::types::ToSql + Sync)> = vec![&id];
    if local {
        params.push(&super::jobs::NOT_APPLIED);
    }
    let raw = client
        .query_opt(&format!("SELECT to_jsonb(c) FROM (SELECT {VIEW_COLUMNS}{progress_columns}{hold_column} FROM certificates WHERE id=$1) c"), &params)
        .await
        .map_err(|_| db_unavailable())?
        .ok_or_else(ApiError::not_found)?
        .get::<_, Value>(0);
    let directory = directory_for(&raw, state.config.acme_directory_url.as_deref());
    let account = client.query_opt(
        "SELECT email,created_at FROM acme_accounts WHERE directory_url=$1", &[&directory],
    ).await.map_err(|_| db_unavailable())?;
    let mut detail = project_fields(&raw, account.as_ref().map(|row| row.get::<_, &str>(0)), Some(&directory));
    detail["acmeAccount"] = account.as_ref().filter(|_| raw["source"] == "acme")
        .map_or(Value::Null, |row| acme_account(&directory, row.get(0), row.get(1)));
    if local {
        let job = &raw["live_job"];
        let order = &raw["dns_order"];
        // The row of an uploaded certificate says only that nginx has yet to take the new file. Before its first
        // failure the request that saved the file is at work, or the worker soon is: the page has nothing to say.
        let uploaded = raw["source"] == "manual";
        let phase = match job["state"].as_str() {
            Some("queued" | "active") if job["cancel"] == true => Some("stopping"),
            Some("queued") => Some("queued"),
            Some("active") if order.get("submittedAt").is_some() => Some("verifying"),
            Some("active") => Some("running"),
            Some("cleanup") if job["deploy"] == true && job["cancel"] != true => {
                Some(if job["retry"] == true { "retrying" } else { "applying" })
            }
            Some("cleanup") => Some("cleaning"),
            _ if order["records"].is_array() && order.get("submittedAt").is_none() => Some("awaiting-txt"),
            _ => None,
        }
        .filter(|phase| !uploaded || *phase == "retrying");
        // An issued certificate with a first issue job is being applied or cleaned up after.
        detail["renewalPhase"] = json!(phase.filter(|phase|
            raw["status"] == "issued"
                // A first issue keeps the status 'issuing' until its stop has taken effect. A stop that
                // names no job writes 'failed' at once, although the job has yet to end.
                || (*phase == "stopping" && (raw["status"] == "issuing" || raw["status"] == "failed"))
                // A failed first issue accepts no new try and no edit until its cleanup has ended.
                || (*phase == "cleaning" && (raw["status"] == "failed" || order["records"].is_array()))
        ));
        detail["jobMode"] = if uploaded { json!(phase.map(|_| "replace")) } else { job["mode"].clone() };
        let target = match phase {
            Some("queued" | "running" | "verifying") => job["id"].as_str()
                .map(|id| super::service::stop_target("job", id)),
            Some("retrying") if super::service::stoppable_retry(
                uploaded, job["mode"].as_str().unwrap_or(""), job["deploy"] == true, job["retry"] == true,
            ) => job["id"].as_str().map(|id| super::service::stop_target("job", id)),
            Some("awaiting-txt") => super::service::waiting_order_target(order),
            _ => None,
        };
        detail["stopTarget"] = json!(target);
        detail["restoreHolds"] = raw["restore_holds"].clone();
        // While such a cleanup is retried, `last_error` holds its progress. The page shows why the issue
        // failed, and says of a TXT record at Cloudflare that it is still there.
        let cleanup_failed = raw["status"] == "failed"
            && phase == Some("cleaning")
            && raw["last_error"].as_str().is_some_and(super::jobs::cleanup_message);
        // The same pass can fail to apply an issued certificate and to clean up after it, and the cleanup
        // writes last. What nginx refused stays in the job, also when a stop has ended the retry.
        let not_applied = raw["status"] == "issued"
            && (phase == Some("retrying")
                || job["error"].as_str().is_some_and(|error| error.starts_with(super::jobs::NOT_APPLIED)));
        if (cleanup_failed || not_applied) && job["error"].is_string() {
            detail["lastError"] = job["error"].clone();
        }
        // The title of the page's banner says the rest.
        if uploaded && let Some(reason) = detail["lastError"].as_str().and_then(|error| error.strip_prefix(super::jobs::NOT_APPLIED)) {
            detail["lastError"] = json!(reason);
        }
        detail["txtCleanupFailing"] = json!(
            cleanup_failed && raw["challenge_type"] == "dns-01" && raw["dns_provider"] == "cloudflare"
        );
        // What the shown error tells when the certificate itself was issued. The cleanup of a failed renewal
        // keeps the reason in its job, and that renewal did fail.
        let last_error = detail["lastError"].as_str().unwrap_or("");
        let after_issue = if raw["status"] != "issued" {
            None
        } else if phase == Some("retrying") {
            Some("apply")
        } else if uploaded {
            None
        } else if last_error.starts_with(super::jobs::NOT_APPLIED) {
            // A stop has ended the retry.
            Some("not-applied")
        } else if phase == Some("cleaning") && job["error"].is_null() && super::jobs::cleanup_message(last_error) {
            Some("cleanup")
        } else if last_error.starts_with(super::jobs::TXT_LEFT) {
            Some("txt-left")
        } else {
            None
        };
        detail["afterIssue"] = json!(after_issue);
        // The job of a stopped retry ends, and a newer one can be under way: the mode is that of the job
        // nginx refused. Finished jobs are deleted after 90 days; then nobody knows.
        detail["afterIssueMode"] = match after_issue {
            Some("apply") => detail["jobMode"].clone(),
            Some("not-applied") => raw["not_applied_mode"].clone(),
            _ => Value::Null,
        };
        // Only now: the beginning of the text has just decided `after_issue`. The database keeps all of it.
        if after_issue == Some("not-applied") && let Some(stored) = detail["lastError"].as_str() {
            detail["lastError"] = json!(super::service::stopped_reason(stored));
        }
    }
    Ok(detail)
}
fn domains(values: &Value) -> Value {
    let names = values
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect::<Vec<_>>();
    json!({"primary":names.first(),"all":names.join(", "),"extra":names.len().saturating_sub(1)})
}
pub async fn view(
    state: &AppState,
    session: &UserPrincipal,
    path: &str,
    query: &BTreeMap<String, String>,
) -> Result<Option<Value>, ApiError> {
    let parts: Vec<_> = path.trim_matches('/').split('/').collect();
    if parts.first() != Some(&"certificates") {
        return Ok(None);
    }
    let action = match parts.as_slice() {
        ["certificates", "new"] | ["certificates", "import"] | ["certificates", _, "edit"] => {
            Action::ConfigWrite
        }
        ["certificates", _, "replace"] => Action::NginxReload,
        _ => Action::ConfigRead,
    };
    if !session.can(action) {
        return Err(ApiError::forbidden());
    }
    if parts.len() > 3 {
        return Ok(None);
    }
    let can_write = session.can(Action::ConfigWrite);
    if parts == ["certificates", "import"] {
        return Ok(Some(json!({})));
    }
    if parts == ["certificates", "new"] {
        let fallback = if session.email.is_none() {
            let client = state.db.get().await.map_err(|_| db_unavailable())?;
            client
                .query_opt(
                    "SELECT email FROM acme_accounts ORDER BY created_at,id LIMIT 1",
                    &[],
                )
                .await
                .map_err(|_| db_unavailable())?
                .map(|r| r.get::<_, String>(0))
        } else {
            None
        };
        return Ok(Some(
            json!({"defaultEmail":session.email.as_ref().or(fallback.as_ref()).map(String::as_str).unwrap_or("")}),
        ));
    }
    if parts.len() == 1 {
        let certificates = list_impl(state, true).await?;
        let client = state.db.get().await.map_err(|_| db_unavailable())?;
        let counts:BTreeMap<String,i64>=client.query("SELECT certificate_id,count(*) FROM nginx_servers WHERE certificate_id IS NOT NULL GROUP BY certificate_id",&[]).await.map_err(|_|db_unavailable())?.into_iter().map(|r|(r.get(0),r.get(1))).collect();
        let items=certificates.iter().map(|c|json!({"id":c["id"],"domains":domains(&c["domains"]),"alias":c["alias"],"status":c["status"],"source":c["source"],"staging":c["staging"],"issuedAt":c["issuedAt"],"expiresAt":c["expiresAt"],"linkedCount":counts.get(c["id"].as_str().unwrap_or("")).copied().unwrap_or(0),"held":c["held"],"applyRetry":c["applyRetry"]})).collect::<Vec<_>>();
        return Ok(Some(json!({"data":{"items":items},"canWrite":can_write})));
    }
    let id = parts[1];
    let certificate = detail_impl(state, id, parts.len() == 2).await?;
    if parts.len() == 3 {
        match parts[2] {
            "replace" => {
                if certificate["source"] != "manual" {
                    return Err(ApiError::not_found());
                }
                return Ok(Some(json!({"id":id})));
            }
            "edit" => {
                if certificate["source"] != "acme" {
                    return Ok(Some(
                        json!({"redirectTo":format!("/certificates/{}/replace",crate::nodes::views::segment(id))}),
                    ));
                }
                return Ok(Some(
                    json!({"certificate":certificate,"isIssued":certificate["status"]=="issued","hasStoredToken":certificate["hasDnsToken"],"defaults":{"domains":certificate["domains"],"alias":certificate["alias"].as_str().unwrap_or(""),"email":certificate["acmeEmail"].as_str().or(session.email.as_deref()).unwrap_or(""),"staging":certificate["staging"],"challengeType":if certificate["challengeType"]=="dns-01"{"dns-01"}else{"http-01"},"dnsProvider":if certificate["dnsProvider"]=="cloudflare"{"cloudflare"}else{""}}}),
                ));
            }
            _ => return Ok(None),
        }
    }
    let client = state.db.get().await.map_err(|_| db_unavailable())?;
    let servers=client.query("SELECT id,server_name,listen,config->'tlsPort' FROM nginx_servers WHERE certificate_id=$1 ORDER BY server_name,id",&[&id]).await.map_err(|_|db_unavailable())?.into_iter().map(|r|json!({"id":r.get::<_,String>(0),"serverName":r.get::<_,String>(1),"listen":r.get::<_,i32>(2),"tlsPort":r.get::<_,Option<Value>>(3).and_then(|port|port.as_u64()).unwrap_or(443)})).collect::<Vec<_>>();
    let mut data = certificate.clone();
    data["domains"] = domains(&certificate["domains"]);
    data["linkedServers"] = json!(servers);
    data["dnsOrder"] = if certificate["dnsSubmittedAt"]
        .as_str()
        .is_some_and(|s| !s.is_empty())
    {
        json!({"phase":"verifying"})
    } else if certificate["dnsRecords"].is_array() {
        json!({"phase":"awaiting-txt","records":certificate["dnsRecords"]})
    } else {
        Value::Null
    };
    if let Some(entries) = data["issueLog"].as_array_mut() {
        for entry in entries {
            entry["at"] = json!(entry["at"].as_str().unwrap_or("").replace('T', " ").chars().take(19).collect::<String>());
        }
    }
    let uncovered = query
        .get("uncovered")
        .map(|s| s.split(',').filter(|s| !s.is_empty()).collect::<Vec<_>>())
        .unwrap_or_default();
    Ok(Some(
        json!({"data":data,"canWrite":can_write,"uncovered":uncovered}),
    ))
}
