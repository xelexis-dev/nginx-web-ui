//! Durable per-target delivery. Certificate transactions only write notifications; this worker
//! observes committed events. External delivery is at least once across an ambiguous crash.
use super::{
    mail::mail_content,
    smtp::{self, MailInput},
};
use crate::{
    notify::{NotificationEvent, RenderContext, send, target},
    state::AppState,
};
use chrono::{DateTime, Utc};
use serde_json::{Value, json};

const MANUAL_EVENT: &str = "cert.replacement_due";
const BATCH: i64 = 4;
const LEASE_SECONDS: i64 = 60;
const RETENTION_DAYS: i64 = 90;

pub async fn plan(state: &AppState, now: DateTime<Utc>) -> anyhow::Result<usize> {
    plan_with_clock(state, now, || now).await
}

async fn plan_with_clock(
    state: &AppState,
    now: DateTime<Utc>,
    clock: impl Fn() -> DateTime<Utc>,
) -> anyhow::Result<usize> {
    let mut client = state.db.get().await?;
    // Release each event and its target locks together before planning the next event.
    let events = client.query(
        "SELECT id,type, CASE WHEN jsonb_typeof(data->'certificateId')='string'
             THEN data->>'certificateId' END AS certificate_id FROM notifications n
         WHERE delivery_planned_at IS NULL AND (type NOT IN ('cert.renewal_due','cert.replacement_due')
         OR EXISTS(SELECT 1 FROM webhook_targets t WHERE t.enabled AND t.events ? n.type)
         OR EXISTS(SELECT 1 FROM mail_recipients r WHERE r.enabled AND r.events ? n.type))
         ORDER BY created_at,id LIMIT 100", &[],
    ).await?;
    let mut count = 0;
    for event in events {
        let id: String = event.get("id");
        let event_type: String = event.get("type");
        let certificate_id: Option<String> = event.get("certificate_id");
        let tx = client.transaction().await?;
        let certificate = lock_certificate(&tx, &event_type, certificate_id.as_deref()).await?;
        let Some(row) = tx.query_opt(
            "SELECT type, dedupe_key, data, created_at
             FROM notifications WHERE id=$1 AND delivery_planned_at IS NULL FOR UPDATE SKIP LOCKED",
            &[&id],
        ).await? else { continue };
        let data: Option<Value> = row.get("data");
        let current_type: &str = row.get("type");
        if current_type != event_type
            || (matches!(event_type.as_str(), DNS_EVENT | MANUAL_EVENT)
                && data.as_ref().and_then(|value| value["certificateId"].as_str()) != certificate_id.as_deref())
        {
            continue;
        }
        let key: Option<&str> = row.get("dedupe_key");
        let current_time = clock();
        let created: DateTime<Utc> = row.get("created_at");
        let held = data.as_ref().is_some_and(|data| data["held"] == true);
        let mut can_plan = (!tracks_active_key(&event_type) || is_active_key(&event_type, key))
            && reminder_is_active(&event_type, held, data.as_ref().and_then(|data| reminder_expiry(&data["expiresAt"])), certificate.as_ref(), current_time);
        if let Some(certificate) = &certificate {
            let previous: Option<DateTime<Utc>> = certificate.get("renewal_notice_sent_at");
            if event_type == DNS_EVENT && can_plan {
                let expires: DateTime<Utc> = certificate.get("expires_at");
                let expected = dns_key(certificate_id.as_deref().unwrap_or_default(), held, expires, previous);
                can_plan = key == Some(expected.as_str())
                    && expires < current_time + chrono::Duration::days(30)
                    && !reminder_rests(held, expires, previous, current_time)
                    && !has_delivery_success(&tx, &id).await?;
            } else if event_type == MANUAL_EVENT {
                can_plan &= !previous.is_some_and(|last| last >= created && current_time - last >= chrono::Duration::days(7));
            }
        }
        if can_plan {
            for (channel, table) in TARGET_TABLES {
                let targets = tx.query(
                    &format!("SELECT id,destination_generation FROM {table} WHERE enabled AND events ? $1 ORDER BY id FOR SHARE"),
                    &[&event_type],
                ).await?;
                for target in targets {
                    let target_id: &str = target.get(0);
                    let generation: i64 = target.get(1);
                    let delivery = uuid::Uuid::new_v4().to_string();
                    count += tx.execute(
                        "INSERT INTO notification_deliveries(id,notification_id,channel,target_id,destination_generation,next_attempt_at)
                         VALUES ($1,$2,$3,$4,$5,$6)
                         ON CONFLICT(notification_id,channel,target_id,destination_generation) DO NOTHING",
                        &[&delivery,&id,&channel,&target_id,&generation,&now],
                    ).await? as usize;
                }
            }
        }
        tx.execute("UPDATE notifications SET delivery_planned_at=$1 WHERE id=$2", &[&now, &id]).await?;
        tx.commit().await?;
    }
    Ok(count)
}

const DNS_EVENT: &str = "cert.renewal_due";
pub(super) const DNS_TITLE: &str = "인증서 갱신 필요 (DNS-01)";
/// The same kind for a certificate that would renew by itself but is held after a restore. Such a
/// notice carries `held` in its data.
pub(super) const HELD_TITLE: &str = "인증서 갱신 보류 중";
const TARGET_TABLES: [(&str, &str); 2] = [("mail", "mail_recipients"), ("webhook", "webhook_targets")];

pub(crate) async fn cancel_destination(
    tx: &deadpool_postgres::Transaction<'_>,
    channel: &str,
    id: &str,
    generation: i64,
) -> Result<(), tokio_postgres::Error> {
    tx.execute(
        "UPDATE notification_deliveries SET status='cancelled',lease_owner=NULL,lease_until=NULL
         WHERE id IN (SELECT id FROM notification_deliveries WHERE channel=$1 AND target_id=$2
            AND destination_generation=$3 AND status IN ('pending','delivering') ORDER BY id FOR UPDATE)",
        &[&channel, &id, &generation],
    ).await?;
    Ok(())
}

async fn lock_certificate(
    tx: &deadpool_postgres::Transaction<'_>,
    event_type: &str,
    id: Option<&str>,
) -> Result<Option<tokio_postgres::Row>, tokio_postgres::Error> {
    if !matches!(event_type, MANUAL_EVENT | DNS_EVENT) || id.is_none() {
        return Ok(None);
    }
    // The hold is read after the lock is taken: a release commits both under the same lock, and a
    // statement that waited for it would still see the hold as open.
    if tx.query_opt("SELECT 1 FROM certificates WHERE id=$1 FOR UPDATE", &[&id]).await?.is_none() {
        return Ok(None);
    }
    tx.query_opt(
        "SELECT expires_at,status::text,source::text,challenge_type::text,dns_provider,renewal_notice_sent_at,
                EXISTS(SELECT 1 FROM certificate_restore_holds h WHERE h.certificate_id=certificates.id
                    AND h.released_at IS NULL) AS held
         FROM certificates WHERE id=$1",
        &[&id],
    ).await
}

fn reminder_is_active(
    event_type: &str,
    held: bool,
    expires: Option<DateTime<Utc>>,
    certificate: Option<&tokio_postgres::Row>,
    now: DateTime<Utc>,
) -> bool {
    if !matches!(event_type, MANUAL_EVENT | DNS_EVENT) {
        return true;
    }
    certificate.is_some_and(|row| {
        row.get::<_, Option<DateTime<Utc>>>("expires_at") == expires
            && expires.is_some()
            && row.get::<_, &str>("status") == "issued"
            && if event_type == MANUAL_EVENT {
                row.get::<_, &str>("source") == "manual"
                    && expires.is_some_and(|expires| expires > now && expires <= now + chrono::Duration::days(30))
            } else {
                let by_hand = row.get::<_, Option<&str>>("challenge_type") == Some("dns-01")
                    && row.get::<_, Option<&str>>("dns_provider").is_none();
                row.get::<_, &str>("source") == "acme"
                    && if held { !by_hand && row.get::<_, bool>("held") } else { by_hand }
            }
    })
}

