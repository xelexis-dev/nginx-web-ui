use anyhow::{Context, Result, ensure};
use chrono::{DateTime, Utc};
use serde::Serialize;
use tokio_postgres::{Client, GenericClient};
use uuid::Uuid;

use super::{audit, files::Lock};
use crate::crypto::SecretBox;

const KEY_LOCK: i64 = 0x4e575549_424b4b59;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyStatus {
    pub id: Uuid,
    pub current: bool,
    pub created_at: DateTime<Utc>,
    pub shown_at: Option<DateTime<Utc>>,
    pub saved_at: Option<DateTime<Utc>>,
}

pub async fn list(db: &impl GenericClient) -> Result<Vec<KeyStatus>> {
    Ok(db.query("SELECT id,is_current,created_at,shown_at,saved_at FROM backup_keys ORDER BY created_at DESC,id", &[]).await?
        .into_iter().map(|row| KeyStatus { id: row.get(0), current: row.get(1), created_at: row.get(2), shown_at: row.get(3), saved_at: row.get(4) }).collect())
}

fn unseal(secrets: &SecretBox, stored: &str) -> Result<[u8; 32]> {
    let value = secrets
        .open(Some(stored))
        .context("backup_key_unreadable")?;
    let mut key = [0; 32];
    hex::decode_to_slice(value, &mut key).map_err(|_| anyhow::anyhow!("backup_key_unreadable"))?;
    Ok(key)
}

pub async fn lookup(db: &impl GenericClient, secrets: &SecretBox, id: Uuid) -> Result<[u8; 32]> {
    let row = db
        .query_opt("SELECT sealed_key FROM backup_keys WHERE id=$1", &[&id])
        .await?
        .context("backup_key_missing")?;
    unseal(secrets, row.get(0))
}

async fn add(db: &impl GenericClient, secrets: &SecretBox) -> Result<(Uuid, [u8; 32])> {
    let mut key = [0; 32];
    getrandom::fill(&mut key).map_err(|_| anyhow::anyhow!("backup_key_generation_failed"))?;
    let id = Uuid::new_v4();
    let sealed = secrets.seal(&hex::encode(key))?;
    db.execute(
        "INSERT INTO backup_keys(id,sealed_key,is_current) VALUES($1,$2,true)",
        &[&id, &sealed],
    )
    .await?;
    Ok((id, key))
}

pub async fn current(db: &mut Client, secrets: &SecretBox) -> Result<(Uuid, [u8; 32])> {
    let tx = db.transaction().await?;
    tx.execute("SELECT pg_advisory_xact_lock($1)", &[&KEY_LOCK])
        .await?;
    let result = if let Some(row) = tx
        .query_opt(
            "SELECT id,sealed_key FROM backup_keys WHERE is_current",
            &[],
        )
        .await?
    {
        (row.get(0), unseal(secrets, row.get(1))?)
    } else {
        add(&tx, secrets).await?
    };
    tx.commit().await?;
    Ok(result)
}

pub async fn rotate(db: &mut Client, secrets: &SecretBox, actor: Option<&str>) -> Result<Uuid> {
    let tx = db.transaction().await?;
    tx.execute("SELECT pg_advisory_xact_lock($1)", &[&KEY_LOCK])
        .await?;
    tx.execute(
        "UPDATE backup_keys SET is_current=false WHERE is_current",
        &[],
    )
    .await?;
    let (id, _) = add(&tx, secrets).await?;
    audit(&tx, actor, "backup.key.rotate", id, None).await?;
    tx.commit().await?;
    Ok(id)
}

pub async fn retire(db: &mut Client, lock: &Lock, id: Uuid, actor: Option<&str>) -> Result<()> {
    let tx = db.transaction().await?;
    tx.execute("SELECT pg_advisory_xact_lock($1)", &[&KEY_LOCK])
        .await?;
    let row = tx
        .query_opt(
            "SELECT is_current,saved_at IS NOT NULL FROM backup_keys WHERE id=$1 FOR UPDATE",
            &[&id],
        )
        .await?
        .context("backup_key_missing")?;
    ensure!(!row.get::<_, bool>(0), "backup_key_current");
    ensure!(row.get::<_, bool>(1), "backup_key_not_saved");
    ensure!(!lock.uses_key(id)?, "backup_key_in_use");
    tx.execute("DELETE FROM backup_keys WHERE id=$1", &[&id])
        .await?;
    audit(&tx, actor, "backup.key.retire", id, None).await?;
    tx.commit().await?;
    Ok(())
}

/// Caller commits this transaction before revealing the returned material. E3 must
/// consume its operation allowance and audit in the same transaction.
pub async fn show(
    tx: &tokio_postgres::Transaction<'_>,
    secrets: &SecretBox,
    id: Uuid,
    actor: Option<&str>,
    download: bool,
) -> Result<[u8; 32]> {
    let row = tx
        .query_opt(
            "UPDATE backup_keys SET shown_at=now() WHERE id=$1 RETURNING sealed_key",
            &[&id],
        )
        .await?
        .context("backup_key_missing")?;
    let key = unseal(secrets, row.get(0))?;
    let action = if download {
        "backup.key.download"
    } else {
        "backup.key.export"
    };
    audit(tx, actor, action, id, None).await?;
    Ok(key)
}

pub async fn confirm_saved(
    tx: &tokio_postgres::Transaction<'_>,
    id: Uuid,
    actor: Option<&str>,
) -> Result<()> {
    let confirmed = tx.execute("UPDATE backup_keys SET saved_at=COALESCE(saved_at,now()) WHERE id=$1 AND shown_at IS NOT NULL", &[&id]).await?;
    ensure!(confirmed == 1, "backup_key_not_shown");
    audit(tx, actor, "backup.key.confirm_saved", id, None).await?;
    Ok(())
}

pub fn export_text(id: Uuid, key: &[u8; 32]) -> String {
    format!("{id}:{}\n", hex::encode(key))
}

pub fn parse_export(text: &str, expected: Uuid) -> Result<[u8; 32]> {
    let (id, raw) = text.trim().split_once(':').context("key_mismatch")?;
    ensure!(id.parse::<Uuid>().ok() == Some(expected), "key_mismatch");
    let mut key = [0; 32];
    hex::decode_to_slice(raw, &mut key).map_err(|_| anyhow::anyhow!("key_mismatch"))?;
    Ok(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_identifies_exactly_one_key() {
        let id = Uuid::new_v4();
        let key = [13; 32];
        let document = export_text(id, &key);
        assert_eq!(parse_export(&document, id).unwrap(), key);
        assert!(parse_export(&document, Uuid::new_v4()).is_err());
        assert!(parse_export(&format!("{document}extra"), id).is_err());
    }
}
