//! The API process owns one durable certificate worker.
use super::protocol::Cancellation;
use super::{
    CertificateError,
    cloudflare::CloudflareClient,
    protocol::{AcmeClient, DnsTxtStatus, DnsVerifier, HttpChallengeStore, IssuanceTrace},
    service::Applied,
    store::{self, JobPayload},
};
use crate::{contracts::Actor, state::AppState};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::atomic::AtomicBool;
use std::{
    sync::atomic::Ordering,
    time::{Duration, Instant},
};

// Skip a busy monitor tick promptly so the work can release the only connection.
const MONITOR_POOL_WAIT: Duration = Duration::from_millis(20);

#[derive(Default)]
pub struct JobRuntime {
    pub(crate) wake: tokio::sync::Notify,
    pub(crate) active: tokio::sync::Mutex<Option<(String, Cancellation)>>,
    pub(crate) started: AtomicBool,
}

pub struct JobWorker {
    state: AppState,
    stop: tokio::sync::watch::Sender<bool>,
    failed: tokio::sync::watch::Receiver<bool>,
    task: tokio::task::JoinHandle<anyhow::Result<()>>,
}
struct FailureSignal {
    sender: tokio::sync::watch::Sender<bool>,
    armed: bool,
}
impl Drop for FailureSignal {
    fn drop(&mut self) {
        if self.armed {
            self.sender.send_replace(true);
        }
    }
}
impl JobWorker {
    /// Main watches unexpected worker exit and gracefully stops the API. The
    /// underlying diagnostic stays on the join result, not a public health DTO.
    pub fn failure_receiver(&self) -> tokio::sync::watch::Receiver<bool> {
        self.failed.clone()
    }
    pub async fn shutdown(self) -> anyhow::Result<()> {
        self.stop.send_replace(true);
        if let Some((_, cancel)) = &*self.state.runtime.certificate_jobs.active.lock().await {
            cancel.cancel();
        }
        self.task.await??;
        Ok(())
    }
}
pub async fn start(state: AppState) -> anyhow::Result<JobWorker> {
    if state
        .runtime
        .certificate_jobs
        .started
        .swap(true, Ordering::SeqCst)
    {
        anyhow::bail!("certificate worker already started");
    }
    let result = async {
        let mut pg = state
            .config
            .database_url
            .parse::<tokio_postgres::Config>()?;
        pg.connect_timeout(Duration::from_secs(5));
        pg.application_name("nwui-certificate-owner");
        pg.options("-c statement_timeout=5000");
        let (lock, connection) = pg.connect(tokio_postgres::NoTls).await?;
        // Wakes an idle worker as soon as the ownership connection ends, rather than
        // at its next poll.
        let (closed, lost) = tokio::sync::watch::channel(false);
        let connection = tokio::spawn(async move {
            let _ = connection.await;
            closed.send_replace(true);
        });
        if !lock
            .query_one("SELECT pg_try_advisory_lock(718234921)", &[])
            .await?
            .get::<_, bool>(0)
        {
            anyhow::bail!("another API owns certificate jobs");
        }
        if let Err(error) = recover(&state).await {
            let _ = lock
                .query_one("SELECT pg_advisory_unlock(718234921)", &[])
                .await;
            return Err(error);
        }
        // nginx may have started with the certificate it refused before. The publisher may still be
        // starting, so not at once.
        if let Err(error) = retry_refused(&state, false).await {
            eprintln!("[certificates] refused deployments keep their time after the start: {error:#}");
        }
        let (stop, rx) = tokio::sync::watch::channel(false);
        let (failed, failed_rx) = tokio::sync::watch::channel(false);
        let owned = state.clone();
        let task = tokio::spawn(async move {
            let mut failure = FailureSignal {
                sender: failed,
                armed: true,
            };
            let result = run_loop(&owned, rx, &lock, lost).await;
            if result.is_err() {
                failure.sender.send_replace(true);
            } else {
                failure.armed = false;
            }
            // This dedicated connection owns no writes; close it after releasing
            // the session lock, including a lost-connection shutdown.
            let _ = tokio::time::timeout(
                Duration::from_secs(5),
                lock.query_one("SELECT pg_advisory_unlock(718234921)", &[]),
            )
            .await;
            drop(lock);
            connection.abort();
            let _ = connection.await;
            owned
                .runtime
                .certificate_jobs
                .started
                .store(false, Ordering::SeqCst);
            result
        });
        Ok(JobWorker {
            state: state.clone(),
            stop,
            failed: failed_rx,
            task,
        })
    }
    .await;
    if result.is_err() {
        state
            .runtime
            .certificate_jobs
            .started
            .store(false, Ordering::SeqCst);
    }
    result
}

