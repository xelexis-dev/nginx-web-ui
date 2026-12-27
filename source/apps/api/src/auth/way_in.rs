//! Who can still sign in: the one definition for every change that can take a way in away
//! (unlinking, switching a provider off or deleting it, demoting, disabling or deleting an admin).
//!
//! A way in is a password, or a link to a usable provider: enabled, with a client secret that
//! opens (the login screen leaves the others out). A passkey is none: signing in with one is
//! refused without a password. Tokens, open sessions and backup codes start no session.
//!
//! Lock the user rows first and call these afterwards: a statement of its own sees what the
//! lock waited for, the locking query does not. Whoever takes a way in from somebody holds that
//! person's row, so the answer stays true until the transaction ends.

use tokio_postgres::{Error, Transaction};

use crate::crypto::SecretBox;

/// Ids of the providers somebody can sign in with now.
pub async fn usable_providers(tx: &Transaction<'_>, secrets: &SecretBox) -> Result<Vec<String>, Error> {
    let rows = tx.query("SELECT id, client_secret_enc FROM oauth_providers WHERE enabled", &[]).await?;
    Ok(rows
        .iter()
        .filter(|row| secrets.open(Some(row.get::<_, &str>("client_secret_enc"))).is_some())
        .map(|row| row.get("id"))
        .collect())
}

/// Those of `users` who have a password or a link to one of `providers`.
pub async fn with_way_in(tx: &Transaction<'_>, users: &[String], providers: &[String]) -> Result<Vec<String>, Error> {
    let rows = tx
        .query(
            "SELECT id FROM users u WHERE id = ANY($1) AND (password_hash IS NOT NULL \
             OR EXISTS (SELECT 1 FROM oauth_accounts a WHERE a.user_id = u.id AND a.provider_id = ANY($2)))",
            &[&users, &providers],
        )
        .await?;
    Ok(rows.iter().map(|row| row.get("id")).collect())
}
