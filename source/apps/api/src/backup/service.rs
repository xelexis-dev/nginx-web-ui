use std::{fs::File, time::Duration};

use anyhow::{Context, Result, ensure};
use chrono::{DateTime, Local, NaiveDate, NaiveDateTime, NaiveTime, TimeDelta, Utc};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    time::{Instant, timeout},
};
use tokio_postgres::{Client, GenericClient, IsolationLevel};
use uuid::Uuid;

use super::{
    DEADLINE, Runtime, acquire_db_lock, audit, code,
    files::{self, Archive, Directory, Kind, Lock},
    format::{DUMP_CHUNK, Header, Reader, Writer},
    keys, snapshot,
};

const DB_STARTUP_GRACE: Duration = Duration::from_secs(30);

pub(super) fn required_space(last_size: Option<u64>) -> u64 {
    (64 * 1024 * 1024).max(last_size.unwrap_or_default().saturating_mul(2))
}

fn location() -> Result<Directory> {
    Directory::active().context("backup_location_unavailable")
}

pub(super) async fn operation<T>(future: impl Future<Output = Result<T>>) -> Result<T> {
    timeout(DEADLINE, future).await.context("backup_timeout")?
}

pub async fn verify_archive(file: File, key: Option<&[u8; 32]>) -> Result<Reader<File>> {
    verify_archive_to(file, key, None).await.context("verify_failed")
}

pub(super) async fn verify_archive_to(file: File, key: Option<&[u8; 32]>, mut output: Option<&mut File>) -> Result<Reader<File>> {
    let mut reader = Reader::new(file, key).context("verify_failed")?;
    if key.is_some() {
        let mut restore = snapshot::restore_reader()
            .spawn()
            .context("verify_failed")?;
        let mut input = restore.stdin.take().context("verify_failed")?;
        while let Some(chunk) = reader.next_dump()? {
            input.write_all(&chunk).await.context("verify_failed")?;
            if let Some(output) = output.as_mut() {
                std::io::Write::write_all(output, &chunk).context("verify_failed")?;
            }
        }
        drop(input);
        ensure!(restore.wait().await?.success(), "verify_failed");
    } else {
        reader.next_dump().context("verify_failed")?;
    }
    Ok(reader)
}

struct Run<'a> {
    id: Uuid,
    kind: Kind,
    label: Option<&'a str>,
    actor: Option<&'a str>,
}

async fn write_archive(
    runtime: &Runtime,
    db: &mut Client,
    lock: &Lock,
    run: &Run<'_>,
    created: DateTime<Utc>,
) -> Result<(Archive, serde_json::Value)> {
    let existing = lock.scan().context("backup_location_unavailable")?;
    let required = required_space(existing.first().map(|a| a.header.size_bytes));
    lock.available(required)?;
    let (key_id, key) = keys::current(db, &runtime.secrets).await?;
    let header = Header {
        archive_id: run.id,
        key_id,
        created_at: created,
        size_bytes: 0,
    };
    let name = files::name(&header, run.kind);
    let partial = lock.partial(&name)?;
    let mut writer = Writer::new(partial.file.try_clone()?, header, &key)?;
    let tx = db
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()
        .await?;
    let snapshot_id: String = tx
        .query_one("SELECT pg_export_snapshot()", &[])
        .await?
        .get(0);
    let manifest = snapshot::manifest(&tx, &runtime.config, &runtime.secrets).await?;
    let broken: u64 = manifest.sealed_broken_counts.values().sum();
    let mut command = snapshot::dump(&runtime.pg, &snapshot_id)?;
    let mut dump = command.command.spawn()?;
    let mut output = dump.stdout.take().context("backup_failed")?;
    let mut restore = snapshot::restore_reader().spawn()?;
    let mut sink = restore.stdin.take().context("verify_failed")?;
    let mut buffer = vec![0; DUMP_CHUNK];
    let mut dump_size = 0;
    loop {
        let mut size = 0;
        while size < buffer.len() {
            let count = output.read(&mut buffer[size..]).await?;
            if count == 0 {
                break;
            }
            size += count;
        }
        if size == 0 {
            break;
        }
        sink.write_all(&buffer[..size])
            .await
            .context("verify_failed")?;
        writer.dump_chunk(&mut buffer[..size])?;
        dump_size += size as u64;
        lock.available(0)?;
    }
    drop(sink);
    ensure!(dump.wait().await?.success(), "backup_failed");
    ensure!(restore.wait().await?.success(), "verify_failed");
    tx.commit().await?;
    let details = manifest.archive_details();
    let (file, header, digest) = writer.finish(&runtime.data_key, manifest)?;
    file.sync_all()?;
    lock.available(0)?;
    let check = verify_archive(file, Some(&key)).await?;
    ensure!(check.digest == Some(digest), "verify_failed");
    partial.publish()?;
    let peak_temp = header.size_bytes + command.passfile_bytes;
    eprintln!(
        "[backup] archive verified: {}, dump_bytes={dump_size}, ciphertext_bytes={}, peak_temp_bytes={peak_temp}, sealed_broken={broken}",
        run.id, header.size_bytes
    );
    Ok((Archive { name, header, kind: run.kind }, details))
}