/// Recovery is deliberately separate from queue dispatch: shutdown immediately
/// after start still leaves interrupted manual orders ready for resubmission.
async fn recover(state: &AppState) -> anyhow::Result<()> {
    let mut db = state.db.get().await?;
    let tx = db.transaction().await?;
    // Only interrupted manual validations are resumable. A previous failure or
    // an unsubmitted TXT wait is not a new issuance request.
    let now = chrono::Utc::now();
    let interrupted_jobs = tx.query("SELECT j.certificate_id,c.domains,j.payload_enc,c.dns_order FROM certificate_jobs j LEFT JOIN certificates c ON c.id=j.certificate_id WHERE j.state='active' AND NOT EXISTS(SELECT 1 FROM certificate_restore_holds h WHERE h.job_id=j.id AND h.released_at IS NULL)",&[]).await?;
    let mut expired_orders = Vec::new();
    let rows=tx.query("SELECT c.id,c.status::text,c.dns_order,c.last_attempt_at,c.created_at,EXISTS(SELECT 1 FROM certificate_jobs j WHERE j.certificate_id=c.id AND j.kind='dns_complete' AND j.state='active' AND NOT j.cancel_requested) AS interrupted,c.domains,c.last_error FROM certificates c WHERE c.dns_order IS NOT NULL AND c.dns_provider IS NULL AND NOT EXISTS(SELECT 1 FROM certificate_restore_holds h WHERE h.certificate_id=c.id AND h.released_at IS NULL) AND NOT EXISTS(SELECT 1 FROM certificate_jobs j WHERE j.certificate_id=c.id AND (j.state IN ('queued','cleanup') OR (j.state='active' AND (j.kind<>'dns_complete' OR j.cancel_requested)))) ORDER BY c.id FOR UPDATE OF c",&[]).await?;
    for row in rows {
        let id: String = row.get(0);
        let status: String = row.get(1);
        let order: Value = row.get(2);
        let last_attempt: Option<chrono::DateTime<chrono::Utc>> = row.get(3);
        let created: chrono::DateTime<chrono::Utc> = row.get(4);
        let interrupted: bool = row.get(5);
        // RFC 8555 order.expires is authoritative. Missing expiry in older
        // adapters has a bounded fallback; malformed supplied expiry is not
        // silently replaced with a later local deadline.
        let expired = match order
            .get("order")
            .and_then(|o| o.get("expires"))
            .filter(|v| !v.is_null())
        {
            Some(value) => value
                .as_str()
                .and_then(|v| chrono::DateTime::parse_from_rfc3339(v).ok())
                .is_none_or(|expires| expires <= now),
            None => last_attempt.unwrap_or(created) + chrono::Duration::days(7) <= now,
        };
        if expired {
            let message = "DNS 주문이 만료되었거나 유효기간을 확인할 수 없습니다. 다시 발급하세요.";
            if !interrupted && status != "failed" && row.get::<_, Option<String>>(7).as_deref() != Some(DNS_RESTARTED) {
                let names: Vec<String> = serde_json::from_value(row.get(6)).unwrap_or_default();
                expired_orders.push(issuance_line(&id, &names, IssuanceEvent::Failure {
                    reason: message,
                    order_url: order["order"]["url"].as_str(),
                }));
            }
            tx.execute("UPDATE certificates SET dns_order=NULL,status=CASE WHEN status IN ('issuing','awaiting-dns') THEN 'failed'::cert_status ELSE status END,last_error=CASE WHEN status='failed' THEN last_error ELSE $2 END,issue_log=issue_log||$3::jsonb WHERE id=$1",&[&id,&message,&json!([{"at":now,"level":if status=="issued"{"info"}else{"error"},"msg":message}])]).await?;
        } else if status != "failed"
            && (interrupted || order.get("submittedAt").is_some_and(|v| !v.is_null()))
        {
            let message = DNS_RESTARTED;
            tx.execute("UPDATE certificates SET dns_order=dns_order-'submittedAt',status=CASE WHEN status='issuing' THEN 'awaiting-dns'::cert_status ELSE status END,last_error=$2,issue_log=issue_log||$3::jsonb WHERE id=$1",&[&id,&message,&json!([{"at":now,"level":"info","msg":if status=="issued"{"갱신 검증이 재시작으로 중단됨 — 기존 인증서는 그대로 유지됩니다"}else{message}}])]).await?;
        }
    }
    // A stop that the worker had not settled when the API ended gets the outcome `finish` gives it.
    // The jobs must still be `active` here, and the order query above must have run already.
    let cancelled_log = issue_entry("error", "인증서 발급이 중단되었거나 실패했습니다.");
    tx.execute("UPDATE certificates c SET dns_order=NULL,status=CASE WHEN c.status='issued' THEN c.status ELSE 'failed'::cert_status END,last_error=CASE WHEN c.status='issued' THEN c.last_error ELSE $1 END,last_attempt_at=now(),issue_log=issue_log||$2::jsonb WHERE c.dns_order IS NOT NULL AND NOT EXISTS(SELECT 1 FROM certificate_restore_holds h WHERE h.certificate_id=c.id AND h.released_at IS NULL) AND EXISTS(SELECT 1 FROM certificate_jobs j WHERE j.certificate_id=c.id AND j.state='active' AND j.kind='dns_complete' AND j.cancel_requested)",&[&CANCELLED,&cancelled_log]).await?;
    let stopped_log = json!([{"at":now,"level":"error","msg":"API 재시작으로 발급이 중단되었습니다. 다시 시도하세요."}]);
    tx.execute("UPDATE certificates c SET status=CASE WHEN c.status='issued' THEN c.status ELSE 'failed'::cert_status END,last_error='API 재시작으로 발급이 중단되었습니다.',last_attempt_at=now(),issue_log=issue_log||$1::jsonb WHERE NOT EXISTS(SELECT 1 FROM certificate_restore_holds h WHERE h.certificate_id=c.id AND h.released_at IS NULL) AND EXISTS(SELECT 1 FROM certificate_jobs j WHERE j.certificate_id=c.id AND j.state='active' AND j.kind<>'dns_complete')",&[&stopped_log]).await?;
    tx.execute("UPDATE certificate_jobs j SET state='cleanup',error=COALESCE(error,'API 재시작으로 발급이 중단되었습니다.'),updated_at=now()-interval '1 minute' WHERE state='active' AND NOT EXISTS(SELECT 1 FROM certificate_restore_holds h WHERE h.job_id=j.id AND h.released_at IS NULL)",&[]).await?;
    // Legacy TS jobs had no durable ownership row; unrecoverable issuing rows
    // become actionable failures with the same visible restart explanation.
    tx.execute("UPDATE certificates c SET status='failed',last_error='API 재시작으로 발급이 중단되었습니다.',dns_order=NULL,issue_log=issue_log||$1::jsonb WHERE status='issuing' AND NOT EXISTS(SELECT 1 FROM certificate_restore_holds h WHERE h.certificate_id=c.id AND h.released_at IS NULL) AND NOT EXISTS(SELECT 1 FROM certificate_jobs j WHERE j.certificate_id=c.id AND j.state IN ('queued','active','cleanup'))",&[&stopped_log]).await?;
    tx.execute("DELETE FROM acme_challenges a WHERE created_at<now()-interval '1 hour' AND NOT EXISTS(SELECT 1 FROM certificate_jobs j WHERE j.http_tokens ? a.token)",&[]).await?;
    tx.commit().await?;
    for row in interrupted_jobs {
        let id: String = row.get(0);
        let sealed: String = row.get(2);
        let payload: Option<JobPayload> = state.secrets.open(Some(&sealed))
            .and_then(|value| serde_json::from_str(&value).ok());
        let names = payload.as_ref().map(|payload| payload.domains.clone())
            .or_else(|| serde_json::from_value(row.get::<_, Option<Value>>(1)?).ok())
            .unwrap_or_default();
        let stored_order: Option<Value> = row.get(3);
        let order_url = payload.as_ref().and_then(|payload| saved_order_url(payload.dns_order.as_ref()))
            .or_else(|| saved_order_url(stored_order.as_ref()));
        eprintln!("{}", issuance_line(&id, &names, IssuanceEvent::Failure {
            reason: RESTARTED, order_url,
        }));
    }
    for line in expired_orders {
        eprintln!("{line}");
    }
    Ok(())
}
/// Safety net only. Every path that queues a job (create, retry, renew, DNS
/// submit, automatic renewal) and cancel/delete wake the worker at once, and
/// cleanup retries start at 30 seconds; repeated deployment failures wait 15 minutes.
const IDLE_POLL: Duration = Duration::from_secs(10);
/// Maximum transient database retry delay; also bounds end-to-end worker test waits.
pub const MAX_RETRY_DELAY: Duration = Duration::from_secs(60);
fn retry_delay(attempt: u32) -> Duration {
    Duration::from_secs((1u64 << attempt.min(6)).min(MAX_RETRY_DELAY.as_secs()))
}
fn transient_database_error(error: &anyhow::Error) -> bool {
    if let Some(error) = error
        .chain()
        .find_map(|e| e.downcast_ref::<tokio_postgres::Error>())
    {
        return error.code().is_none();
    }
    error.chain().any(|e| {
        matches!(
            e.downcast_ref::<deadpool_postgres::PoolError>(),
            Some(deadpool_postgres::PoolError::Timeout(_))
        )
    })
}
struct Job {
    id: String,
    certificate_id: String,
    kind: String,
    mode: String,
    payload: JobPayload,
    actor: Actor,
}
async fn run_loop(
    state: &AppState,
    mut stop: tokio::sync::watch::Receiver<bool>,
    lock: &tokio_postgres::Client,
    mut lost: tokio::sync::watch::Receiver<bool>,
) -> anyhow::Result<()> {
    let mut shutdown = state.runtime.shutdown.subscribe();
    let mut renew_at = Instant::now();
    let mut db_attempt = 0u32;
    loop {
        if *stop.borrow() || *shutdown.borrow() {
            break;
        }
        // Loss of this connection means loss of sole ownership; do not start more work.
        if lock.is_closed() || *lost.borrow() {
            anyhow::bail!("certificate job ownership connection lost");
        }
        let owner_check =
            tokio::time::timeout(Duration::from_secs(5), lock.simple_query("SELECT 1")).await;
        if !matches!(&owner_check, Ok(Ok(_))) {
            if let Ok(Err(error)) = owner_check {
                if error.code().is_some() {
                    return Err(error.into());
                }
            }
            let delay = retry_delay(db_attempt);
            db_attempt = db_attempt.saturating_add(1);
            tokio::select! {_=tokio::time::sleep(delay)=>{},_=lost.wait_for(|lost|*lost)=>{},_=stop.changed()=>{},_=shutdown.changed()=>{}}
            continue;
        }
        if Instant::now() >= renew_at {
            if let Err(error) = renew_due(state).await {
                eprintln!("[certificates] automatic renewal sweep failed: {error:#}");
            }
            if let Err(error) = prune_finished(state).await {
                eprintln!("[certificates] pruning finished jobs failed: {error:#}");
            }
            renew_at = Instant::now() + Duration::from_secs(12 * 3600);
        }
        let attempt:anyhow::Result<()> = async {
        let db = state.db.get().await?;
        // Nothing waits longer than 15 minutes: a time further ahead comes from a clock that was
        // set back since, and would hold the job until that time.
        let row=db.query_opt("SELECT id,certificate_id,kind,mode,state,payload_enc,actor FROM certificate_jobs j WHERE (state='queued' OR (state='cleanup' AND (updated_at<now()-interval '30 seconds' OR updated_at>now()+interval '20 minutes'))) AND NOT EXISTS(SELECT 1 FROM certificate_restore_holds h WHERE h.certificate_id=j.certificate_id AND h.released_at IS NULL) ORDER BY created_at LIMIT 1",&[]).await?;
        drop(db);
        if let Some(row) = row {
            let id: String = row.get(0);
            let status: String = row.get(4);
            let stored: String = row.get(5);
            let payload = state
                .secrets
                .open(Some(&stored))
                .and_then(|v| serde_json::from_str(&v).ok());
            let Some(payload) = payload else {
                // Without the sealed snapshot there is no Cloudflare token: HTTP-01 tokens are
                // still removed, and each TXT record is kept for the record and given up as a
                // permanent failure. A job that never ran fails its certificate like any error.
                let certificate_id: String = row.get(1);
                let db = state.db.get().await?;
                db.execute("UPDATE certificate_jobs SET state='cleanup',updated_at=now(),error=COALESCE(error,$2) WHERE id=$1",&[&id,&SEALED_UNAVAILABLE]).await?;
                if status != "cleanup" {
                    let issue_log = issue_entry("error", SEALED_UNAVAILABLE);
                    let cert = db.query_opt("UPDATE certificates SET status=CASE WHEN status='issued' THEN status ELSE 'failed'::cert_status END,dns_order=NULL,last_error=$2,last_attempt_at=now(),issue_log=issue_log||$3::jsonb WHERE id=$1 RETURNING domains",&[&certificate_id,&SEALED_UNAVAILABLE,&issue_log]).await?;
                    let names = cert
                        .and_then(|row| serde_json::from_value::<Vec<String>>(row.get(0)).ok())
                        .unwrap_or_default();
                    eprintln!("{}", issuance_line(&certificate_id, &names, IssuanceEvent::Failure {
                        reason: SEALED_UNAVAILABLE, order_url: None,
                    }));
                }
                drop(db);
                cleanup_attempt(state, &id, &certificate_id, None).await?;
                return Ok(());
            };
            let job = Job {
                id,
                certificate_id: row.get(1),
                kind: row.get(2),
                mode: row.get(3),
                payload,
                actor: serde_json::from_value(row.get(6))?,
            };
            if status == "cleanup" {
                cleanup_attempt(state, &job.id, &job.certificate_id, job.payload.dns_token.as_deref()).await?;
                return Ok(());
            }
            let db = state.db.get().await?;
            let cert = db.query_opt("SELECT staging,last_error FROM certificates WHERE id=$1", &[&job.certificate_id]).await?;
            db.execute("UPDATE certificate_jobs SET state='active',updated_at=now() WHERE id=$1 AND state='queued'",&[&job.id]).await?;
            drop(db);
            let staging = cert.as_ref().is_some_and(|row| row.get(0));
            let resumed = cert.and_then(|row| row.get::<_, Option<String>>(1)).as_deref() == Some(DNS_RESTARTED);
            if job.kind != "dns_complete" || resumed {
                eprintln!("{}", issuance_line(&job.certificate_id, &job.payload.domains, IssuanceEvent::Start {
                    mode: &job.mode, staging, directory: &job.payload.directory,
                }));
            }
            let mut trace = IssuanceTrace {
                order_url: saved_order_url(job.payload.dns_order.as_ref()).map(str::to_owned),
                ..IssuanceTrace::default()
            };
            let cancel = Cancellation::default();
            *state.runtime.certificate_jobs.active.lock().await =
                Some((job.certificate_id.clone(), cancel.clone()));
            let mut work = Box::pin(execute(state, &job, &cancel, &mut trace));
            let mut poll = tokio::time::interval(Duration::from_millis(200));
            let mut owner_lost = false;
            let result = loop {
                tokio::select! {
                 result=&mut work=>break result,
                 _=poll.tick()=>{
                  if *stop.borrow()||*shutdown.borrow(){cancel.cancel();}
                  // A closed owner connection has released the lock: stop the work. A slow
                  // reply, a busy pool or a failed read is a slow database, not a cancel
                  // request; the next tick asks again.
                  if matches!(tokio::time::timeout(Duration::from_secs(5),lock.simple_query("SELECT 1")).await,Ok(Err(_))){owner_lost=true;cancel.cancel();}
                  if let Ok(Ok(db))=tokio::time::timeout(MONITOR_POOL_WAIT,state.db.get()).await{if let Ok(r)=db.query_one("SELECT cancel_requested FROM certificate_jobs WHERE id=$1",&[&job.id]).await{if r.get::<_,bool>(0){cancel.cancel();}}}
                 },
                 _=stop.changed()=>cancel.cancel(),
                 _=shutdown.changed()=>cancel.cancel(),
                }
            };
            drop(work);
            trace.secrets.extend(trace.validation.take_redaction_values());
            let result = result.map_err(|error| issuance_reason(&job.payload, &trace, &error.to_string()));
            let reason = if *stop.borrow() || *shutdown.borrow() {
                Some(RESTARTED)
            } else if owner_lost {
                Some(OWNERSHIP_LOST)
            } else {
                None
            };
            // The operation future is ALWAYS awaited, including shutdown. Its database
            // writes and Cloudflare create response settle before cleanup starts.
            // Keep the completed outcome in memory until the guarded finish commits.
            let mut finish_attempt=0u32;
            let mut final_attempt=false;
            loop {
                match finish(state, &job, &result, cancel.is_cancelled(), reason, &trace).await {
                    Ok(())=>break,
                    Err(error)=>{
                        if lock.is_closed() || *lost.borrow() || !transient_database_error(&error) || final_attempt {return Err(error);}
                        if *stop.borrow() || *shutdown.borrow() {final_attempt=true;continue;}
                        let delay=retry_delay(finish_attempt);finish_attempt=finish_attempt.saturating_add(1);
                        eprintln!("[certificates] finish will retry in {delay:?}: {error:#}");
                        tokio::select! {
                            _=tokio::time::sleep(delay)=>{},
                            _=lost.wait_for(|lost|*lost)=>return Err(error),
                            _=stop.changed()=>final_attempt=true,
                            _=shutdown.changed()=>final_attempt=true,
                        }
                    }
                }
            }
            *state.runtime.certificate_jobs.active.lock().await = None;
            cleanup_attempt(state, &job.id, &job.certificate_id, job.payload.dns_token.as_deref()).await?;
        } else {
            tokio::select! {_=state.runtime.certificate_jobs.wake.notified()=>{},_=tokio::time::sleep(IDLE_POLL)=>{},_=stop.changed()=>{},_=shutdown.changed()=>{},_=lost.wait_for(|lost|*lost)=>{}}
        }
            Ok(())
        }.await;
        if let Err(error) = attempt {
            if lock.is_closed() || *lost.borrow() {
                return Err(error);
            }
            if *stop.borrow()
                || *shutdown.borrow()
                || stop.has_changed().is_err()
                || shutdown.has_changed().is_err()
            {
                eprintln!("[certificates] stopped before database work committed: {error:#}");
                break;
            }
            if !transient_database_error(&error) {
                return Err(error);
            }
            let delay = retry_delay(db_attempt);
            db_attempt = db_attempt.saturating_add(1);
            eprintln!("[certificates] database work will retry in {delay:?}: {error:#}");
            tokio::select! {_=tokio::time::sleep(delay)=>{},_=lost.wait_for(|lost|*lost)=>{},_=stop.changed()=>{},_=shutdown.changed()=>{}}
        } else {
            db_attempt = 0;
        }
    }
    Ok(())
}