/// A round starts 7 days after the last delivery. A held certificate has one more at its end and none
/// after that, so there only a delivery since the end counts.
fn reminder_rests(held: bool, expires: DateTime<Utc>, previous: Option<DateTime<Utc>>, now: DateTime<Utc>) -> bool {
    previous.is_some_and(|sent| {
        if held && expires <= now { sent >= expires } else { now - sent <= chrono::Duration::days(7) }
    })
}

fn dns_key(id: &str, held: bool, expires: DateTime<Utc>, previous: Option<DateTime<Utc>>) -> String {
    format!("{DNS_EVENT}:{id}:{}{}:{}", if held { "held:" } else { "" }, expires.timestamp_micros(),
        previous.map_or_else(|| "initial".into(), |last| last.timestamp_micros().to_string()))
}

async fn has_delivery_success(tx: &deadpool_postgres::Transaction<'_>, id: &str) -> anyhow::Result<bool> {
    Ok(tx.query_one(
        "SELECT EXISTS(SELECT 1 FROM notification_deliveries WHERE notification_id=$1 AND status='delivered')",
        &[&id],
    ).await?.get(0))
}

struct Delivery {
    id: String,
    notification_id: String,
    channel: String,
    target_id: String,
    generation: i64,
    owner: String,
    attempts: i32,
    event: NotificationEvent,
}
async fn claim(state: &AppState, now: DateTime<Utc>) -> anyhow::Result<Vec<Delivery>> {
    let mut client = state.db.get().await?;
    let tx = client.transaction().await?;
    // Retention and lease acquisition must not race: pruning sees a committed lease.
    tx.execute("SELECT pg_advisory_xact_lock(71203841)", &[])
        .await?;
    let rows=tx.query("SELECT id,notification_id,channel,target_id,destination_generation,attempts FROM notification_deliveries WHERE (status='pending' AND next_attempt_at<=$1) OR (status='delivering' AND lease_until<=$1) ORDER BY next_attempt_at,id LIMIT $2 FOR UPDATE SKIP LOCKED",&[&now,&BATCH]).await?;
    let mut work = Vec::new();
    for row in rows {
        let id: String = row.get("id");
        let notification_id: String = row.get("notification_id");
        let owner = uuid::Uuid::new_v4().to_string();
        let attempts = row.get::<_, i32>("attempts").saturating_add(1);
        let lease = now + chrono::Duration::seconds(LEASE_SECONDS);
        tx.execute("UPDATE notification_deliveries SET status='delivering',attempts=$1,lease_until=$2,lease_owner=$3,last_attempt_at=$4 WHERE id=$5",&[&attempts,&lease,&owner,&now,&id]).await?;
        let n=tx.query_one("SELECT type,severity::text,title,body,link,created_at,data FROM notifications WHERE id=$1",&[&notification_id]).await?;
        let event = NotificationEvent {
            event: n.get("type"),
            severity: n.get("severity"),
            title: n.get("title"),
            message: n.get("body"),
            path: n.get("link"),
            occurred_at_ms: n.get::<_, DateTime<Utc>>("created_at").timestamp_millis(),
            data: n
                .get::<_, Option<Value>>("data")
                .and_then(|v| v.as_object().cloned()),
        };
        work.push(Delivery {
            id,
            notification_id,
            channel: row.get("channel"),
            target_id: row.get("target_id"),
            generation: row.get("destination_generation"),
            owner,
            attempts,
            event,
        });
    }
    tx.commit().await?;
    Ok(work)
}
struct Outcome {
    ok: bool,
    cancelled: bool,
    retryable: bool,
    record_target: bool,
    error: Option<String>,
    status: Option<i32>,
}
impl Outcome {
    fn cancelled() -> Self {
        Self {
            ok: false,
            cancelled: true,
            retryable: false,
            record_target: false,
            error: None,
            status: None,
        }
    }
    fn failed(error: impl Into<String>, retryable: bool) -> Self {
        Self {
            ok: false,
            cancelled: false,
            retryable,
            record_target: true,
            error: Some(error.into()),
            status: None,
        }
    }
}
fn renewal_identity(event: &NotificationEvent) -> Option<(&str, DateTime<Utc>)> {
    let data = event.data.as_ref()?;
    let id = data.get("certificateId")?.as_str()?;
    let expires = reminder_expiry(data.get("expiresAt")?)?;
    Some((id, expires))
}
fn is_held(event: &NotificationEvent) -> bool {
    event.data.as_ref().and_then(|data| data.get("held")) == Some(&Value::Bool(true))
}
fn reminder_expiry(value: &Value) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(value.as_str()?).ok().map(|expires| expires.with_timezone(&Utc))
}

fn tracks_active_key(event: &str) -> bool {
    matches!(event, MANUAL_EVENT | "config.apply-skipped" | "config.apply-notice" | "system.disk_low")
}

fn is_active_key(event: &str, key: Option<&str>) -> bool {
    let prefix = if event == MANUAL_EVENT { ":" } else { ":active:" };
    key.and_then(|key| key.strip_prefix(event)).is_some_and(|tail| tail.starts_with(prefix))
}

fn domain_names(domains: &Value) -> String {
    domains.as_array().into_iter().flatten().filter_map(Value::as_str)
        .collect::<Vec<_>>().join(", ")
}

fn manual_body(domains: &Value, days: i64) -> String {
    format!("{} 인증서 만료까지 {days}일 남았습니다. 새 인증서 파일로 교체하세요.", domain_names(domains))
}

/// `days` is 0 once the certificate has ended.
fn dns_body(domains: &Value, days: i64) -> String {
    let names = domain_names(domains);
    if days <= 0 {
        format!("{names} 인증서가 만료됐습니다.")
    } else {
        format!("{names} — 약 {days}일 남음")
    }
}

/// `days` is 0 once the certificate has ended.
fn held_body(domains: &Value, days: i64) -> String {
    let names = domain_names(domains);
    let end = if days <= 0 {
        "인증서가 만료됐습니다.".to_owned()
    } else {
        format!("인증서 만료까지 {days}일 남았습니다.")
    };
    format!("{names} {end} 백업을 복원한 뒤 자동 갱신이 멈춰 있습니다. 인증서 상세에서 「보류 풀기」를 누르세요.")
}

fn days_left(expires: DateTime<Utc>, now: DateTime<Utc>) -> i64 {
    let remaining = expires - now;
    let days = remaining.num_days();
    days + i64::from(remaining > chrono::Duration::days(days))
}

pub(super) fn external_summary(event: &mut NotificationEvent) {
    match event.event.as_str() {
        "config.apply-skipped" => {
            let skipped = event.data.as_ref().and_then(|data| data.get("skipped")).and_then(Value::as_array);
            let count = skipped.map_or(0, Vec::len);
            let kept = skipped.into_iter().flatten().any(|item| item["kept_previous"] == true);
            event.title = format!("설정 {count}개를 적용하지 못했습니다");
            event.message = Some(if kept {
                "이전 설정을 유지한 항목이 있습니다. 적용 결과를 확인하세요."
            } else {
                "제외한 항목을 확인한 뒤 다시 적용하세요."
            }.into());
            event.data = json!({"count":count,"keptPrevious":kept}).as_object().cloned();
        }
        "config.apply-notice" => {
            event.title = "설정 적용 경고".into();
            event.message = Some("관리 화면에서 적용 경고를 확인하세요.".into());
            event.data = None;
        }
        _ => return,
    }
    event.path = None;
}

struct LockedDelivery {
    event: NotificationEvent,
    event_row: Option<tokio_postgres::Row>,
    certificate: Option<tokio_postgres::Row>,
    target: Option<tokio_postgres::Row>,
    owned: bool,
}