pub(super) async fn create(
    runtime: &Runtime,
    db: &mut Client,
    lock: &Lock,
    kind: Kind,
    label: Option<&str>,
    actor: Option<&str>,
) -> Result<Archive> {
    ensure!(
        label.is_none_or(|s| s.chars().count() <= 80 && !s.chars().any(char::is_control)),
        "backup_label_invalid"
    );
    let run = Run {
        id: Uuid::new_v4(),
        kind,
        label,
        actor,
    };
    let created = Utc::now();
    let tx = db.transaction().await?;
    tx.execute(
        "INSERT INTO backup_catalog(id,kind,created_at,result,label) VALUES($1,$2,$3,'running',$4)",
        &[&run.id, &run.kind.as_str(), &created, &run.label],
    )
    .await?;
    audit(&tx, run.actor, "backup.create", run.id, None).await?;
    tx.commit().await?;
    let outcome = operation(write_archive(runtime, db, lock, &run, created)).await;
    save_outcome(db, &run, &outcome).await?;
    if let Err(error) = &outcome {
        eprintln!("[backup] create failed: {} {}", run.id, code(error));
        if notice(db).await.is_err() {
            eprintln!("[backup] notification write failed");
        }
    }
    let (archive, _) = outcome?;
    if prune(db, lock, kind == Kind::Cli).await.is_err() {
        eprintln!("[backup] prune failed");
    }
    Ok(archive)
}

async fn save_outcome(db: &mut Client, run: &Run<'_>, outcome: &Result<(Archive, serde_json::Value)>) -> Result<()> {
    let tx = db.transaction().await?;
    let result = outcome.as_ref().map_or_else(code, |_| "verified");
    if let Ok((archive, _)) = outcome {
        let size = i64::try_from(archive.header.size_bytes)?;
        tx.execute("UPDATE backup_catalog SET file_name=$2,key_id=$3,size_bytes=$4,verified_at=now(),result=$5 WHERE id=$1",
            &[&run.id, &archive.name, &archive.header.key_id, &size, &result]).await?;
        tx.execute(
            "UPDATE backup_settings SET last_success_at=now(),last_result=$1",
            &[&result],
        )
        .await?;
    } else {
        tx.execute(
            "UPDATE backup_catalog SET result=$2 WHERE id=$1",
            &[&run.id, &result],
        )
        .await?;
        tx.execute("UPDATE backup_settings SET last_result=$1", &[&result])
            .await?;
    }
    let action = if outcome.is_ok() {
        "backup.complete"
    } else {
        "backup.fail"
    };
    audit(
        &tx,
        run.actor,
        action,
        run.id,
        Some(serde_json::json!({"result": result, "details": outcome.as_ref().ok().map(|(_, details)| details)})),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

// Files published under the root lock are the authority for deletion protection.
fn protected(archives: &[Archive], target: &Archive) -> bool {
    delete_protection(archives, target).is_some()
}

fn delete_protection(archives: &[Archive], target: &Archive) -> Option<&'static str> {
    if archives.first().is_some_and(|file| file.header.archive_id == target.header.archive_id) {
        Some("newest")
    } else if archives.iter().filter(|file| file.kind == Kind::Scheduled).take(3)
        .any(|file| file.header.archive_id == target.header.archive_id)
    {
        Some("scheduled")
    } else {
        None
    }
}

#[derive(Debug)]
struct DeleteProtected(&'static str);

impl std::fmt::Display for DeleteProtected {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("backup_delete_protected")
    }
}

impl std::error::Error for DeleteProtected {}

async fn remove(
    db: &impl GenericClient,
    lock: &Lock,
    file: &Archive,
    actor: Option<&str>,
    action: &str,
    via_cli: bool,
) -> Result<()> {
    audit(db, actor, action, file.header.archive_id, None).await?;
    lock.remove(file, via_cli)?;
    db.execute(
        "UPDATE backup_catalog SET file_name=NULL,result='deleted' WHERE id=$1 AND NOT historical",
        &[&file.header.archive_id],
    )
    .await?;
    Ok(())
}

pub(super) async fn delete(
    db: &Client,
    lock: &Lock,
    name: &str,
    actor: Option<&str>,
    requested: bool,
) -> Result<()> {
    let archives = lock.scan().context("backup_location_unavailable")?;
    let target = archives
        .iter()
        .find(|a| a.name == name)
        .context("backup_not_found")?;
    if requested {
        if let Some(reason) = delete_protection(&archives, target) {
            return Err(DeleteProtected(reason).into());
        }
        lock.charge_delete(Utc::now())?;
    }
    remove(db, lock, target, actor, "backup.delete", !requested).await
}

fn prune_candidates(archives: &[Archive], keep: usize) -> impl Iterator<Item = &Archive> {
    archives
        .iter()
        .filter(|file| file.kind == Kind::Scheduled)
        .skip(keep)
        .filter(|file| !protected(archives, file))
}

async fn prune(db: &Client, lock: &Lock, via_cli: bool) -> Result<()> {
    let keep: i32 = db
        .query_one("SELECT keep_scheduled FROM backup_settings", &[])
        .await?
        .get(0);
    let archives = lock.scan()?;
    for file in prune_candidates(&archives, keep.clamp(3, 90) as usize) {
        remove(db, lock, file, None, "backup.prune", via_cli).await?;
    }
    Ok(())
}

#[derive(Debug)]
struct Schedule {
    enabled: bool,
    enabled_at: Option<DateTime<Utc>>,
    local_time: NaiveTime,
    day: Option<NaiveDate>,
    failures: i32,
    retry_at: Option<DateTime<Utc>>,
}

impl Schedule {
    async fn read(db: &Client) -> Result<Self> {
        let row = db.query_one(
            "SELECT enabled,enabled_at,local_time,scheduled_day,scheduled_failures,retry_at FROM backup_settings",
            &[],
        ).await?;
        Ok(Self {
            enabled: row.get(0),
            enabled_at: row.get(1),
            local_time: row.get(2),
            day: row.get(3),
            failures: row.get(4),
            retry_at: row.get(5),
        })
    }

    fn due(&self, now: DateTime<Utc>, local: NaiveDateTime) -> Option<(NaiveDate, i32)> {
        if !self.enabled {
            return None;
        }
        let date = if local.time() >= self.local_time {
            local.date()
        } else {
            local.date().pred_opt()?
        };
        let due_at = date.and_time(self.local_time);
        if self.day.is_some_and(|day| day > date)
            || self
                .enabled_at
                .is_some_and(|enabled| enabled.with_timezone(&Local).naive_local() > due_at)
        {
            return None;
        }
        if self.day == Some(date) {
            self.retry_at
                .filter(|retry| *retry <= now)
                .map(|_| (date, self.failures))
        } else {
            Some((date, 0))
        }
    }

    async fn record(db: &Client, date: NaiveDate, previous: i32, passed: bool) -> Result<()> {
        let next = (!passed).then(|| retry_at(Utc::now(), previous)).flatten();
        let attempts = if passed { 0 } else { (previous + 1).min(3) };
        db.execute(
            "UPDATE backup_settings SET scheduled_day=$1,scheduled_failures=$2,retry_at=$3",
            &[&date, &attempts, &next],
        )
        .await?;
        Ok(())
    }
}

fn retry_at(now: DateTime<Utc>, previous: i32) -> Option<DateTime<Utc>> {
    [15, 60, 240]
        .get(previous as usize)
        .map(|minutes| now + TimeDelta::minutes(*minutes))
}

async fn notice(db: &mut Client) -> Result<()> {
    // The notification row supplies the title and body for the bell, mail and webhook.
    // Updating the throttle and inserting it are one transaction, separate from the outcome.
    let tx = db.transaction().await?;
    let Some(row) = tx.query_opt("WITH eligible AS (
        UPDATE backup_settings SET last_notice_at=now()
        WHERE (last_notice_at IS NULL OR last_notice_at<=now()-interval '24 hours')
          AND (last_result IS DISTINCT FROM 'verified' AND last_result IS NOT NULL
               OR enabled AND coalesce(greatest(last_success_at,enabled_at),now())<=now()-interval '48 hours')
        RETURNING enabled,last_success_at,last_result,
          enabled AND coalesce(greatest(last_success_at,enabled_at),now())<=now()-interval '48 hours' AS stale
    ), message AS (
        SELECT eligible.*, failure.at, failure.kind::text AS kind, CASE last_result
          WHEN 'backup_disk_full' THEN '저장 공간이 부족합니다.'
          WHEN 'backup_location_unavailable' THEN '백업 저장 위치를 사용할 수 없습니다.'
          WHEN 'backup_db_unavailable' THEN '데이터베이스에 연결하지 못했습니다.'
          WHEN 'backup_data_key_unavailable' THEN '데이터 키를 열 수 없습니다.'
          WHEN 'backup_pg_unsupported' THEN '이 PostgreSQL 버전은 백업을 지원하지 않습니다.'
          WHEN 'backup_timeout' THEN '백업을 마칠 시간이 지났습니다.'
          WHEN 'backup_interrupted' THEN '백업 도중 서버가 중지됐습니다.'
          WHEN 'verify_failed' THEN '만든 백업을 확인하지 못했습니다.'
          WHEN 'verified' THEN NULL
          ELSE CASE WHEN last_result IS NOT NULL THEN '백업을 만들지 못했습니다.' END
        END AS reason
        FROM eligible LEFT JOIN LATERAL (
          SELECT at, kind FROM (
            SELECT created_at AS at,kind FROM backup_catalog
              WHERE result=eligible.last_result AND NOT historical
            UNION ALL
            SELECT started_at AS at,'manual' FROM backup_requests
              WHERE kind='create' AND result=eligible.last_result AND started_at IS NOT NULL
            UNION ALL
            SELECT created_at AS at,'scheduled' FROM audit_logs WHERE action='backup.schedule.unavailable'
              AND eligible.last_result='backup_location_unavailable'
          ) AS attempts ORDER BY at DESC LIMIT 1
        ) AS failure ON NOT eligible.stale
    ) SELECT stale,enabled,last_success_at,at,kind,reason FROM message", &[]).await? else {
        return Ok(());
    };
    let stale: bool = row.get("stale");
    let (severity, title) = if stale {
        ("warning", "48시간 넘게 백업에 성공하지 못했습니다")
    } else {
        ("error", "백업에 실패했습니다")
    };
    tx.execute("INSERT INTO notifications(id,type,severity,title,body,link,data)
        VALUES($1,'system.backup_failed',$2::text::notification_severity,$3,$4,'/admin/backups',jsonb_build_object('stale',$5::boolean))",
        &[&Uuid::new_v4().to_string(), &severity, &title,
          &notice_body(stale, row.get("enabled"), row.get("last_success_at"), row.get("at"), row.get("kind"), row.get("reason")), &stale]).await?;
    tx.commit().await?;
    Ok(())
}

