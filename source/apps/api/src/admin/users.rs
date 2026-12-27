//! User administration and approval queue (`apps/web/app/admin/users/actions.ts`,
//! `admin/pending/actions.ts`, the list/detail/pending pages).
//!
//! Same rules and messages as TS, with these fixes (no data loss):
//! - **Last active admin**: TS checked the admin count and then acted, so two concurrent
//!   demotions/disables/deletes of the last two admins could leave none. Here the target row and
//!   every approved, enabled admin row are locked in id order (`FOR UPDATE`) in the same transaction as the
//!   change, so the guard and the act are one step.
//! - `session_version = session_version + 1` in SQL (TS wrote `before + 1` from a stale read).
//! - Approve is one conditional `UPDATE … WHERE NOT approved` (TS read, then wrote).
//! - Reject only applies to accounts still awaiting approval. TS disabled any id it was given —
//!   including an active admin or the caller — without revoking sessions or the last-admin guard.
//!
//! Views never contain the password hash; login methods are `hasPassword` + provider names.

use std::collections::BTreeMap;

use serde::Serialize;
use serde_json::{Value, json};
use tokio_postgres::error::SqlState;

use super::{AdminError, AdminResult, ApiErrorCode, field, unavailable};
use crate::auth::audit::{self, AuditEntry};
use crate::auth::password::validate_password;
use crate::auth::principal::{SessionPrincipal, UserPrincipal};
use crate::auth::rbac::{Action, can, parse_role, role_str};
use crate::auth::setup::email_error;
use crate::auth::way_in;
use crate::contracts::Role;
use crate::crypto::{SecretBox, js_trim};
use crate::request_context::RequestContext;
use crate::state::AppState;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserListItem {
    pub id: String,
    /// The account email, else the first verified linked identity's email (OAuth-only accounts).
    pub email: Option<String>,
    pub display_name: Option<String>,
    pub role: Role,
    pub enabled: bool,
    pub approved: bool,
    pub has_password: bool,
    /// Linked OAuth provider names, in link order.
    pub providers: Vec<String>,
    pub created_at: String,
    pub last_seen_at: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserDetail {
    pub id: String,
    pub email: Option<String>,
    pub display_name: Option<String>,
    pub role: Role,
    pub enabled: bool,
    pub approved: bool,
    pub has_password: bool,
    pub totp_enabled: bool,
    pub created_at: String,
    pub last_seen_at: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingUser {
    pub id: String,
    pub email: Option<String>,
    pub display_name: Option<String>,
    pub provider: Option<String>,
    pub created_at: String,
}

/// The names the pending list shows for a person.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingName {
    pub email: Option<String>,
    pub display_name: Option<String>,
}

/// What an approval or a rejection did. Only `Approved` and `Rejected` may be told as a success.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PendingOutcome {
    Approved { role: Role, user: PendingName },
    Rejected { user: PendingName },
    /// Gone, or somebody else already decided the same or the opposite.
    Unchanged,
}

#[derive(Clone, Copy, Debug)]
pub struct NewUser<'a> {
    pub email: &'a str,
    pub password: &'a str,
    pub confirm_password: &'a str,
    pub role: &'a str,
}