impl LockedDelivery {
    fn event_is_active(&self, now: DateTime<Utc>) -> bool {
        let event = &self.event;
        let expires = renewal_identity(event).map(|(_, expires)| expires);
        self.event_row.as_ref().is_some_and(|row| {
            (!tracks_active_key(&event.event) || is_active_key(&event.event, row.get("dedupe_key")))
                && reminder_is_active(&event.event, is_held(event), expires, self.certificate.as_ref(), now)
        })
    }

    fn is_active(&self, now: DateTime<Utc>) -> bool {
        self.event_is_active(now) && self.target.as_ref().is_some_and(|row| row.get::<_, bool>("is_on"))
    }
}

async fn lock_delivery(
    tx: &deadpool_postgres::Transaction<'_>,
    work: &Delivery,
    require_lease: bool,
    clock: &impl Fn() -> DateTime<Utc>,
) -> anyhow::Result<LockedDelivery> {
    let mut event = work.event.clone();
    let certificate = lock_certificate(tx, &event.event, renewal_identity(&event).map(|(id, _)| id)).await?;
    let event_row = tx.query_opt(
        "SELECT type,dedupe_key,data,created_at FROM notifications WHERE id=$1 FOR UPDATE",
        &[&work.notification_id],
    ).await?.filter(|row| {
        let data: Option<Value> = row.get("data");
        let current = data.as_ref().and_then(|data| data.as_object());
        row.get::<_, &str>("type") == event.event
            && (!matches!(event.event.as_str(), DNS_EVENT | MANUAL_EVENT)
                || current.and_then(|data| data.get("expiresAt")) == event.data.as_ref().and_then(|data| data.get("expiresAt"))
                && current.and_then(|data| data.get("certificateId")) == event.data.as_ref().and_then(|data| data.get("certificateId")))
    });
    if let Some(row) = &event_row {
        event.data = row.get::<_, Option<Value>>("data").and_then(|value| value.as_object().cloned());
    }
    let target_sql = if work.channel == "webhook" {
        "SELECT url_enc,headers_enc,format::text,body_template,(enabled AND events ? $3) AS is_on FROM webhook_targets
         WHERE id=$1 AND destination_generation=$2 FOR UPDATE"
    } else {
        "SELECT address,(enabled AND events ? $3) AS is_on FROM mail_recipients
         WHERE id=$1 AND destination_generation=$2 FOR UPDATE"
    };
    let target = tx.query_opt(target_sql, &[&work.target_id, &work.generation, &event.event]).await?;
    let lease = tx.query_opt(
        "SELECT lease_until FROM notification_deliveries
         WHERE id=$1 AND notification_id=$2 AND channel=$3 AND target_id=$4 AND destination_generation=$5
           AND status='delivering' AND lease_owner=$6 FOR UPDATE",
        &[&work.id, &work.notification_id, &work.channel, &work.target_id, &work.generation, &work.owner],
    ).await?;
    Ok(LockedDelivery {
        event, event_row, certificate, target,
        owned: lease.is_some_and(|row| !require_lease
            || row.get::<_, Option<DateTime<Utc>>>(0).is_some_and(|until| until > clock())),
    })
}

fn outgoing_event(mut event: NotificationEvent, now: DateTime<Utc>) -> NotificationEvent {
    let held = is_held(&event);
    if matches!(event.event.as_str(), MANUAL_EVENT | DNS_EVENT)
        && let Some((_, expires)) = renewal_identity(&event)
        && let Some(data) = event.data.as_mut()
    {
        // A `cert.renewal_due` is still sent after the certificate has ended.
        let days = days_left(expires, now).max(0);
        let body = match event.event.as_str() {
            DNS_EVENT if held => held_body,
            DNS_EVENT => dns_body,
            _ => manual_body,
        };
        event.message = Some(body(data.get("domains").unwrap_or(&Value::Null), days));
        data.insert("daysLeft".into(), json!(days));
    }
    external_summary(&mut event);
    event
}

async fn deliver(state: &AppState, work: &Delivery, clock: &impl Fn() -> DateTime<Utc>) -> anyhow::Result<Option<Outcome>> {
    let smtp_config = if work.channel == "mail" { Some(smtp::mailer_config(state).await) } else { None };
    let mut client = state.db.get().await?;
    let tx = client.transaction().await?;
    let base: Option<String> = tx
        .query_opt("SELECT public_base_url FROM app_settings WHERE id='current'", &[])
        .await?
        .and_then(|r| r.get(0));
    let locked = lock_delivery(&tx, work, true, clock).await?;
    if !locked.owned {
        return Ok(None);
    }
    let now = clock();
    if !locked.is_active(now) {
        return Ok(Some(Outcome::cancelled()));
    }
    let row = locked.target.expect("active delivery has a target");
    let event = outgoing_event(locked.event, now);
    tx.commit().await?;
    drop(client);
    let ctx = RenderContext {
        base_url: base.as_deref(),
    };
    if work.channel == "webhook" {
        let config = target::open_target(
            &state.secrets, row.get("url_enc"), row.get("headers_enc"),
            row.get("format"), row.get("body_template"),
        );
        let mut config = match config {
            Ok(c) => c,
            Err(e) => return Ok(Some(Outcome::failed(e, true))),
        };
        config
            .headers
            .retain(|(name, _)| !name.eq_ignore_ascii_case("idempotency-key"));
        config
            .headers
            .push(("Idempotency-Key".into(), format!("nwui-{}", work.id)));
        let result = target::deliver_with_config(
            &state.webhook_http,
            &config,
            &event,
            ctx,
            &send::SendOptions {
                timeout: std::time::Duration::from_secs(10),
                attempts: 1,
                backoff: vec![],
            },
        )
        .await;
        // A receiver may echo credentials in its body or error; only status/category is persisted.
        let error = if result.ok {
            None
        } else {
            Some(match result.status {
                Some(s) => format!("Webhook을 보내지 못했습니다. (HTTP {s})"),
                None => "Webhook을 보내지 못했습니다. 주소와 연결을 확인하세요.".into(),
            })
        };
        Ok(Some(Outcome {
            ok: result.ok,
            cancelled: false,
            retryable: result.status.is_none_or(|s| s == 429 || s >= 500),
            record_target: true,
            error,
            status: result.status.map(i32::from),
        }))
    } else {
        let address: String = row.get(0);
        let config = match smtp_config.expect("mail delivery prepared SMTP") {
            Ok(c) => c,
            Err(e) => {
                let mut outcome = Outcome::failed(e, true);
                outcome.record_target = false;
                return Ok(Some(outcome));
            }
        };
        let content = mail_content(&event, ctx);
        let result = smtp::send_with_config(
            &config,
            &MailInput {
                to: address,
                subject: content.subject,
                text: content.text,
                html: Some(content.html),
                message_id: Some(format!("<nwui-{}@nginx-web-ui.local>", work.id)),
            },
            &state.config,
        )
        .await;
        Ok(Some(Outcome {
            ok: result.ok,
            cancelled: false,
            retryable: result.retryable,
            record_target: true,
            error: result.error,
            status: None,
        }))
    }
}
async fn finish(
    state: &AppState,
    work: &Delivery,
    mut outcome: Outcome,
    clock: &impl Fn() -> DateTime<Utc>,
) -> anyhow::Result<()> {
    let mut client = state.db.get().await?;
    let tx = client.transaction().await?;
    let locked = lock_delivery(&tx, work, false, clock).await?;
    if !locked.owned {
        return Ok(());
    }
    let now = clock();
    // The target may have been switched on again since `deliver` found it off.
    if outcome.cancelled || !locked.is_active(now) {
        let open = matches!(work.event.event.as_str(), DNS_EVENT | MANUAL_EVENT)
            && locked.event_is_active(now)
            && locked.target.is_some();
        outcome = if open && outcome.ok {
            // Accepted before the target was switched off. Closing it would send it again.
            Outcome { record_target: false, ..outcome }
        } else if open {
            // Stored as `failed`: the sweep takes the reminder up again once the target is on.
            Outcome { cancelled: false, ..Outcome::cancelled() }
        } else {
            Outcome::cancelled()
        };
    }
    let dns_first = if outcome.ok && work.event.event == DNS_EVENT
        && let Some((id, expires)) = renewal_identity(&locked.event)
        && let (Some(event), Some(certificate)) = (&locked.event_row, &locked.certificate)
    {
        event.get::<_, Option<&str>>("dedupe_key") == Some(dns_key(id, is_held(&locked.event), expires, certificate.get("renewal_notice_sent_at")).as_str())
            && !has_delivery_success(&tx, &work.notification_id).await?
    } else {
        false
    };
    let status = if outcome.cancelled {
        "cancelled"
    } else if outcome.ok {
        "delivered"
    } else if outcome.retryable {
        "pending"
    } else {
        "failed"
    };
    let next = now
        + chrono::Duration::seconds(
            (60_i64.saturating_mul(1_i64 << work.attempts.saturating_sub(1).min(9))).min(6 * 3600),
        );
    let delivered = outcome.ok.then_some(now);
    let changed=tx.execute("UPDATE notification_deliveries SET status=$1,next_attempt_at=$2,lease_until=NULL,lease_owner=NULL,delivered_at=$3,last_error=$4,http_status=$5 WHERE id=$6 AND status='delivering' AND lease_owner=$7",&[&status,&next,&delivered,&outcome.error,&outcome.status,&work.id,&work.owner]).await?;
    if changed == 0 {
        return Ok(());
    }
    if outcome.record_target {
        if work.channel == "webhook" {
            tx.execute("UPDATE webhook_targets SET last_attempt_at=$1,last_success_at=CASE WHEN $2 THEN $1 ELSE last_success_at END,last_error=$3,last_status=$4 WHERE id=$5",&[&now,&outcome.ok,&outcome.error,&outcome.status,&work.target_id]).await?;
        } else {
            tx.execute("UPDATE mail_recipients SET last_attempt_at=$1,last_success_at=CASE WHEN $2 THEN $1 ELSE last_success_at END,last_error=$3 WHERE id=$4",&[&now,&outcome.ok,&outcome.error,&work.target_id]).await?;
        }
    }
    if outcome.ok && let Some((id, _)) = renewal_identity(&locked.event)
        && (locked.event.event == MANUAL_EVENT || dns_first)
        && let Some(event) = locked.event_row
    {
        let created: DateTime<Utc> = event.get("created_at");
        let sent = tx.execute(
            "UPDATE certificates SET renewal_notice_sent_at=GREATEST($1::timestamptz,$3::timestamptz) WHERE id=$2
             AND (renewal_notice_sent_at IS NULL OR renewal_notice_sent_at<$3)",
            &[&now, &id, &created],
        ).await?;
        if sent != 0 && work.event.event == DNS_EVENT {
            tx.execute("UPDATE notifications SET delivery_planned_at=$1 WHERE id=$2", &[&now, &work.notification_id]).await?;
        }
    }
    tx.commit().await?;
    Ok(())
}
pub async fn dispatch_once(state: &AppState, now: DateTime<Utc>) -> anyhow::Result<usize> {
    dispatch_with_clock(state, now, move || now).await
}