/// Times stand as on the screens and in the mails: the installation's zone and its offset.
fn notice_body(
    stale: bool,
    enabled: bool,
    last_success_at: Option<DateTime<Utc>>,
    failed_at: Option<DateTime<Utc>>,
    kind: Option<&str>,
    reason: Option<&str>,
) -> String {
    let shown = |at: DateTime<Utc>| crate::notifications::mail::iso_display(&at.to_rfc3339());
    if stale {
        let last = last_success_at.map_or_else(
            || "아직 성공한 백업이 없습니다.".to_owned(),
            |at| format!("마지막 성공 {}.", shown(at)),
        );
        return match reason {
            Some(reason) => format!("{last} 마지막 실패 이유: {reason}"),
            // Read only after the last success: an older failure may still be in the list.
            None => format!("{last} {}실패 기록은 없습니다. 관리자가 백업 화면에서 예약을 확인하세요.", if last_success_at.is_some() { "그 뒤 " } else { "" }),
        };
    }
    let what = match kind {
        Some("scheduled") => Some("예약 백업"),
        Some("cli") => Some("서버 명령 백업"),
        Some("manual") => Some("수동 백업"),
        _ => None,
    };
    let start = failed_at
        .zip(what)
        .map(|(at, what)| format!("{} {what} — ", shown(at)))
        .unwrap_or_default();
    let again = if enabled && kind == Some("scheduled") { " 다시 시도합니다." } else { "" };
    format!("{start}{}{again}", reason.unwrap_or_default())
}

