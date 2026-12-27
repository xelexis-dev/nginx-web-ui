//! In-memory sign-in throttle, a port of `packages/auth/src/rate-limit.ts`.
//!
//! Two independent sliding windows of 15 minutes:
//! - per login account/client-IP pair, cap 10 (email uses ECMAScript trim/lowercase);
//!   other account-bound operations keep their own caller-provided keys;
//! - per IPv4 address or native IPv6 /64, cap 30, shared by sign-in and gateway pairing
//!   (`/api/v1/pair`).
//!
//! Codes of the authenticator app at the sign-in step also count per account over all
//! addresses, in two windows at once: 10 in 15 minutes and 30 in 24 hours.
//!
//! A cooldown rather than a permanent lockout (which would be a trivial denial of service).
//! State is per process and resets on restart, as in TS. One instance lives in the shared
//! application state. Time is passed in (milliseconds) so behaviour is testable.

use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, Ipv6Addr};
use std::sync::Mutex;

pub const MAX_FAILURES: usize = 10;
pub const MAX_IP_FAILURES: usize = 30;
/// Separate passkey-start budget for shared addresses, including successful starts.
pub const MAX_PASSKEY_STARTS: usize = 120;
pub const WINDOW_MS: i64 = 15 * 60 * 1000;
/// Wrong codes of the authenticator app per account in `FACTOR_DAY_MS`, next to
/// `MAX_FAILURES` in `WINDOW_MS`.
pub const MAX_FACTOR_FAILURES_DAY: usize = 30;
pub const FACTOR_DAY_MS: i64 = 24 * 60 * 60 * 1000;
/// Above this many keys a write sweeps expired entries, bounding memory against one-shot
/// attacker-chosen keys.
pub const SWEEP_THRESHOLD: usize = 10_000;

#[derive(Default)]
pub struct LoginThrottle {
    inner: Mutex<Windows>,
}

#[derive(Default)]
struct Windows {
    accounts: HashMap<String, Vec<Entry>>,
    ips: HashMap<String, Vec<Entry>>,
    starts: HashMap<String, Vec<Entry>>,
    noticed_starts: HashSet<String>,
    oidc_starts: HashMap<String, Vec<Entry>>,
    noticed_oidc_starts: HashSet<String>,
    /// Keys whose current lock has already been announced (audited).
    noticed_accounts: HashSet<String>,
    noticed_ips: HashSet<String>,
    factors: HashMap<String, Vec<Entry>>,
    noticed_factors: HashSet<String>,
    next_id: u64,
}

/// One counted attempt. `id` lets an attempt settle or release exactly its own entry, even when
/// others share its millisecond; `settled` separates recorded failures from attempts in flight.
struct Entry {
    at: i64,
    id: u64,
    settled: bool,
}

#[derive(Clone, Copy)]
enum Scope {
    Account,
    Ip,
    PasskeyStart,
    OidcStart,
    Factor,
}

/// The limits of a scope. Each one closes it on its own; entries are kept for the longest.
struct Rule {
    limits: &'static [Limit],
    /// Store an entry from the future as «now» when it is met, so that a clock set back
    /// never holds a lock for longer than its window.
    pull_back: bool,
}

struct Limit {
    cap: usize,
    window_ms: i64,
}

impl Scope {
    fn rule(self) -> &'static Rule {
        const FAILURES: Rule = Rule { limits: &[Limit { cap: MAX_FAILURES, window_ms: WINDOW_MS }], pull_back: false };
        const IP_FAILURES: Rule = Rule { limits: &[Limit { cap: MAX_IP_FAILURES, window_ms: WINDOW_MS }], pull_back: false };
        const PASSKEY_STARTS: Rule =
            Rule { limits: &[Limit { cap: MAX_PASSKEY_STARTS, window_ms: WINDOW_MS }], pull_back: false };
        const FACTOR_FAILURES: Rule = Rule {
            limits: &[
                Limit { cap: MAX_FAILURES, window_ms: WINDOW_MS },
                Limit { cap: MAX_FACTOR_FAILURES_DAY, window_ms: FACTOR_DAY_MS },
            ],
            pull_back: true,
        };
        match self {
            Scope::Account => &FAILURES,
            Scope::Ip | Scope::OidcStart => &IP_FAILURES,
            Scope::PasskeyStart => &PASSKEY_STARTS,
            Scope::Factor => &FACTOR_FAILURES,
        }
    }
}