fn iso(at: chrono::DateTime<chrono::Utc>) -> String {
    at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn role_of(row: &tokio_postgres::Row) -> AdminResult<Role> {
    parse_role(row.get("role")).ok_or(AdminError::Api(ApiErrorCode::Internal))
}

async fn client(state: &AppState) -> AdminResult<deadpool_postgres::Object> {
    state.db.get().await.map_err(unavailable)
}

pub async fn list(state: &AppState) -> AdminResult<Vec<UserListItem>> {
    let client = client(state).await?;
    let users = client
        .query(
            "SELECT id, email, role::text AS role, enabled, approved, password_hash IS NOT NULL AS has_password, created_at, last_seen_at \
             FROM users ORDER BY created_at, id",
            &[],
        )
        .await
        .map_err(unavailable)?;
    let links = client
        .query(
            "SELECT a.user_id, COALESCE(p.name, a.provider_id) AS provider, a.display_name, CASE WHEN a.email_verified THEN a.email END AS email \
             FROM oauth_accounts a LEFT JOIN oauth_providers p ON p.id = a.provider_id \
             ORDER BY a.linked_at, a.provider_id, a.subject",
            &[],
        )
        .await
        .map_err(unavailable)?;
    users
        .iter()
        .map(|u| {
            let id: String = u.get("id");
            let mine: Vec<&tokio_postgres::Row> = links.iter().filter(|l| l.get::<_, &str>("user_id") == id).collect();
            // TS `??=` over the links: the first non-null value wins.
            let first = |column: &str| mine.iter().find_map(|l| l.get::<_, Option<String>>(column));
            Ok(UserListItem {
                email: u.get::<_, Option<String>>("email").or_else(|| first("email")),
                display_name: first("display_name"),
                role: role_of(u)?,
                enabled: u.get("enabled"),
                approved: u.get("approved"),
                has_password: u.get("has_password"),
                providers: mine.iter().map(|l| l.get("provider")).collect(),
                created_at: iso(u.get("created_at")),
                last_seen_at: u.get::<_, Option<_>>("last_seen_at").map(iso),
                id,
            })
        })
        .collect()
}

pub async fn detail(state: &AppState, id: &str) -> AdminResult<UserDetail> {
    let row = client(state)
        .await?
        .query_opt(
            "SELECT u.id, COALESCE(u.email, ( \
                 SELECT a.email FROM oauth_accounts a \
                 WHERE a.user_id = u.id AND a.email_verified AND a.email IS NOT NULL \
                 ORDER BY a.linked_at, a.provider_id, a.subject LIMIT 1 \
             )) AS email, ( \
                 SELECT a.display_name FROM oauth_accounts a \
                 WHERE a.user_id = u.id AND a.display_name IS NOT NULL \
                 ORDER BY a.linked_at, a.provider_id, a.subject LIMIT 1 \
             ) AS display_name, \
             u.role::text AS role, u.enabled, u.approved, u.password_hash IS NOT NULL AS has_password, \
             u.totp_enabled, u.created_at, u.last_seen_at FROM users u WHERE u.id = $1",
            &[&id],
        )
        .await
        .map_err(unavailable)?
        .ok_or(AdminError::NotFound)?;
    Ok(UserDetail {
        id: row.get("id"),
        email: row.get("email"),
        display_name: row.get("display_name"),
        role: role_of(&row)?,
        enabled: row.get("enabled"),
        approved: row.get("approved"),
        has_password: row.get("has_password"),
        totp_enabled: row.get("totp_enabled"),
        created_at: iso(row.get("created_at")),
        last_seen_at: row.get::<_, Option<_>>("last_seen_at").map(iso),
    })
}

/// `l` is the first linked login of `u`: it names an account that has no email of its own.
const FIRST_LOGIN: &str = "LEFT JOIN LATERAL ( \
     SELECT COALESCE(p.name, a.provider_id) AS provider, a.display_name, CASE WHEN a.email_verified THEN a.email END AS email \
     FROM oauth_accounts a LEFT JOIN oauth_providers p ON p.id = a.provider_id \
     WHERE a.user_id = u.id ORDER BY a.linked_at, a.provider_id, a.subject LIMIT 1 \
 ) l ON true";

/// Reads `u.email`, `l.display_name` and `l.email AS link_email` of a `FIRST_LOGIN` query.
fn pending_name(row: &tokio_postgres::Row) -> PendingName {
    PendingName {
        email: row.get::<_, Option<String>>("email").or_else(|| row.get("link_email")),
        display_name: row.get("display_name"),
    }
}

async fn read_pending_name(tx: &tokio_postgres::Transaction<'_>, id: &str) -> AdminResult<PendingName> {
    let sql = format!("SELECT u.email, l.display_name, l.email AS link_email FROM users u {FIRST_LOGIN} WHERE u.id = $1");
    Ok(pending_name(&tx.query_one(&sql, &[&id]).await.map_err(unavailable)?))
}

/// Awaiting approval and not rejected (`approved = false AND enabled`), oldest first.
pub async fn pending(state: &AppState) -> AdminResult<Vec<PendingUser>> {
    let rows = client(state)
        .await?
        .query(
            &format!(
                "SELECT u.id, u.email, u.created_at, l.provider, l.display_name, l.email AS link_email \
                 FROM users u {FIRST_LOGIN} WHERE NOT u.approved AND u.enabled ORDER BY u.created_at, u.id"
            ),
            &[],
        )
        .await
        .map_err(unavailable)?;
    Ok(rows
        .iter()
        .map(|r| {
            let PendingName { email, display_name } = pending_name(r);
            PendingUser {
                id: r.get("id"),
                email,
                display_name,
                provider: r.get("provider"),
                created_at: iso(r.get("created_at")),
            }
        })
        .collect())
}

fn password_errors(password: &str, confirm_password: &str) -> BTreeMap<String, String> {
    let mut errors = BTreeMap::new();
    if let Some(message) = validate_password(password) {
        errors.insert("password".to_owned(), message);
    }
    if password != confirm_password {
        errors.insert("confirmPassword".to_owned(), "비밀번호가 일치하지 않습니다.".to_owned());
    }
    errors
}

async fn write_audit(tx: &tokio_postgres::Transaction<'_>, actor: &crate::contracts::Actor, ctx: &RequestContext, action: &str, target: &str, before: Option<Value>, after: Option<Value>) -> AdminResult<()> {
    let entry = AuditEntry {
        actor_id: actor.id.clone(),
        action: action.to_owned(),
        target: Some(target.to_owned()),
        before,
        after,
        ip: ctx.ip.clone(), via: actor.via.clone(),
        ..AuditEntry::default()
    };
    audit::write(tx, &entry).await.map_err(unavailable)
}

/// Returns the new user's id.
pub async fn create(state: &AppState, actor: &SessionPrincipal, ctx: &RequestContext, input: NewUser<'_>) -> AdminResult<String> {
    let email = js_trim(input.email).to_lowercase();
    let mut errors = password_errors(input.password, input.confirm_password);
    if let Some(message) = email_error(input.email, &email) {
        errors.insert("email".to_owned(), message.to_owned());
    }
    let role = parse_role(js_trim(input.role));
    if role.is_none() {
        errors.insert("role".to_owned(), "역할을 선택하세요.".to_owned());
    }
    let Some(role) = role.filter(|_| errors.is_empty()) else { return Err(AdminError::Invalid(errors)) };

    // bcrypt before borrowing a connection.
    let password_hash = state.passwords.hash(input.password.to_owned()).await.map_err(|_| AdminError::Api(ApiErrorCode::Internal))?;
    let id = uuid::Uuid::new_v4().to_string();
    let mut client = client(state).await?;
    let tx = client.transaction().await.map_err(unavailable)?;
    let inserted = tx
        .execute(
            "INSERT INTO users (id, email, password_hash, role) VALUES ($1, $2, $3, $4::text::role)",
            &[&id, &email, &password_hash, &role_str(role)],
        )
        .await;
    if let Err(error) = inserted {
        if error.code() == Some(&SqlState::UNIQUE_VIOLATION) {
            return Err(field("email", format!("이미 사용 중인 이메일입니다: {email}")));
        }
        return Err(unavailable(error));
    }
    // Never password material in the audit row.
    write_audit(&tx, &actor.actor(ctx), ctx, "user:create", &id, None, Some(json!({"email": email, "role": role_str(role)}))).await?;
    tx.commit().await.map_err(unavailable)?;
    Ok(id)
}

struct Target {
    email: Option<String>,
    role: Role,
    enabled: bool,
    approved: bool,
}

impl Target {
    fn active_admin(&self) -> bool {
        self.role == Role::Admin && self.enabled && self.approved
    }
}

/// The active (approved, enabled) admins, as seen under the lock.
struct Admins {
    active: usize,
    /// The target is an active admin with a way in, and no other active admin has one.
    target_is_last_way_in: bool,
}

/// Locks the target row and every approved, enabled admin row, in id order (no deadlock between two
/// such transactions), and returns the target plus what the last-admin rule needs to know.
async fn lock_with_admins(tx: &tokio_postgres::Transaction<'_>, secrets: &SecretBox, id: &str) -> AdminResult<(Option<Target>, Admins)> {
    let rows = tx
        .query(
            "SELECT id, email, role::text AS role, enabled, approved FROM users \
             WHERE id = $1 OR (role = 'admin' AND enabled AND approved) ORDER BY id FOR UPDATE",
            &[&id],
        )
        .await
        .map_err(unavailable)?;
    let mut target: Option<Target> = None;
    let mut active = Vec::new();
    for row in &rows {
        let role = role_of(row)?;
        let enabled: bool = row.get("enabled");
        let approved: bool = row.get("approved");
        if role == Role::Admin && enabled && approved {
            active.push(row.get::<_, String>("id"));
        }
        if row.get::<_, &str>("id") == id {
            target = Some(Target { email: row.get("email"), role, enabled, approved });
        }
    }
    let mut target_is_last_way_in = false;
    if active.len() > 1 && target.as_ref().is_some_and(Target::active_admin) {
        let usable = way_in::usable_providers(tx, secrets).await.map_err(unavailable)?;
        let can_sign_in = way_in::with_way_in(tx, &active, &usable).await.map_err(unavailable)?;
        target_is_last_way_in = can_sign_in.len() == 1 && can_sign_in[0] == id;
    }
    Ok((target, Admins { active: active.len(), target_is_last_way_in }))
}

/// What the change takes from the admin.
#[derive(Clone, Copy)]
enum AdminLoss {
    Role,
    Deleted,
    Disabled,
}

/// The one place of the last-admin rule and its sentences: an active admin stays while no other
/// one is left, or while no other one could sign in. When the target has no way in either, only
/// the count decides, so nothing that repairs such a state is refused.
fn keep_last_admin(target: &Target, admins: &Admins, loss: AdminLoss) -> AdminResult<()> {
    if !target.active_admin() {
        return Ok(());
    }
    let message = if admins.active <= 1 {
        match loss {
            AdminLoss::Role => "마지막 남은 활성 admin의 역할은 변경할 수 없습니다.",
            AdminLoss::Deleted => "마지막 남은 활성 admin은 삭제할 수 없습니다.",
            AdminLoss::Disabled => "마지막 남은 활성 admin은 비활성화할 수 없습니다.",
        }
    } else if admins.target_is_last_way_in {
        match loss {
            AdminLoss::Role => "로그인할 수 있는 마지막 admin의 역할은 변경할 수 없습니다. 비밀번호로 로그인하는 admin을 먼저 추가하거나, 다른 admin이 쓰던 공급자를 다시 켜세요.",
            AdminLoss::Deleted => "로그인할 수 있는 마지막 admin은 삭제할 수 없습니다. 비밀번호로 로그인하는 admin을 먼저 추가하거나, 다른 admin이 쓰던 공급자를 다시 켜세요.",
            AdminLoss::Disabled => "로그인할 수 있는 마지막 admin은 비활성화할 수 없습니다. 비밀번호로 로그인하는 admin을 먼저 추가하거나, 다른 admin이 쓰던 공급자를 다시 켜세요.",
        }
    } else {
        return Ok(());
    };
    Err(AdminError::Refused(message.to_owned()))
}

fn token_user_change_denial(actor: &UserPrincipal, ctx: &RequestContext, id: &str, operation: &str, current: Role, resulting: Option<Role>) -> Option<AuditEntry> {
    if actor.is_token() && (current == Role::Admin || resulting.is_some_and(|role|
        role == Role::Admin || Action::ALL.into_iter().any(|action|can(role, action) && !actor.can(action)))) {
        let missing: Vec<_> = Action::ALL.into_iter().filter(|action|resulting.is_some_and(|role|can(role,*action)) && !actor.can(*action)).map(Action::as_str).collect();
        let reason = if current == Role::Admin { "admin_target" }
            else if resulting == Some(Role::Admin) { "admin_grant" } else { "exceeds_token" };
        return Some(AuditEntry {
            actor_id: Some(actor.user_id.clone()), action: "rbac:denied".into(), target: Some(operation.into()),
            before: Some(json!({"operation":operation,"userId":id,"role":role_str(actor.role_label()),"targetRole":role_str(current),"resultingRole":resulting.map(role_str),"missingActions":missing,"reason":reason})),
            ip: ctx.ip.clone(), via: actor.actor(ctx).via, ..Default::default()
        });
    }
    None
}

fn bad_request() -> AdminError {
    AdminError::Refused("잘못된 요청입니다.".to_owned())
}

pub async fn update_role(state: &AppState, actor: &UserPrincipal, ctx: &RequestContext, id: &str, role: &str) -> AdminResult<()> {
    let id = js_trim(id);
    if id.is_empty() {
        return Err(bad_request());
    }
    let role = parse_role(js_trim(role)).ok_or_else(|| field("role", "역할을 선택하세요."))?;
    // Changing one's own role mid-session is refused (complements the self-delete guard).
    if id == actor.user_id {
        return Err(AdminError::Refused("본인 계정의 역할은 변경할 수 없습니다.".to_owned()));
    }
    let mut client = client(state).await?;
    let tx = client.transaction().await.map_err(unavailable)?;
    let (target, admins) = lock_with_admins(&tx, &state.secrets, id).await?;
    let before = target.ok_or(AdminError::NotFound)?;
    if let Some(entry) = token_user_change_denial(actor, ctx, id, "user:update", before.role, Some(role)) {
        // Release actor/target row locks before the same-connection autocommit audit.
        if tx.rollback().await.is_ok() {
            let _ = audit::write(&**client, &entry).await;
        }
        return Err(AdminError::Forbidden);
    }
    if role != Role::Admin {
        keep_last_admin(&before, &admins, AdminLoss::Role)?;
    }
    // New sessionVersion: the target's existing sessions end on their next request.
    tx.execute(
        "UPDATE users SET role = $2::text::role, session_version = session_version + 1 WHERE id = $1",
        &[&id, &role_str(role)],
    )
    .await
    .map_err(unavailable)?;
    write_audit(&tx, &actor.actor(ctx), ctx, "user:update", id, Some(json!({"role": role_str(before.role)})), Some(json!({"role": role_str(role)}))).await?;
    tx.commit().await.map_err(unavailable)
}

pub async fn reset_password(state: &AppState, actor: &SessionPrincipal, ctx: &RequestContext, id: &str, password: &str, confirm_password: &str, authenticated_at: Option<i64>) -> AdminResult<()> {
    let id = js_trim(id);
    if id.is_empty() {
        return Err(bad_request());
    }
    if id == actor.user_id && !authenticated_at.is_some_and(|time| {
        let age = (crate::auth::principal::now_unix_ms() / 1000).saturating_sub(time);
        (-15..=600).contains(&age)
    }) {
        return Err(AdminError::Refused("최근 인증이 필요합니다. 다시 로그인해 인증한 뒤 시도하세요.".into()));
    }
    let errors = password_errors(password, confirm_password);
    if !errors.is_empty() {
        return Err(AdminError::Invalid(errors));
    }
    let has_password: bool = client(state)
        .await?
        .query_opt("SELECT password_hash IS NOT NULL FROM users WHERE id = $1", &[&id])
        .await
        .map_err(unavailable)?
        .ok_or(AdminError::NotFound)?
        .get(0);
    // Never give an OAuth-only account a password: that would bypass the provider's control.
    let oauth_only = || AdminError::Refused("외부 로그인 전용 계정이라 비밀번호를 재설정할 수 없습니다.".to_owned());
    if !has_password {
        return Err(oauth_only());
    }
    let password_hash = state.passwords.hash(password.to_owned()).await.map_err(|_| AdminError::Api(ApiErrorCode::Internal))?;
    let mut client = client(state).await?;
    let tx = client.transaction().await.map_err(unavailable)?;
    let changed = tx
        .execute(
            "UPDATE users SET password_hash = $2, session_version = session_version + 1 WHERE id = $1 AND password_hash IS NOT NULL",
            &[&id, &password_hash],
        )
        .await
        .map_err(unavailable)?;
    if changed == 0 {
        // Deleted, or became OAuth-only, while bcrypt ran.
        return Err(AdminError::NotFound);
    }
    crate::auth::tokens::revoke_user_tokens(&tx, id, "password-reset", &actor.actor(ctx)).await.map_err(unavailable)?;
    write_audit(&tx, &actor.actor(ctx), ctx, "user:reset-password", id, None, Some(json!({"passwordReset": true}))).await?;
    tx.commit().await.map_err(unavailable)
}

pub async fn delete(state: &AppState, actor: &SessionPrincipal, ctx: &RequestContext, id: &str) -> AdminResult<()> {
    let id = js_trim(id);
    if id.is_empty() {
        return Err(bad_request());
    }
    if id == actor.user_id {
        return Err(AdminError::Refused("본인 계정은 삭제할 수 없습니다.".to_owned()));
    }
    let mut client = client(state).await?;
    let tx = client.transaction().await.map_err(unavailable)?;
    // Lock order: app_settings, then users. Deleting the last editor of the settings clears
    // app_settings.actor_id, so without this the row would be taken after the users.
    tx.query_opt("SELECT 1 FROM app_settings WHERE id = 'current' FOR NO KEY UPDATE", &[]).await.map_err(unavailable)?;
    let (target, admins) = lock_with_admins(&tx, &state.secrets, id).await?;
    let before = target.ok_or(AdminError::NotFound)?;
    keep_last_admin(&before, &admins, AdminLoss::Deleted)?;
    // History keeps its rows (actor_id ON DELETE SET NULL); a future FK without a rule is refused.
    if let Err(error) = tx.execute("DELETE FROM users WHERE id = $1", &[&id]).await {
        if error.code() == Some(&SqlState::FOREIGN_KEY_VIOLATION) {
            return Err(AdminError::Refused("이 사용자와 연결된 데이터가 있어 삭제할 수 없습니다.".to_owned()));
        }
        return Err(unavailable(error));
    }
    write_audit(&tx, &actor.actor(ctx), ctx, "user:delete", id, Some(json!({"email": before.email, "role": role_str(before.role)})), None).await?;
    tx.commit().await.map_err(unavailable)
}

/// Flips `enabled`; returns the new value. Disabling revokes sessions.
pub async fn toggle(state: &AppState, actor: &UserPrincipal, ctx: &RequestContext, id: &str) -> AdminResult<bool> {
    let id = js_trim(id);
    if id.is_empty() {
        return Err(bad_request());
    }
    let mut client = client(state).await?;
    let tx = client.transaction().await.map_err(unavailable)?;
    let (target, admins) = lock_with_admins(&tx, &state.secrets, id).await?;
    let before = target.ok_or(AdminError::NotFound)?;
    let enabled = !before.enabled;
    if let Some(entry) = token_user_change_denial(actor, ctx, id, if enabled { "user:enable" } else { "user:disable" }, before.role, enabled.then_some(before.role)) {
        // Release actor/target row locks before the same-connection autocommit audit.
        if tx.rollback().await.is_ok() {
            let _ = audit::write(&**client, &entry).await;
        }
        return Err(AdminError::Forbidden);
    }
    if !enabled {
        if id == actor.user_id {
            return Err(AdminError::Refused("본인 계정은 비활성화할 수 없습니다.".to_owned()));
        }
        keep_last_admin(&before, &admins, AdminLoss::Disabled)?;
    }
    // Enabling keeps the version: tokens from before the disable were already revoked by it.
    let sql = if enabled {
        "UPDATE users SET enabled = true WHERE id = $1"
    } else {
        "UPDATE users SET enabled = false, session_version = session_version + 1 WHERE id = $1"
    };
    tx.execute(sql, &[&id]).await.map_err(unavailable)?;
    if !enabled { crate::auth::tokens::revoke_user_tokens(&tx, id, "account-disabled", &actor.actor(ctx)).await.map_err(unavailable)?; }
    let action = if enabled { "user:enable" } else { "user:disable" };
    write_audit(&tx, &actor.actor(ctx), ctx, action, id, Some(json!({"enabled": before.enabled})), Some(json!({"enabled": enabled}))).await?;
    tx.commit().await.map_err(unavailable)?;
    Ok(enabled)
}

/// Approves a pending account with `role` (anything else becomes viewer, as TS). An account that
/// is already approved, rejected or gone is left alone — the approval screen is not a role editor,
/// and a rejected account comes back to the queue only when 「사용자」 enables it.
/// No sessionVersion bump: an unapproved account never had a session.
pub async fn approve(state: &AppState, actor: &UserPrincipal, ctx: &RequestContext, id: &str, role: &str) -> AdminResult<PendingOutcome> {
    let id = js_trim(id);
    if id.is_empty() {
        return Ok(PendingOutcome::Unchanged);
    }
    let role = parse_role(js_trim(role)).unwrap_or(Role::Viewer);
    let mut client = client(state).await?;
    let tx = client.transaction().await.map_err(unavailable)?;
    let Some(row) = tx
        .query_opt("SELECT role::text AS role, approved, enabled FROM users WHERE id = $1 FOR UPDATE", &[&id])
        .await
        .map_err(unavailable)?
    else {
        return Ok(PendingOutcome::Unchanged);
    };
    let before = role_of(&row)?;
    if let Some(entry) = token_user_change_denial(actor, ctx, id, "user:approve", before, Some(role)) {
        // Release actor/target row locks before the same-connection autocommit audit.
        if tx.rollback().await.is_ok() {
            let _ = audit::write(&**client, &entry).await;
        }
        return Err(AdminError::Forbidden);
    }
    if row.get::<_,bool>("approved") || !row.get::<_,bool>("enabled") { return Ok(PendingOutcome::Unchanged); }
    tx.execute("UPDATE users SET approved = true, role = $2::text::role WHERE id = $1", &[&id, &role_str(role)])
        .await
        .map_err(unavailable)?;
    write_audit(
        &tx, &actor.actor(ctx), ctx, "user:approve", id,
        Some(json!({"approved": false, "role": role_str(before)})),
        Some(json!({"approved": true, "role": role_str(role)})),
    )
    .await?;
    let user = read_pending_name(&tx, id).await?;
    tx.commit().await.map_err(unavailable)?;
    Ok(PendingOutcome::Approved { role, user })
}

/// Rejects a pending account by disabling it (kept, not deleted, so a returning person does not
/// get a fresh account). Anything not awaiting approval is left alone.
pub async fn reject(state: &AppState, actor: &UserPrincipal, ctx: &RequestContext, id: &str) -> AdminResult<PendingOutcome> {
    let id = js_trim(id);
    if id.is_empty() {
        return Ok(PendingOutcome::Unchanged);
    }
    let mut client = client(state).await?;
    let tx = client.transaction().await.map_err(unavailable)?;
    let Some(row) = tx
        .query_opt("SELECT enabled, role::text AS role, approved FROM users WHERE id = $1 FOR UPDATE", &[&id])
        .await
        .map_err(unavailable)?
    else {
        return Ok(PendingOutcome::Unchanged);
    };
    let before: bool = row.get(0);
    if let Some(entry) = token_user_change_denial(actor, ctx, id, "user:reject", role_of(&row)?, None) {
        // Release actor/target row locks before the same-connection autocommit audit.
        if tx.rollback().await.is_ok() {
            let _ = audit::write(&**client, &entry).await;
        }
        return Err(AdminError::Forbidden);
    }
    if row.get::<_,bool>("approved") { return Ok(PendingOutcome::Unchanged); }
    tx.execute("UPDATE users SET enabled = false WHERE id = $1", &[&id]).await.map_err(unavailable)?;
    crate::auth::tokens::revoke_user_tokens(&tx, id, "pending-reject", &actor.actor(ctx)).await.map_err(unavailable)?;
    write_audit(&tx, &actor.actor(ctx), ctx, "user:reject", id, Some(json!({"enabled": before})), Some(json!({"enabled": false}))).await?;
    // Already rejected by somebody else: written again as before, but nothing changed.
    let outcome = if before {
        PendingOutcome::Rejected { user: read_pending_name(&tx, id).await? }
    } else {
        PendingOutcome::Unchanged
    };
    tx.commit().await.map_err(unavailable)?;
    Ok(outcome)
}