async fn reconcile(db: &Client, archives: Vec<Archive>) -> Result<()> {
    for archive in archives {
        let header = &archive.header;
        let size = i64::try_from(header.size_bytes)?;
        db.execute("INSERT INTO backup_catalog(id,file_name,kind,key_id,size_bytes,created_at,verified_at,result)
            VALUES($1,$2,$3,$4,$5,$6,$6,'verified')
            ON CONFLICT(id) DO UPDATE SET file_name=$2,key_id=$4,size_bytes=$5,verified_at=$6,result='verified'
            WHERE NOT backup_catalog.historical AND backup_catalog.result='running'",
            &[&header.archive_id, &archive.name, &archive.kind.as_str(), &header.key_id, &size, &header.created_at]).await?;
    }
    db.execute("WITH interrupted AS (
        UPDATE backup_catalog SET result='backup_interrupted' WHERE result='running' AND NOT historical RETURNING id
    ) UPDATE backup_settings SET last_result='backup_interrupted' WHERE EXISTS(SELECT 1 FROM interrupted)", &[]).await?;
    db.execute(
        "UPDATE backup_requests SET finished_at=now(),result='backup_interrupted'
        WHERE started_at IS NOT NULL AND finished_at IS NULL",
        &[],
    )
    .await?;
    Ok(())
}

async fn tick(runtime: &Runtime, first: &mut bool, db: &mut Client) -> Result<()> {
    let mut dir = location().and_then(Directory::try_lock);
    if let Err(error) = &dir {
        if code(error) == "backup_busy" {
            return Ok(());
        }
    }
    acquire_db_lock(db).await?;
    let interrupted: bool = db.query_one("SELECT EXISTS(SELECT 1 FROM backup_catalog WHERE result='running' AND NOT historical)
        OR EXISTS(SELECT 1 FROM backup_requests WHERE started_at IS NOT NULL AND finished_at IS NULL)", &[]).await?.get(0);
    if (*first || interrupted)
        && let Ok(lock) = &dir
    {
        match lock.scan() {
            Ok(archives) => {
                reconcile(db, archives).await?;
                *first = false;
            }
            Err(error) => dir = Err(error.context("backup_location_unavailable")),
        }
    }
    if let Ok(lock) = &dir {
        let current: bool = db
            .query_one(
                "SELECT EXISTS(SELECT 1 FROM backup_keys WHERE is_current)",
                &[],
            )
            .await?
            .get(0);
        if !current {
            // Check the managed files before setting up the first key.
            lock.scan()?;
            keys::current(db, &runtime.secrets).await?;
        }
    }
    if let Some(row) = db.query_opt("UPDATE backup_requests SET started_at=now() WHERE id=(
        SELECT id FROM backup_requests WHERE started_at IS NULL AND finished_at IS NULL ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING id,kind,actor_id,argument", &[]).await? {
        let id: Uuid = row.get(0);
        let kind: String = row.get(1);
        let actor: Option<String> = row.get(2);
        let argument: Option<String> = row.get(3);
        let outcome = match &dir {
            Ok(lock) => request(runtime, db, lock, &kind, actor.as_deref(), argument.as_deref()).await,
            Err(_) => Err(anyhow::anyhow!("backup_location_unavailable")),
        };
        let result = finish_request(db, id, &kind, actor.as_deref(), outcome).await?;
        if kind == "create" && result == "backup_location_unavailable" {
            db.execute("UPDATE backup_settings SET last_result=$1", &[&result]).await?;
        }
    }
    let now = Utc::now();
    if let Some((date, previous)) = Schedule::read(db)
        .await?
        .due(now, now.with_timezone(&Local).naive_local())
    {
        let outcome = match &dir {
            Ok(lock) => create(runtime, db, lock, Kind::Scheduled, None, None).await,
            Err(_) => {
                let tx = db.transaction().await?;
                tx.execute(
                    "UPDATE backup_settings SET last_result='backup_location_unavailable'",
                    &[],
                )
                .await?;
                audit(&tx, None, "backup.schedule.unavailable", Uuid::new_v4(), None).await?;
                tx.commit().await?;
                Err(anyhow::anyhow!("backup_location_unavailable"))
            }
        };
        Schedule::record(db, date, previous, outcome.is_ok()).await?;
    }
    if notice(db).await.is_err() {
        eprintln!("[backup] notification write failed");
    }
    Ok(())
}

async fn finish_request(
    db: &mut Client,
    id: Uuid,
    kind: &str,
    actor: Option<&str>,
    outcome: Result<Option<Uuid>>,
) -> Result<&'static str> {
    let result = outcome.as_ref().map_or_else(code, |_| "ok");
    let retry_at = outcome.as_ref().err()
        .and_then(|error| error.downcast_ref::<files::DeleteRateLimited>()).map(|error| error.0);
    let outcome_tx = db.transaction().await?;
    if let Some(retry_at) = retry_at {
        audit(&outcome_tx, actor, "backup.delete.rate_limited", id, Some(serde_json::json!({"retryAt":retry_at}))).await?;
    }
    if let Some(protected) = outcome.as_ref().err().and_then(|error| error.downcast_ref::<DeleteProtected>()) {
        audit(&outcome_tx, actor, "backup.delete.protected", id, Some(serde_json::json!({"protection":protected.0}))).await?;
    }
    let output_id = outcome.ok().flatten();
    if let Some(key_id) = output_id.filter(|_| kind == "key_rotate") {
        audit(&outcome_tx, actor, "backup.key.rotate.complete", id, Some(serde_json::json!({"keyId":key_id}))).await?;
    }
    let archive_id = output_id.filter(|_| kind == "create");
    outcome_tx.execute("UPDATE backup_requests SET finished_at=now(),result=$2,archive_id=$3 WHERE id=$1",
        &[&id, &result, &archive_id]).await?;
    outcome_tx.commit().await?;
    Ok(result)
}

