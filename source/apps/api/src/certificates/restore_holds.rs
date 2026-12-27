//! Durable review metadata for restored work. Only explicit release can make a certificate eligible again.
use super::{service, store::{self, DnsCheckOptions, Trigger}};
use crate::{auth::principal::db_unavailable, contracts::Actor, crypto::SecretBox, error::ApiError, state::AppState};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use tokio_postgres::{GenericClient, Transaction};
use uuid::Uuid;

const ACTIVE_STATES: &str = "('queued','active','cleanup')";
const TXT_LIMIT: usize = 100;

/// Open holds of the selected `certificates` row for every reader of the gateway's own page, in the order of `list`.
/// No hold id, name or TXT name: those stay with the administrator's list.
pub(super) const VIEW_COLUMN: &str = ", (SELECT COALESCE(jsonb_agg(jsonb_build_object('kind',h.kind,'mode',j.mode,'step',h.step)
    ORDER BY h.display_name,h.kind,h.id),'[]')
    FROM certificate_restore_holds h LEFT JOIN certificate_jobs j ON j.id=h.job_id
    WHERE h.certificate_id=certificates.id AND h.released_at IS NULL) AS restore_holds";

/// What is held for the selected `certificates` row, read the way its detail page reads the same holds: a first issue,
/// a renewal, or only the cleanup of an issued one. NULL when nothing is held. For the gateway's own list and
/// the certificates its servers can use.
pub(crate) const HELD: &str = "(SELECT CASE WHEN certificates.status<>'issued' THEN 'first'
        WHEN bool_and(h.step='cleanup') THEN 'cleanup' ELSE 'renew' END
    FROM certificate_restore_holds h WHERE h.certificate_id=certificates.id AND h.released_at IS NULL HAVING count(*)>0)";

fn bounded_name(value: &str) -> String {
    value.chars().filter(|c| !c.is_control()).take(253).collect()
}