async fn dispatch_with_clock(
    state: &AppState,
    now: DateTime<Utc>,
    clock: impl Fn() -> DateTime<Utc> + Copy + Send + Sync + 'static,
) -> anyhow::Result<usize> {
    let work = claim(state, now).await?;
    let count = work.len();
    let mut tasks = tokio::task::JoinSet::new();
    for delivery in work {
        let state = state.clone();
        tasks.spawn(async move {
            let outcome = match deliver(&state, &delivery, &clock).await {
                Ok(Some(outcome)) => outcome,
                Ok(None) => return Ok(()),
                Err(_) => Outcome::failed("알림 전송 설정을 읽을 수 없습니다.", true),
            };
            finish(&state, &delivery, outcome, &clock).await
        });
    }
    let mut error = None;
    while let Some(result) = tasks.join_next().await {
        match result {
            Ok(Ok(())) => {}
            Ok(Err(e)) => error = Some(e),
            Err(e) => error = Some(e.into()),
        }
    }
    if let Some(error) = error {
        return Err(error);
    }
    Ok(count)
}

pub struct WorkerHandle {
    stop: tokio::sync::watch::Sender<bool>,
    task: Option<tokio::task::JoinHandle<()>>,
}
impl WorkerHandle {
    pub async fn shutdown(mut self) {
        let _ = self.stop.send(true);
        if let Some(task) = self.task.take() {
            let _ = task.await;
        }
    }
}
impl Drop for WorkerHandle {
    fn drop(&mut self) {
        let _ = self.stop.send(true);
    }
}
pub fn start(state: AppState) -> WorkerHandle {
    let (stop, mut stopped) = tokio::sync::watch::channel(false);
    if state
        .runtime
        .notifications_started
        .swap(true, std::sync::atomic::Ordering::AcqRel)
    {
        return WorkerHandle { stop, task: None };
    }
    let mut shutdown = state.runtime.shutdown.subscribe();
    let task = tokio::spawn(async move {
        let disk = state.config.in_container.then(|| {
            tokio::spawn(super::disk::run(state.clone(), stopped.clone(), shutdown.clone()))
        });
        let mut timer = tokio::time::interval(std::time::Duration::from_secs(5));
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut last_sweep = None::<DateTime<Utc>>;
        loop {
            if *stopped.borrow() || *shutdown.borrow() {
                break;
            }
            tokio::select! {_=stopped.wait_for(|stop| *stop)=>break,_=shutdown.wait_for(|stop| *stop)=>break,_=timer.tick()=>{}}
            let now = Utc::now();
            if last_sweep.is_none_or(|last| now - last >= chrono::Duration::hours(12)) {
                if sweep_due(&state, now).await.is_ok() {
                    last_sweep = Some(now);
                } else {
                    eprintln!("notification reminder sweep failed");
                }
            }
            if plan_with_clock(&state, now, Utc::now).await.is_err() {
                eprintln!("notification delivery planning failed");
            }
            if dispatch_with_clock(&state, now, Utc::now).await.is_err() {
                eprintln!("notification delivery checkpoint failed");
            }
        }
        if let Some(disk) = disk {
            let _ = disk.await;
        }
    });
    WorkerHandle {
        stop,
        task: Some(task),
    }
}