pub struct DatabaseChallengeStore {
    state: AppState,
    job_id: String,
}
impl DatabaseChallengeStore {
    pub fn new(state: AppState, job_id: String) -> Self {
        Self { state, job_id }
    }
}
impl HttpChallengeStore for DatabaseChallengeStore {
    async fn set(&self, token: &str, authorization: &str) -> super::Result<()> {
        let result: anyhow::Result<()>=async{
   let mut db=self.state.db.get().await?;let tx=db.transaction().await?;
   tx.batch_execute("SET LOCAL statement_timeout='15s'").await?;
   let row=tx.query_one("SELECT cancel_requested FROM certificate_jobs WHERE id=$1 FOR UPDATE",&[&self.job_id]).await?;
   if row.get::<_,bool>(0){anyhow::bail!("요청이 중단되었습니다.");}
   tx.execute("INSERT INTO acme_challenges(token,key_authorization) VALUES($1,$2)",&[&token,&authorization]).await?;
   tx.execute("UPDATE certificate_jobs SET http_tokens=http_tokens||jsonb_build_array($2::text),updated_at=now() WHERE id=$1",&[&self.job_id,&token]).await?;
   tx.commit().await?;Ok(())
  }.await;
        result.map_err(|e| CertificateError::Callback(e.to_string()))
    }
    async fn remove(&self, token: &str) -> super::Result<()> {
        let result: anyhow::Result<()> = async {
            let mut db = self.state.db.get().await?;
            let tx = db.transaction().await?;
            tx.batch_execute("SET LOCAL statement_timeout='15s'")
                .await?;
            // This lock also fences a lost COMMIT response from set: deletion cannot
            // overtake an in-flight INSERT transaction on another connection.
            let row = tx
                .query_one(
                    "SELECT http_tokens FROM certificate_jobs WHERE id=$1 FOR UPDATE",
                    &[&self.job_id],
                )
                .await?;
            let tokens: Value = row.get(0);
            if tokens
                .as_array()
                .is_some_and(|v| v.iter().any(|v| v == token))
            {
                tx.execute("DELETE FROM acme_challenges WHERE token=$1", &[&token])
                    .await?;
                tx.execute(
                    "UPDATE certificate_jobs SET http_tokens=http_tokens-$2::text WHERE id=$1",
                    &[&self.job_id, &token],
                )
                .await?;
            }
            tx.commit().await?;
            Ok(())
        }
        .await;
        result.map_err(|e| CertificateError::Callback(e.to_string()))
    }
}
#[derive(Serialize, Deserialize, Clone)]
struct CfIntent {
    zone_id: String,
    name: String,
    value: String,
    owner: String,
    #[serde(default)]
    record_id: Option<String>,
    #[serde(default)]
    record_ids: Vec<String>,
    #[serde(default)]
    rejected: bool,
    /// First cleanup lookup that could not see a create whose response was lost.
    #[serde(default)]
    unconfirmed_since: Option<chrono::DateTime<chrono::Utc>>,
    /// First of the consecutive cleanup attempts that failed for this record.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    failing_since: Option<chrono::DateTime<chrono::Utc>>,
    /// Cleanup stopped trying: the record may still exist and is kept on the finished job as
    /// the manual cleanup reference, together with the last failure.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    abandoned_at: Option<chrono::DateTime<chrono::Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_error: Option<String>,
}
/// How long a create with a lost response may stay invisible before cleanup
/// treats it as never created. Without a bound the job never leaves cleanup and
/// blocks retry, renewal and edits of its certificate.
const UNCONFIRMED_CREATE_LIMIT: chrono::Duration = chrono::Duration::minutes(10);
/// How long a TXT record may keep failing to be removed before cleanup gives up on it. A cleanup
/// job holds its certificate's only job slot, so an unbounded retry blocks retry, renewal and
/// edits, and the certificate expires without a renewal failure. A refusal (revoked token,
/// deleted zone) never heals: the token is a snapshot the user cannot replace while the job
/// runs. An outage or a network failure usually does.
const PERMANENT_CLEANUP_LIMIT: chrono::Duration = chrono::Duration::minutes(10);
const TRANSIENT_CLEANUP_LIMIT: chrono::Duration = chrono::Duration::hours(24);
const SEALED_UNAVAILABLE: &str = "발급 작업의 봉인 데이터를 열 수 없습니다.";
#[derive(Debug, thiserror::Error)]
enum CleanupError {
    /// Will not succeed by retrying.
    #[error("{0}")]
    Permanent(String),
    /// Not a failure yet: the unconfirmed create has its own limit.
    #[error("{0}")]
    Pending(String),
}
fn permanent(error: &anyhow::Error) -> bool {
    if let Some(CleanupError::Permanent(_)) = error.downcast_ref() {
        return true;
    }
    error
        .downcast_ref::<super::cloudflare::CloudflareError>()
        .and_then(|e| e.status)
        .is_some_and(|status| (400..500).contains(&status) && !matches!(status, 408 | 429))
}
const CLEANUP_INCOMPLETE: &str = "발급 후 정리가 완료되지 않았습니다: ";
const CLEANUP_RETRY: &str = "발급 후 정리를 재시도합니다: ";
/// Start of the job's `error`, and of `last_error`, once nginx has not taken the issued certificate.
pub(super) const NOT_APPLIED: &str = "인증서 적용 대기: ";
/// `last_error` of a certificate whose job succeeded but left TXT records at Cloudflare.
pub(super) const TXT_LEFT: &str = "Cloudflare TXT 레코드를 지우지 못해 정리를 멈췄습니다.";
/// Whether a certificate's `last_error` is the progress of a cleanup that has failed at least once.
pub(super) fn cleanup_message(text: &str) -> bool {
    text.starts_with(CLEANUP_INCOMPLETE) || text.starts_with(CLEANUP_RETRY)
}
enum Outcome {
    DnsStopped(String),
    Pending(Value),
    Issued {
        cert: String,
        key: String,
        expires: chrono::DateTime<chrono::Utc>,
    },
}
const CANCELLED: &str = "요청이 중단되었습니다.";
const RESTARTED: &str = "API 재시작으로 발급이 중단되었습니다.";
const DNS_RESTARTED: &str = "서버 재시작으로 검증이 중단되었습니다. TXT 레코드를 그대로 두고 다시 확인하세요.";
const OWNERSHIP_LOST: &str = "데이터베이스 연결이 끊겨 발급이 중단되었습니다. 다시 시도하세요.";
pub(super) fn issue_entry(level: &str, message: &str) -> Value {
    json!([{"at":chrono::Utc::now(),"level":level,"msg":message}])
}

fn finish_issue_entry(message: &str, error: Option<&str>, cancelled: bool) -> Value {
    match error {
        Some(reason) if !cancelled => issue_entry("error", reason),
        Some(_) => issue_entry("error", message),
        None => issue_entry("info", message),
    }
}

fn saved_order_url(order: Option<&Value>) -> Option<&str> {
    order?["order"]["url"].as_str()
}

fn single_line(text: &str) -> String {
    text.replace(char::is_control, " ")
        .split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The start of a failure for the text of a notification: its first line, at most 120 characters.
/// Our own hint stands before the text of the CA, so that the cut does not take it away.
/// 「…」 says that there is more; the certificate's own page shows all of it.
fn notice_reason(error: &str) -> String {
    let line = error.lines().next().unwrap_or("");
    let mut said = line.to_owned();
    let mut hints = String::new();
    for (_, hint) in super::protocol::PROBLEM_HINTS {
        let after = format!(" {hint}");
        if said.contains(&after) {
            said = said.replace(&after, "");
            hints.push_str(hint);
            hints.push(' ');
        }
    }
    let said = hints + &said;
    let mut reason: String = said.chars().take(120).collect();
    if said[reason.len()..].chars().chain(error[line.len()..].chars()).any(|c| !c.is_whitespace()) {
        reason.push('…');
    }
    reason
}

fn issuance_reason(payload: &JobPayload, trace: &IssuanceTrace, reason: &str) -> String {
    let mut secrets = vec![payload.email.as_str(), payload.account_key.as_str()];
    secrets.extend(payload.account_key.lines());
    secrets.extend(payload.dns_token.as_deref());
    secrets.extend(trace.secrets.iter().map(String::as_str));
    if let Some(order) = &payload.dns_order {
        secrets.extend(order["records"].as_array().into_iter().flatten()
            .filter_map(|record| record["recordValue"].as_str()));
    }
    // CA and DNS provider error text can echo submitted values.
    secrets.sort_unstable_by_key(|secret| std::cmp::Reverse(secret.len()));
    let mut reason = reason.to_owned();
    for secret in secrets.into_iter().filter(|secret| !secret.is_empty()) {
        reason = reason.replace(secret, "[redacted]");
    }
    single_line(&reason)
}

enum IssuanceEvent<'a> {
    Start { mode: &'a str, staging: bool, directory: &'a str },
    Success(chrono::DateTime<chrono::Utc>),
    Failure { reason: &'a str, order_url: Option<&'a str> },
    DnsWait,
}

fn issuance_line(id: &str, names: &[String], event: IssuanceEvent<'_>) -> String {
    let names = single_line(&names.join(", "));
    let id = single_line(id);
    let detail = match event {
        IssuanceEvent::Start { mode, staging, directory } => {
            let mode = if mode == "renew" { "renewal" } else { "initial" };
            let environment = if staging { "staging" } else { "production" };
            let directory = url::Url::parse(directory).ok();
            let host = directory.as_ref().and_then(url::Url::host_str).unwrap_or("unknown");
            format!("issuance started: id={id} names={names} mode={mode} ca={environment} directory_host={host}")
        }
        IssuanceEvent::Success(expires) => {
            format!("issuance succeeded: id={id} names={names} expires={}", expires.to_rfc3339())
        }
        IssuanceEvent::Failure { reason, order_url } => {
            let reason = single_line(reason);
            let mut detail = format!("issuance failed: id={id} names={names} reason={reason}");
            if let Some(mut url) = order_url.and_then(|value| url::Url::parse(value).ok())
                .filter(|url| matches!(url.scheme(), "https" | "http") && url.username().is_empty() && url.password().is_none())
            {
                url.set_query(None);
                url.set_fragment(None);
                detail.push_str(&format!(" order_url={url}"));
            }
            detail
        }
        IssuanceEvent::DnsWait => {
            format!("issuance waiting for DNS TXT records: id={id} names={names}")
        }
    };
    format!("[certificates] {detail}")
}

pub(super) fn log_stopped_dns_wait(cert: &store::Certificate, reason: &str) {
    let Some(order) = cert.dns_order.as_ref() else {
        return;
    };
    // Submitted orders end in the worker. Recovery already ended an interrupted verification.
    if order.get("submittedAt").is_none() && cert.last_error.as_deref() != Some(DNS_RESTARTED) {
        eprintln!("{}", issuance_line(&cert.id, &cert.names(), IssuanceEvent::Failure {
            reason,
            order_url: saved_order_url(Some(order)),
        }));
    }
}