fn txt_names(order: Option<&Value>, cloudflare: &Value) -> Value {
    let manual = order.and_then(|value| value["records"].as_array()).into_iter().flatten()
        .filter_map(|value| value["recordName"].as_str());
    let managed = cloudflare.as_array().into_iter().flatten().filter_map(|value| value["name"].as_str());
    json!(manual.chain(managed)
        .filter(|name| !name.is_empty() && name.len() <= 253
            && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_')))
        .take(TXT_LIMIT)
        .collect::<BTreeSet<_>>())
}

pub(crate) async fn capture(tx: &Transaction<'_>, secrets: &SecretBox) -> anyhow::Result<u64> {
    let mut inserted = 0;
    // The job of an uploaded certificate only hands the restored file to nginx, so it stays due.
    let jobs = tx.query(&format!("SELECT j.id,j.certificate_id,j.kind,j.state,j.payload_enc,j.cf_records,
        COALESCE(j.certificate_name,c.alias,c.domains->>0,(
            SELECT a.after->>'alias' FROM audit_logs a WHERE c.id IS NULL AND a.target=j.certificate_id
              AND a.action IN ('cert:create','cert:update') ORDER BY a.created_at DESC,a.id DESC LIMIT 1
        )),c.dns_order
        FROM certificate_jobs j LEFT JOIN certificates c ON c.id=j.certificate_id
        WHERE j.state IN {ACTIVE_STATES} AND c.source IS DISTINCT FROM 'manual'"), &[]).await?;
    for row in jobs {
        let job: String = row.get(0);
        let certificate: String = row.get(1);
        let payload: Option<store::JobPayload> = secrets.open(Some(row.get::<_, &str>(4)))
            .and_then(|raw| serde_json::from_str(&raw).ok());
        let name: Option<String> = row.get(6);
        let name = bounded_name(name.as_deref().or_else(|| payload.as_ref()?.domains.first().map(String::as_str))
            .unwrap_or("삭제된 인증서"));
        let order: Option<Value> = row.get(7);
        let names = txt_names(payload.as_ref().and_then(|p| p.dns_order.as_ref()).or(order.as_ref()), &row.get(5));
        inserted += tx.execute("INSERT INTO certificate_restore_holds(id,certificate_id,job_id,display_name,kind,step,txt_names)
            VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(job_id) DO NOTHING",
            &[&Uuid::new_v4(),&certificate,&job,&name,&row.get::<_, &str>(2),&row.get::<_, &str>(3),&names]).await?;
    }
    // A renewal stays `issued` while the CA checks the TXT, so its submitted order names the step.
    let orders = tx.query("SELECT c.id,COALESCE(c.alias,c.domains->>0,c.id),
            CASE WHEN c.status='issued' AND c.dns_order->>'submittedAt' IS NOT NULL THEN 'verifying' ELSE c.status::text END,c.dns_order
        FROM certificates c WHERE c.dns_order IS NOT NULL AND c.dns_provider IS NULL
          AND NOT EXISTS(SELECT 1 FROM certificate_restore_holds h WHERE h.certificate_id=c.id AND h.job_id IS NULL AND h.released_at IS NULL)", &[]).await?;
    for row in orders {
        inserted += tx.execute("INSERT INTO certificate_restore_holds(id,certificate_id,display_name,kind,step,txt_names)
            VALUES($1,$2,$3,'manual_dns',$4,$5)", &[&Uuid::new_v4(),&row.get::<_, &str>(0),&bounded_name(row.get(1)),
            &row.get::<_, &str>(2),&txt_names(Some(&row.get(3)),&Value::Null)]).await?;
    }
    Ok(inserted)
}

pub(super) async fn held(db: &impl GenericClient, id: &str) -> Result<bool, ApiError> {
    Ok(db.query_one("SELECT EXISTS(SELECT 1 FROM certificate_restore_holds WHERE certificate_id=$1 AND released_at IS NULL)", &[&id])
        .await.map_err(|_| db_unavailable())?.get(0))
}

pub(super) async fn guarded(db: &impl GenericClient, id: &str) -> Result<(), ApiError> {
    if held(db, id).await? {
        return Err(service::conflict("복원된 발급 작업을 먼저 검토하세요."));
    }
    Ok(())
}

pub(crate) async fn list(db: &impl GenericClient, certificate: Option<&str>) -> Result<Vec<Value>, ApiError> {
    Ok(db.query("SELECT h.id,h.certificate_id,h.display_name,h.kind,h.step,h.txt_names,c.id IS NULL,j.mode
        FROM certificate_restore_holds h
        LEFT JOIN certificates c ON c.id=h.certificate_id
        LEFT JOIN certificate_jobs j ON j.id=h.job_id
        WHERE h.released_at IS NULL AND ($1::text IS NULL OR h.certificate_id=$1)
        ORDER BY h.display_name,h.certificate_id,h.kind,h.id", &[&certificate])
        .await.map_err(|_| db_unavailable())?.into_iter().map(|r| json!({
            "id":r.get::<_, Uuid>(0),"certificateId":r.get::<_, &str>(1),"displayName":r.get::<_, &str>(2),
            "kind":r.get::<_, &str>(3),"step":r.get::<_, &str>(4),"txtNames":r.get::<_, Value>(5),
            "orphan":r.get::<_, bool>(6),"mode":r.get::<_, Option<&str>>(7)
        })).collect())
}

pub(crate) async fn resolve(state: &AppState, id: Uuid, actor: &Actor, restart: bool) -> Result<(), ApiError> {
    let mut client = state.db.get().await.map_err(|_| db_unavailable())?;
    let tx = client.transaction().await.map_err(|_| db_unavailable())?;
    let certificate: String = tx.query_opt("SELECT certificate_id FROM certificate_restore_holds WHERE id=$1 AND released_at IS NULL", &[&id])
        .await.map_err(|_| db_unavailable())?.ok_or_else(ApiError::not_found)?.get(0);
    // Match ordinary certificate mutations' lock order, including enqueue and delete.
    let exists = tx.query_opt("SELECT id FROM certificates WHERE id=$1 FOR UPDATE", &[&certificate]).await.map_err(|_| db_unavailable())?.is_some();
    if restart && !exists {
        return Err(service::conflict("삭제된 인증서의 작업은 보류 해제만 할 수 있습니다."));
    }
    let rows = tx.query("SELECT id,job_id FROM certificate_restore_holds
        WHERE certificate_id=$1 AND released_at IS NULL AND (id=$2 OR $3) ORDER BY id FOR UPDATE",
        &[&certificate, &id, &restart]).await.map_err(|_| db_unavailable())?;
    if !rows.iter().any(|row| row.get::<_, Uuid>(0) == id) {
        return Err(ApiError::not_found());
    }
    for row in rows {
        let hold: Uuid = row.get(0);
        let job: Option<&str> = row.get(1);
        if let Some(job) = job {
            tx.execute("UPDATE certificate_jobs SET state='cancelled',cancel_requested=true,payload_enc='',
                http_tokens='[]',cf_records='[]',deploy_pending=false,updated_at=now() WHERE id=$1", &[&job])
                .await.map_err(|_| db_unavailable())?;
        } else {
            tx.execute("UPDATE certificates SET dns_order=NULL WHERE id=$1", &[&certificate])
                .await.map_err(|_| db_unavailable())?;
        }
        tx.execute("UPDATE certificate_restore_holds SET released_at=now() WHERE id=$1", &[&hold]).await.map_err(|_| db_unavailable())?;
    }
    if exists && !held(&*tx, &certificate).await? {
        tx.execute("UPDATE certificates SET dns_order=NULL,
            status=CASE WHEN status IN ('issuing','awaiting-dns') THEN 'failed'::cert_status ELSE status END,
            last_attempt_at=NULL WHERE id=$1", &[&certificate]).await.map_err(|_| db_unavailable())?;
        if restart {
            let cert = store::get(&*tx, &certificate, true).await?;
            let mode = if cert.status == "issued" { "renew" } else { "initial" };
            service::queue_locked(&*tx, state, &cert, actor, mode, DnsCheckOptions { trigger: Trigger::Manual, skip_dns_check: false }).await?;
        }
    }
    store::audit(&*tx, actor, if restart {"cert:restore-restart"} else {"cert:restore-release"},
        &certificate, json!({"holdId":id})).await?;
    tx.commit().await.map_err(|_| db_unavailable())?;
    state.runtime.certificate_jobs.wake.notify_one();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn metadata_omits_txt_values_and_bounds_names() {
        let order = json!({"records":[{"recordName":"_acme-challenge.example.test","recordValue":"secret"}]});
        let cloudflare = json!([{"name":"_acme-challenge.example.test","value":"secret"},{"name":"some/path"}]);
        assert_eq!(txt_names(Some(&order),&cloudflare), json!(["_acme-challenge.example.test"]));
        assert_eq!(bounded_name(&format!("{}\n","가".repeat(280))).chars().count(),253);
    }
}
