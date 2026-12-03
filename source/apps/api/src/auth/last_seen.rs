use std::io::Write as _;
use std::time::Duration;

use deadpool_postgres::Client;
use tokio::time::{Instant, timeout_at};

use crate::state::AppState;

use super::{login::AuthorizedUser, principal, session};

pub(super) fn login_user(user: &AuthorizedUser) -> Option<&str> {
    let required = principal::requires_two_factor(user.requires_2fa, user.external_login, user.totp_enabled);
    unrestricted(required, user.totp_enabled, user.mfa_verified).then_some(user.id.as_str())
}

pub(super) fn unrestricted(required: bool, enrolled: bool, verified: bool) -> bool {
    !required || (enrolled && verified)
}

pub(super) fn refresh_bucket_changed(claims: &session::Claims, now: i64) -> bool {
    claims.get("iat").and_then(serde_json::Value::as_f64).is_some_and(|iat| {
        now / session::RENEW_BELOW_SECS > iat as i64 / session::RENEW_BELOW_SECS
    })
}

// A cancelled request can drop this future while a transaction is still open.
struct Unconfirmed(Option<Client>);

impl Drop for Unconfirmed {
    fn drop(&mut self) {
        if let Some(client) = self.0.take() {
            drop(Client::take(client));
        }
    }
}

fn log_skipped() {
    let _ = writeln!(std::io::stderr(), "[auth] last_seen_write_skipped");
}

pub(super) async fn record(state: &AppState, held: Option<Client>, user_id: Option<&str>) {
    let Some(user_id) = user_id else { return };
    let start = Instant::now();
    let Some(client) = (match held {
        Some(client) => Some(client),
        None => timeout_at(start + Duration::from_millis(100), state.db.get())
            .await.ok().and_then(Result::ok),
    }) else {
        log_skipped();
        return;
    };
    let mut checked_out = Unconfirmed(Some(client));
    let client = checked_out.0.as_ref().unwrap();
    let outcome = timeout_at(start + Duration::from_millis(1500), async {
        let written = async {
            client.batch_execute("BEGIN; SET LOCAL lock_timeout = '500ms'; SET LOCAL statement_timeout = '1s'").await?;
            client.execute(
                "UPDATE users SET last_seen_at = now() WHERE id = $1 AND (last_seen_at IS NULL OR last_seen_at < now())",
                &[&user_id],
            ).await?;
            client.batch_execute("COMMIT").await
        }.await.is_ok();
        (written, written || client.batch_execute("ROLLBACK").await.is_ok())
    }).await;
    if matches!(outcome, Ok((_, true))) {
        // Returning a confirmed idle connection also preserves the pool's statement cache.
        drop(checked_out.0.take());
    }
    if !matches!(outcome, Ok((true, true))) {
        log_skipped();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refresh_bucket_crosses_in_tail_even_when_the_cookie_is_only_one_hour_old() {
        let boundary = 100 * session::RENEW_BELOW_SECS;
        let claims = |iat: i64| session::Claims::from_iter([("iat".into(), iat.into())]);
        assert!(!refresh_bucket_changed(&claims(boundary - 3600), boundary - 60));
        assert!(refresh_bucket_changed(&claims(boundary - 3600), boundary));
        assert!(!refresh_bucket_changed(&claims(boundary), boundary + 60));
    }
}