async fn request(
    runtime: &Runtime,
    db: &mut Client,
    lock: &Lock,
    kind: &str,
    actor: Option<&str>,
    argument: Option<&str>,
) -> Result<Option<Uuid>> {
    match kind {
        "create" => {
            return Ok(Some(
                create(runtime, db, lock, Kind::Manual, argument, actor)
                    .await?
                    .header
                    .archive_id,
            ));
        }
        "delete" => {
            delete(
                db,
                lock,
                argument.context("backup_file_invalid")?,
                actor,
                true,
            )
            .await?
        }
        "key_rotate" => {
            return Ok(Some(keys::rotate(db, &runtime.secrets, actor).await?));
        }
        "key_retire" => {
            keys::retire(
                db,
                lock,
                argument
                    .context("backup_key_missing")?
                    .parse()
                    .context("backup_key_missing")?,
                actor,
            )
            .await?
        }
        _ => anyhow::bail!("usage"),
    }
    Ok(None)
}

async fn with_tick_connection(
    pg: &tokio_postgres::Config,
    startup_deadline: &mut Option<Instant>,
    work: impl AsyncFnOnce(&mut Client) -> Result<()>,
) -> Result<()> {
    let (mut db, connection) = match pg.connect(tokio_postgres::NoTls).await {
        Ok(connection) => connection,
        Err(_) if startup_deadline.is_some_and(|deadline| Instant::now() < deadline) => {
            return Ok(());
        }
        Err(error) => return Err(error).context("backup_db_unavailable"),
    };
    *startup_deadline = None;
    let mut driver = tokio::spawn(connection);
    let outcome = work(&mut db).await;
    // Let the driver drain outstanding responses and send PostgreSQL Terminate.
    drop(db);
    let closed = timeout(Duration::from_secs(5), &mut driver).await;
    if closed.is_err() {
        driver.abort();
    }
    outcome?;
    closed.context("backup database close timed out")??.context("close backup database connection")?;
    Ok(())
}