pub async fn sweep_due(state: &AppState, now: DateTime<Utc>) -> anyhow::Result<usize> {
    let mut client = state.db.get().await?;
    let tx = client.transaction().await?;
    let before = now + chrono::Duration::days(30);
    let last = now - chrono::Duration::days(7);
    let rows = tx.query(
        "SELECT id,domains,expires_at,staging,renewal_notice_sent_at,source::text,
                (challenge_type='dns-01' AND dns_provider IS NULL) AS by_hand FROM certificates
         WHERE status='issued' AND (
            (source='acme' AND expires_at<$2
                AND (renewal_notice_sent_at IS NULL OR renewal_notice_sent_at<$3 OR expires_at<=$1)
                AND ((challenge_type='dns-01' AND dns_provider IS NULL)
                    OR EXISTS(SELECT 1 FROM certificate_restore_holds h
                        WHERE h.certificate_id=certificates.id AND h.released_at IS NULL)))
            OR (source='manual' AND expires_at>$1 AND expires_at<=$2)
         ) ORDER BY id FOR UPDATE SKIP LOCKED",
        &[&now, &before, &last],
    ).await?;
    // Again, now that the certificates are locked: a hold may have been released just before.
    let holds: std::collections::HashSet<String> = tx
        .query("SELECT DISTINCT certificate_id FROM certificate_restore_holds WHERE released_at IS NULL", &[])
        .await?.iter().map(|row| row.get(0)).collect();
    let has_target = has_renewal_target(&tx).await?;
    let mut count = 0;
    let mut reopen = Vec::new();
    for row in rows {
        if row.get::<_, &str>("source") == "manual" {
            let (inserted, rediscover) = plan_manual_due(
                &tx, row.get("id"), &row.get("domains"), row.get("expires_at"),
                row.get("renewal_notice_sent_at"), now,
            ).await?;
            count += usize::from(inserted);
            reopen.extend(rediscover);
            continue;
        }
        let id: String = row.get("id");
        // A certificate renewed by hand has its own reminder, held or not.
        let held = !row.get::<_, bool>("by_hand");
        if held && !holds.contains(&id) {
            continue;
        }
        let expires: DateTime<Utc> = row.get("expires_at");
        let previous: Option<DateTime<Utc>> = row.get("renewal_notice_sent_at");
        let notice = DueNotice {
            id: &id,
            held,
            domains: row.get("domains"),
            expires,
            staging: row.get("staging"),
        };
        let key = dns_key(&id, held, expires, previous);
        let resting = reminder_rests(held, expires, previous, now);
        // A held one rests after its end only once a target has been told, maybe by a reminder from
        // before the end: the bell still gets the notice of the end.
        if expires <= now && (!has_target || (held && resting)) {
            count += usize::from(notice.insert_end(&tx, &key, now).await?);
        } else if !resting {
            if expires <= now {
                notice.reuse_end(&tx, &key, previous).await?;
            }
            // A key still taken after the end: no round has followed the reminder that holds it.
            let inserted = notice.insert(&tx, &key, now).await?
                || (expires <= now && notice.insert_end(&tx, &key, now).await?);
            count += usize::from(inserted);
        }
        if resting {
            continue;
        }
        // Rediscover newly configured destinations on the next sweep. Existing per-target
        // receipts remain unique, so a successful destination is never resent by planning.
        if let Some(event) = tx.query_opt(
            "SELECT id FROM notifications WHERE dedupe_key=$1 FOR UPDATE", &[&key],
        ).await? {
            let event: String = event.get(0);
            if !has_delivery_success(&tx, &event).await? {
                tx.execute("UPDATE notifications SET delivery_planned_at=NULL WHERE id=$1", &[&event]).await?;
                reopen.push(event);
            }
        }
    }
    tx.execute("UPDATE notifications n SET dedupe_key=NULL,delivery_planned_at=$1 WHERE n.type='cert.replacement_due' AND n.dedupe_key IS NOT NULL AND NOT EXISTS(SELECT 1 FROM certificates c WHERE c.id=n.data->>'certificateId' AND c.source='manual' AND c.status='issued' AND c.expires_at>$1)", &[&now]).await?;
    reopen_failed(&tx, &reopen, now).await?;
    tx.commit().await?;
    drop(client);
    prune(state, now).await?;
    Ok(count)
}

/// A target that the DNS-01 reminder can reach. Without the SMTP row that `mailer_config` reads, no
/// mail is delivered and no next round starts, so a recipient alone is none.
async fn has_renewal_target(tx: &deadpool_postgres::Transaction<'_>) -> anyhow::Result<bool> {
    Ok(tx
        .query_one(
            "SELECT EXISTS(SELECT 1 FROM webhook_targets WHERE enabled AND events ? $1)
             OR (EXISTS(SELECT 1 FROM mail_recipients WHERE enabled AND events ? $1)
                 AND EXISTS(SELECT 1 FROM smtp_settings WHERE id='current' AND enabled))",
            &[&DNS_EVENT],
        )
        .await?
        .get(0))
}

/// The reminder of a DNS-01 certificate that is renewed by hand, or of a held one.
struct DueNotice<'a> {
    id: &'a str,
    held: bool,
    domains: Value,
    expires: DateTime<Utc>,
    staging: bool,
}

/// The caller holds the certificate row lock.
impl DueNotice<'_> {
    async fn insert(
        &self,
        tx: &deadpool_postgres::Transaction<'_>,
        key: &str,
        now: DateTime<Utc>,
    ) -> anyhow::Result<bool> {
        let days = days_left(self.expires, now).max(0);
        let notification = uuid::Uuid::new_v4().to_string();
        let link = format!("/certificates/{}", self.id);
        let mut data = json!({"certificateId":self.id,"domains":self.domains,"expiresAt":self.expires.to_rfc3339_opts(chrono::SecondsFormat::Micros,true),"daysLeft":days,"staging":self.staging});
        let (title, body) = if self.held {
            data["held"] = true.into();
            (HELD_TITLE, held_body(&self.domains, days))
        } else {
            (DNS_TITLE, dns_body(&self.domains, days))
        };
        let inserted = tx.execute("INSERT INTO notifications(id,type,severity,title,body,link,data,created_at,dedupe_key) VALUES ($1,'cert.renewal_due','warning',$7,$2,$3,$4,$5,$6) ON CONFLICT(dedupe_key) DO NOTHING",&[&notification,&body,&link,&data,&now,&key,&title]).await?;
        Ok(inserted != 0)
    }

    /// Without a next round the end gets a notice of its own, once: there is no target, or none has
    /// received the reminder that still holds the key. `plan` sends only the row with the key, so
    /// this notice stays in the bell while that reminder waits.
    ///
    /// The key alone cannot hold that: it is free again after a delivery and after `prune`. So any
    /// notice made since the end counts, and none is made once `prune` could have deleted one.
    async fn insert_end(
        &self,
        tx: &deadpool_postgres::Transaction<'_>,
        key: &str,
        now: DateTime<Utc>,
    ) -> anyhow::Result<bool> {
        if now - self.expires >= chrono::Duration::days(RETENTION_DAYS) {
            return Ok(false);
        }
        let told: bool = tx
            .query_one(
                "SELECT EXISTS(SELECT 1 FROM notifications WHERE type='cert.renewal_due'
                 AND data->>'certificateId'=$1 AND created_at>=$2
                 AND COALESCE(data->>'held','false')=$3)",
                &[&self.id, &self.expires, &self.held.to_string()],
            )
            .await?
            .get(0);
        if told {
            return Ok(false);
        }
        // The reminder from before the end usually holds the key. It keeps it: a target that is
        // added later is served from that row.
        Ok(self.insert(tx, key, now).await?
            || self.insert(tx, &format!("{key}:ended"), now).await?)
    }

    /// The reminder from before the end may be pruned. A target that is added or answers after that
    /// is served from the notice of the end, unless a reminder has been delivered since. A changed
    /// challenge type clears `previous`, so a delivered notice is left out by its receipt as well.
    async fn reuse_end(
        &self,
        tx: &deadpool_postgres::Transaction<'_>,
        key: &str,
        previous: Option<DateTime<Utc>>,
    ) -> anyhow::Result<()> {
        tx.execute(
            "UPDATE notifications SET dedupe_key=$1 WHERE id=(
                SELECT id FROM notifications n WHERE type='cert.renewal_due'
                    AND data->>'certificateId'=$2 AND created_at>=$3
                    AND ($4::timestamptz IS NULL OR created_at>$4)
                    AND COALESCE(data->>'held','false')=$5
                    AND NOT EXISTS(SELECT 1 FROM notification_deliveries d
                        WHERE d.notification_id=n.id AND d.status='delivered')
                ORDER BY created_at DESC,id DESC LIMIT 1
             ) AND NOT EXISTS(SELECT 1 FROM notifications WHERE dedupe_key=$1)",
            &[&key, &self.id, &self.expires, &previous, &self.held.to_string()],
        )
        .await?;
        Ok(())
    }
}

pub(crate) async fn retire_manual(
    tx: &deadpool_postgres::Transaction<'_>,
    id: &str,
    now: DateTime<Utc>,
) -> anyhow::Result<()> {
    tx.execute("UPDATE notifications SET dedupe_key=NULL,delivery_planned_at=$2 WHERE type='cert.replacement_due' AND dedupe_key IS NOT NULL AND data->>'certificateId'=$1", &[&id,&now]).await?;
    Ok(())
}