fn check(cancel: &Cancellation) -> anyhow::Result<()> {
    if cancel.is_cancelled() {
        anyhow::bail!(CANCELLED);
    }
    Ok(())
}
async fn execute(
    state: &AppState,
    job: &Job,
    cancel: &Cancellation,
    trace: &mut IssuanceTrace,
) -> anyhow::Result<Outcome> {
    let db = state.db.get().await?;
    super::restore_holds::guarded(&**db, &job.certificate_id).await?;
    if db
        .query_one(
            "SELECT cancel_requested FROM certificate_jobs WHERE id=$1",
            &[&job.id],
        )
        .await?
        .get::<_, bool>(0)
    {
        cancel.cancel();
    }
    drop(db);
    check(cancel)?;
    let client = AcmeClient::new(&job.payload.directory, state.config.acme_timeout)?;
    if job.kind == "http" {
        let preflight = tokio::select! {
            biased;
            _ = cancel.cancelled() => anyhow::bail!(CANCELLED),
            report = super::preflight::check(&job.payload.domains, &job.mode, &job.payload.dns_check,
                state.config.acme_dns_check_servers.as_deref()) => report,
        };
        check(cancel)?;
        trace.preflight_entries = preflight.entries;
        if let Some(reason) = preflight.refusal {
            return Ok(Outcome::DnsStopped(reason));
        }
        let store = DatabaseChallengeStore::new(state.clone(), job.id.clone());
        let result = client
            .issue_http_traced(
                &job.payload.account_key,
                &job.payload.email,
                &job.payload.domains,
                &store,
                cancel,
                trace,
            )
            .await?;
        return Ok(Outcome::Issued {
            cert: result.cert_pem,
            key: result.key_pem,
            expires: result.expires_at,
        });
    }
    let order = if job.kind == "dns_complete" {
        job.payload
            .dns_order
            .clone()
            .ok_or_else(|| anyhow::anyhow!("DNS 주문이 없습니다."))?
    } else {
        let begun = client
            .begin_dns_traced(
                &job.payload.account_key,
                &job.payload.email,
                &job.payload.domains,
                cancel,
                trace,
            )
            .await?;
        json!({"order":begun.order,"csrPem":begun.csr_pem,"keyPem":state.secrets.seal(&begun.key_pem)?,"records":begun.records,"createdAt":chrono::Utc::now(),"jobId":job.id})
    };
    if job.kind == "dns_begin" {
        return Ok(Outcome::Pending(order));
    }
    if job.kind == "dns_auto" {
        let cf = CloudflareClient::new(
            &state.config.cloudflare_api_base,
            job.payload
                .dns_token
                .as_deref()
                .ok_or_else(|| anyhow::anyhow!("Cloudflare 토큰을 열 수 없습니다."))?,
            state.config.acme_timeout,
        )?;
        for record in order["records"].as_array().into_iter().flatten() {
            check(cancel)?;
            let name = record["recordName"]
                .as_str()
                .ok_or_else(|| anyhow::anyhow!("DNS 이름이 없습니다."))?;
            let value = record["recordValue"]
                .as_str()
                .ok_or_else(|| anyhow::anyhow!("DNS 값이 없습니다."))?;
            let zone = cf.find_zone(name).await?;
            let mut intent = CfIntent {
                zone_id: zone.id,
                name: name.into(),
                value: value.into(),
                owner: format!("nwui:{}:{}", job.id, uuid::Uuid::new_v4()),
                record_id: None,
                record_ids: vec![],
                rejected: false,
                unconfirmed_since: None,
                failing_since: None,
                abandoned_at: None,
                last_error: None,
            };
            // Write-ahead ownership survives process death and response loss.
            let db = state.db.get().await?;
            db.execute("UPDATE certificate_jobs SET cf_records=cf_records||$2::jsonb,updated_at=now() WHERE id=$1",&[&job.id,&json!([intent])]).await?;
            drop(db);
            // Do not drop this side-effecting request on cancellation.
            let created = cf
                .create_owned_txt(&intent.zone_id, &intent.name, &intent.value, &intent.owner)
                .await;
            match &created {
                Ok(record) => intent.record_id = Some(record.record_id.clone()),
                Err(e) => {
                    intent.rejected = e.status.is_some_and(|status| (400..500).contains(&status))
                }
            }
            let db = state.db.get().await?;
            db.execute("UPDATE certificate_jobs SET cf_records=(SELECT jsonb_agg(CASE WHEN item->>'owner'=$2 THEN $3::jsonb ELSE item END) FROM jsonb_array_elements(cf_records) item),updated_at=now() WHERE id=$1",&[&job.id,&intent.owner,&json!(intent)]).await?;
            drop(db);
            created?;
            check(cancel)?;
        }
        let verifier = DnsVerifier::system(Duration::from_secs(5))?;
        let deadline = Instant::now() + state.config.dns_propagation_timeout;
        loop {
            check(cancel)?;
            let mut missing = false;
            for record in order["records"].as_array().into_iter().flatten() {
                if verifier
                    .verify(
                        record["recordName"].as_str().unwrap_or(""),
                        record["recordValue"].as_str().unwrap_or(""),
                    )
                    .await
                    == DnsTxtStatus::Missing
                {
                    missing = true;
                }
            }
            if !missing || Instant::now() >= deadline {
                break;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    }
    check(cancel)?;
    let csr = order["csrPem"]
        .as_str()
        .ok_or_else(|| anyhow::anyhow!("CSR이 없습니다."))?;
    let result = client
        .complete_dns_traced(&job.payload.account_key, &order["order"], csr, cancel, trace)
        .await?;
    let key = state
        .secrets
        .open_maybe_plain(order["keyPem"].as_str())
        .ok_or_else(|| anyhow::anyhow!("주문 개인키를 열 수 없습니다."))?;
    Ok(Outcome::Issued {
        cert: result.cert_pem,
        key,
        expires: result.expires_at,
    })
}
/// `reason` says why the worker itself stopped the work (restart, lost database
/// ownership). A user cancel or deletion always reads as a cancel.
async fn finish(
    state: &AppState,
    job: &Job,
    result: &Result<Outcome, String>,
    cancelled: bool,
    reason: Option<&str>,
    trace: &IssuanceTrace,
) -> anyhow::Result<()> {
    let mut db = state.db.get().await?;
    let tx = db.transaction().await?;
    let cert = tx
        .query_opt(
            "SELECT id FROM certificates WHERE id=$1 FOR UPDATE",
            &[&job.certificate_id],
        )
        .await?;
    let row = tx
        .query_one(
            "SELECT cancel_requested,state FROM certificate_jobs WHERE id=$1 FOR UPDATE",
            &[&job.id],
        )
        .await?;
    let requested = row.get::<_, bool>(0) || cert.is_none();
    // A completed CA issuance cannot be undone by a late cancel; keep its validated leaf.
    let completed = cert.is_some()
        && matches!(result, Ok(Outcome::Issued { .. }))
        && reason != Some(OWNERSHIP_LOST);
    let cancelled = (cancelled || requested) && !completed;
    let status: String = row.get(1);
    if status != "active" {
        return Ok(());
    }
    let mut error = None;
    let mut issued = false;
    let mut pending = false;
    if cancelled {
        error = Some(
            match reason {
                Some(reason) if !requested => reason,
                _ => CANCELLED,
            }
            .to_string(),
        );
        tx.execute("UPDATE certificates SET dns_order=NULL,status=CASE WHEN status='issued' THEN status ELSE 'failed'::cert_status END,last_error=CASE WHEN status='issued' THEN last_error ELSE $2 END,last_attempt_at=now() WHERE id=$1",&[&job.certificate_id,&error]).await?;
    } else {
        match result {
            Ok(Outcome::Pending(order)) => {
                pending = true;
                tx.execute("UPDATE certificates SET dns_order=$2,status=CASE WHEN status='issued' THEN status ELSE 'awaiting-dns'::cert_status END,last_error=NULL,last_attempt_at=now() WHERE id=$1",&[&job.certificate_id,&order]).await?;
                store::audit(
                    &*tx,
                    &job.actor,
                    "cert:dns-begin",
                    &job.certificate_id,
                    json!({"domains":job.payload.domains}),
                )
                .await?;
            }
            Ok(Outcome::Issued { cert, key, expires }) => {
                issued = true;
                let sealed = state.secrets.seal(&key)?;
                tx.execute("UPDATE certificates SET cert_pem=$2,key_pem=$3,expires_at=$4,issued_at=now(),status='issued',dns_order=NULL,last_error=NULL,last_attempt_at=now(),failure_count=0,renewal_notice_sent_at=NULL WHERE id=$1",&[&job.certificate_id,&cert,&sealed,&expires]).await?;
                store::audit(
                    &*tx,
                    &job.actor,
                    if job.mode == "renew" {
                        "cert:renew-result"
                    } else {
                        "cert:issue-result"
                    },
                    &job.certificate_id,
                    json!({"ok":true,"domains":job.payload.domains,"expiresAt":expires}),
                )
                .await?;
            }
            Err(e) | Ok(Outcome::DnsStopped(e)) => {
                let stopped = matches!(result, Ok(Outcome::DnsStopped(_)));
                let additional_failure = i32::from(!stopped);
                error = Some(e.clone());
                tx.execute("UPDATE certificates SET status=CASE WHEN status='issued' THEN status ELSE 'failed'::cert_status END,dns_order=NULL,last_error=$2,last_attempt_at=COALESCE(last_attempt_at,now()),failure_count=failure_count+$3 WHERE id=$1",&[&job.certificate_id,&error,&additional_failure]).await?;
                store::audit(
                    &*tx,
                    &job.actor,
                    if job.mode == "renew" {
                        "cert:renew-result"
                    } else {
                        "cert:issue-result"
                    },
                    &job.certificate_id,
                    if stopped { json!({"ok":false,"code":"dns_preflight_stopped"}) }
                    else { json!({"ok":false,"error":error}) },
                )
                .await?;
            }
        }
    }
    tx.execute("UPDATE certificate_jobs SET state='cleanup',error=$2,cancel_requested=CASE WHEN $4 THEN false ELSE cancel_requested OR $3 END,deploy_pending=$4,updated_at=now()-interval '1 minute' WHERE id=$1",&[&job.id,&error,&cancelled,&issued]).await?;
    let message = if pending {
        DNS_AWAITING_TITLE
    } else if issued {
        "인증서 발급이 완료되었습니다."
    } else {
        "인증서 발급이 중단되었거나 실패했습니다."
    };
    let mut entries = if cancelled { Vec::new() } else { trace.preflight_entries.clone() };
    entries.push(finish_issue_entry(message, error.as_deref(), cancelled)[0].clone());
    if !cancelled && result.is_err() && trace.order_url.is_some() {
        let detail = trace.validation.detail(&job.payload.directory, |text| issuance_reason(&job.payload, trace, text));
        entries.extend(super::acme_validation::lines(&detail, &job.payload.domains)
            .into_iter().map(|line| issue_entry("error", &line)[0].clone()));
        entries.last_mut().expect("failure entry")["detail"] = detail;
    }
    let issue_log = json!(entries);
    tx.execute("UPDATE certificates SET issue_log=issue_log||$2::jsonb WHERE id=$1",&[&job.certificate_id,&issue_log]).await?;
    if !cancelled && !issued {
        let kind = if pending {
            "cert.dns_awaiting"
        } else if issued {
            if job.mode == "renew" {
                "cert.renewed"
            } else {
                "cert.issued"
            }
        } else if job.mode == "renew" {
            "cert.renew_failed"
        } else {
            "cert.failed"
        };
        let row=tx.query_one("SELECT jsonb_build_object('certificateId',id,'domains',domains,'expiresAt',expires_at,'staging',staging),COALESCE(expires_at<=now(),false) FROM certificates WHERE id=$1",&[&job.certificate_id]).await?;
        let mut data: Value = row.get(0);
        let ended: bool = row.get(1);
        if let Some(error) = &error {
            data["error"] = json!(error);
        }
        let body = if let Some(error) = &error {
            format!(
                "{} — {}",
                job.payload.domains.join(", "),
                notice_reason(error)
            )
        } else {
            job.payload.domains.join(", ")
        };
        let severity = if pending {
            "info"
        } else if issued {
            "success"
        } else if job.mode == "renew" {
            "warning"
        } else {
            "error"
        };
        let title = if pending { message } else { result_title(job.mode == "renew", issued, ended) };
        tx.execute("INSERT INTO notifications(id,type,severity,title,body,link,data) VALUES($1,$2,$3::text::notification_severity,$4,$5,$6,$7)",&[&uuid::Uuid::new_v4().to_string(),&kind,&severity,&title,&body,&format!("/certificates/{}",job.certificate_id),&data]).await?;
    }
    tx.commit().await?;
    let event = if let Some(error) = error.as_deref() {
        IssuanceEvent::Failure {
            reason: if !cancelled && matches!(result, Ok(Outcome::DnsStopped(_))) {
                "DNS 확인에서 발급을 중단했습니다."
            } else { error },
            order_url: trace.order_url.as_deref(),
        }
    } else if let Ok(Outcome::Issued { expires, .. }) = result {
        IssuanceEvent::Success(*expires)
    } else {
        IssuanceEvent::DnsWait
    };
    eprintln!("{}", issuance_line(&job.certificate_id, &job.payload.domains, event));
    Ok(())
}
// Reuse cleanup for durable deployment retries; repeated failures are deferred to avoid audit floods.
async fn retry_deployment(
    state: &AppState,
    job_id: &str,
    certificate_id: &str,
) -> anyhow::Result<()> {
    let db = state.db.get().await?;
    let row = db
        .query_one(
            "SELECT deploy_pending,cancel_requested FROM certificate_jobs WHERE id=$1",
            &[&job_id],
        )
        .await?;
    if !row.get::<_, bool>(0) {
        return Ok(());
    }
    let exists = db
        .query_opt(
            "SELECT id FROM certificates WHERE id=$1",
            &[&certificate_id],
        )
        .await?
        .is_some();
    if row.get::<_, bool>(1) || !exists {
        db.execute(
            "UPDATE certificate_jobs SET deploy_pending=false,cancel_requested=true WHERE id=$1",
            &[&job_id],
        )
        .await?;
        return Ok(());
    }
    let material = db
        .query_opt(
            "SELECT cert_pem,key_pem FROM certificates WHERE id=$1 AND status='issued'",
            &[&certificate_id],
        )
        .await?;
    let digest = material.and_then(|row| {
        let cert: Option<String> = row.get(0);
        let key: Option<String> = row.get(1);
        Some(crate::control::model::certificate_content_digest(&cert?, &key?))
    });
    drop(db);
    let refused = |error| Applied { error: Some(error), used: false };
    let applied = match digest {
        Some(digest) => super::service::apply(state, certificate_id, &digest, None)
            .await.unwrap_or_else(|error| refused(super::service::deployment_failure(error, false))),
        None => refused("인증서 자료를 확인할 수 없습니다.".into()),
    };
    let mut db = state.db.get().await?;
    let tx = db.transaction().await?;
    settle(&tx, job_id, certificate_id, &applied).await?;
    tx.commit().await?;
    Ok(())
}
/// Writes the answer of the publisher into the job and its certificate, and tells people.
/// A deployment that was ended meanwhile stays as it is.
pub(super) async fn settle(
    tx: &tokio_postgres::Transaction<'_>,
    job_id: &str,
    certificate_id: &str,
    applied: &Applied,
) -> anyhow::Result<()> {
    let error = &applied.error;
    // Not `FOR UPDATE`, see `store::get_to_change`: a rollback may be about to write its servers.
    let data=tx.query_opt("SELECT jsonb_build_object('certificateId',id,'domains',domains,'expiresAt',expires_at,'staging',staging),source::text FROM certificates WHERE id=$1 FOR NO KEY UPDATE",&[&certificate_id]).await?;
    let row=tx.query_one("SELECT deploy_pending,mode,cancel_requested,error FROM certificate_jobs WHERE id=$1 FOR UPDATE",&[&job_id]).await?;
    if !row.get::<_, bool>(0) {
        return Ok(());
    }
    let Some(data) = data else {
        tx.execute(
            "UPDATE certificate_jobs SET deploy_pending=false,cancel_requested=true WHERE id=$1",
            &[&job_id],
        )
        .await?;
        return Ok(());
    };
    let manual = data.get::<_, String>(1) == "manual";
    let cancelled = row.get::<_, bool>(2);
    let retry = error.is_some() && !cancelled;
    let waiting = row
        .get::<_, Option<String>>(3)
        .is_some_and(|e| e.starts_with(NOT_APPLIED));
    // The job of a replaced certificate can start with the failure of the file before. Only its
    // own failure has a notice under its id.
    let repeated = retry
        && waiting
        && (!manual
            || tx
                .query_opt(
                    "SELECT id FROM notifications WHERE dedupe_key=$1",
                    &[&format!("cert.renew_failed:deploy:{job_id}")],
                )
                .await?
                .is_some());
    let shown = error.as_ref().map(|e| format!("{NOT_APPLIED}{e}"));
    tx.execute("UPDATE certificate_jobs SET deploy_pending=$2,error=CASE WHEN $3::text IS NOT NULL THEN $3 WHEN starts_with(error,$5) THEN NULL ELSE error END,cancel_requested=CASE WHEN $3::text IS NULL THEN false ELSE cancel_requested END,updated_at=CASE WHEN $4 THEN now()+interval '15 minutes' ELSE now() END WHERE id=$1",&[&job_id,&retry,&shown,&repeated,&NOT_APPLIED]).await?;
    tx.execute(
        "UPDATE certificates SET last_error=$2 WHERE id=$1",
        &[&certificate_id, &shown],
    )
    .await?;
    if manual && error.is_none() {
        tx.execute("UPDATE certificate_jobs SET state='succeeded',error=NULL,payload_enc='' WHERE id=$1", &[&job_id]).await?;
        // The person who replaced it has the answer of the save. Others hear of the success only
        // after a failure, and only if nginx really took it.
        if !waiting || !applied.used {
            return Ok(());
        }
    }
    let renew = row.get::<_, String>(1) == "renew";
    let kind = match (renew, error.is_some()) {
        (true, true) => "cert.renew_failed",
        (false, true) => "cert.failed",
        (true, false) => "cert.renewed",
        (false, false) => "cert.issued",
    };
    let title = if manual {
        replaced_title(error.is_none())
    } else if error.is_some() {
        apply_failed_title(renew, retry)
    } else {
        result_title(renew, true, false)
    };
    let severity = if error.is_some() {
        "warning"
    } else {
        "success"
    };
    let mut data: Value = data.get(0);
    if let Some(e) = error {
        data["error"] = json!(e);
    }
    let names = data["domains"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect::<Vec<_>>()
        .join(", ");
    let body = if let Some(error) = error {
        format!("{names} — {}", notice_reason(error))
    } else {
        names
    };
    let key = format!("{kind}:deploy:{job_id}");
    tx.execute("INSERT INTO notifications(id,type,severity,title,body,link,data,dedupe_key) VALUES($1,$2,$3::text::notification_severity,$4,$5,$6,$7,$8) ON CONFLICT(dedupe_key) DO NOTHING",&[&uuid::Uuid::new_v4().to_string(),&kind,&severity,&title,&body,&format!("/certificates/{certificate_id}"),&data,&key]).await?;
    Ok(())
}
/// nginx took the saved configuration, and with it every certificate that a live server uses. The
/// deployments it refused before do not wait for their 15 minutes: the worker asks once more and
/// closes them. `at_once`: now, else after the 30 seconds of a first failure. Never later than set.
///
/// Locks jobs only, after the apply has ended, so nobody who holds a certificate waits for it. A
/// running `settle` or replacement can hold one of the jobs: that one is at work and keeps its time,
/// the others become due. The time limit is for a lock on the whole table. A row without an error
/// belongs to a running request; one that a request has just written with the error of the file before
/// is taken twice, which does no harm. Times beyond the longest wait come from a clock that was set
/// back; `run_loop` judges them.
pub(crate) async fn retry_refused(state: &AppState, at_once: bool) -> anyhow::Result<u64> {
    let mut client = state.db.get().await?;
    let tx = client.transaction().await?;
    tx.batch_execute("SET LOCAL lock_timeout='1s'").await?;
    let due = tx.execute("UPDATE certificate_jobs SET updated_at=LEAST(updated_at,CASE WHEN $1 THEN now()-interval '1 minute' ELSE now() END) WHERE id IN (SELECT id FROM certificate_jobs WHERE state='cleanup' AND deploy_pending AND error IS NOT NULL AND updated_at<=now()+interval '15 minutes 30 seconds' FOR UPDATE SKIP LOCKED)", &[&at_once]).await?;
    tx.commit().await?;
    if due > 0 {
        state.runtime.certificate_jobs.wake.notify_one();
    }
    Ok(due)
}
/// Keeps a longer wait that is already set, but none beyond the 15 minutes `run_loop` believes: a
/// time further ahead would be taken again at once, without a pause.
const TRY_LATER: &str = "UPDATE certificate_jobs SET updated_at=LEAST(GREATEST(updated_at,now()),now()+interval '15 minutes') WHERE id=$1";
const REPLACE_INTENT: &str = "UPDATE certificate_jobs SET cf_records=(SELECT jsonb_agg(CASE WHEN item->>'owner'=$2 THEN $3::jsonb ELSE item END) FROM jsonb_array_elements(cf_records) item) WHERE id=$1";
/// `token` is the job's Cloudflare token, or `None` when the sealed snapshot cannot be opened.
async fn cleanup(
    state: &AppState,
    job_id: &str,
    certificate_id: &str,
    token: Option<&str>,
) -> anyhow::Result<()> {
    // A DNS cleanup outage must not delay deployment of an already issued leaf.
    retry_deployment(state, job_id, certificate_id).await?;
    let db = state.db.get().await?;
    let row = db
        .query_one(
            "SELECT http_tokens,cf_records FROM certificate_jobs WHERE id=$1",
            &[&job_id],
        )
        .await?;
    let tokens: Value = row.get(0);
    let intents: Vec<CfIntent> = serde_json::from_value(row.get(1))?;
    drop(db);
    let store = DatabaseChallengeStore::new(state.clone(), job_id.to_owned());
    let mut failures = Vec::new();
    for token in tokens
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        if let Err(e) = store.remove(token).await {
            failures.push(e.to_string());
        }
    }
    let cf = match token {
        Some(token) if intents.iter().any(|i| i.abandoned_at.is_none() && !i.rejected) => Some(CloudflareClient::new(
            &state.config.cloudflare_api_base,
            token,
            state.config.acme_timeout,
        )?),
        _ => None,
    };
    for mut intent in intents.into_iter().filter(|i| i.abandoned_at.is_none()) {
        let attempt:anyhow::Result<()>=async{
    // A refused create made no record: nothing to delete, with or without a token.
    if !intent.rejected {
     let Some(cf)=&cf else {
      return Err(CleanupError::Permanent("Cloudflare 토큰을 열 수 없어 TXT 레코드를 지울 수 없습니다.".into()).into());
     };
     let ids=if !intent.record_ids.is_empty(){intent.record_ids.clone()}else if let Some(id)=&intent.record_id{vec![id.clone()]}else{
      let records=cf.find_owned_txt(&intent.zone_id,&intent.name,&intent.value,&intent.owner).await?;
      if records.is_empty(){
       let now=chrono::Utc::now();
       match intent.unconfirmed_since{
        Some(since) if now-since>=UNCONFIRMED_CREATE_LIMIT=>{
         // Invisible for the whole limit: treat the create as never made and let the job end.
         let db=state.db.get().await?;
         db.execute("UPDATE certificates SET issue_log=issue_log||$2::jsonb WHERE id=$1",&[&certificate_id,&json!([{"at":now,"level":"error","msg":format!("Cloudflare TXT 레코드({})가 만들어졌는지 {}분 동안 확인하지 못해 만들어지지 않은 것으로 보고 정리를 마쳤습니다. Cloudflare 에 남아 있으면 직접 지우세요.",intent.name,UNCONFIRMED_CREATE_LIMIT.num_minutes())}])]).await?;
        },
        Some(_)=>return Err(CleanupError::Pending("Cloudflare 생성 결과를 아직 확인할 수 없습니다. 정리를 재시도합니다.".into()).into()),
        None=>{
         intent.unconfirmed_since=Some(now);
         let db=state.db.get().await?;db.execute(REPLACE_INTENT,&[&job_id,&intent.owner,&json!(intent)]).await?;
         return Err(CleanupError::Pending("Cloudflare 생성 결과를 아직 확인할 수 없습니다. 정리를 재시도합니다.".into()).into());
        },
       }
       Vec::new()
      }else{
       intent.record_ids=records.into_iter().map(|r|r.record_id).collect();
       // Persist discovered IDs BEFORE deleting: a crash after remote deletion
       // must not turn a known record back into an ambiguous missing create.
       let db=state.db.get().await?;db.execute(REPLACE_INTENT,&[&job_id,&intent.owner,&json!(intent)]).await?;
       intent.record_ids.clone()
      }
     };
     for id in ids {cf.delete_record(&intent.zone_id,&id).await?;}
    }
    let db=state.db.get().await?;db.execute("UPDATE certificate_jobs SET cf_records=COALESCE((SELECT jsonb_agg(item) FROM jsonb_array_elements(cf_records) item WHERE item->>'owner'<>$2),'[]'::jsonb) WHERE id=$1",&[&job_id,&intent.owner]).await?;Ok(())
   }.await;
        let Err(error) = attempt else { continue };
        if let Some(CleanupError::Pending(_)) = error.downcast_ref() {
            failures.push(error.to_string());
            continue;
        }
        // The failure streak survives restarts in the intent itself.
        let now = chrono::Utc::now();
        let since = *intent.failing_since.get_or_insert(now);
        let limit = if permanent(&error) {
            PERMANENT_CLEANUP_LIMIT
        } else {
            TRANSIENT_CLEANUP_LIMIT
        };
        intent.last_error = Some(error.to_string());
        if now - since >= limit {
            intent.abandoned_at = Some(now);
        } else {
            failures.push(error.to_string());
        }
        let db = state.db.get().await?;
        db.execute(REPLACE_INTENT, &[&job_id, &intent.owner, &json!(intent)])
            .await?;
    }
    if !failures.is_empty() {
        let db = state.db.get().await?;
        db.execute(TRY_LATER, &[&job_id]).await?;
        db.execute(
            "UPDATE certificates SET last_error=$2 WHERE id=$1",
            &[
                &certificate_id,
                &format!("{CLEANUP_INCOMPLETE}{}", failures.join("; ")),
            ],
        )
        .await?;
        return Ok(());
    }
    // Every record is removed or given up. Given-up records stay in cf_records: they are the
    // only reference for removing them by hand. The sealed snapshot (token, account key) goes.
    let mut db = state.db.get().await?;
    let tx = db.transaction().await?;
    // Certificate before job, like every other path: a stop or a deletion at this moment waits
    // instead of ending in a deadlock. The certificate may already be deleted. Not `FOR UPDATE`: a
    // rollback keeps this table locked and writes servers that refer to the certificate.
    tx.query_opt(
        "SELECT id FROM certificates WHERE id=$1 FOR NO KEY UPDATE",
        &[&certificate_id],
    )
    .await?;
    let done = tx.query_opt("UPDATE certificate_jobs SET state=CASE WHEN cancel_requested THEN 'cancelled' WHEN error IS NOT NULL THEN 'failed' ELSE 'succeeded' END,payload_enc='',http_tokens='[]',updated_at=now() WHERE id=$1 AND state='cleanup' AND NOT deploy_pending AND http_tokens='[]'::jsonb AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(cf_records) item WHERE item->>'abandoned_at' IS NULL) RETURNING error,cf_records",&[&job_id]).await?;
    if let Some(done) = done {
        let error: Option<String> = done.get(0);
        let left: Vec<CfIntent> = serde_json::from_value(done.get(1))?;
        // A finished cleanup gives the certificate back the job's own outcome in place of the
        // cleanup progress message it showed meanwhile. A job that succeeded but left records
        // shows what to remove instead.
        let shown = if left.is_empty() {
            error.clone()
        } else {
            let message = announce_abandoned(&tx, job_id, certificate_id, &left).await?;
            error.clone().or(Some(message))
        };
        tx.execute("UPDATE certificates SET last_error=$2 WHERE id=$1 AND (starts_with(last_error,$3) OR starts_with(last_error,$4))",&[&certificate_id,&shown,&CLEANUP_INCOMPLETE,&CLEANUP_RETRY]).await?;
    }
    tx.commit().await?;
    Ok(())
}
/// Records that cleanup gave up on, as an operator can find them in the Cloudflare dashboard.
/// Never a token or sealed data: zone, name, TXT value (public in DNS) and record IDs only.
fn abandoned_details(left: &[CfIntent]) -> (String, Value) {
    let text = left
        .iter()
        .map(|i| {
            let ids = if !i.record_ids.is_empty() {
                i.record_ids.join(", ")
            } else {
                i.record_id.clone().unwrap_or_else(|| "알 수 없음".into())
            };
            format!("{} (zone {}, 레코드 ID {ids}, 값 {})", i.name, i.zone_id, i.value)
        })
        .collect::<Vec<_>>()
        .join("; ");
    let records = left
        .iter()
        .map(|i| {
            json!({"zoneId":i.zone_id,"name":i.name,"value":i.value,"recordId":i.record_id,
                "recordIds":i.record_ids,"error":i.last_error,"failingSince":i.failing_since,"abandonedAt":i.abandoned_at})
        })
        .collect();
    (text, Value::Array(records))
}
/// Once per job, in the transaction that ends it: the certificate log, the audit trail and one
/// in-app notification. Returns the message shown on the certificate.
async fn announce_abandoned(
    tx: &deadpool_postgres::Transaction<'_>,
    job_id: &str,
    certificate_id: &str,
    left: &[CfIntent],
) -> anyhow::Result<String> {
    let (records, details) = abandoned_details(left);
    let message = format!(
        "{TXT_LEFT} 레코드가 Cloudflare 에 남아 있을 수 있으니 직접 지우세요: {records}"
    );
    let reasons: Vec<_> = left.iter().filter_map(|record| record.last_error.as_deref()).map(single_line).collect();
    let log_message = if reasons.is_empty() {
        message.clone()
    } else {
        format!("{message} — {}", reasons.join("; "))
    };
    tx.execute(
        "UPDATE certificates SET issue_log=issue_log||$2::jsonb WHERE id=$1",
        &[&certificate_id, &issue_entry("error", &log_message)],
    )
    .await?;
    let system = Actor {
        via: None,
        id: None,
        label: Some("system:certificate-cleanup".into()),
        ip: None,
    };
    store::audit(
        &**tx,
        &system,
        "cert:cleanup-abandoned",
        certificate_id,
        json!({"jobId":job_id,"records":details}),
    )
    .await
    .map_err(|e| anyhow::anyhow!(e.message))?;
    let certificate = tx
        .query_opt(
            "SELECT jsonb_build_object('certificateId',id,'domains',domains) FROM certificates WHERE id=$1",
            &[&certificate_id],
        )
        .await?;
    // A deleted certificate still leaves its records behind; the notice then has no link.
    let link = certificate
        .is_some()
        .then(|| format!("/certificates/{certificate_id}"));
    let mut data: Value = certificate
        .map(|row| row.get(0))
        .unwrap_or_else(|| json!({"certificateId":certificate_id}));
    data["records"] = details;
    // In-app only, like other operational notices: it is not a subscribable event type.
    tx.execute("INSERT INTO notifications(id,type,severity,title,body,link,data,dedupe_key) VALUES($1,'cert.cleanup_failed','warning',$2,$3,$4,$5,$6) ON CONFLICT(dedupe_key) DO NOTHING",&[&uuid::Uuid::new_v4().to_string(),&"인증서 발급 후 Cloudflare TXT 레코드를 지우지 못했습니다",&format!("직접 지우세요: {records}"),&link,&data,&format!("cert.cleanup_failed:{job_id}")]).await?;
    Ok(message)
}
async fn cleanup_attempt(
    state: &AppState,
    job_id: &str,
    certificate_id: &str,
    token: Option<&str>,
) -> anyhow::Result<()> {
    if let Err(error) = cleanup(state, job_id, certificate_id, token).await {
        let db = state.db.get().await?;
        db.execute(TRY_LATER, &[&job_id]).await?;
        // The job of an uploaded certificate issued nothing; its own reason stays.
        db.execute("UPDATE certificates SET last_error=$2 WHERE id=$1 AND source IS DISTINCT FROM 'manual' AND EXISTS(SELECT 1 FROM certificate_jobs WHERE id=$3 AND state='cleanup')",&[&certificate_id,&format!("{CLEANUP_RETRY}{error}"),&job_id]).await?;
    }
    Ok(())
}
/// Finished jobs hold no secrets (payload is erased at the end of cleanup); keep
/// them as long as the notification feed, then drop them. Jobs in progress stay. The
/// given-up TXT records a finished job keeps go with it; the audit trail keeps them.
async fn prune_finished(state: &AppState) -> anyhow::Result<u64> {
    let db = state.db.get().await?;
    Ok(db.execute("DELETE FROM certificate_jobs WHERE state IN ('succeeded','failed','cancelled') AND updated_at<now()-interval '90 days'",&[]).await?)
}
const RENEWAL_DUE: &str = "source='acme' AND status='issued' AND expires_at<now()+interval '30 days' AND (last_attempt_at IS NULL OR last_attempt_at<now()-interval '12 hours') AND (challenge_type='http-01' OR dns_provider='cloudflare') AND dns_order IS NULL AND NOT EXISTS(SELECT 1 FROM certificate_restore_holds h WHERE h.certificate_id=c.id AND h.released_at IS NULL) AND NOT EXISTS(SELECT 1 FROM certificate_jobs j WHERE j.certificate_id=c.id AND j.state IN ('queued','active','cleanup'))";
/// Every due certificate is attempted: one that cannot be queued is reported and the sweep
/// goes on. Refusals that only mean the certificate stopped being due since the sweep read it
/// (a job started, it was changed or deleted) are not failures.
async fn renew_due(state: &AppState) -> anyhow::Result<()> {
    let db = state.db.get().await?;
    // Soonest expiry first.
    let rows = db
        .query(
            &format!("SELECT id,challenge_type::text,domains,expires_at FROM certificates c WHERE {RENEWAL_DUE} ORDER BY expires_at,id"),
            &[],
        )
        .await?;
    drop(db);
    let actor = Actor {
        via: None,
        id: None,
        label: Some("system:certificate-renewal".into()),
        ip: None,
    };
    for row in rows {
        let id: String = row.get(0);
        let challenge: String = row.get(1);
        let domains: Value = row.get(2);
        let expires: Option<chrono::DateTime<chrono::Utc>> = row.get(3);
        let names = domains
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join(", ");
        let Err(error) =
            super::service::queue(state, &id, &actor, "renew", challenge == "dns-01", Default::default()).await
        else {
            continue;
        };
        match record_renewal_error(state, &id, &names, expires, &error.message).await {
            Ok(true) => eprintln!("[certificates] automatic renewal of {id} ({names}) could not be queued: {}", error.message),
            Ok(false) => eprintln!("[certificates] automatic renewal of {id} ({names}) skipped: no longer due ({})", error.message),
            // Usually the database itself; the next sweep tries again.
            Err(record) => eprintln!("[certificates] automatic renewal of {id} ({names}) could not be queued: {} (not recorded: {record:#})", error.message),
        }
    }
    Ok(())
}
/// Records the failure only if the certificate is still due, checked under its row lock — the
/// lock `service::queue` takes. A job queued in the meantime (a manual renewal, a retry) has
/// either committed, and the certificate is no longer due, or waits until this is recorded and
/// then replaces it; a stale failure never lands on top of a newer attempt. Returns whether it
/// was recorded.
///
/// `last_attempt_at` spaces the next try by the sweep's own 12 hours, restarts included. The
/// same failure is announced once per certificate expiry; a different one is announced again.
async fn record_renewal_error(
    state: &AppState,
    id: &str,
    names: &str,
    expires: Option<chrono::DateTime<chrono::Utc>>,
    error: &str,
) -> anyhow::Result<bool> {
    use sha2::Digest as _;
    let error = single_line(error);
    let message = RENEWAL_NOT_STARTED_TITLE;
    let mut db = state.db.get().await?;
    let tx = db.transaction().await?;
    let due = tx
        .query_opt(&format!("SELECT 1 FROM certificates c WHERE {RENEWAL_DUE} AND id=$1 FOR UPDATE"), &[&id])
        .await?
        .is_some();
    if due {
        tx.execute("UPDATE certificates SET last_error=$2,last_attempt_at=now(),issue_log=issue_log||$3::jsonb WHERE id=$1",&[&id,&error,&issue_entry("error", &format!("{message} {error}"))]).await?;
        let mut data: Value = tx.query_one("SELECT jsonb_build_object('certificateId',id,'domains',domains,'expiresAt',expires_at,'staging',staging) FROM certificates WHERE id=$1",&[&id]).await?.get(0);
        data["error"] = json!(error);
        let key = format!(
            "cert.renew_failed:queue:{id}:{}:{}",
            expires.map(|e| e.to_rfc3339()).unwrap_or_default(),
            hex::encode(&sha2::Sha256::digest(error.as_bytes())[..8])
        );
        let body = format!("{names} — {}", notice_reason(&error));
        tx.execute("INSERT INTO notifications(id,type,severity,title,body,link,data,dedupe_key) VALUES($1,'cert.renew_failed','warning',$2,$3,$4,$5,$6) ON CONFLICT(dedupe_key) DO NOTHING",&[&uuid::Uuid::new_v4().to_string(),&message,&body,&format!("/certificates/{id}"),&data,&key]).await?;
    }
    tx.commit().await?;
    Ok(due)
}

#[cfg(test)]
mod retry_tests {
    use super::*;
    #[test]
    fn a_notification_marks_a_reason_that_goes_on() {
        let long = "가".repeat(121);
        assert_eq!(notice_reason(&long), format!("{}…", "가".repeat(120)));
        assert_eq!(notice_reason(&long[..360]), "가".repeat(120));
        assert_eq!(notice_reason("짧은 이유입니다."), "짧은 이유입니다.");
        let output = "서버 blog.example.com의 대상 이름 blog-app의 주소를 찾지 못했습니다. 대상이 켜져 있는지 확인하세요.";
        assert_eq!(notice_reason(&format!("{NOT_APPLIED}{output}")), format!("{NOT_APPLIED}{output}"));
        // Only the first line is shown: a second one is cut as well, an empty rest is not.
        assert_eq!(notice_reason("nginx: [emerg] a\r\nnginx: b"), "nginx: [emerg] a…");
        assert_eq!(notice_reason("nginx: [emerg] a\n \n"), "nginx: [emerg] a");
        assert_eq!(notice_reason(""), "");
        let hint = "인증기관이 이 도메인의 DNS 레코드를 찾지 못했습니다.";
        let start = "ACME 주문 상태가 유효하지 않습니다: Invalid. 인증기관이 알려 준 이유 — a.test: dns — NXDOMAIN";
        assert_eq!(notice_reason(&format!("{start} {hint}")), format!("{hint} {start}"));
        assert_eq!(notice_reason(&format!("a.test: dns — NX {hint}; b.test: dns — NX {hint}")), format!("{hint} a.test: dns — NX; b.test: dns — NX"));
        let long = notice_reason(&format!("{start} {} {hint}", "looking up A for a.test ".repeat(9).trim_end()));
        assert!(long.starts_with(&format!("{hint} ACME ")) && long.ends_with('…') && long.chars().count() == 121);
    }
    #[test]
    fn retry_classification_keeps_deterministic_errors_fatal() {
        let actor = serde_json::from_value::<Actor>(json!("not-an-actor")).unwrap_err();
        assert!(!transient_database_error(&actor.into()));
        assert!(!transient_database_error(
            &deadpool_postgres::PoolError::NoRuntimeSpecified.into()
        ));
        assert!(transient_database_error(
            &deadpool_postgres::PoolError::Timeout(deadpool_postgres::TimeoutType::Wait).into()
        ));
    }
    #[test]
    fn retry_gaps_grow_and_cap_at_sixty_seconds() {
        let actual: Vec<_> = (0..9).map(|n| retry_delay(n).as_secs()).collect();
        assert_eq!(actual, [1, 2, 4, 8, 16, 32, 60, 60, 60]);
    }
}

#[cfg(test)]
#[path = "../../tests/auth_support/mod.rs"]
mod fixtures;

#[cfg(test)]
mod renewal_notice_tests {
    use super::*;
    use crate::certificates::service;

    // The queue itself has only short refusals today, so the long reason is handed over directly.
    #[tokio::test]
    #[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
    async fn a_renewal_that_could_not_start_announces_the_start_of_its_reason() {
        let t = fixtures::test_db().await;
        let input = service::parse_input(&json!({"domains":["example.com"],"email":"admin@example.com"})).unwrap();
        let actor = Actor { via: None, id: None, label: Some("test".into()), ip: None };
        let id = service::create(&t.state, &input, &actor).await.unwrap();
        t.client.execute("UPDATE certificate_jobs SET state='succeeded',payload_enc='' WHERE certificate_id=$1", &[&id]).await.unwrap();
        t.client.execute("UPDATE certificates SET status='issued',expires_at=now()+interval '10 days',last_attempt_at=NULL WHERE id=$1", &[&id]).await.unwrap();
        let reason = "가".repeat(121);
        assert!(record_renewal_error(&t.state, &id, "example.com", None, &reason).await.unwrap());
        let row = t.client.query_one("SELECT body,data->>'error' FROM notifications WHERE type='cert.renew_failed'", &[]).await.unwrap();
        assert_eq!(row.get::<_, String>(0), format!("example.com — {}…", "가".repeat(120)));
        assert_eq!(row.get::<_, String>(1), reason, "the record keeps all of it");
    }
}

#[cfg(test)]
mod replacement_tests {
    use super::*;
    use crate::certificates::{service, store};

    fn person() -> Actor {
        Actor { via: None, id: None, label: Some("test".into()), ip: None }
    }
    async fn upload(t: &fixtures::TestDb) -> String {
        let pair = rcgen::generate_simple_self_signed(vec!["example.test".into()]).unwrap();
        let input = service::CertificatePemInput { cert_pem: pair.cert.pem(), key_pem: pair.signing_key.serialize_pem() };
        service::import(&t.state, &input, &person()).await.unwrap()
    }

    #[tokio::test]
    #[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
    async fn a_late_answer_changes_nothing_after_a_second_replacement() {
        let mut t = fixtures::test_db().await;
        let id = upload(&t).await;
        let tx = t.client.transaction().await.unwrap();
        let cert = store::get(&tx, &id, true).await.unwrap();
        let first = store::open_deployment(&tx, &t.state, &cert, &cert.names(), &person(), None).await.unwrap();
        assert_eq!(store::close_deployment(&tx, &id).await.unwrap(), None);
        let second = store::open_deployment(&tx, &t.state, &cert, &cert.names(), &person(), None).await.unwrap();
        for applied in [Applied { error: Some("late".into()), used: false }, Applied { error: None, used: true }] {
            settle(&tx, &first, &id, &applied).await.unwrap();
        }
        let states = tx.query("SELECT id,state,deploy_pending,error FROM certificate_jobs WHERE certificate_id=$1 ORDER BY deploy_pending", &[&id]).await.unwrap();
        let states = states.iter().map(|row| (row.get::<_, String>(0), row.get::<_, String>(1), row.get::<_, bool>(2), row.get::<_, Option<String>>(3))).collect::<Vec<_>>();
        assert_eq!(states, [(first, "cancelled".to_owned(), false, None::<String>), (second, "cleanup".to_owned(), true, None)]);
        assert_eq!(store::get(&tx, &id, false).await.unwrap().last_error, None);
        assert_eq!(tx.query_one("SELECT count(*) FROM notifications", &[]).await.unwrap().get::<_, i64>(0), 0);
    }

    /// A rollback holds the table of the certificates and then writes servers, whose foreign key
    /// needs the row of the certificate. Whoever waits for the table must not keep that row.
    #[tokio::test]
    #[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
    async fn whoever_waits_for_a_rollback_lets_its_servers_refer_to_the_certificate() {
        for (who, waits_at) in [
            ("settle", "UPDATE certificates SET last_error"),
            ("replace", "UPDATE certificates SET domains"),
            ("cancel", "UPDATE certificates SET status"),
            ("stop of a TXT order", "UPDATE certificates SET status"),
            ("remove", "LOCK TABLE certificates"),
        ] {
            let t = fixtures::test_db().await;
            let id = upload(&t).await;
            let job = {
                let mut db = t.state.db.get().await.unwrap();
                let tx = db.transaction().await.unwrap();
                let cert = store::get(&*tx, &id, false).await.unwrap();
                let job = store::open_deployment(&*tx, &t.state, &cert, &cert.names(), &person(), None).await.unwrap();
                tx.commit().await.unwrap();
                job
            };
            if who == "stop of a TXT order" {
                // No job: the order waits for its TXT record.
                t.client.batch_execute(r#"UPDATE certificate_jobs SET state='succeeded',deploy_pending=false;
                    UPDATE certificates SET source='acme',challenge_type='dns-01',dns_order='{"jobId":"begin","records":[]}'"#).await.unwrap();
            }
            let mut connection = t.state.db.get().await.unwrap();
            let rollback = connection.transaction().await.unwrap();
            rollback.batch_execute("LOCK TABLE certificates IN SHARE MODE").await.unwrap();
            let pid: i32 = rollback.query_one("SELECT pg_backend_pid()", &[]).await.unwrap().get(0);
            let (state, certificate) = (t.state.clone(), id.clone());
            let task = tokio::spawn(async move {
                match who {
                    "settle" => {
                        let mut db = state.db.get().await.unwrap();
                        let tx = db.transaction().await.unwrap();
                        settle(&tx, &job, &certificate, &Applied { error: Some("refused".into()), used: false }).await.unwrap();
                        tx.commit().await.unwrap();
                    }
                    "replace" => {
                        let pair = rcgen::generate_simple_self_signed(vec!["example.test".into()]).unwrap();
                        let input = service::CertificatePemInput { cert_pem: pair.cert.pem(), key_pem: pair.signing_key.serialize_pem() };
                        service::replace(&state, &certificate, &input, &person()).await.unwrap();
                    }
                    "cancel" => service::cancel(&state, &certificate, &person()).await.unwrap(),
                    "stop of a TXT order" => {
                        let target = service::stop_target("order", "job:begin");
                        service::stop_observed(&state, &certificate, &person(), &target).await.unwrap();
                    }
                    _ => {
                        let error = service::remove(&state, &certificate, &person()).await.unwrap_err();
                        assert_eq!(error.message, "서버에 연결된 인증서는 삭제할 수 없습니다.");
                    }
                }
            });
            assert!(waits_behind(&t, pid, waits_at).await, "{who} waits for the table");
            // The lock of the foreign key. NOWAIT: a deadlock could also end the other side.
            rollback.query_one("SELECT id FROM certificates WHERE id=$1 FOR KEY SHARE NOWAIT", &[&id]).await
                .unwrap_or_else(|error| panic!("{who} keeps the certificate: {error}"));
            rollback.execute("INSERT INTO nginx_servers(id,server_name,certificate_id) VALUES('s','example.test',$1)", &[&id]).await.unwrap();
            rollback.commit().await.unwrap();
            tokio::time::timeout(Duration::from_secs(30), task).await.expect(who).expect(who);
        }
    }

    /// Whether a statement with this text comes to wait for the connection `pid`.
    async fn waits_behind(t: &fixtures::TestDb, pid: i32, statement: &str) -> bool {
        for _ in 0..500 {
            let waiting: bool = t.client.query_one("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid)) AND strpos(query,$2)>0)", &[&pid, &statement]).await.unwrap().get(0);
            if waiting {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        false
    }

    /// The worker leaves the row of a save to its request for 6 minutes. A save that had to wait for a
    /// running apply first still has all of them.
    #[tokio::test]
    #[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
    async fn a_save_that_waited_for_an_apply_keeps_its_six_minutes() {
        let t = fixtures::test_db().await;
        let id = upload(&t).await;
        // The answer of the deployment moves the time again, so it is kept as the row is written.
        // `now()` is the begin of the transaction that waited.
        t.client.batch_execute("CREATE TABLE opened(ahead float8);
            CREATE FUNCTION keep_opened() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO opened VALUES(extract(epoch FROM NEW.updated_at-now())); RETURN NULL; END $$;
            CREATE TRIGGER keep_opened AFTER INSERT ON certificate_jobs FOR EACH ROW EXECUTE FUNCTION keep_opened()").await.unwrap();
        let mut connection = t.state.db.get().await.unwrap();
        let apply = connection.transaction().await.unwrap();
        apply.batch_execute("LOCK TABLE certificates IN SHARE MODE").await.unwrap();
        let pid: i32 = apply.query_one("SELECT pg_backend_pid()", &[]).await.unwrap().get(0);
        let state = t.state.clone();
        let save = tokio::spawn(async move {
            let pair = rcgen::generate_simple_self_signed(vec!["example.test".into()]).unwrap();
            let input = service::CertificatePemInput { cert_pem: pair.cert.pem(), key_pem: pair.signing_key.serialize_pem() };
            service::replace(&state, &id, &input, &person()).await.unwrap();
        });
        assert!(waits_behind(&t, pid, "UPDATE certificates SET domains").await, "the save waits for the table");
        tokio::time::sleep(Duration::from_secs(2)).await;
        apply.commit().await.unwrap();
        tokio::time::timeout(Duration::from_secs(30), save).await.expect("the save ends").unwrap();
        let ahead: f64 = t.client.query_one("SELECT ahead FROM opened", &[]).await.unwrap().get(0);
        assert!(ahead >= 6.0 * 60.0 + 2.0 && ahead < 7.0 * 60.0, "{ahead}");
    }

    /// Seconds from now until `updated_at`, by the id of the job.
    async fn times(t: &fixtures::TestDb) -> std::collections::BTreeMap<String, f64> {
        t.client.query("SELECT id,extract(epoch FROM updated_at-now())::float8 FROM certificate_jobs", &[]).await.unwrap()
            .into_iter().map(|row| (row.get(0), row.get(1))).collect()
    }
    /// One job per case: id, state, deploy_pending, error, minutes until `updated_at`.
    async fn waiting_jobs(t: &fixtures::TestDb) {
        for (id, state, pending, error, minutes) in [
            ("refused-again", "cleanup", true, Some("refused"), 15.0),
            ("refused-once", "cleanup", true, Some("refused"), 0.0),
            ("due", "cleanup", true, Some("refused"), -5.0),
            ("running", "cleanup", true, None, 6.0),
            ("clock-set-back", "cleanup", true, Some("refused"), 18.0),
            ("cleanup-only", "cleanup", false, Some("cloudflare"), 15.0),
            ("closed", "failed", false, Some("refused"), 15.0),
        ] {
            t.client.execute("INSERT INTO certificate_jobs(id,certificate_id,kind,mode,state,deploy_pending,payload_enc,actor,error,updated_at) VALUES($1,$1,'http','renew',$2,$3,'','{}',$4,now()+$5::float8*interval '1 minute')", &[&id, &state, &pending, &error, &minutes]).await.unwrap();
        }
    }

    #[tokio::test]
    #[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
    async fn an_apply_makes_a_refused_deployment_due_and_leaves_the_others() {
        let t = fixtures::test_db().await;
        waiting_jobs(&t).await;
        assert_eq!(retry_refused(&t.state, true).await.unwrap(), 3);
        let times = times(&t).await;
        // The worker takes what is older than 30 seconds.
        for id in ["refused-again", "refused-once"] {
            assert!(times[id] < -30.0 && times[id] > -120.0, "{id}: {times:?}");
        }
        for (id, minutes) in [("due", -5.0), ("running", 6.0), ("clock-set-back", 18.0), ("cleanup-only", 15.0), ("closed", 15.0)] {
            assert!((times[id] - minutes * 60.0).abs() < 60.0 && (id != "due" || times[id] < -299.0), "{id}: {times:?}");
        }
        // The worker need not reach the end of its idle wait.
        tokio::time::timeout(Duration::from_secs(1), t.state.runtime.certificate_jobs.wake.notified()).await.expect("the worker is woken");
    }

    #[tokio::test]
    #[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
    async fn a_start_tries_a_refused_deployment_after_the_pause_of_a_first_failure() {
        let t = fixtures::test_db().await;
        waiting_jobs(&t).await;
        // This one is due already and would be taken while the test looks.
        t.client.execute("DELETE FROM certificate_jobs WHERE id='due'", &[]).await.unwrap();
        let worker = start(t.state.clone()).await.unwrap();
        let times = times(&t).await;
        worker.shutdown().await.unwrap();
        for id in ["refused-again", "refused-once"] {
            assert!(times[id] <= 0.0 && times[id] > -25.0, "{id}: {times:?}");
        }
        assert!(times["running"] > 5.0 * 60.0 && times["clock-set-back"] > 17.0 * 60.0, "{times:?}");
    }

    /// Someone who settles or replaces keeps the job for a moment. The apply has its answer, and the
    /// other certificate that waits does not wait for that one.
    #[tokio::test]
    #[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
    async fn a_locked_deployment_does_not_hold_the_apply() {
        let mut t = fixtures::test_db().await;
        waiting_jobs(&t).await;
        t.client.execute("UPDATE certificate_jobs SET updated_at=now()+interval '14 minutes' WHERE id='refused-once'", &[]).await.unwrap();
        let held = t.client.transaction().await.unwrap();
        held.query_one("SELECT id FROM certificate_jobs WHERE id='refused-again' FOR UPDATE", &[]).await.unwrap();
        let result = tokio::time::timeout(Duration::from_secs(10), retry_refused(&t.state, true)).await.expect("no wait for the job");
        // `refused-once` and `due`.
        assert_eq!(result.unwrap(), 2);
        held.rollback().await.unwrap();
        let times = times(&t).await;
        assert!(times["refused-again"] > 14.0 * 60.0, "{times:?}");
        assert!(times["refused-once"] < -30.0 && times["refused-once"] > -120.0, "{times:?}");
    }

    #[tokio::test]
    #[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
    async fn an_uploaded_certificate_never_starts_an_order() {
        let mut t = fixtures::test_db().await;
        let id = upload(&t).await;
        let tx = t.client.transaction().await.unwrap();
        let cert = store::get(&tx, &id, true).await.unwrap();
        let error = service::queue_locked(&tx, &t.state, &cert, &person(), "renew", Default::default()).await.unwrap_err();
        assert_eq!(error.message, "현재 상태에서는 발급을 시작할 수 없습니다.");
    }
}

// Titles of the certificate notices. The render test of the mails (`notifications/mail.rs`) draws these.
pub(crate) const DNS_AWAITING_TITLE: &str = "DNS TXT 레코드를 등록한 뒤 검증을 제출하세요.";
pub(crate) const RENEWAL_NOT_STARTED_TITLE: &str = "인증서 자동 갱신을 시작하지 못했습니다.";
/// Issued or renewed, but nginx refused it; a cancelled job is not applied again. The page of the
/// certificate has the same sentences (`afterIssueTitles`, `certificate-vm.ts`).
pub(crate) fn apply_failed_title(renew: bool, retry: bool) -> &'static str {
    match (renew, retry) {
        (true, true) => "인증서를 갱신했지만 nginx 적용에 실패했습니다. 다시 적용합니다.",
        (true, false) => "인증서를 갱신했지만 nginx 적용에 실패했습니다.",
        (false, true) => "인증서를 발급했지만 nginx 적용에 실패했습니다. 다시 적용합니다.",
        (false, false) => "인증서를 발급했지만 nginx 적용에 실패했습니다.",
    }
}
/// An uploaded certificate that was replaced. Its deployment is never cancelled, so a failure is
/// always tried again.
fn replaced_title(applied: bool) -> &'static str {
    if applied {
        "교체한 인증서를 nginx에 적용했습니다."
    } else {
        "교체한 인증서를 nginx에 적용하지 못했습니다. 다시 적용합니다."
    }
}
/// The title of the notice at the end of an issue or a renewal. A cancelled one sends no notice.
/// `ended`: the certificate had expired when the renewal failed, so nothing goes on being used.
pub(crate) fn result_title(renew: bool, issued: bool, ended: bool) -> &'static str {
    match (renew, issued) {
        (true, true) => "인증서 갱신이 완료되었습니다.",
        (false, true) => "인증서 발급이 완료되었습니다.",
        (true, false) if ended => "인증서 갱신에 실패했습니다. 인증서가 만료됐습니다.",
        (true, false) => "인증서 갱신에 실패했습니다. 지금 인증서는 그대로 쓰입니다.",
        (false, false) => "인증서 발급에 실패했습니다.",
    }
}

#[cfg(test)]
mod issuance_feedback_tests {
    use super::*;

    #[test]
    fn the_notice_names_the_issue_or_the_renewal() {
        // Only a failed renewal speaks of the certificate in use, so only it changes after the end.
        for ended in [false, true] {
            assert_eq!(result_title(false, false, ended), "인증서 발급에 실패했습니다.");
            assert_eq!(result_title(false, true, ended), "인증서 발급이 완료되었습니다.");
            assert_eq!(result_title(true, true, ended), "인증서 갱신이 완료되었습니다.");
        }
        assert_eq!(result_title(true, false, false), "인증서 갱신에 실패했습니다. 지금 인증서는 그대로 쓰입니다.");
        assert_eq!(result_title(true, false, true), "인증서 갱신에 실패했습니다. 인증서가 만료됐습니다.");
    }

    #[test]
    fn the_notice_of_a_refused_apply_names_the_issue_or_the_renewal() {
        assert_eq!(apply_failed_title(false, true), "인증서를 발급했지만 nginx 적용에 실패했습니다. 다시 적용합니다.");
        assert_eq!(apply_failed_title(false, false), "인증서를 발급했지만 nginx 적용에 실패했습니다.");
        assert_eq!(apply_failed_title(true, true), "인증서를 갱신했지만 nginx 적용에 실패했습니다. 다시 적용합니다.");
        assert_eq!(apply_failed_title(true, false), "인증서를 갱신했지만 nginx 적용에 실패했습니다.");
    }

    #[test]
    fn failed_issue_entry_has_the_same_reason_and_keys() {
        let reason = "ACME 주문 상태가 유효하지 않습니다: Invalid. 인증기관이 알려 준 이유 — example.test: dns — NXDOMAIN 인증기관이 이 도메인의 DNS 레코드를 찾지 못했습니다.";
        let generic = "인증서 발급이 중단되었거나 실패했습니다.";
        let entries = finish_issue_entry(generic, Some(reason), false);
        let entry = &entries[0];
        assert_eq!(entries.as_array().unwrap().len(), 1);
        assert_eq!(entry.as_object().unwrap().len(), 3);
        assert!(chrono::DateTime::parse_from_rfc3339(entry["at"].as_str().unwrap()).is_ok());
        assert_eq!(entry["level"], "error");
        assert_eq!(entry["msg"], reason);
        assert_eq!(finish_issue_entry(generic, Some(CANCELLED), true)[0]["msg"], generic);
    }

    #[test]
    fn issuance_lines_cover_start_success_failure_and_dns_wait() {
        let payload = JobPayload {
            dns_check: Default::default(),
            directory: "https://reader:directory-secret@ca.example.test/directory?q=directory-secret".into(),
            account_key: "private-test-key".into(),
            email: "account@example.test".into(),
            domains: vec!["example.test".into(), "www.example.test".into()],
            dns_token: Some("provider-test-token".into()),
            dns_order: Some(json!({"records":[{"recordValue":"dns-test-value"}]})),
        };
        let id = "cert-123";
        let names = &payload.domains;
        let start = issuance_line(id, names, IssuanceEvent::Start {
            mode: "renew", staging: true, directory: &payload.directory,
        });
        assert_eq!(start, "[certificates] issuance started: id=cert-123 names=example.test, www.example.test mode=renewal ca=staging directory_host=ca.example.test");
        assert!(issuance_line(id, names, IssuanceEvent::Start {
            mode: "initial", staging: false, directory: &payload.directory,
        }).ends_with("mode=initial ca=production directory_host=ca.example.test"));
        let expiry = chrono::DateTime::parse_from_rfc3339("2027-02-26T00:00:00Z").unwrap().to_utc();
        assert_eq!(issuance_line(id, names, IssuanceEvent::Success(expiry)),
            "[certificates] issuance succeeded: id=cert-123 names=example.test, www.example.test expires=2027-02-26T00:00:00+00:00");
        assert_eq!(issuance_line(id, names, IssuanceEvent::DnsWait),
            "[certificates] issuance waiting for DNS TXT records: id=cert-123 names=example.test, www.example.test");

        let trace = IssuanceTrace {
            order_url: Some("https://ca.example.test/order/123?token=order-test-token".into()),
            secrets: vec!["challenge-test-token".into(), "challenge-test-token.thumbprint".into(), "eab-test-value".into()],
            ..IssuanceTrace::default()
        };
        let reason = issuance_reason(&payload, &trace, "dns — NXDOMAIN\naccount@example.test\tchallenge-test-token.thumbprint challenge-test-token eab-test-value private-test-key provider-test-token dns-test-value");
        let failure = issuance_line(id, names, IssuanceEvent::Failure {
            reason: &reason, order_url: trace.order_url.as_deref(),
        });
        assert_eq!(failure, format!("[certificates] issuance failed: id=cert-123 names=example.test, www.example.test reason={reason} order_url=https://ca.example.test/order/123"));
        assert!(reason.starts_with("dns — NXDOMAIN "));
        assert_eq!(failure.lines().count(), 1);
        for secret in ["account@example.test", "challenge-test-token", "thumbprint", "eab-test-value",
            "private-test-key", "provider-test-token", "dns-test-value", "order-test-token"] {
            assert!(!failure.contains(secret), "leaked {secret}");
        }
        let failure = issuance_line(id, names, IssuanceEvent::Failure { reason: RESTARTED, order_url: None });
        assert!(failure.ends_with(RESTARTED));
    }
}