impl Rule {
    fn prune(&self, list: &mut Vec<Entry>, now_ms: i64) {
        if self.pull_back {
            for entry in list.iter_mut().filter(|e| e.at > now_ms) {
                entry.at = now_ms;
            }
        }
        let kept_ms = self.limits.iter().map(|limit| limit.window_ms).max().unwrap_or(WINDOW_MS);
        let cutoff = now_ms - kept_ms;
        list.retain(|e| e.at > cutoff);
    }

    fn is_full<'a>(&self, entries: impl Iterator<Item = &'a Entry> + Clone, now_ms: i64) -> bool {
        self.limits.iter().any(|limit| {
            let cutoff = now_ms - limit.window_ms;
            entries.clone().filter(|e| e.at > cutoff).count() >= limit.cap
        })
    }
}

impl Windows {
    fn parts(&mut self, scope: Scope) -> (&mut HashMap<String, Vec<Entry>>, &mut HashSet<String>) {
        match scope {
            Scope::Account => (&mut self.accounts, &mut self.noticed_accounts),
            Scope::Ip => (&mut self.ips, &mut self.noticed_ips),
            Scope::PasskeyStart => (&mut self.starts, &mut self.noticed_starts),
            Scope::OidcStart => (&mut self.oidc_starts, &mut self.noticed_oidc_starts),
            Scope::Factor => (&mut self.factors, &mut self.noticed_factors),
        }
    }
}

/// One admitted attempt, already counted in its window. `keep` makes it the recorded failure;
/// dropping it unsettled releases it — a success, an outcome that must not count, an error or a
/// cancelled request.
#[must_use]
pub struct Attempt<'a> {
    throttle: &'a LoginThrottle,
    scope: Scope,
    key: String,
    id: u64,
    kept: bool,
}

impl Attempt<'_> {
    pub fn keep(mut self) {
        self.kept = true;
        let mut windows = self.throttle.windows();
        let (store, _) = windows.parts(self.scope);
        if let Some(entry) = store.get_mut(&self.key).and_then(|list| list.iter_mut().find(|e| e.id == self.id)) {
            entry.settled = true;
        }
    }
}

impl Drop for Attempt<'_> {
    fn drop(&mut self) {
        if self.kept {
            return;
        }
        let mut windows = self.throttle.windows();
        let (store, _) = windows.parts(self.scope);
        if let Some(list) = store.get_mut(&self.key) {
            if let Some(i) = list.iter().position(|e| e.id == self.id) {
                list.remove(i);
            }
            if list.is_empty() {
                store.remove(&self.key);
            }
        }
    }
}

fn normalize(value: &str) -> String {
    crate::crypto::js_trim(value).to_lowercase()
}

/// Untrusted credential input must never address the user-id/reauth counter namespace.
pub fn email_key(email: &str) -> String {
    format!("email:{}", normalize(email))
}

fn canonical_ip(ip: &str) -> Option<IpAddr> {
    match ip.parse::<IpAddr>().ok()? {
        IpAddr::V6(ip) => Some(ip.to_ipv4_mapped().map_or(IpAddr::V6(ip), IpAddr::V4)),
        ip => Some(ip),
    }
}

fn pooled_ip_key(ip: &str) -> String {
    match canonical_ip(ip) {
        Some(IpAddr::V6(ip)) => Ipv6Addr::from_bits(ip.to_bits() & (u128::MAX << 64)).to_string(),
        Some(ip) => ip.to_string(),
        None => normalize(ip),
    }
}

fn individual_ip_key(ip: &str) -> String {
    canonical_ip(ip).map_or_else(|| normalize(ip), |ip| ip.to_string())
}

/// The key of the app-code limit of one account. A new password or a new second factor gives a
/// new key, so either one starts at zero without a clearing call. Signing in or out does not.
pub fn factor_key(user_id: &str, password_hash: &str, stored_secret: Option<&str>) -> String {
    let digest = super::token_digest(&serde_json::to_string(&(password_hash, stored_secret)).unwrap());
    format!("factor:{user_id}:{digest}")
}

/// Keep credential attempts separate by client address, without sharing internal user keys.
/// No address keeps the existing conservative account bucket (also used by direct callers).
pub fn login_key(account_key: &str, ip: Option<&str>) -> String {
    match ip {
        Some(ip) => {
            let address = canonical_ip(ip).map_or_else(|| ip.to_owned(), |ip| ip.to_string());
            serde_json::to_string(&("login", account_key, address)).unwrap()
        }
        None => account_key.to_owned(),
    }
}