pub async fn run_service() -> Result<()> {
    let runtime = Runtime::load().map_err(|error| anyhow::anyhow!(code(&error)))?;
    crate::runtime_boot::notify_ready()?;
    let mut first = true;
    let mut startup_deadline = Some(Instant::now() + DB_STARTUP_GRACE);
    loop {
        if let Err(error) = with_tick_connection(&runtime.pg, &mut startup_deadline, async |db| {
            tick(&runtime, &mut first, db).await
        })
        .await
        {
            eprintln!("[backup] service tick failed: {}", code(&error));
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}

pub(super) fn lock() -> Result<Lock> {
    location()?.try_lock()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::{TcpListener, TcpSocket};

    #[tokio::test(start_paused = true)]
    async fn unavailable_database_becomes_a_tick_error_after_startup_grace() {
        let socket = TcpSocket::new_v4().unwrap();
        socket.bind("127.0.0.1:0".parse().unwrap()).unwrap();
        let mut pg = tokio_postgres::Config::new();
        pg.host("127.0.0.1").port(socket.local_addr().unwrap().port()).user("fixture");
        let mut startup = Some(Instant::now() + DB_STARTUP_GRACE);

        with_tick_connection(&pg, &mut startup, async |_| panic!("database is unavailable"))
            .await
            .unwrap();
        tokio::time::advance(DB_STARTUP_GRACE).await;
        let error = with_tick_connection(&pg, &mut startup, async |_| panic!("database is unavailable"))
            .await
            .unwrap_err();
        assert_eq!(code(&error), "backup_db_unavailable");
    }

    #[tokio::test]
    async fn backup_tick_sends_terminate_even_when_work_fails() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut pg = tokio_postgres::Config::new();
        pg.host("127.0.0.1").port(listener.local_addr().unwrap().port()).user("fixture")
            .ssl_mode(tokio_postgres::config::SslMode::Disable);
        let postgres = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let length = socket.read_u32().await.unwrap() as usize;
            socket.read_exact(&mut vec![0; length - 4]).await.unwrap();
            // AuthenticationOk and ReadyForQuery (idle).
            socket.write_all(b"R\0\0\0\x08\0\0\0\0Z\0\0\0\x05I").await.unwrap();
            let mut terminate = [0; 5];
            socket.read_exact(&mut terminate).await.unwrap();
            assert_eq!(&terminate, b"X\0\0\0\x04");
        });
        let mut startup = Some(Instant::now() + DB_STARTUP_GRACE);

        let error = with_tick_connection(&pg, &mut startup, async |_| anyhow::bail!("failed tick"))
            .await
            .unwrap_err();
        assert_eq!(error.to_string(), "failed tick");
        timeout(Duration::from_secs(5), postgres).await.unwrap().unwrap();
        assert!(startup.is_none());
    }

    #[test]
    fn date_is_caught_up_once_and_retry_backoff_is_bounded() {
        let now = DateTime::parse_from_rfc3339("2026-11-29T01:00:00Z")
            .unwrap()
            .to_utc();
        let local = now.naive_utc();
        let mut schedule = Schedule {
            enabled: false,
            enabled_at: None,
            local_time: NaiveTime::from_hms_opt(3, 0, 0).unwrap(),
            day: None,
            failures: 0,
            retry_at: None,
        };
        assert_eq!(schedule.due(now, local), None);
        schedule.enabled = true;
        let yesterday = local.date().pred_opt().unwrap();
        assert_eq!(schedule.due(now, local), Some((yesterday, 0)));
        schedule.day = Some(yesterday);
        assert_eq!(schedule.due(now, local), None);
        for (index, minutes) in [15, 60, 240].into_iter().enumerate() {
            schedule.failures = index as i32 + 1;
            let retry = retry_at(now, index as i32).unwrap();
            assert_eq!(retry - now, TimeDelta::minutes(minutes));
            schedule.retry_at = Some(retry);
            assert_eq!(schedule.due(now, local), None);
            assert_eq!(
                schedule.due(retry, local),
                Some((yesterday, schedule.failures))
            );
        }
        assert!(retry_at(now, 3).is_none());
    }

    #[test]
    fn protection_ignores_the_catalog_and_pruning_only_removes_old_scheduled() {
        let archives = [
            Kind::Manual,
            Kind::Scheduled,
            Kind::Scheduled,
            Kind::Scheduled,
            Kind::Cli,
            Kind::Scheduled,
        ]
        .into_iter()
        .enumerate()
        .map(|(index, kind)| Archive {
            name: index.to_string(),
            kind,
            header: Header {
                archive_id: Uuid::new_v4(),
                key_id: Uuid::new_v4(),
                size_bytes: 300,
                created_at: Utc::now() - TimeDelta::minutes(index as i64),
            },
        })
        .collect::<Vec<_>>();
        assert_eq!(delete_protection(&archives, &archives[0]), Some("newest"));
        assert_eq!(delete_protection(&archives, &archives[1]), Some("scheduled"));
        for archive in &archives[..4] {
            assert!(protected(&archives, archive));
        }
        assert!(!protected(&archives, &archives[4]));
        assert!(!protected(&archives, &archives[5]));
        assert_eq!(
            prune_candidates(&archives, 3)
                .map(|a| a.name.as_str())
                .collect::<Vec<_>>(),
            ["5"]
        );
        assert!(prune_candidates(&archives[1..], 0).all(|a| a.name == "5"));
    }

    use super::super::auth_support::{TestDb, UserRow, insert_user, test_db};

    async fn publish_fixture(db: &TestDb, lock: &Lock, key_id: Uuid, days_ago: i64) -> String {
        let header = Header {
            archive_id: Uuid::new_v4(),
            key_id,
            created_at: Utc::now() - TimeDelta::days(days_ago),
            size_bytes: 0,
        };
        let leaf = files::name(&header, Kind::Scheduled);
        let partial = lock.partial(&leaf).unwrap();
        let manifest = snapshot::manifest(&db.client, &db.state.config, &db.state.secrets)
            .await.unwrap();
        let mut writer = Writer::new(partial.file.try_clone().unwrap(), header, &[13; 32]).unwrap();
        let mut dump = *b"fixture";
        writer.dump_chunk(&mut dump).unwrap();
        writer.finish(&[17; 32], manifest).unwrap();
        partial.publish().unwrap();
        leaf
    }

    #[tokio::test]
    #[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
    async fn rotation_status_uses_the_completed_request_key_after_another_rotation() {
        let mut db = test_db().await;
        insert_user(
            &db.client,
            UserRow {
                id: "test-actor",
                email: "test-actor@example.test",
                role: "admin",
                ..Default::default()
            },
            None,
        )
        .await;
        let request_a = Uuid::new_v4();
        let request_b = Uuid::new_v4();
        for id in [request_a, request_b] {
            db.client.execute("INSERT INTO backup_requests(id,kind,actor_id,started_at) VALUES($1,'key_rotate','test-actor',now())", &[&id]).await.unwrap();
        }
        let key_a = keys::rotate(&mut db.client, &db.state.secrets, Some("test-actor")).await.unwrap();
        finish_request(&mut db.client, request_a, "key_rotate", Some("test-actor"), Ok(Some(key_a))).await.unwrap();
        let key_b = keys::rotate(&mut db.client, &db.state.secrets, Some("test-actor")).await.unwrap();
        finish_request(&mut db.client, request_b, "key_rotate", Some("test-actor"), Ok(Some(key_b))).await.unwrap();

        for (id, key) in [(request_a, key_a), (request_b, key_b)] {
            let view = super::super::routes::request_status_for_actor(&db.client, id, "test-actor").await.unwrap();
            assert_eq!(view["keyId"], key.to_string());
            assert!(view["archiveId"].is_null());
        }
        assert!(super::super::routes::request_status_for_actor(&db.client, request_a, "someone-else").await.is_err());
    }

    #[tokio::test]
    #[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
    async fn retiring_keys_requires_rotation_saved_confirmation_and_no_retained_archive() {
        let mut db = test_db().await;
        let root = tempfile::tempdir_in("/run").unwrap();
        let lock = Directory::open(&root.path().join("backups"), true).unwrap().try_lock().unwrap();
        let secrets = &db.state.secrets;
        let (initial, _) = keys::current(&mut db.client, secrets).await.unwrap();
        let tx = db.client.transaction().await.unwrap();
        keys::show(&tx, secrets, initial, None, false).await.unwrap();
        keys::confirm_saved(&tx, initial, None).await.unwrap();
        tx.commit().await.unwrap();
        assert_eq!(code(&keys::retire(&mut db.client, &lock, initial, None).await.unwrap_err()), "backup_key_current");

        let shown = keys::rotate(&mut db.client, secrets, None).await.unwrap();
        keys::rotate(&mut db.client, secrets, None).await.unwrap();
        let tx = db.client.transaction().await.unwrap();
        keys::show(&tx, secrets, shown, None, false).await.unwrap();
        tx.commit().await.unwrap();
        assert_eq!(code(&keys::retire(&mut db.client, &lock, shown, None).await.unwrap_err()), "backup_key_not_saved");

        let leaf = publish_fixture(&db, &lock, initial, 0).await;
        assert_eq!(code(&keys::retire(&mut db.client, &lock, initial, None).await.unwrap_err()), "backup_key_in_use");
        assert_eq!(keys::list(&db.client).await.unwrap().len(), 3);
        delete(&db.client, &lock, &leaf, None, false).await.unwrap();
        keys::retire(&mut db.client, &lock, initial, None).await.unwrap();
        assert!(!keys::list(&db.client).await.unwrap().iter().any(|key| key.id == initial));
    }

    async fn notices(db: &Client) -> i64 {
        db.query_one("SELECT count(*) FROM notifications WHERE type='system.backup_failed'", &[]).await.unwrap().get(0)
    }

    #[test]
    fn notice_sentences_use_the_time_of_the_installation() {
        let at = "2026-12-24T03:00:00Z".parse::<DateTime<Utc>>().unwrap();
        let shown = crate::notifications::mail::iso_display("2026-12-24T03:00:00Z");
        let reason = Some("저장 공간이 부족합니다.");
        for (body, expected) in [
            (notice_body(false, true, None, Some(at), Some("scheduled"), reason), format!("{shown} 예약 백업 — 저장 공간이 부족합니다. 다시 시도합니다.")),
            (notice_body(false, false, None, Some(at), Some("scheduled"), reason), format!("{shown} 예약 백업 — 저장 공간이 부족합니다.")),
            (notice_body(false, true, None, Some(at), Some("cli"), reason), format!("{shown} 서버 명령 백업 — 저장 공간이 부족합니다.")),
            (notice_body(false, true, None, None, None, reason), "저장 공간이 부족합니다.".into()),
            (notice_body(true, true, Some(at), None, None, reason), format!("마지막 성공 {shown}. 마지막 실패 이유: 저장 공간이 부족합니다.")),
            (notice_body(true, true, Some(at), None, None, None), format!("마지막 성공 {shown}. 그 뒤 실패 기록은 없습니다. 관리자가 백업 화면에서 예약을 확인하세요.")),
            (notice_body(true, true, None, None, None, None), "아직 성공한 백업이 없습니다. 실패 기록은 없습니다. 관리자가 백업 화면에서 예약을 확인하세요.".into()),
        ] {
            assert_eq!(body, expected);
        }
    }

    #[tokio::test]
    #[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
    async fn backup_failure_throttles_for_one_day_and_plans_subscribed_deliveries() {
        let mut db = test_db().await;
        db.client.batch_execute("UPDATE backup_settings SET enabled=true,last_result='backup_db_unavailable';
            INSERT INTO backup_catalog(id,kind,created_at,result,label)
              VALUES ('44444444-4444-4444-8444-444444444444','scheduled','2026-11-27 03:00:00+00','backup_db_unavailable','fixture-private-path');
            INSERT INTO mail_recipients(id,address,events) VALUES
              ('subscribed','backup@example.test','[\"system.backup_failed\"]'),
              ('unsubscribed','other@example.test','[\"cert.issued\"]')").await.unwrap();
        notice(&mut db.client).await.unwrap();
        notice(&mut db.client).await.unwrap();
        assert_eq!(notices(&db.client).await, 1);
        let first = db.client.query_one("SELECT title, body FROM notifications WHERE type='system.backup_failed'", &[]).await.unwrap();
        assert_eq!(first.get::<_, &str>("title"), "백업에 실패했습니다");
        assert_eq!(first.get::<_, &str>("body"),
            format!("{} 예약 백업 — 데이터베이스에 연결하지 못했습니다. 다시 시도합니다.", crate::notifications::mail::iso_display("2026-11-27T03:00:00Z")));
        db.client.batch_execute("UPDATE backup_settings SET last_notice_at=now()-interval '23 hours 59 minutes'").await.unwrap();
        notice(&mut db.client).await.unwrap();
        assert_eq!(notices(&db.client).await, 1);
        assert_eq!(crate::notifications::queue::plan(&db.state, Utc::now()).await.unwrap(), 1);
        let delivery = db.client.query_one("SELECT d.channel,d.target_id,n.type FROM notification_deliveries d
            JOIN notifications n ON n.id=d.notification_id", &[]).await.unwrap();
        assert_eq!(delivery.get::<_, String>(0), "mail");
        assert_eq!(delivery.get::<_, String>(1), "subscribed");
        assert_eq!(delivery.get::<_, String>(2), "system.backup_failed");
        db.client.batch_execute("UPDATE backup_settings SET last_notice_at=now()-interval '24 hours';
            UPDATE backup_catalog SET kind='manual' WHERE id='44444444-4444-4444-8444-444444444444'").await.unwrap();
        notice(&mut db.client).await.unwrap();
        assert_eq!(notices(&db.client).await, 2);
        let manual = db.client.query_one("SELECT body FROM notifications WHERE type='system.backup_failed' AND body LIKE '%수동 백업%'", &[]).await.unwrap();
        assert_eq!(manual.get::<_, &str>("body"),
            format!("{} 수동 백업 — 데이터베이스에 연결하지 못했습니다.", crate::notifications::mail::iso_display("2026-11-27T03:00:00Z")));
    }

    #[tokio::test]
    #[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
    async fn restored_schedule_stays_due_after_key_rotation_and_location_change() {
        let mut db = test_db().await;
        let secrets = &db.state.secrets;
        let (initial, _) = keys::current(&mut db.client, secrets).await.unwrap();
        let tx = db.client.transaction().await.unwrap();
        keys::show(&tx, secrets, initial, None, false).await.unwrap();
        keys::confirm_saved(&tx, initial, None).await.unwrap();
        let location = Directory::configured_location().unwrap();
        tx.execute("INSERT INTO app_settings(id,restore_epoch,restore_confirmed_key_id,restore_confirmed_location)
            VALUES('current',$1,$2,$3)", &[&Uuid::new_v4(),&initial,&location]).await.unwrap();
        tx.batch_execute("UPDATE backup_settings SET enabled=true").await.unwrap();
        tx.commit().await.unwrap();

        let rotated = keys::rotate(&mut db.client, secrets, None).await.unwrap();
        let tx = db.client.transaction().await.unwrap();
        keys::show(&tx, secrets, rotated, None, false).await.unwrap();
        keys::confirm_saved(&tx, rotated, None).await.unwrap();
        tx.commit().await.unwrap();

        let now = Utc::now();
        let local = now.with_timezone(&Local).naive_local();
        assert!(Schedule::read(&db.client).await.unwrap().due(now, local).is_some());
        // The confirmation came from a prior valid mount layout and the directory has since moved.
        let prior_location = if location == "internal" { "external" } else { "internal" };
        db.client.execute("UPDATE app_settings SET restore_confirmed_key_id=$1,restore_confirmed_location=$2
            WHERE id='current'", &[&rotated,&prior_location]).await.unwrap();
        db.client.batch_execute("UPDATE backup_settings SET enabled=false;
            UPDATE backup_settings SET enabled=true").await.unwrap();
        assert!(Schedule::read(&db.client).await.unwrap().due(now, local).is_some());
    }

    #[tokio::test]
    #[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
    async fn fresh_schedule_is_off_and_stale_warning_requires_enabled_for_48_hours() {
        let mut db = test_db().await;
        assert!(!Schedule::read(&db.client).await.unwrap().enabled);
        db.client.batch_execute("UPDATE backup_settings SET enabled_at=now()-interval '3 days',
            last_success_at=now()-interval '3 days',last_result='verified'").await.unwrap();
        notice(&mut db.client).await.unwrap();
        assert_eq!(notices(&db.client).await, 0);
        db.client.batch_execute("UPDATE backup_settings SET enabled=true,last_success_at=now()-interval '47 hours 59 minutes'").await.unwrap();
        notice(&mut db.client).await.unwrap();
        assert_eq!(notices(&db.client).await, 0);
        db.client.batch_execute("UPDATE backup_settings SET last_success_at=(now()-interval '48 hours'), enabled_at=(now()-interval '3 days'),
            last_result='backup_disk_full'").await.unwrap();
        notice(&mut db.client).await.unwrap();
        let data = db.client.query_one("SELECT data,title,body FROM notifications WHERE type='system.backup_failed'", &[]).await.unwrap();
        assert_eq!(data.get::<_, serde_json::Value>("data"), serde_json::json!({"stale":true}));
        assert_eq!(data.get::<_, &str>("title"), "48시간 넘게 백업에 성공하지 못했습니다");
        let body: &str = data.get("body");
        assert!(body.starts_with("마지막 성공 "));
        assert!(body.contains("마지막 실패 이유: 저장 공간이 부족합니다."));
        assert!(!body.contains("실패 기록은"));
    }

    #[tokio::test]
    #[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
    async fn stale_warning_without_a_recorded_failure_sends_an_admin_to_the_schedule() {
        let mut db = test_db().await;
        db.client.batch_execute("UPDATE backup_settings SET enabled=true").await.unwrap();
        for (last, expected) in [
            ("last_success_at='2026-01-02 01:00+00',last_result='verified'",
             format!("마지막 성공 {}. 그 뒤 실패 기록은 없습니다. 관리자가 백업 화면에서 예약을 확인하세요.", crate::notifications::mail::iso_display("2026-01-02T01:00:00Z"))),
            ("last_success_at=NULL,last_result=NULL",
             "아직 성공한 백업이 없습니다. 실패 기록은 없습니다. 관리자가 백업 화면에서 예약을 확인하세요.".to_owned()),
        ] {
            db.client.batch_execute(&format!("DELETE FROM notifications WHERE type='system.backup_failed';
                UPDATE backup_settings SET enabled_at=now()-interval '3 days',last_notice_at=NULL,{last}")).await.unwrap();
            notice(&mut db.client).await.unwrap();
            let row = db.client.query_one("SELECT title,body FROM notifications WHERE type='system.backup_failed'", &[]).await.unwrap();
            assert_eq!(row.get::<_, &str>("title"), "48시간 넘게 백업에 성공하지 못했습니다");
            assert_eq!(row.get::<_, &str>("body"), expected);
        }
    }

    #[tokio::test]
    #[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
    async fn pg15_leftover_is_excluded_and_survives_deletion_and_pruning() {
        let db = test_db().await;
        let root = tempfile::tempdir_in("/run").unwrap();
        let old = root.path().join("db/.nwui-pg15-backup/fixture");
        std::fs::create_dir_all(&old).unwrap();
        let version = old.join("PG_VERSION");
        std::fs::write(&version, b"15\n").unwrap();

        let manifest = snapshot::manifest(&db.client, &db.state.config, &db.state.secrets).await.unwrap();
        assert!(manifest.excluded.iter().any(|name| name == "pg15_leftover"));
        assert!(!manifest.captured.iter().any(|name| name.contains("pg15")));
        let app = root.path().join("app");
        std::fs::create_dir(&app).unwrap();
        let lock = Directory::open(&app.join("backups"), true).unwrap().try_lock().unwrap();
        let key_id = Uuid::new_v4();
        for age in 0..4 { publish_fixture(&db, &lock, key_id, age).await; }
        db.client.batch_execute("UPDATE backup_settings SET keep_scheduled=3").await.unwrap();
        prune(&db.client, &lock, false).await.unwrap();
        assert_eq!(lock.scan().unwrap().len(), 3);
        for requested in [true, false] {
            let error = delete(&db.client, &lock, version.to_str().unwrap(), None, requested).await.unwrap_err();
            assert_eq!(code(&error), "backup_not_found");
        }
        assert_eq!(std::fs::read(version).unwrap(), b"15\n");
        assert_eq!(std::fs::read_dir(&old).unwrap().count(), 1);
    }
}