/// The caller holds the certificate row lock (or has just inserted the row).
pub(crate) async fn manual_due(
    tx: &deadpool_postgres::Transaction<'_>,
    id: &str,
    domains: &Value,
    expires: DateTime<Utc>,
    previous: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
) -> anyhow::Result<bool> {
    let (inserted, rediscover) = plan_manual_due(tx, id, domains, expires, previous, now).await?;
    if let Some(notification) = rediscover {
        reopen_failed(tx, &[notification], now).await?;
    }
    Ok(inserted)
}

/// Only for targets that are on: a reminder parked at a switched-off target stays parked.
async fn reopen_failed(
    tx: &deadpool_postgres::Transaction<'_>,
    notifications: &[String],
    now: DateTime<Utc>,
) -> anyhow::Result<()> {
    if notifications.is_empty() {
        return Ok(());
    }
    let mut locked = Vec::new();
    for (channel, table) in TARGET_TABLES {
        let targets = tx.query(
            &format!("SELECT t.id FROM {table} t WHERE t.enabled AND EXISTS (
                SELECT 1 FROM notification_deliveries d JOIN notifications n ON n.id=d.notification_id
                WHERE d.target_id=t.id AND d.channel=$1
                    AND d.destination_generation=t.destination_generation
                    AND d.status='failed' AND d.notification_id=ANY($2) AND t.events ? n.type
             ) ORDER BY t.id FOR UPDATE"),
            &[&channel, &notifications],
        ).await?.into_iter().map(|row| row.get::<_, String>(0)).collect::<Vec<_>>();
        locked.push((channel, table, targets));
    }
    for (channel, table, targets) in locked {
        tx.execute(
            &format!("UPDATE notification_deliveries SET status='pending',next_attempt_at=$1
             WHERE id IN (
                SELECT d.id FROM notification_deliveries d JOIN {table} t
                    ON t.id=d.target_id AND t.destination_generation=d.destination_generation
                    JOIN notifications n ON n.id=d.notification_id
                WHERE d.status='failed' AND d.notification_id=ANY($2) AND d.channel=$3
                    AND t.id=ANY($4) AND t.enabled AND t.events ? n.type ORDER BY d.id FOR UPDATE OF d
             )"),
            &[&now, &notifications, &channel, &targets],
        ).await?;
    }
    Ok(())
}

async fn plan_manual_due(
    tx: &deadpool_postgres::Transaction<'_>,
    id: &str,
    domains: &Value,
    expires: DateTime<Utc>,
    previous: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
) -> anyhow::Result<(bool, Option<String>)> {
    if expires <= now || expires > now + chrono::Duration::days(30) {
        return Ok((false, None));
    }
    let active = tx.query_opt("SELECT id,created_at FROM notifications WHERE type='cert.replacement_due' AND dedupe_key IS NOT NULL AND data->>'certificateId'=$1", &[&id]).await?;
    let days = days_left(expires, now);
    let body = manual_body(domains, days);
    let data = json!({"certificateId":id,"domains":domains,"expiresAt":expires.to_rfc3339_opts(chrono::SecondsFormat::Micros,true),"daysLeft":days,"staging":false});
    if let Some(active) = active {
        let created: DateTime<Utc> = active.get("created_at");
        if previous.is_some_and(|last| last >= created && now - last >= chrono::Duration::days(7)) {
            retire_manual(tx, id, now).await?;
        } else {
            let notification: String = active.get("id");
            tx.execute("UPDATE notifications SET body=$2,data=$3,delivery_planned_at=NULL WHERE id=$1", &[&notification,&body,&data]).await?;
            return Ok((false, Some(notification)));
        }
    }
    let key = format!("{MANUAL_EVENT}:{id}:{}:{}", expires.timestamp_micros(), previous
        .map(|last| last.timestamp_micros().to_string()).unwrap_or_else(|| "initial".into()));
    let notification = uuid::Uuid::new_v4().to_string();
    let link = format!("/certificates/{id}");
    let inserted = tx.execute("INSERT INTO notifications(id,type,severity,title,body,link,data,created_at,dedupe_key) VALUES ($1,'cert.replacement_due','warning','인증서 교체 필요',$2,$3,$4,$5,$6) ON CONFLICT(dedupe_key) DO NOTHING", &[&notification,&body,&link,&data,&now,&key]).await?;
    Ok((inserted != 0, None))
}

/// Bound 90-day retention to 20,000 eligible parents per sweep. Keep parents of held receipts
/// and every sibling receipt. Claim and prune serialize their short database transactions so
/// active and expired delivery leases remain eligible for completion or reclaim.
pub async fn prune(state: &AppState, now: DateTime<Utc>) -> anyhow::Result<u64> {
    let mut client = state.db.get().await?;
    let tx = client.transaction().await?;
    tx.execute("SELECT pg_advisory_xact_lock(71203841)", &[])
        .await?;
    let cutoff = now - chrono::Duration::days(RETENTION_DAYS);
    let mut total = 0;
    for _ in 0..20 {
        let count=tx.execute("DELETE FROM notifications WHERE id IN (SELECT n.id FROM notifications n WHERE created_at<$1 AND (n.dedupe_key IS NULL OR (NOT starts_with(n.dedupe_key,'config.apply-skipped:active:') AND NOT starts_with(n.dedupe_key,'config.apply-notice:active:') AND NOT starts_with(n.dedupe_key,'system.disk_low:active:'))) AND NOT EXISTS(SELECT 1 FROM notification_deliveries d WHERE d.notification_id=n.id AND d.status IN ('delivering','held_pending','held_delivering','held_failed')) ORDER BY created_at,id LIMIT 1000 FOR UPDATE SKIP LOCKED)",&[&cutoff]).await?;
        total += count;
        if count < 1000 {
            break;
        }
    }
    tx.commit().await?;
    Ok(total)
}

#[cfg(test)]
#[path = "../../tests/auth_support/mod.rs"]
mod fixtures;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notify::{WebhookFormat, render_request};

    #[test]
    fn local_config_details_are_not_sent_in_any_external_format() {
        for (kind, data) in [
            ("config.apply-skipped", json!({"skipped":[{"kept_previous":true,"reason":"PRIVATE-DETAIL"}]})),
            ("config.apply-notice", json!({"notices":["PRIVATE-DETAIL"]})),
        ] {
            let mut event = NotificationEvent {
                event: kind.into(), severity: "warning".into(), title: "PRIVATE-DETAIL".into(),
                message: Some("PRIVATE-DETAIL".into()), path: Some("/PRIVATE-DETAIL".into()),
                occurred_at_ms: 0, data: data.as_object().cloned(),
            };
            external_summary(&mut event);
            let ctx = RenderContext::default();
            let mail = mail_content(&event, ctx);
            assert!(!format!("{}{}{}",mail.subject,mail.text,mail.html).contains("PRIVATE-DETAIL"));
            for format in [WebhookFormat::Generic, WebhookFormat::Discord, WebhookFormat::Dooray, WebhookFormat::Custom] {
                let rendered = render_request(format, Some("{{json}}"), &event, ctx).unwrap();
                assert!(!rendered.body.contains("PRIVATE-DETAIL"));
            }
            if kind == "config.apply-skipped" {
                assert_eq!(event.data.unwrap()["keptPrevious"], true);
            }
        }
    }

    #[tokio::test]
    #[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
    async fn manual_clock_refreshes_delivery_preserves_first_success_and_cancels_at_expiry() {
        use chrono::Duration;
        let db = fixtures::test_db().await;
        let created = DateTime::from_timestamp(1_800_000_000, 0).unwrap();
        let expires = created + Duration::days(10);
        db.client.execute("INSERT INTO certificates(id,domains,status,source,expires_at) VALUES
            ('c','[\"example.test\"]','issued','manual',$1)", &[&expires]).await.unwrap();
        db.client.execute("INSERT INTO mail_recipients(id,address,events) VALUES
            ('a','a@example.test','[\"cert.replacement_due\"]'),('b','b@example.test','[\"cert.replacement_due\"]')", &[]).await.unwrap();
        assert_eq!(sweep_due(&db.state, created).await.unwrap(), 1);
        assert_eq!(plan(&db.state, created).await.unwrap(), 2);
        let work = claim(&db.state, created).await.unwrap();
        let delayed = created + Duration::days(1);
        let sent = outgoing_event(work[0].event.clone(), delayed);
        assert_eq!(sent.data.unwrap()["daysLeft"], 9);
        assert!(deliver(&db.state, &work[0], &|| delayed).await.unwrap().is_none(), "expired lease cannot start");

        finish(&db.state, &work[0], success(), &|| created - Duration::minutes(1)).await.unwrap();
        finish(&db.state, &work[1], success(), &|| delayed).await.unwrap();
        let first: DateTime<Utc> = db.client.query_one("SELECT renewal_notice_sent_at FROM certificates WHERE id='c'", &[]).await.unwrap().get(0);
        assert_eq!(first, created);
        let next = created + Duration::days(7);
        assert_eq!(sweep_due(&db.state, next).await.unwrap(), 1);
        assert_eq!(plan(&db.state, next).await.unwrap(), 2);
        let before_expiry = expires - Duration::seconds(1);
        let work = claim(&db.state, before_expiry).await.unwrap();
        let mut client = db.state.db.get().await.unwrap();
        let tx = client.transaction().await.unwrap();
        let locked = lock_delivery(&tx, &work[0], true, &|| before_expiry).await.unwrap();
        assert!(locked.owned && locked.is_active(before_expiry));
        tx.commit().await.unwrap();
        drop(client);
        finish(&db.state, &work[0], success(), &|| expires).await.unwrap();
        assert_eq!(db.client.query_one("SELECT status FROM notification_deliveries WHERE id=$1", &[&work[0].id]).await.unwrap().get::<_,String>(0), "cancelled");
        assert_eq!(db.client.query_one("SELECT renewal_notice_sent_at FROM certificates WHERE id='c'", &[]).await.unwrap().get::<_,DateTime<Utc>>(0), first);
    }

    fn success() -> Outcome {
        Outcome { ok: true, cancelled: false, retryable: false, record_target: true, error: None, status: None }
    }

    #[tokio::test]
    #[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
    async fn dns_first_success_closes_rediscovery_without_cancelling_sibling_attempts() {
        use chrono::Duration;
        for plan_first in [false, true] {
            let db = fixtures::test_db().await;
            let now = Utc::now();
            let expires = now + Duration::days(12);
            db.client.execute(
                "INSERT INTO certificates(id,domains,status,source,challenge_type,expires_at)
                 VALUES ('c','[\"example.test\"]','issued','acme','dns-01',$1)", &[&expires],
            ).await.unwrap();
            db.client.batch_execute(
                "INSERT INTO mail_recipients(id,address,events) VALUES
                 ('a','a@example.test','[\"cert.renewal_due\"]'),('b','b@example.test','[\"cert.renewal_due\"]')",
            ).await.unwrap();
            assert_eq!(sweep_due(&db.state, now).await.unwrap(), 1);
            assert_eq!(plan(&db.state, now).await.unwrap(), 2);
            let work = claim(&db.state, now).await.unwrap();
            let a = work.iter().find(|delivery| delivery.target_id == "a").unwrap();
            let b = work.iter().find(|delivery| delivery.target_id == "b").unwrap();
            db.client.execute(
                "INSERT INTO notifications(id,type,severity,title,created_at)
                 SELECT 'older-' || i,'cert.issued','success','older',$1 FROM generate_series(1,100) i",
                &[&(now - Duration::seconds(1))],
            ).await.unwrap();
            assert_eq!(sweep_due(&db.state, now).await.unwrap(), 0);
            assert_eq!(plan(&db.state, now).await.unwrap(), 0, "the first 100 rows consume the pass");
            db.client.execute(
                "INSERT INTO mail_recipients(id,address,events) VALUES ('new','new@example.test','[\"cert.renewal_due\"]')", &[],
            ).await.unwrap();
            if plan_first {
                assert_eq!(plan(&db.state, now).await.unwrap(), 1);
            }
            finish(&db.state, a, success(), &|| now).await.unwrap();
            let marker: DateTime<Utc> = db.client.query_one(
                "SELECT renewal_notice_sent_at FROM certificates WHERE id='c'", &[],
            ).await.unwrap().get(0);
            finish(&db.state, b, success(), &|| now + Duration::minutes(2)).await.unwrap();
            assert_eq!(db.client.query_one(
                "SELECT renewal_notice_sent_at FROM certificates WHERE id='c'", &[],
            ).await.unwrap().get::<_, DateTime<Utc>>(0), marker);
            let delivered = db.client.query_one(
                "SELECT count(*) FROM notification_deliveries WHERE status='delivered'", &[],
            ).await.unwrap().get::<_, i64>(0);
            assert_eq!(delivered, 2, "the already assigned sibling still settles");

            db.client.batch_execute(
                "UPDATE certificates SET renewal_notice_sent_at=NULL WHERE id='c';
                 UPDATE notifications SET delivery_planned_at=NULL WHERE type='cert.renewal_due';
                 INSERT INTO mail_recipients(id,address,events) VALUES ('later','later@example.test','[\"cert.renewal_due\"]')",
            ).await.unwrap();
            assert_eq!(sweep_due(&db.state, now + Duration::hours(12)).await.unwrap(), 0);
            assert_eq!(plan(&db.state, now + Duration::hours(12)).await.unwrap(), 0, "a cleared marker does not erase delivered receipts");
            assert_eq!(db.client.query_one(
                "SELECT count(*) FROM notification_deliveries WHERE target_id IN ('new','later')", &[],
            ).await.unwrap().get::<_, i64>(0), i64::from(plan_first));
        }
    }

    const REMINDER_CERTIFICATES: [&str; 2] = [
        "INSERT INTO certificates(id,domains,status,source,challenge_type,expires_at)
         VALUES ('c','[\"example.test\"]','issued','acme','dns-01',$1)",
        "INSERT INTO certificates(id,domains,status,source,expires_at)
         VALUES ('c','[\"example.test\"]','issued','manual',$1)",
    ];

    async fn claimed_reminder(db: &fixtures::TestDb, certificate: &str, now: DateTime<Utc>) -> Delivery {
        db.client.execute(certificate, &[&(now + chrono::Duration::days(12))]).await.unwrap();
        db.client.batch_execute(
            "INSERT INTO mail_recipients(id,address,events) VALUES
             ('m','m@example.test','[\"cert.renewal_due\",\"cert.replacement_due\"]')",
        ).await.unwrap();
        assert_eq!(sweep_due(&db.state, now).await.unwrap(), 1);
        assert_eq!(plan(&db.state, now).await.unwrap(), 1);
        claim(&db.state, now).await.unwrap().pop().unwrap()
    }

    #[tokio::test]
    #[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
    async fn a_reminder_accepted_before_its_target_went_off_is_not_sent_again() {
        for certificate in REMINDER_CERTIFICATES {
            let db = fixtures::test_db().await;
            let now = Utc::now();
            let work = claimed_reminder(&db, certificate, now).await;
            db.client.batch_execute("UPDATE mail_recipients SET enabled=false").await.unwrap();
            finish(&db.state, &work, success(), &|| now).await.unwrap();
            let row = db.client.query_one(
                "SELECT d.status,c.renewal_notice_sent_at IS NOT NULL,m.last_attempt_at IS NULL AND m.last_success_at IS NULL
                 FROM notification_deliveries d CROSS JOIN certificates c CROSS JOIN mail_recipients m", &[],
            ).await.unwrap();
            assert_eq!((row.get::<_, &str>(0), row.get::<_, bool>(1), row.get::<_, bool>(2)), ("delivered", true, true));

            db.client.batch_execute("UPDATE mail_recipients SET enabled=true").await.unwrap();
            let later = now + chrono::Duration::hours(12);
            assert_eq!(sweep_due(&db.state, later).await.unwrap(), 0);
            assert_eq!(plan(&db.state, later).await.unwrap(), 0);
            assert_eq!(dispatch_once(&db.state, later).await.unwrap(), 0);
        }
    }

    #[tokio::test]
    #[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
    async fn a_target_switched_on_again_before_settlement_keeps_its_reminder() {
        for certificate in REMINDER_CERTIFICATES {
            let db = fixtures::test_db().await;
            let now = Utc::now();
            let work = claimed_reminder(&db, certificate, now).await;
            db.client.batch_execute("UPDATE mail_recipients SET enabled=false").await.unwrap();
            let outcome = deliver(&db.state, &work, &|| now).await.unwrap().unwrap();
            assert!(outcome.cancelled);
            db.client.batch_execute("UPDATE mail_recipients SET enabled=true").await.unwrap();
            finish(&db.state, &work, outcome, &|| now).await.unwrap();
            let status = "SELECT status FROM notification_deliveries";
            assert_eq!(db.client.query_one(status, &[]).await.unwrap().get::<_, String>(0), "failed");
            assert_eq!(sweep_due(&db.state, now + chrono::Duration::hours(12)).await.unwrap(), 0);
            assert_eq!(db.client.query_one(status, &[]).await.unwrap().get::<_, String>(0), "pending");
        }
    }

    #[tokio::test]
    #[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
    async fn a_failed_send_is_parked_only_when_its_target_went_off_meanwhile() {
        for certificate in REMINDER_CERTIFICATES {
            for off in [true, false] {
                let db = fixtures::test_db().await;
                let now = Utc::now();
                let work = claimed_reminder(&db, certificate, now).await;
                if off {
                    db.client.batch_execute("UPDATE mail_recipients SET enabled=false").await.unwrap();
                }
                // A failure worth another attempt, as `deliver` reports HTTP 503.
                let mut outcome = Outcome::failed("HTTP 503", true);
                outcome.status = Some(503);
                finish(&db.state, &work, outcome, &|| now).await.unwrap();
                let row = db.client.query_one(
                    "SELECT d.status,d.last_error,d.http_status,m.last_attempt_at IS NOT NULL,m.last_error,
                            c.renewal_notice_sent_at IS NULL
                     FROM notification_deliveries d CROSS JOIN mail_recipients m CROSS JOIN certificates c", &[],
                ).await.unwrap();
                let error = (!off).then_some("HTTP 503");
                assert_eq!(row.get::<_, &str>(0), if off { "failed" } else { "pending" }, "{certificate} off={off}");
                assert_eq!(row.get::<_, Option<&str>>(1), error);
                assert_eq!(row.get::<_, Option<i32>>(2), (!off).then_some(503));
                assert_eq!((row.get::<_, bool>(3), row.get::<_, Option<&str>>(4)), (!off, error), "{certificate} off={off}");
                assert!(row.get::<_, bool>(5), "a failed send is no reminder");
            }
        }
    }

    #[tokio::test]
    #[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
    async fn superseded_and_reclaimed_results_cannot_update_destination_summary() {
        use chrono::Duration;
        let db = fixtures::test_db().await;
        let now = Utc::now();
        db.client.batch_execute(
            "INSERT INTO notifications(id,type,severity,title) VALUES ('n','cert.issued','success','test');
             INSERT INTO mail_recipients(id,address,events) VALUES ('r','r@example.test','[\"cert.issued\"]')",
        ).await.unwrap();
        assert_eq!(plan(&db.state, now).await.unwrap(), 1);
        let original = claim(&db.state, now).await.unwrap().pop().unwrap();
        let later = now + Duration::minutes(2);
        let reclaimed = claim(&db.state, later).await.unwrap().pop().unwrap();
        assert_ne!(original.owner, reclaimed.owner);
        finish(&db.state, &original, success(), &|| later).await.unwrap();

        let mut client = db.state.db.get().await.unwrap();
        let tx = client.transaction().await.unwrap();
        tx.execute("UPDATE mail_recipients SET destination_generation=1 WHERE id='r'", &[]).await.unwrap();
        cancel_destination(&tx, "mail", "r", 0).await.unwrap();
        tx.commit().await.unwrap();
        drop(client);
        finish(&db.state, &reclaimed, success(), &|| later).await.unwrap();
        assert_eq!(db.client.query_one(
            "SELECT status FROM notification_deliveries WHERE id=$1", &[&original.id],
        ).await.unwrap().get::<_, &str>(0), "cancelled");
        assert!(db.client.query_one(
            "SELECT last_success_at IS NULL FROM mail_recipients WHERE id='r'", &[],
        ).await.unwrap().get::<_, bool>(0));
    }

    #[test]
    fn a_dns_reminder_counts_its_days_when_it_is_sent() {
        use chrono::Duration;
        let created = DateTime::from_timestamp(1_800_000_000, 0).unwrap();
        let expires = created + Duration::days(12);
        let domains = json!(["shop.example.com", "www.example.com"]);
        let event = NotificationEvent {
            event: DNS_EVENT.into(), severity: "warning".into(), title: "인증서 갱신 필요 (DNS-01)".into(),
            message: Some(dns_body(&domains, 12)), path: None, occurred_at_ms: created.timestamp_millis(),
            data: json!({
                "certificateId":"c","domains":domains,"daysLeft":12,"staging":false,
                "expiresAt":expires.to_rfc3339_opts(chrono::SecondsFormat::Micros,true),
            }).as_object().cloned(),
        };
        let ctx = RenderContext::default();
        let sent = |stored: &NotificationEvent, now| {
            let sent = outgoing_event(stored.clone(), now);
            let data = sent.data.as_ref().unwrap();
            assert_eq!(data["expiresAt"], event.data.as_ref().unwrap()["expiresAt"]);
            (data["daysLeft"].clone(), sent.message.clone().unwrap(), mail_content(&sent, ctx),
                render_request(WebhookFormat::Dooray, None, &sent, ctx).unwrap().body)
        };

        let (days, message, mail, webhook) = sent(&event, created + Duration::days(10));
        assert_eq!((days, message.as_str()), (json!(2), "shop.example.com, www.example.com — 약 2일 남음"));
        assert!(mail.text.contains("  남은 기간 : 2일\n"));
        assert!(mail.html.contains(">2일</td>") && !mail.html.contains("12일"));
        assert!(webhook.contains("남은 기간: 2일") && !webhook.contains("12일"));
        assert!(webhook.contains(r#""color":"orange""#));

        let (days, message, ..) = sent(&event, expires - Duration::microseconds(1));
        assert_eq!((days, message.as_str()), (json!(1), "shop.example.com, www.example.com — 약 1일 남음"));

        // Versions up to 2.3.3 wrote this row after the end.
        let mut old = event.clone();
        old.message = Some("shop.example.com, www.example.com — 약 0일 남음".into());
        old.data.as_mut().unwrap().insert("daysLeft".into(), json!(0));
        for stored in [&event, &old] {
            for now in [expires, expires + Duration::days(3)] {
                let (days, message, mail, webhook) = sent(stored, now);
                assert_eq!((days, message.as_str()), (json!(0), "shop.example.com, www.example.com 인증서가 만료됐습니다."));
                assert!(webhook.contains(&message) && webhook.contains(r#""color":"red""#));
                assert!(mail.text.contains("\n인증서가 만료됐습니다.\n") && mail.html.contains(">인증서가 만료됐습니다.</p>"));
                assert!(![&mail.text, &mail.html, &webhook].iter().any(|part| part.contains("일 남음")));
            }
        }
    }

    #[test]
    fn manual_countdown_rounds_any_positive_fraction_up() {
        let now = Utc::now();
        let day = chrono::Duration::days(1);
        assert_eq!(days_left(now + day, now), 1);
        assert_eq!(days_left(now + day + chrono::Duration::microseconds(1), now), 2);
        assert_eq!(days_left(now + chrono::Duration::microseconds(1), now), 1);
    }
}