fn locked_in(store: &mut HashMap<String, Vec<Entry>>, key: &str, rule: &Rule, now_ms: i64) -> bool {
    let Some(list) = store.get_mut(key) else { return false };
    rule.prune(list, now_ms);
    if list.is_empty() {
        store.remove(key);
        return false;
    }
    rule.is_full(list.iter(), now_ms)
}

// In-flight requests occupy slots, but only settled failures create a lock episode.
fn settled_lock_in(store: &mut HashMap<String, Vec<Entry>>, key: &str, rule: &Rule, now_ms: i64) -> bool {
    locked_in(store, key, rule, now_ms)
        && rule.is_full(store[key].iter().filter(|entry| entry.settled), now_ms)
}

fn record_in(store: &mut HashMap<String, Vec<Entry>>, key: String, rule: &Rule, entry: Entry) {
    let now_ms = entry.at;
    let list = store.entry(key).or_default();
    rule.prune(list, now_ms);
    list.push(entry);
    if store.len() > SWEEP_THRESHOLD {
        store.retain(|_, list| {
            rule.prune(list, now_ms);
            !list.is_empty()
        });
    }
}

impl LoginThrottle {
    fn windows(&self) -> std::sync::MutexGuard<'_, Windows> {
        // A panic while holding the lock leaves plain counters behind; keep using them.
        self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Checks the lock and counts the attempt in one critical section. Checking first and
    /// recording after the password check let a concurrent burst pass the check before any
    /// failure landed. `None` when locked (nothing recorded).
    pub fn begin_account(&self, email: &str, now_ms: i64) -> Option<Attempt<'_>> {
        self.admit(Scope::Account, normalize(email), now_ms)
    }

    /// One code of the authenticator app at the sign-in step, over all addresses. The key is an
    /// internal one (user id and digest) and is taken as it is.
    pub fn begin_factor(&self, key: &str, now_ms: i64) -> Option<Attempt<'_>> {
        self.admit(Scope::Factor, key.to_owned(), now_ms)
    }

    pub fn begin_ip(&self, ip: &str, now_ms: i64) -> Option<Attempt<'_>> {
        self.admit(Scope::Ip, pooled_ip_key(ip), now_ms)
    }

    pub fn begin_passkey_start(&self, ip: &str, now_ms: i64) -> bool {
        match self.admit(Scope::PasskeyStart, individual_ip_key(ip), now_ms) {
            Some(attempt) => { attempt.keep(); true }
            None => false,
        }
    }

    pub fn begin_oidc_start(&self, ip: Option<&str>, now_ms: i64) -> bool {
        match self.admit(Scope::OidcStart, individual_ip_key(ip.unwrap_or("unknown")), now_ms) {
            Some(attempt) => { attempt.keep(); true }
            None => false,
        }
    }

    fn admit(&self, scope: Scope, key: String, now_ms: i64) -> Option<Attempt<'_>> {
        let mut windows = self.windows();
        let id = windows.next_id;
        let (store, noticed) = windows.parts(scope);
        if locked_in(store, &key, scope.rule(), now_ms) {
            return None;
        }
        // Not locked: a notice still on record belonged to a lock that has ended.
        noticed.remove(&key);
        record_in(store, key.clone(), scope.rule(), Entry { at: now_ms, id, settled: false });
        if noticed.len() > SWEEP_THRESHOLD {
            noticed.retain(|k| store.contains_key(k));
        }
        windows.next_id += 1;
        Some(Attempt { throttle: self, scope, key, id, kept: false })
    }

    /// True exactly once per lock episode, so a burst writes one audit row, not one per request.
    pub fn take_account_lock_notice(&self, email: &str, now_ms: i64) -> bool {
        self.take_notice(Scope::Account, normalize(email), now_ms)
    }

    pub fn take_ip_lock_notice(&self, ip: &str, now_ms: i64) -> bool {
        self.take_notice(Scope::Ip, pooled_ip_key(ip), now_ms)
    }

    pub fn take_factor_lock_notice(&self, key: &str, now_ms: i64) -> bool {
        self.take_notice(Scope::Factor, key.to_owned(), now_ms)
    }

    /// Closed by recorded wrong codes. One that is still being checked takes a slot in
    /// `begin_factor`, but is no lock to tell anybody about.
    pub fn is_factor_locked(&self, key: &str, now_ms: i64) -> bool {
        settled_lock_in(&mut self.windows().factors, key, Scope::Factor.rule(), now_ms)
    }

    fn take_notice(&self, scope: Scope, key: String, now_ms: i64) -> bool {
        let mut windows = self.windows();
        let (store, noticed) = windows.parts(scope);
        if !settled_lock_in(store, &key, scope.rule(), now_ms) {
            noticed.remove(&key);
            return false;
        }
        noticed.insert(key)
    }

    pub fn is_account_locked(&self, email: &str, now_ms: i64) -> bool {
        locked_in(&mut self.windows().accounts, &normalize(email), Scope::Account.rule(), now_ms)
    }

    pub fn record_account_failure(&self, email: &str, now_ms: i64) {
        self.record_settled(Scope::Account, normalize(email), now_ms);
    }

    fn record_settled(&self, scope: Scope, key: String, now_ms: i64) {
        let mut windows = self.windows();
        let id = windows.next_id;
        windows.next_id += 1;
        let (store, _) = windows.parts(scope);
        record_in(store, key, scope.rule(), Entry { at: now_ms, id, settled: true });
    }

    /// A success forgives the failures already recorded. Attempts still in flight stay: one that
    /// settles as a failure afterwards counts, as when failures were recorded after the check.
    pub fn clear_account(&self, email: &str) {
        let mut windows = self.windows();
        let key = normalize(email);
        if let Some(list) = windows.accounts.get_mut(&key) {
            list.retain(|e| !e.settled);
            if list.is_empty() {
                windows.accounts.remove(&key);
            }
        }
        windows.noticed_accounts.remove(&key);
    }

    pub fn is_ip_locked(&self, ip: &str, now_ms: i64) -> bool {
        locked_in(&mut self.windows().ips, &pooled_ip_key(ip), Scope::Ip.rule(), now_ms)
    }

    pub fn is_ip_failure_locked(&self, ip: &str, now_ms: i64) -> bool {
        settled_lock_in(&mut self.windows().ips, &pooled_ip_key(ip), Scope::Ip.rule(), now_ms)
    }

    pub fn record_ip_failure(&self, ip: &str, now_ms: i64) {
        self.record_settled(Scope::Ip, pooled_ip_key(ip), now_ms);
    }

    #[cfg(test)]
    fn sizes(&self) -> (usize, usize) {
        let w = self.windows();
        (w.accounts.len(), w.ips.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passkey_starts_are_counted_and_never_lock_password_signin() {
        let t = LoginThrottle::default();
        for _ in 0..MAX_PASSKEY_STARTS { assert!(t.begin_passkey_start("ip", 1000)); }
        assert!(!t.begin_passkey_start("ip",1001));
        assert!(t.begin_ip("ip",1001).is_some());
        assert!(t.begin_passkey_start("ip",1000 + WINDOW_MS));
    }

    const T0: i64 = 1_800_000_000_000;

    #[test]
    fn ipv6_pool_shares_failures_but_keeps_individual_account_keys() {
        let throttle = LoginThrottle::default();
        let first = "2001:db8:0:1::1";
        let peer = "2001:db8:0:1::2";
        let other = "2001:db8:0:2::1";
        let account = email_key("user@example.test");
        let first_login = login_key(&account, Some(first));
        assert_eq!(first_login, login_key(&account, Some("2001:0DB8:0:1:0:0:0:1")));
        for _ in 0..MAX_FAILURES {
            throttle.begin_account(&first_login, T0).unwrap().keep();
            throttle.begin_ip(first, T0).unwrap().keep();
        }
        assert!(throttle.is_account_locked(&first_login, T0));
        assert!(throttle.begin_account(&login_key(&account, Some(peer)), T0).is_some());
        assert!(!throttle.is_ip_locked(peer, T0));
        for _ in MAX_FAILURES..MAX_IP_FAILURES {
            throttle.record_ip_failure(first, T0);
        }
        assert!(throttle.is_ip_locked(peer, T0 + WINDOW_MS - 1));
        assert!(throttle.begin_ip(peer, T0).is_none());
        assert!(throttle.begin_ip(other, T0).is_some());
        assert!(throttle.take_ip_lock_notice(peer, T0));
        assert!(!throttle.take_ip_lock_notice(first, T0));
        assert!(throttle.begin_ip(peer, T0 + WINDOW_MS).is_some());
    }

    #[test]
    fn mapped_addresses_share_ipv4_keys_without_folding_native_ipv6() {
        let throttle = LoginThrottle::default();
        let ipv4 = "192.0.2.1";
        let mapped = "::ffff:c000:201";
        let account = email_key("user@example.test");
        assert_eq!(login_key(&account, Some(ipv4)), login_key(&account, Some(mapped)));
        assert_eq!(login_key(&account, None), account);
        assert_eq!(pooled_ip_key("::1"), "::");
        assert_eq!(pooled_ip_key("::192.0.2.1"), "::");
        assert_eq!(pooled_ip_key(" Unknown "), "unknown");
        for _ in 0..MAX_IP_FAILURES {
            throttle.record_ip_failure(mapped, T0);
        }
        assert!(throttle.is_ip_locked(ipv4, T0));
        assert!(!throttle.is_ip_locked("::1", T0));
        assert!(!throttle.is_ip_locked("::192.0.2.1", T0));
        assert!(throttle.take_ip_lock_notice(ipv4, T0));
    }

    #[test]
    fn oauth_and_passkey_start_limits_keep_individual_addresses() {
        let throttle = LoginThrottle::default();
        let first = "2001:db8::1";
        let peer = "2001:db8::2";
        for _ in 0..MAX_IP_FAILURES {
            assert!(throttle.begin_oidc_start(Some(first), T0));
        }
        for _ in 0..MAX_PASSKEY_STARTS {
            assert!(throttle.begin_passkey_start(first, T0));
        }
        assert!(!throttle.begin_oidc_start(Some("2001:0DB8::1"), T0));
        assert!(!throttle.begin_passkey_start("2001:0DB8::1", T0));
        assert!(throttle.begin_oidc_start(Some(peer), T0));
        assert!(throttle.begin_passkey_start(peer, T0));
        assert!(throttle.begin_ip(first, T0).is_some());
        for _ in 0..MAX_IP_FAILURES {
            assert!(throttle.begin_oidc_start(None, T0));
        }
        assert!(!throttle.begin_oidc_start(Some("unknown"), T0));
    }

    #[test]
    fn ipv6_reservation_uses_the_last_slot_without_announcing_a_lock() {
        let throttle = LoginThrottle::default();
        let first = "2001:db8::1";
        let peer = "2001:db8::2";
        for _ in 1..MAX_IP_FAILURES {
            throttle.record_ip_failure(first, T0);
        }
        let reservation = throttle.begin_ip(first, T0).unwrap();
        assert!(throttle.begin_ip(peer, T0).is_none());
        assert!(!throttle.take_ip_lock_notice(peer, T0));
        drop(reservation);
        throttle.begin_ip(peer, T0).unwrap().keep();
        assert!(throttle.take_ip_lock_notice(first, T0));
        assert!(!throttle.take_ip_lock_notice(peer, T0));
    }

    #[test]
    fn account_locks_at_the_cap_within_the_window() {
        let t = LoginThrottle::default();
        for i in 0..MAX_FAILURES - 1 {
            t.record_account_failure("a@example.test", T0 + i as i64);
        }
        assert!(!t.is_account_locked("a@example.test", T0 + 100));
        t.record_account_failure("a@example.test", T0 + 100);
        assert!(t.is_account_locked("a@example.test", T0 + 100));
    }

    #[test]
    fn failures_age_out_of_the_sliding_window() {
        let t = LoginThrottle::default();
        for _ in 0..MAX_FAILURES {
            t.record_account_failure("a@example.test", T0);
        }
        assert!(t.is_account_locked("a@example.test", T0 + WINDOW_MS - 1));
        // TS keeps `t > now − WINDOW`: a failure exactly one window old no longer counts.
        assert!(!t.is_account_locked("a@example.test", T0 + WINDOW_MS));
        assert_eq!(t.sizes().0, 0, "an emptied entry is removed");
    }

    #[test]
    fn account_keys_are_trimmed_and_lowercased() {
        let t = LoginThrottle::default();
        for _ in 0..MAX_FAILURES {
            t.record_account_failure("  Admin@Example.TEST\u{feff}", T0);
        }
        assert!(t.is_account_locked("admin@example.test", T0));
        t.clear_account(" ADMIN@example.test ");
        assert!(!t.is_account_locked("admin@example.test", T0));
    }

    #[test]
    fn ip_window_is_independent_and_looser() {
        let t = LoginThrottle::default();
        for _ in 0..MAX_IP_FAILURES - 1 {
            t.record_ip_failure("203.0.113.5", T0);
        }
        assert!(!t.is_ip_locked("203.0.113.5", T0));
        t.record_ip_failure("203.0.113.5", T0);
        assert!(t.is_ip_locked("203.0.113.5", T0));
        assert!(!t.is_account_locked("203.0.113.5", T0));
        // Clearing an account never clears an IP: one valid login must not reset a spray.
        t.clear_account("203.0.113.5");
        assert!(t.is_ip_locked("203.0.113.5", T0));
    }

    #[test]
    fn admission_counts_the_attempt_so_a_burst_stops_at_the_cap() {
        let t = LoginThrottle::default();
        let mut held = Vec::new();
        for _ in 0..100 {
            if let Some(attempt) = t.begin_account("a@example.test", T0) {
                held.push(attempt);
            }
        }
        assert_eq!(held.len(), MAX_FAILURES, "nothing settled yet, still capped");
        let mut ips = Vec::new();
        for _ in 0..100 {
            if let Some(attempt) = t.begin_ip("203.0.113.5", T0) {
                ips.push(attempt);
            }
        }
        assert_eq!(ips.len(), MAX_IP_FAILURES);
    }

    #[test]
    fn an_attempt_dropped_unsettled_is_released_and_a_kept_one_counts() {
        let t = LoginThrottle::default();
        for _ in 0..MAX_FAILURES {
            drop(t.begin_account("a@example.test", T0).unwrap());
            drop(t.begin_ip("203.0.113.5", T0).unwrap());
        }
        assert!(!t.is_account_locked("a@example.test", T0));
        assert!(!t.is_ip_locked("203.0.113.5", T0));
        for _ in 0..MAX_FAILURES {
            t.begin_account("a@example.test", T0).unwrap().keep();
        }
        assert!(t.is_account_locked("a@example.test", T0));
    }

    #[test]
    fn a_lock_is_announced_once_per_episode() {
        let t = LoginThrottle::default();
        for _ in 0..MAX_FAILURES {
            t.begin_account("a@example.test", T0).unwrap().keep();
        }
        assert!(t.take_account_lock_notice("a@example.test", T0));
        assert!(!t.take_account_lock_notice("a@example.test", T0), "same lock, no second notice");
        // The window empties, a new burst locks again: that is a new episode.
        let later = T0 + WINDOW_MS;
        for _ in 0..MAX_FAILURES {
            t.begin_account("a@example.test", later).unwrap().keep();
        }
        assert!(t.take_account_lock_notice("a@example.test", later));
        for _ in 0..MAX_IP_FAILURES {
            t.begin_ip("203.0.113.5", T0).unwrap().keep();
        }
        assert!(t.take_ip_lock_notice("203.0.113.5", T0));
        assert!(!t.take_ip_lock_notice("203.0.113.5", T0));
    }

    #[test]
    fn a_release_removes_only_its_own_entry_even_in_the_same_millisecond() {
        let t = LoginThrottle::default();
        let released = t.begin_account("a@example.test", T0).unwrap();
        t.clear_account("a@example.test");
        for _ in 0..MAX_FAILURES - 1 {
            t.begin_account("a@example.test", T0).unwrap().keep();
        }
        drop(released);
        t.begin_account("a@example.test", T0).unwrap().keep();
        assert!(t.is_account_locked("a@example.test", T0), "another request's failure was erased");
    }

    #[test]
    fn a_success_clears_settled_failures_but_not_ones_still_in_flight() {
        // As when failures were recorded after the password check: one that settles after a
        // success still counts.
        let t = LoginThrottle::default();
        let in_flight = t.begin_account("a@example.test", T0).unwrap();
        for _ in 0..MAX_FAILURES - 1 {
            t.begin_account("a@example.test", T0).unwrap().keep();
        }
        t.clear_account("a@example.test");
        in_flight.keep();
        for _ in 0..MAX_FAILURES - 2 {
            t.begin_account("a@example.test", T0).unwrap().keep();
        }
        assert!(!t.is_account_locked("a@example.test", T0));
        t.begin_account("a@example.test", T0).unwrap().keep();
        assert!(t.is_account_locked("a@example.test", T0), "the in-flight failure must count");
    }

    #[test]
    fn large_stores_sweep_expired_one_shot_keys() {
        let t = LoginThrottle::default();
        for i in 0..=SWEEP_THRESHOLD {
            t.record_account_failure(&format!("user{i}@example.test"), T0);
        }
        assert_eq!(t.sizes().0, SWEEP_THRESHOLD + 1);
        t.record_account_failure("late@example.test", T0 + WINDOW_MS + 1);
        assert_eq!(t.sizes().0, 1, "only the fresh key survives the sweep");
    }

    #[test]
    fn login_pair_keys_isolate_addresses_and_clear_only_the_matching_pair() {
        let t = LoginThrottle::default();
        let a = login_key(&email_key(" Admin@Example.TEST "), Some("203.0.113.1"));
        let b = login_key(&email_key("admin@example.test"), Some("203.0.113.2"));
        for _ in 0..MAX_FAILURES { t.begin_account(&a, T0).unwrap().keep(); }
        assert!(t.is_account_locked(&a, T0));
        assert!(t.begin_account(&b, T0).is_some());
        t.clear_account(&b);
        assert!(t.is_account_locked(&a, T0));
        assert_ne!(a, email_key("[\"login\",\"admin@example.test\",\"203.0.113.1\"]"));
        assert_eq!(login_key(&email_key("admin@example.test"), None), email_key("admin@example.test"));
    }

    /// `count` wrong codes at `at`, each admitted first.
    fn wrong_codes(throttle: &LoginThrottle, key: &str, count: usize, at: i64) {
        for i in 0..count {
            throttle.begin_factor(key, at).unwrap_or_else(|| panic!("code {i} must be admitted")).keep();
        }
    }

    #[test]
    fn factor_limit_holds_over_all_addresses() {
        let t = LoginThrottle::default();
        for i in 0..MAX_FAILURES {
            // A new address each time: its own counters stay far below their caps.
            let ip = format!("192.0.2.{i}");
            t.begin_ip(&ip, T0).unwrap().keep();
            assert!(!t.is_factor_locked("factor:u:a", T0));
            t.begin_factor("factor:u:a", T0).unwrap().keep();
        }
        assert!(t.is_factor_locked("factor:u:a", T0));
        assert!(t.begin_factor("factor:u:a", T0).is_none());
        // Another password or second factor is another key, and keys are taken as they are.
        assert!(t.begin_factor("factor:u:b", T0).is_some());
        assert!(t.begin_factor("factor:u:A", T0).is_some());
        // The other counters do not know about it.
        assert!(t.begin_account("factor:u:a", T0).is_some());
        assert!(t.begin_ip("192.0.2.200", T0).is_some());
        assert!(t.begin_factor("factor:u:a", T0 + WINDOW_MS - 1).is_none());
        assert!(t.begin_factor("factor:u:a", T0 + WINDOW_MS).is_some());
    }

    #[test]
    fn a_new_password_or_second_factor_starts_at_zero() {
        let t = LoginThrottle::default();
        wrong_codes(&t, &factor_key("u", "hash", Some("secret")), MAX_FAILURES, T0);
        // Each one takes all but one of the codes, so no two of them share a key.
        for key in [
            factor_key("u", "hash", Some("another secret")),
            factor_key("u", "another hash", Some("secret")),
            factor_key("u", "hash", None),
            factor_key("another user", "hash", Some("secret")),
        ] {
            wrong_codes(&t, &key, MAX_FAILURES - 1, T0);
            assert!(!t.is_factor_locked(&key, T0), "{key}");
        }
        assert!(t.is_factor_locked(&factor_key("u", "hash", Some("secret")), T0), "the same account as before stays closed");
    }

    #[test]
    fn factor_long_window_closes_after_thirty_and_reopens_after_a_day() {
        let t = LoginThrottle::default();
        for round in 0..3 {
            wrong_codes(&t, "k", MAX_FAILURES, T0 + round * WINDOW_MS);
        }
        let quiet = T0 + 3 * WINDOW_MS;
        assert!(t.begin_factor("k", quiet).is_none(), "the short window is empty, the long one is full");
        assert!(t.is_factor_locked("k", T0 + FACTOR_DAY_MS - 1));
        assert!(t.begin_factor("k", T0 + FACTOR_DAY_MS - 1).is_none());
        assert!(!t.is_factor_locked("k", T0 + FACTOR_DAY_MS));
        wrong_codes(&t, "k", MAX_FAILURES, T0 + FACTOR_DAY_MS);
        assert!(t.begin_factor("k", T0 + FACTOR_DAY_MS).is_none());
    }

    #[test]
    fn a_freed_slot_after_a_day_takes_one_code_and_closes_again() {
        let t = LoginThrottle::default();
        // The first code is a minute older than the others of its round.
        wrong_codes(&t, "k", 1, T0);
        wrong_codes(&t, "k", MAX_FAILURES - 1, T0 + 60_000);
        wrong_codes(&t, "k", MAX_FAILURES, T0 + 2 * WINDOW_MS);
        wrong_codes(&t, "k", MAX_FAILURES, T0 + 4 * WINDOW_MS);
        assert!(t.take_factor_lock_notice("k", T0 + 4 * WINDOW_MS));
        let freed = T0 + FACTOR_DAY_MS;
        wrong_codes(&t, "k", 1, freed);
        assert!(t.begin_factor("k", freed).is_none());
        assert!(t.take_factor_lock_notice("k", freed), "a new closing");
    }

    #[test]
    fn factor_entries_survive_the_fifteen_minute_prune_and_sweep() {
        let t = LoginThrottle::default();
        wrong_codes(&t, "k", MAX_FAILURES, T0);
        wrong_codes(&t, "k", MAX_FAILURES, T0 + WINDOW_MS);
        let later = T0 + 10 * WINDOW_MS;
        assert!(!t.is_factor_locked("k", later));
        for i in 0..=SWEEP_THRESHOLD {
            t.begin_factor(&format!("other-{i}"), later).unwrap().keep();
        }
        wrong_codes(&t, "k", MAX_FAILURES, later);
        assert!(t.begin_factor("k", later + WINDOW_MS).is_none(), "all thirty are still counted");
        // Once a day has passed, the sweep takes them.
        for i in 0..=SWEEP_THRESHOLD {
            t.begin_factor(&format!("next-{i}"), later + FACTOR_DAY_MS).unwrap().keep();
        }
        assert_eq!(t.windows().factors.len(), SWEEP_THRESHOLD + 1);
    }

    #[test]
    fn factor_in_flight_attempts_occupy_slots() {
        let t = LoginThrottle::default();
        wrong_codes(&t, "k", MAX_FAILURES - 2, T0);
        let first = t.begin_factor("k", T0).unwrap();
        let second = t.begin_factor("k", T0).unwrap();
        assert!(t.begin_factor("k", T0).is_none(), "a burst stops at the cap");
        assert!(!t.is_factor_locked("k", T0), "nothing to tell while the last ones are being checked");
        drop(first);
        let third = t.begin_factor("k", T0).expect("a released attempt gives its slot back");
        second.keep();
        third.keep();
        assert!(t.is_factor_locked("k", T0));

        // The same in the long window.
        let long = LoginThrottle::default();
        wrong_codes(&long, "k", MAX_FAILURES, T0);
        wrong_codes(&long, "k", MAX_FAILURES, T0 + WINDOW_MS);
        wrong_codes(&long, "k", MAX_FAILURES - 1, T0 + 2 * WINDOW_MS);
        let last = long.begin_factor("k", T0 + 3 * WINDOW_MS).unwrap();
        assert!(long.begin_factor("k", T0 + 3 * WINDOW_MS).is_none());
        drop(last);
        assert!(long.begin_factor("k", T0 + 3 * WINDOW_MS).is_some());
    }

    #[test]
    fn a_clock_set_back_never_extends_the_factor_lock_past_a_day() {
        let t = LoginThrottle::default();
        let ahead = T0 + 30 * FACTOR_DAY_MS;
        for round in 0..3 {
            wrong_codes(&t, "k", MAX_FAILURES, ahead + round * WINDOW_MS);
        }
        // The clock is put right. The entries are stored as «now» here, once.
        assert!(t.is_factor_locked("k", T0));
        assert!(t.begin_factor("k", T0 + FACTOR_DAY_MS - 1).is_none());
        assert!(t.begin_factor("k", T0 + FACTOR_DAY_MS).is_some());
    }

    #[test]
    fn factor_lock_is_announced_once_per_closing() {
        let t = LoginThrottle::default();
        wrong_codes(&t, "k", MAX_FAILURES - 1, T0);
        assert!(!t.take_factor_lock_notice("k", T0));
        wrong_codes(&t, "k", 1, T0);
        assert!(t.take_factor_lock_notice("k", T0));
        assert!(!t.take_factor_lock_notice("k", T0));
        assert!(t.begin_factor("k", T0).is_none());
        assert!(!t.take_factor_lock_notice("k", T0 + 1), "a refusal is not a new closing");
        wrong_codes(&t, "k", MAX_FAILURES, T0 + WINDOW_MS);
        assert!(t.take_factor_lock_notice("k", T0 + WINDOW_MS));
    }
}
