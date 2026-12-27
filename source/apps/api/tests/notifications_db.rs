mod outbound_support;
mod auth_support;
use auth_support::*;
use chrono::Utc;
use nwui_api::notifications::queue::*;
use std::sync::{Arc, Mutex};
async fn receiver() -> (
    String,
    Arc<Mutex<Vec<axum::http::HeaderMap>>>,
    tokio::task::JoinHandle<()>,
) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let records = seen.clone();
    let app = axum::Router::new().route(
        "/hook",
        axum::routing::post(move |headers: axum::http::HeaderMap| {
            let records = records.clone();
            async move {
                records.lock().unwrap().push(headers);
                axum::http::StatusCode::NO_CONTENT
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind((outbound_support::peer_ip(),0)).await.unwrap();
    let url = format!("http://{}/hook", listener.local_addr().unwrap());
    let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, seen, task)
}
async fn target(db: &TestDb, url: &str) {
    let sealed = db.state.secrets.seal(url).unwrap();
    db.client.execute("INSERT INTO webhook_targets(id,name,url_enc,events) VALUES ('w','test',$1,'[\"cert.issued\",\"cert.renewal_due\"]')",&[&sealed]).await.unwrap();
}
async fn event(db: &TestDb) {
    db.client.execute("INSERT INTO notifications(id,type,severity,title) VALUES ('n','cert.issued','success','issued')",&[]).await.unwrap();
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn planner_and_workers_deliver_each_target_once_under_concurrency() {
    let db = test_db().await;
    let (url, seen, server) = receiver().await;
    target(&db, &url).await;
    event(&db).await;
    let now = Utc::now();
    let (a, b) = tokio::join!(plan(&db.state, now), plan(&db.state, now));
    assert_eq!(a.unwrap() + b.unwrap(), 1);
    let (a, b) = tokio::join!(dispatch_once(&db.state, now), dispatch_once(&db.state, now));
    assert_eq!(a.unwrap() + b.unwrap(), 1);
    assert_eq!(dispatch_once(&db.state, now).await.unwrap(), 0);
    assert_eq!(seen.lock().unwrap().len(), 1);
    assert!(seen.lock().unwrap()[0].contains_key("idempotency-key"));
    assert_eq!(
        db.client
            .query_one("SELECT status FROM notification_deliveries", &[])
            .await
            .unwrap()
            .get::<_, String>(0),
        "delivered"
    );
    server.abort();
}

/// Sessions of this test database that wait for a lock.
async fn wait_for_blocked(db: &TestDb, sessions: i64) -> Result<(), tokio::time::error::Elapsed> {
    use std::time::Duration;
    tokio::time::timeout(Duration::from_secs(5), async {
        while db.client.query_one("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'", &[])
            .await.unwrap().get::<_, i64>(0) < sessions
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_held_event_is_left_for_the_next_pass_and_does_not_stop_this_one() {
    let mut db = test_db().await;
    target(&db, "http://127.0.0.1:1/hook").await;
    event(&db).await;
    db.client.batch_execute("INSERT INTO notifications(id,type,severity,title) VALUES ('free','cert.issued','success','issued')").await.unwrap();
    let now = Utc::now();
    let held = db.client.transaction().await.unwrap();
    held.query_one("SELECT id FROM notifications WHERE id='n' FOR UPDATE", &[]).await.unwrap();
    let planned = tokio::time::timeout(std::time::Duration::from_secs(5), plan(&db.state, now)).await
        .expect("the pass must not wait for the held event").unwrap();
    assert_eq!(planned, 1);
    let open = "SELECT id FROM notifications WHERE delivery_planned_at IS NULL";
    assert_eq!(held.query_one(open, &[]).await.unwrap().get::<_, String>(0), "n");
    held.rollback().await.unwrap();
    assert_eq!(plan(&db.state, now).await.unwrap(), 1);
    assert!(db.client.query_opt(open, &[]).await.unwrap().is_none());
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_new_address_waits_for_a_plan_that_read_the_old_one_and_closes_its_receipt() {
    let db = test_db().await;
    insert_user(&db.client, UserRow { role: "admin", ..Default::default() }, None).await;
    event(&db).await;
    // The plan stops at its receipt, after it has read the recipient and before anyone can see the receipt.
    db.client.batch_execute("INSERT INTO mail_recipients(id,address,events) VALUES ('m','old@example.test','[\"cert.issued\"]');
        CREATE FUNCTION hold_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(1224); RETURN NEW; END $$;
        CREATE TRIGGER hold_receipt BEFORE INSERT ON notification_deliveries FOR EACH ROW EXECUTE FUNCTION hold_receipt();
        SELECT pg_advisory_lock(1224)").await.unwrap();
    let state = db.state.clone();
    let planning = tokio::spawn(async move { plan(&state, Utc::now()).await });
    wait_for_blocked(&db, 1).await.expect("the plan stops at its receipt");

    let actor = nwui_api::auth::principal::UserPrincipal::from(nwui_api::auth::principal::SessionPrincipal {
        user_id: "u1".into(), email: None, name: None, role: nwui_api::contracts::Role::Admin, session_version: 3,
        totp_enabled: false, requires_2fa: false, mfa_verified: true, signed_in_at: None, expires_at: i64::MAX,
    });
    let mut form = nwui_api::contracts::FormInput::default();
    for (name, value) in [("id", "m"), ("address", "new@example.test"), ("enabled", "true"), ("events", "cert.issued")] {
        form.fields.insert(name.into(), vec![value.into()]);
    }
    let state = db.state.clone();
    let changing = tokio::spawn(async move {
        nwui_api::admin::mail_recipients::update(&state, &actor, &ctx(), &form).await.is_ok()
    });
    wait_for_blocked(&db, 2).await.expect("the new address waits for the plan");
    assert!(!planning.is_finished() && !changing.is_finished());

    db.client.batch_execute("SELECT pg_advisory_unlock(1224)").await.unwrap();
    assert_eq!(planning.await.unwrap().unwrap(), 1);
    assert!(changing.await.unwrap());
    let row = db.client.query_one("SELECT d.destination_generation,d.status,m.destination_generation
        FROM notification_deliveries d JOIN mail_recipients m ON m.id=d.target_id", &[]).await.unwrap();
    assert_eq!((row.get::<_, i64>(0), row.get::<_, &str>(1), row.get::<_, i64>(2)), (0, "cancelled", 1));
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn durable_expired_lease_recovery_and_failed_channel_never_resends_success() {
    let db = test_db().await;
    let (url, seen, server) = receiver().await;
    target(&db, &url).await;
    event(&db).await;
    db.client.execute("INSERT INTO mail_recipients(id,address,events) VALUES ('m','to@example.test','[\"cert.issued\"]')",&[]).await.unwrap();
    let now = Utc::now();
    assert_eq!(plan(&db.state, now).await.unwrap(), 2);
    db.client.execute("UPDATE notification_deliveries SET status='delivering',lease_owner='dead-worker',lease_until=$1",&[&(now-chrono::Duration::seconds(1))]).await.unwrap();
    assert_eq!(dispatch_once(&db.state, now).await.unwrap(), 2);
    assert_eq!(seen.lock().unwrap().len(), 1);
    assert_eq!(
        dispatch_once(&db.state, now + chrono::Duration::hours(1))
            .await
            .unwrap(),
        1
    );
    assert_eq!(seen.lock().unwrap().len(), 1);
    let rows = db
        .client
        .query(
            "SELECT channel,status,last_error FROM notification_deliveries ORDER BY channel",
            &[],
        )
        .await
        .unwrap();
    assert_eq!(rows[0].get::<_, String>("status"), "pending");
    assert_eq!(rows[1].get::<_, String>("status"), "delivered");
    assert!(
        db.client
            .query_one("SELECT last_error FROM mail_recipients WHERE id='m'", &[])
            .await
            .unwrap()
            .get::<_, Option<String>>(0)
            .is_none(),
        "global SMTP configuration failure is not a recipient failure"
    );
    server.abort();
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn manual_dns_due_sweep_deduplicates_and_marks_only_actual_delivery() {
    let db = test_db().await;
    let now = Utc::now();
    let expires = now + chrono::Duration::days(12);
    db.client.execute("INSERT INTO certificates(id,domains,status,source,challenge_type,expires_at) VALUES ('c','[\"example.test\"]','issued','acme','dns-01',$1)",&[&expires]).await.unwrap();
    let (a, b) = tokio::join!(sweep_due(&db.state, now), sweep_due(&db.state, now));
    assert_eq!(a.unwrap() + b.unwrap(), 1);
    assert_eq!(plan(&db.state, now).await.unwrap(), 0);
    assert!(
        db.client
            .query_one(
                "SELECT renewal_notice_sent_at FROM certificates WHERE id='c'",
                &[]
            )
            .await
            .unwrap()
            .get::<_, Option<chrono::DateTime<Utc>>>(0)
            .is_none()
    );
    let (url, seen, server) = receiver().await;
    target(&db, &url).await;
    assert_eq!(plan(&db.state, now).await.unwrap(), 1);
    assert_eq!(dispatch_once(&db.state, now).await.unwrap(), 1);
    assert_eq!(seen.lock().unwrap().len(), 1);
    assert_eq!(
        sweep_due(&db.state, now + chrono::Duration::hours(12))
            .await
            .unwrap(),
        0
    );
    assert_eq!(
        sweep_due(&db.state, now + chrono::Duration::days(8))
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        db.client
            .query_one("SELECT count(*) FROM notifications", &[])
            .await
            .unwrap()
            .get::<_, i64>(0),
        2
    );
    server.abort();
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn manual_dns_notice_counts_down_until_the_end_and_then_says_expired() {
    let db = test_db().await;
    let now = Utc::now();
    let second = chrono::Duration::seconds(1);
    db.client.execute("INSERT INTO certificates(id,domains,status,source,challenge_type,expires_at) VALUES
        ('open','[\"open.example.test\"]','issued','acme','dns-01',$1),
        ('now','[\"now.example.test\"]','issued','acme','dns-01',$2),
        ('ended','[\"a.example.test\",\"b.example.test\"]','issued','acme','dns-01',$3)",
        &[&(now + second),&now,&(now - chrono::Duration::days(9))]).await.unwrap();
    assert_eq!(sweep_due(&db.state, now).await.unwrap(), 3);
    for (id, body, days) in [
        ("open", "open.example.test — 약 1일 남음", "1"),
        ("now", "now.example.test 인증서가 만료됐습니다.", "0"),
        ("ended", "a.example.test, b.example.test 인증서가 만료됐습니다.", "0"),
    ] {
        let row = db.client.query_one("SELECT title,body,data->>'daysLeft' FROM notifications WHERE data->>'certificateId'=$1", &[&id]).await.unwrap();
        assert_eq!((row.get::<_, &str>(0), row.get::<_, &str>(1)), ("인증서 갱신 필요 (DNS-01)", body));
        assert_eq!(row.get::<_, &str>(2), days, "{id}: no negative days after the end");
    }
}

/// A whole second: the database keeps microseconds.
fn end() -> chrono::DateTime<Utc> {
    chrono::DateTime::from_timestamp(1_800_000_000, 0).unwrap()
}
async fn dns_certificate(db: &TestDb, expires: chrono::DateTime<Utc>) {
    db.client.execute("INSERT INTO certificates(id,domains,status,source,challenge_type,expires_at) VALUES ('c','[\"example.test\"]','issued','acme','dns-01',$1)",&[&expires]).await.unwrap();
}
async fn dns_notices(db: &TestDb) -> Vec<String> {
    db.client
        .query(
            "SELECT body FROM notifications WHERE type='cert.renewal_due' ORDER BY created_at,id",
            &[],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(0))
        .collect()
}
/// Sweeps at each offset from `end()` and compares the number of new notices.
async fn sweeps(db: &TestDb, steps: &[(chrono::Duration, usize)]) {
    for (offset, inserted) in steps {
        assert_eq!(
            sweep_due(&db.state, end() + *offset).await.unwrap(),
            *inserted,
            "sweep {offset} from the end"
        );
    }
}
const ENDED: &str = "example.test 인증서가 만료됐습니다.";

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn without_a_target_the_end_of_a_dns_certificate_gets_one_notice() {
    use chrono::Duration;
    let db = test_db().await;
    dns_certificate(&db, end()).await;
    sweeps(
        &db,
        &[
            (Duration::days(-29), 1),
            (Duration::hours(-12), 0),
            (Duration::microseconds(-1), 0),
        ],
    )
    .await;
    let (first, second) = tokio::join!(sweep_due(&db.state, end()), sweep_due(&db.state, end()));
    assert_eq!(
        first.unwrap() + second.unwrap(),
        1,
        "on the end itself, once for two sweeps"
    );
    sweeps(
        &db,
        &[
            (Duration::zero(), 0),
            (Duration::hours(12), 0),
            (Duration::days(8), 0),
            (Duration::days(60), 0),
        ],
    )
    .await;
    assert_eq!(
        dns_notices(&db).await,
        ["example.test — 약 29일 남음", ENDED]
    );
    let row = db
        .client
        .query_one(
            "SELECT title,severity::text,link,data->>'daysLeft' FROM notifications WHERE body=$1",
            &[&ENDED],
        )
        .await
        .unwrap();
    assert_eq!(
        (
            row.get::<_, &str>(0),
            row.get::<_, &str>(1),
            row.get::<_, &str>(2),
            row.get::<_, &str>(3)
        ),
        (
            "인증서 갱신 필요 (DNS-01)",
            "warning",
            "/certificates/c",
            "0"
        )
    );

    // Retention removes the reminder, then the notice of the end. Neither comes back.
    sweeps(&db, &[(Duration::days(62), 0), (Duration::days(63), 0)]).await;
    assert_eq!(dns_notices(&db).await, [ENDED]);
    sweeps(
        &db,
        &[
            (Duration::days(90), 0),
            (Duration::days(91), 0),
            (Duration::days(92), 0),
            (Duration::days(200), 0),
        ],
    )
    .await;
    assert!(dns_notices(&db).await.is_empty());
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn an_end_that_is_met_late_gets_its_notice_only_within_the_retention() {
    use chrono::Duration;
    for (late, inserted) in [
        (Duration::days(20), 1),
        (Duration::days(90) - Duration::microseconds(1), 1),
        (Duration::days(90), 0),
    ] {
        let db = test_db().await;
        dns_certificate(&db, end()).await;
        sweeps(&db, &[(late, inserted), (late + Duration::hours(12), 0)]).await;
        assert_eq!(dns_notices(&db).await, vec![ENDED; inserted], "{late}");
    }
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_restart_does_not_repeat_the_notice_of_the_end() {
    let db = test_db().await;
    dns_certificate(&db, Utc::now() - chrono::Duration::days(1)).await;
    let swept = "SELECT count(*) FROM notifications WHERE type='cert.renewal_due' AND delivery_planned_at IS NULL";
    for start in ["first start", "restart"] {
        // The new process shares nothing with the old one but the database and the key file.
        let state = nwui_api::state::AppState::new((*db.state.config).clone()).unwrap();
        let worker = nwui_api::notifications::start(state);
        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            while db
                .client
                .query_one(swept, &[])
                .await
                .unwrap()
                .get::<_, i64>(0)
                == 0
            {
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
        })
        .await
        .expect(start);
        worker.shutdown().await;
        assert_eq!(dns_notices(&db).await, [ENDED], "{start}");
        // Only a sweep opens it again, so the next round of this loop waits for one.
        db.client
            .execute("UPDATE notifications SET delivery_planned_at=now()", &[])
            .await
            .unwrap();
    }
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_renewal_ends_the_old_notice_and_the_new_end_gets_its_own() {
    use chrono::Duration;
    let db = test_db().await;
    dns_certificate(&db, end()).await;
    sweeps(&db, &[(Duration::days(-3), 1), (Duration::zero(), 1)]).await;
    // What `certificates/jobs.rs` stores for a renewed certificate.
    db.client
        .execute(
            "UPDATE certificates SET expires_at=$1,renewal_notice_sent_at=NULL",
            &[&(end() + Duration::days(40))],
        )
        .await
        .unwrap();
    sweeps(
        &db,
        &[
            (Duration::hours(1), 0),
            (Duration::days(9), 0),
            (Duration::days(11), 1),
            (Duration::days(39), 0),
            (Duration::days(40), 1),
            (Duration::days(40) + Duration::hours(12), 0),
            (Duration::days(48), 0),
        ],
    )
    .await;
    assert_eq!(
        dns_notices(&db).await,
        [
            "example.test — 약 3일 남음",
            ENDED,
            "example.test — 약 29일 남음",
            ENDED
        ]
    );
}

/// The target is served from the notices that are there. Its delivery frees the key of the reminder.
#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_target_added_and_removed_after_the_end_brings_no_second_notice() {
    use chrono::Duration;
    let day = Duration::days;
    // Before the target: the reminder still there, never made, or already pruned.
    for (before, added, notices) in [
        (
            vec![(day(-10), 1), (day(0), 1)],
            day(1),
            vec!["example.test — 약 10일 남음", ENDED],
        ),
        (vec![(day(1), 1)], day(2), vec![ENDED]),
        (
            vec![(day(-29), 1), (day(0), 1), (day(62), 0)],
            day(63),
            vec![ENDED],
        ),
    ] {
        let db = test_db().await;
        let (url, seen, server) = receiver().await;
        dns_certificate(&db, end()).await;
        sweeps(&db, &before).await;
        assert_eq!(dns_notices(&db).await, notices);

        target(&db, &url).await;
        sweeps(&db, &[(added, 0)]).await;
        assert_eq!(
            plan(&db.state, end() + added).await.unwrap(),
            1,
            "added at {added}"
        );
        assert_eq!(dispatch_once(&db.state, end() + added).await.unwrap(), 1);
        assert_eq!(seen.lock().unwrap().len(), 1);

        db.client
            .execute("DELETE FROM webhook_targets", &[])
            .await
            .unwrap();
        sweeps(
            &db,
            &[
                (added + Duration::hours(12), 0),
                (added + day(6), 0),
                (added + day(8), 0),
            ],
        )
        .await;
        assert_eq!(dns_notices(&db).await, notices, "added at {added}");

        // Added again, it gets the usual new notice seven days after the last one, and no other.
        target(&db, &url).await;
        sweeps(&db, &[(added + day(9), 1), (added + day(10), 0)]).await;
        db.client
            .execute("DELETE FROM webhook_targets", &[])
            .await
            .unwrap();
        sweeps(&db, &[(added + day(18), 0)]).await;
        assert_eq!(
            dns_notices(&db)
                .await
                .iter()
                .filter(|body| *body == ENDED)
                .count(),
            2
        );
        server.abort();
    }
}

/// With a target the seven-day rounds tell the end. A target that does not take the reminder is none.
#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn only_a_target_that_takes_the_reminder_replaces_the_notice_of_the_end() {
    use chrono::Duration;
    let day = Duration::days;
    for (change, after) in [
        // Delivered three days before the end: the next round is on day four.
        ("", vec![(day(0), 0), (day(3), 0), (day(5), 1)]),
        (
            "UPDATE webhook_targets SET enabled=false",
            vec![(day(0), 1), (day(3), 0), (day(5), 0)],
        ),
        (
            "UPDATE webhook_targets SET events='[\"cert.issued\"]'",
            vec![(day(0), 1), (day(3), 0), (day(5), 0)],
        ),
        (
            "DELETE FROM webhook_targets",
            vec![(day(0), 1), (day(3), 0), (day(5), 0)],
        ),
    ] {
        let db = test_db().await;
        let (url, seen, server) = receiver().await;
        target(&db, &url).await;
        dns_certificate(&db, end()).await;
        sweeps(&db, &[(day(-3), 1)]).await;
        assert_eq!(plan(&db.state, end() + day(-3)).await.unwrap(), 1);
        assert_eq!(dispatch_once(&db.state, end() + day(-3)).await.unwrap(), 1);
        assert_eq!(seen.lock().unwrap().len(), 1);
        db.client.batch_execute(change).await.unwrap();
        sweeps(&db, &after).await;
        assert_eq!(
            dns_notices(&db).await,
            ["example.test — 약 3일 남음", ENDED],
            "{change}"
        );
        server.abort();
    }
}

/// One pass of the worker at an offset from `end()`. Returns the number of new notices.
async fn worker_pass(db: &TestDb, offset: chrono::Duration) -> usize {
    let now = end() + offset;
    let inserted = sweep_due(&db.state, now).await.unwrap();
    plan(&db.state, now).await.unwrap();
    dispatch_once(&db.state, now).await.unwrap();
    inserted
}

/// No mail starts a next round while SMTP is off. Switched on later, it serves the row that is there.
#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_mail_recipient_replaces_the_notice_of_the_end_only_while_smtp_is_enabled() {
    use chrono::Duration;
    let day = Duration::days;
    let smtp = "INSERT INTO smtp_settings(id,enabled,host,port,from_email,reject_unauthorized)
        VALUES ('current',$1,$2,$3,'from@example.test',false) ON CONFLICT(id) DO UPDATE SET enabled=$1";
    for off_row in [false, true] {
        // Before SMTP is on: the reminder still there, never made, or already pruned.
        for (before, on, notices) in [
            (
                vec![(day(-10), 1), (day(0), 1), (Duration::hours(12), 0)],
                day(1),
                vec!["example.test — 약 10일 남음", ENDED],
            ),
            (
                vec![(day(0), 1), (Duration::hours(12), 0)],
                day(1),
                vec![ENDED],
            ),
            (
                vec![(day(-29), 1), (day(0), 1), (day(62), 0)],
                day(63),
                vec![ENDED],
            ),
        ] {
            let db = test_db().await;
            let (port, seen) = outbound_support::fake_smtp().await;
            let host = outbound_support::peer_host();
            let port = i32::from(port);
            let mails = || {
                let lines = seen.lock().unwrap();
                lines
                    .iter()
                    .filter(|line| line.starts_with("RCPT TO:"))
                    .count()
            };
            db.client.execute("INSERT INTO mail_recipients(id,address,events) VALUES ('m','to@example.test','[\"cert.renewal_due\"]')",&[]).await.unwrap();
            if off_row {
                db.client
                    .execute(smtp, &[&false, &host, &port])
                    .await
                    .unwrap();
            }
            dns_certificate(&db, end()).await;
            for (at, inserted) in before {
                assert_eq!(
                    worker_pass(&db, at).await,
                    inserted,
                    "off row {off_row}, at {at}"
                );
            }
            assert_eq!(
                dns_notices(&db).await,
                notices,
                "off row {off_row}, on at {on}"
            );
            assert_eq!(mails(), 0);

            db.client
                .execute(smtp, &[&true, &host, &port])
                .await
                .unwrap();
            for at in [on, on + Duration::hours(12)] {
                assert_eq!(worker_pass(&db, at).await, 0, "off row {off_row}, at {at}");
                assert_eq!(mails(), 1, "off row {off_row}, at {at}");
            }

            db.client
                .execute(smtp, &[&false, &host, &port])
                .await
                .unwrap();
            for at in [on + day(1), on + day(8), on + day(20)] {
                assert_eq!(worker_pass(&db, at).await, 0, "off row {off_row}, at {at}");
            }
            assert_eq!(mails(), 1);
            assert_eq!(
                dns_notices(&db).await,
                notices,
                "off row {off_row}, on at {on}"
            );
        }
    }
}

/// The seven-day rounds start only after a delivery, so a target that gets none cannot tell the end.
#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_target_that_never_got_the_reminder_leaves_the_end_one_notice() {
    use chrono::Duration;
    let day = Duration::days;
    let reminder = "example.test — 약 10일 남음";
    for (webhook, change, status, sent_later) in [
        // Migration 0043 holds what was still open.
        (
            Some("/hook"),
            "UPDATE notification_deliveries SET status='held_'||status,lease_owner=NULL",
            "held_pending",
            0,
        ),
        // `backup/restore.rs` closes what was still open in the backup.
        (
            Some("/hook"),
            "UPDATE notification_deliveries SET status='cancelled',lease_until=NULL,lease_owner=NULL",
            "cancelled",
            1,
        ),
        (Some("/gone"), "", "failed", 0),
        // Mail, with an SMTP password that can no longer be opened.
        (None, "", "pending", 0),
    ] {
        let db = test_db().await;
        let (url, seen, server) = receiver().await;
        if let Some(path) = webhook {
            target(&db, &url.replace("/hook", path)).await;
        } else {
            db.client.batch_execute(
                "INSERT INTO mail_recipients(id,address,events) VALUES ('m','to@example.test','[\"cert.renewal_due\"]');
                 INSERT INTO smtp_settings(id,enabled,host,port,from_email,password_enc)
                 VALUES ('current',true,'127.0.0.1',1,'from@example.test','unreadable')",
            ).await.unwrap();
        }
        dns_certificate(&db, end()).await;
        let first = end() + day(-10);
        assert_eq!(sweep_due(&db.state, first).await.unwrap(), 1);
        assert_eq!(plan(&db.state, first).await.unwrap(), 1);
        db.client.batch_execute(change).await.unwrap();
        for (at, inserted) in [
            (Duration::hours(-12), 0),
            (day(0), 1),
            (Duration::hours(12), 0),
            (day(8), 0),
            (day(60), 0),
        ] {
            assert_eq!(worker_pass(&db, at).await, inserted, "{status} at {at}");
        }
        assert_eq!(dns_notices(&db).await, [reminder, ENDED], "{status}");
        assert!(seen.lock().unwrap().is_empty(), "{status}");
        let receipt = db
            .client
            .query_one(
                "SELECT n.body,d.status FROM notification_deliveries d
                 JOIN notifications n ON n.id=d.notification_id",
                &[],
            )
            .await
            .expect("only the reminder is planned");
        assert_eq!(
            (receipt.get::<_, &str>(0), receipt.get::<_, &str>(1)),
            (reminder, status)
        );

        // Retention removes the reminder unless it is held. The notice of the end then takes its key.
        let held = status == "held_pending";
        for at in [day(81), day(82), day(83)] {
            assert_eq!(worker_pass(&db, at).await, 0, "{status} at {at}");
        }
        assert_eq!(seen.lock().unwrap().len(), sent_later, "{status}");
        if held {
            assert_eq!(dns_notices(&db).await, [reminder, ENDED]);
            for at in [day(91), day(92)] {
                assert_eq!(worker_pass(&db, at).await, 0, "{status} at {at}");
            }
            assert_eq!(dns_notices(&db).await, [reminder]);
            assert!(seen.lock().unwrap().is_empty());
        } else {
            assert_eq!(dns_notices(&db).await, [ENDED], "{status}");
        }
        server.abort();
    }
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_webhook_that_answers_again_after_the_end_gets_one_message_and_then_its_rounds() {
    use axum::http::StatusCode;
    use chrono::Duration;
    use std::sync::atomic::{AtomicBool, Ordering};
    let day = Duration::days;
    // The first answer is stored as `failed` and reopened by the sweep, the second stays `pending`.
    for refusal in [StatusCode::NOT_FOUND, StatusCode::SERVICE_UNAVAILABLE] {
        // It answers again while the reminder still waits, or after that one was pruned.
        for (first, refused, again, notices) in [
            (
                day(-10),
                vec![(day(0), 1), (Duration::hours(12), 0), (day(20), 0)],
                day(21),
                vec!["example.test — 약 10일 남음", ENDED],
            ),
            (
                day(-29),
                vec![(day(0), 1), (day(20), 0), (day(62), 0), (day(63), 0)],
                day(70),
                vec![ENDED],
            ),
        ] {
            let db = test_db().await;
            let answers = Arc::new(AtomicBool::new(false));
            let accepted = Arc::new(Mutex::new(Vec::<String>::new()));
            let (switch, bodies) = (answers.clone(), accepted.clone());
            let app = axum::Router::new().route(
                "/hook",
                axum::routing::post(move |body: String| {
                    let (switch, bodies) = (switch.clone(), bodies.clone());
                    async move {
                        if !switch.load(Ordering::SeqCst) {
                            return refusal;
                        }
                        bodies.lock().unwrap().push(body);
                        StatusCode::NO_CONTENT
                    }
                }),
            );
            let listener = tokio::net::TcpListener::bind((outbound_support::peer_ip(), 0))
                .await
                .unwrap();
            let url = format!("http://{}/hook", listener.local_addr().unwrap());
            let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            target(&db, &url).await;
            dns_certificate(&db, end()).await;
            assert_eq!(worker_pass(&db, first).await, 1);
            for (at, inserted) in refused {
                assert_eq!(worker_pass(&db, at).await, inserted, "{refusal} at {at}");
            }
            assert_eq!(dns_notices(&db).await, notices, "{refusal} until {again}");
            assert!(accepted.lock().unwrap().is_empty());

            answers.store(true, Ordering::SeqCst);
            for at in [again, again + Duration::hours(12), again + day(6)] {
                assert_eq!(worker_pass(&db, at).await, 0, "{refusal} at {at}");
                let accepted = accepted.lock().unwrap();
                assert_eq!(accepted.len(), 1, "{refusal} at {at}");
                assert!(accepted[0].contains(ENDED), "{}", accepted[0]);
            }
            let receipts = "SELECT count(*) FROM notification_deliveries";
            assert_eq!(
                db.client
                    .query_one(receipts, &[])
                    .await
                    .unwrap()
                    .get::<_, i64>(0),
                1,
                "{refusal}: one of the two notices is sent"
            );
            assert_eq!(dns_notices(&db).await, notices, "{refusal} from {again}");

            assert_eq!(worker_pass(&db, again + day(8)).await, 1);
            assert_eq!(accepted.lock().unwrap().len(), 2);
            server.abort();
        }
    }
}

/// Every round is delivered here. The second target refuses all of them and changes nothing.
#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_delivered_notice_does_not_take_the_key_after_a_cleared_marker() {
    use chrono::Duration;
    let day = Duration::days;
    let db = test_db().await;
    let (url, seen, server) = receiver().await;
    target(&db, &url).await;
    let refusing = db
        .state
        .secrets
        .seal(&url.replace("/hook", "/gone"))
        .unwrap();
    db.client.execute("INSERT INTO webhook_targets(id,name,url_enc,events) VALUES ('x','refuses',$1,'[\"cert.renewal_due\"]')",&[&refusing]).await.unwrap();
    dns_certificate(&db, end()).await;
    for round in 0..13 {
        let at = day(8 * round - 29);
        assert_eq!(worker_pass(&db, at).await, 1, "round at {at}");
        if round == 3 {
            // The end, five days after a delivery: the next round tells it.
            for at in [day(0), Duration::hours(12)] {
                assert_eq!(worker_pass(&db, at).await, 0, "at {at}");
            }
        }
    }
    assert_eq!(seen.lock().unwrap().len(), 13);
    let initial = "SELECT count(*) FROM notifications WHERE dedupe_key LIKE '%:initial'";
    assert_eq!(
        db.client
            .query_one(initial, &[])
            .await
            .unwrap()
            .get::<_, i64>(0),
        0,
        "the first reminder is pruned"
    );

    // What `certificates/service.rs` stores when the challenge type changes, here to HTTP-01 and back.
    db.client
        .execute("UPDATE certificates SET renewal_notice_sent_at=NULL", &[])
        .await
        .unwrap();
    for (at, inserted, sent) in [(68, 1, 14), (69, 0, 14), (76, 1, 15)] {
        assert_eq!(worker_pass(&db, day(at)).await, inserted, "day {at}");
        assert_eq!(seen.lock().unwrap().len(), sent, "day {at}");
    }
    server.abort();
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn renewal_cancels_stale_unsent_due_deliveries() {
    let db = test_db().await;
    let now = Utc::now();
    let expires = now + chrono::Duration::days(5);
    let (url, seen, server) = receiver().await;
    target(&db, &url).await;
    db.client.execute("INSERT INTO certificates(id,domains,status,source,challenge_type,expires_at) VALUES ('c','[\"example.test\"]','issued','acme','dns-01',$1)",&[&expires]).await.unwrap();
    sweep_due(&db.state, now).await.unwrap();
    plan(&db.state, now).await.unwrap();
    db.client
        .execute(
            "UPDATE certificates SET expires_at=$1 WHERE id='c'",
            &[&(now + chrono::Duration::days(90))],
        )
        .await
        .unwrap();
    dispatch_once(&db.state, now).await.unwrap();
    assert!(seen.lock().unwrap().is_empty());
    assert_eq!(
        db.client
            .query_one("SELECT status FROM notification_deliveries", &[])
            .await
            .unwrap()
            .get::<_, String>(0),
        "cancelled"
    );
    server.abort();
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_reminder_met_while_its_target_is_off_returns_once() {
    use chrono::Duration;
    let dns = "INSERT INTO certificates(id,domains,status,source,challenge_type,expires_at)
        VALUES ('c','[\"example.test\"]','issued','acme','dns-01',$1)";
    let uploaded = "INSERT INTO certificates(id,domains,status,source,expires_at)
        VALUES ('c','[\"example.test\"]','issued','manual',$1)";
    let on = "UPDATE webhook_targets SET enabled=true,events='[\"cert.renewal_due\",\"cert.replacement_due\"]'";
    let disabled = "UPDATE webhook_targets SET enabled=false";
    let unticked = "UPDATE webhook_targets SET events='[\"cert.issued\"]'";
    let status = "SELECT status FROM notification_deliveries";
    for (certificate, off) in [(dns, disabled), (dns, unticked), (uploaded, disabled), (uploaded, unticked)] {
        let db = test_db().await;
        let (url, seen, server) = receiver().await;
        target(&db, &url).await;
        db.client.batch_execute(on).await.unwrap();
        let now = Utc::now();
        db.client.execute(certificate, &[&(now + Duration::days(12))]).await.unwrap();
        assert_eq!(sweep_due(&db.state, now).await.unwrap(), 1);
        assert_eq!(plan(&db.state, now).await.unwrap(), 1);

        db.client.batch_execute(off).await.unwrap();
        assert_eq!(dispatch_once(&db.state, now).await.unwrap(), 1);
        assert!(seen.lock().unwrap().is_empty());
        assert_eq!(db.client.query_one(status, &[]).await.unwrap().get::<_, String>(0), "failed", "{certificate} {off}");
        assert!(db.client.query_one("SELECT last_attempt_at IS NULL FROM webhook_targets", &[]).await.unwrap().get::<_, bool>(0));

        let still_off = now + Duration::hours(12);
        assert_eq!(sweep_due(&db.state, still_off).await.unwrap(), 0);
        assert_eq!(plan(&db.state, still_off).await.unwrap(), 0);
        assert_eq!(dispatch_once(&db.state, still_off).await.unwrap(), 0, "a sweep must not take up a parked reminder");
        assert_eq!(db.client.query_one(status, &[]).await.unwrap().get::<_, String>(0), "failed");

        db.client.batch_execute(on).await.unwrap();
        for (hours, sent) in [(24, 1), (36, 0)] {
            let sweep = now + Duration::hours(hours);
            assert_eq!(sweep_due(&db.state, sweep).await.unwrap(), 0);
            assert_eq!(plan(&db.state, sweep).await.unwrap(), 0);
            assert_eq!(dispatch_once(&db.state, sweep).await.unwrap(), sent, "{certificate} {off} at {hours} hours");
            assert_eq!(seen.lock().unwrap().len(), 1);
        }
        assert_eq!(db.client.query_one(status, &[]).await.unwrap().get::<_, String>(0), "delivered");
        assert!(db.client.query_one("SELECT renewal_notice_sent_at IS NOT NULL FROM certificates", &[]).await.unwrap().get::<_, bool>(0));
        server.abort();
    }
}

const REMINDER_CERTIFICATES: [(&str, bool); 2] = [
    ("INSERT INTO certificates(id,domains,status,source,challenge_type,expires_at)
        VALUES ('c','[\"example.test\"]','issued','acme','dns-01',$1)", true),
    ("INSERT INTO certificates(id,domains,status,source,expires_at)
        VALUES ('c','[\"example.test\"]','issued','manual',$1)", false),
];

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_parked_reminder_beside_a_delivered_one_returns_at_the_sweep_or_with_the_next_round() {
    use chrono::Duration;
    for (certificate, dns) in REMINDER_CERTIFICATES {
        let db = test_db().await;
        let now = Utc::now();
        let (first_url, first, first_server) = receiver().await;
        let (parked_url, parked, parked_server) = receiver().await;
        for (id, url) in [("first", &first_url), ("parked", &parked_url)] {
            let sealed = db.state.secrets.seal(url).unwrap();
            db.client.execute("INSERT INTO webhook_targets(id,name,url_enc,events)
                VALUES ($1,$1,$2,'[\"cert.renewal_due\",\"cert.replacement_due\"]')", &[&id, &sealed]).await.unwrap();
        }
        let sent = || (first.lock().unwrap().len(), parked.lock().unwrap().len());
        db.client.execute(certificate, &[&(now + Duration::days(12))]).await.unwrap();
        assert_eq!(sweep_due(&db.state, now).await.unwrap(), 1);
        assert_eq!(plan(&db.state, now).await.unwrap(), 2);
        db.client.batch_execute("UPDATE webhook_targets SET enabled=false WHERE id='parked'").await.unwrap();
        assert_eq!(dispatch_once(&db.state, now).await.unwrap(), 2);
        assert_eq!(sent(), (1, 0));
        let status = "SELECT status FROM notification_deliveries WHERE target_id='parked' ORDER BY next_attempt_at LIMIT 1";
        assert_eq!(db.client.query_one(status, &[]).await.unwrap().get::<_, String>(0), "failed");
        db.client.batch_execute("UPDATE webhook_targets SET enabled=true WHERE id='parked'").await.unwrap();

        // An uploaded certificate is swept every time. DNS-01 rests for seven days after a success.
        let sweeps = if dns {
            [(12, 0, 0, (1, 0)), (7 * 24 - 1, 0, 0, (1, 0)), (7 * 24 + 1, 1, 2, (2, 1))]
        } else {
            [(12, 0, 0, (1, 1)), (24, 0, 0, (1, 1)), (7 * 24 - 1, 0, 0, (1, 1))]
        };
        for (hours, inserted, planned, total) in sweeps {
            let sweep = now + Duration::hours(hours);
            assert_eq!(sweep_due(&db.state, sweep).await.unwrap(), inserted, "dns={dns} at {hours} hours");
            assert_eq!(plan(&db.state, sweep).await.unwrap(), planned, "dns={dns} at {hours} hours");
            dispatch_once(&db.state, sweep).await.unwrap();
            assert_eq!(sent(), total, "dns={dns} at {hours} hours");
        }
        assert_eq!(db.client.query_one(status, &[]).await.unwrap().get::<_, String>(0), if dns { "failed" } else { "delivered" });
        first_server.abort();
        parked_server.abort();
    }
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_parked_reminder_goes_once_to_the_address_saved_when_its_recipient_is_switched_on() {
    use chrono::Duration;
    let actor = nwui_api::auth::principal::UserPrincipal::from(nwui_api::auth::principal::SessionPrincipal {
        user_id: "u1".into(), email: None, name: None, role: nwui_api::contracts::Role::Admin, session_version: 3,
        totp_enabled: false, requires_2fa: false, mfa_verified: true, signed_in_at: None, expires_at: i64::MAX,
    });
    for (certificate, dns) in REMINDER_CERTIFICATES {
        // Saved without a new address, the parked receipt itself is taken up again.
        for (address, planned, receipts) in [
            ("new@example.test", 1, vec![(0, "failed"), (1, "delivered")]),
            ("old@example.test", 0, vec![(0, "delivered")]),
        ] {
            let db = test_db().await;
            let now = Utc::now();
            insert_user(&db.client, UserRow { role: "admin", ..Default::default() }, None).await;
            let (port, seen) = outbound_support::fake_smtp().await;
            db.client.execute("INSERT INTO smtp_settings(id,enabled,host,port,from_email,reject_unauthorized)
                VALUES ('current',true,$1,$2,'from@example.test',false)", &[&outbound_support::peer_host(), &i32::from(port)]).await.unwrap();
            db.client.batch_execute("INSERT INTO mail_recipients(id,address,events) VALUES
                ('m','old@example.test','[\"cert.renewal_due\",\"cert.replacement_due\"]')").await.unwrap();
            db.client.execute(certificate, &[&(now + Duration::days(12))]).await.unwrap();
            assert_eq!(sweep_due(&db.state, now).await.unwrap(), 1);
            assert_eq!(plan(&db.state, now).await.unwrap(), 1);
            db.client.batch_execute("UPDATE mail_recipients SET enabled=false").await.unwrap();
            assert_eq!(dispatch_once(&db.state, now).await.unwrap(), 1);

            let mut form = nwui_api::contracts::FormInput::default();
            for (name, values) in [
                ("id", vec!["m"]), ("address", vec![address]), ("enabled", vec!["true"]),
                ("events", vec!["cert.renewal_due", "cert.replacement_due"]),
            ] {
                form.fields.insert(name.into(), values.into_iter().map(String::from).collect());
            }
            assert!(nwui_api::admin::mail_recipients::update(&db.state, &actor, &ctx(), &form).await.is_ok());

            for (hours, planned, sent) in [(12, planned, 1), (24, 0, 0)] {
                let sweep = now + Duration::hours(hours);
                assert_eq!(sweep_due(&db.state, sweep).await.unwrap(), 0);
                assert_eq!(plan(&db.state, sweep).await.unwrap(), planned, "dns={dns} {address} at {hours} hours");
                assert_eq!(dispatch_once(&db.state, sweep).await.unwrap(), sent, "dns={dns} {address} at {hours} hours");
            }
            let rows = db.client.query("SELECT destination_generation,status FROM notification_deliveries ORDER BY 1", &[]).await.unwrap();
            let rows = rows.iter().map(|row| (row.get::<_, i64>(0), row.get::<_, &str>(1))).collect::<Vec<_>>();
            assert_eq!(rows, receipts, "dns={dns} {address}");
            let recipients = seen.lock().unwrap().iter().filter(|line| line.starts_with("RCPT TO:")).cloned().collect::<Vec<_>>();
            assert_eq!(recipients, [format!("RCPT TO:<{address}>")], "dns={dns}");
        }
    }
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn only_an_open_reminder_with_a_remaining_target_is_kept() {
    let db = test_db().await;
    let now = Utc::now();
    target(&db, "http://127.0.0.1:1/hook").await;
    event(&db).await;
    db.client.execute("INSERT INTO certificates(id,domains,status,source,challenge_type,expires_at) VALUES
        ('open','[\"open.example.test\"]','issued','acme','dns-01',$1),
        ('renewed','[\"renewed.example.test\"]','issued','acme','dns-01',$1)",
        &[&(now + chrono::Duration::days(12))]).await.unwrap();
    db.client.execute("INSERT INTO mail_recipients(id,address,events) VALUES ('gone','to@example.test','[\"cert.renewal_due\"]')",&[]).await.unwrap();
    assert_eq!(sweep_due(&db.state, now).await.unwrap(), 2);
    assert_eq!(plan(&db.state, now).await.unwrap(), 5);
    db.client.execute("UPDATE certificates SET expires_at=$1 WHERE id='renewed'",&[&(now + chrono::Duration::days(90))]).await.unwrap();
    db.client.batch_execute("UPDATE webhook_targets SET enabled=false; DELETE FROM mail_recipients").await.unwrap();
    let mut settled = 0;
    for _ in 0..2 {
        settled += dispatch_once(&db.state, now).await.unwrap();
    }
    assert_eq!(settled, 5);
    let rows = db.client.query(
        "SELECT n.type,n.data->>'certificateId',d.target_id,d.status
         FROM notification_deliveries d JOIN notifications n ON n.id=d.notification_id ORDER BY 1,2,3", &[],
    ).await.unwrap();
    let rows = rows.iter()
        .map(|row| (row.get::<_, &str>(0), row.get::<_, Option<&str>>(1), row.get::<_, &str>(2), row.get::<_, &str>(3)))
        .collect::<Vec<_>>();
    assert_eq!(rows, [
        ("cert.issued", None, "w", "cancelled"),
        ("cert.renewal_due", Some("open"), "gone", "cancelled"),
        ("cert.renewal_due", Some("open"), "w", "failed"),
        ("cert.renewal_due", Some("renewed"), "gone", "cancelled"),
        ("cert.renewal_due", Some("renewed"), "w", "cancelled"),
    ]);
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_dns_reminder_closed_by_a_restore_stays_closed() {
    let db = test_db().await;
    let now = Utc::now();
    db.client.execute("INSERT INTO certificates(id,domains,status,source,challenge_type,expires_at) VALUES ('c','[\"example.test\"]','issued','acme','dns-01',$1)",&[&(now + chrono::Duration::days(12))]).await.unwrap();
    db.client.execute("INSERT INTO mail_recipients(id,address,events) VALUES ('m','to@example.test','[\"cert.renewal_due\"]')",&[]).await.unwrap();
    assert_eq!(sweep_due(&db.state, now).await.unwrap(), 1);
    assert_eq!(plan(&db.state, now).await.unwrap(), 1);
    // What `backup/restore.rs` does to receipts that were still open in the backup.
    db.client.execute("UPDATE notification_deliveries SET status='cancelled',lease_until=NULL,lease_owner=NULL WHERE status IN ('pending','delivering')",&[]).await.unwrap();
    for hours in [12, 24] {
        let later = now + chrono::Duration::hours(hours);
        assert_eq!(sweep_due(&db.state, later).await.unwrap(), 0);
        assert_eq!(plan(&db.state, later).await.unwrap(), 0);
        assert_eq!(db.client.query_one("SELECT status FROM notification_deliveries",&[]).await.unwrap().get::<_,String>(0),"cancelled");
        assert_eq!(dispatch_once(&db.state, later).await.unwrap(), 0);
    }
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn planning_failure_rolls_back_receipts_and_keeps_event_discoverable() {
    let db = test_db().await;
    target(&db, "http://127.0.0.1:1/hook").await;
    event(&db).await;
    db.client.batch_execute("CREATE FUNCTION reject_plan() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test'; END $$; CREATE TRIGGER reject_plan BEFORE UPDATE ON notifications FOR EACH ROW EXECUTE FUNCTION reject_plan();").await.unwrap();
    assert!(plan(&db.state, Utc::now()).await.is_err());
    assert_eq!(
        db.client
            .query_one("SELECT count(*) FROM notification_deliveries", &[])
            .await
            .unwrap()
            .get::<_, i64>(0),
        0
    );
    assert!(
        db.client
            .query_one("SELECT delivery_planned_at FROM notifications", &[])
            .await
            .unwrap()
            .get::<_, Option<chrono::DateTime<Utc>>>(0)
            .is_none()
    );
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn an_unreachable_webhook_says_what_to_check() {
    let db = test_db().await;
    let listener = tokio::net::TcpListener::bind((outbound_support::peer_ip(),0)).await.unwrap();
    let url = format!("http://{}/hook", listener.local_addr().unwrap());
    drop(listener);
    target(&db, &url).await;
    event(&db).await;
    let now = Utc::now();
    plan(&db.state, now).await.unwrap();
    dispatch_once(&db.state, now).await.unwrap();
    let row = db.client.query_one("SELECT last_error,last_status FROM webhook_targets WHERE id='w'", &[]).await.unwrap();
    assert_eq!(row.get::<_, &str>(0), "Webhook을 보내지 못했습니다. 주소와 연결을 확인하세요.");
    assert_eq!(row.get::<_, Option<i32>>(1), None);
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn webhook_retry_uses_stable_id_and_never_persists_response_secrets() {
    let db = test_db().await;
    let seen = Arc::new(Mutex::new(Vec::<String>::new()));
    let observed = seen.clone();
    let app = axum::Router::new().route(
        "/secret-path",
        axum::routing::post(move |headers: axum::http::HeaderMap| {
            let observed = observed.clone();
            async move {
                let mut log = observed.lock().unwrap();
                log.push(headers["idempotency-key"].to_str().unwrap().to_owned());
                (
                    if log.len() == 1 {
                        axum::http::StatusCode::SERVICE_UNAVAILABLE
                    } else {
                        axum::http::StatusCode::NO_CONTENT
                    },
                    "response-secret-value",
                )
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind((outbound_support::peer_ip(),0)).await.unwrap();
    let url = format!("http://{}/secret-path", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    target(&db, &url).await;
    event(&db).await;
    let now = Utc::now();
    plan(&db.state, now).await.unwrap();
    dispatch_once(&db.state, now).await.unwrap();
    let error: String = db
        .client
        .query_one("SELECT last_error FROM notification_deliveries", &[])
        .await
        .unwrap()
        .get(0);
    assert_eq!(error, "Webhook을 보내지 못했습니다. (HTTP 503)");
    dispatch_once(&db.state, now + chrono::Duration::minutes(1))
        .await
        .unwrap();
    assert_eq!(seen.lock().unwrap().len(), 2);
    {
        let records = seen.lock().unwrap();
        assert_eq!(records[0], records[1]);
    }
    server.abort();
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn shutdown_drains_delivery_and_commits_receipt() {
    let db = test_db().await;
    let began = Arc::new(tokio::sync::Notify::new());
    let signal = began.clone();
    let app = axum::Router::new().route(
        "/hook",
        axum::routing::post(move || {
            let signal = signal.clone();
            async move {
                signal.notify_one();
                tokio::time::sleep(std::time::Duration::from_millis(120)).await;
                axum::http::StatusCode::NO_CONTENT
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind((outbound_support::peer_ip(),0)).await.unwrap();
    let url = format!("http://{}/hook", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    target(&db, &url).await;
    event(&db).await;
    let handle = nwui_api::notifications::start(db.state.clone());
    tokio::time::timeout(std::time::Duration::from_secs(3), began.notified())
        .await
        .unwrap();
    let mut stopped = Box::pin(handle.shutdown());
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(20), &mut stopped)
            .await
            .is_err()
    );
    tokio::time::timeout(std::time::Duration::from_secs(3), stopped)
        .await
        .unwrap();
    assert_eq!(
        db.client
            .query_one("SELECT status FROM notification_deliveries", &[])
            .await
            .unwrap()
            .get::<_, String>(0),
        "delivered"
    );
    server.abort();
}

/// A pass that is held up must not send what was true when it began.
#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_held_up_pass_plans_and_words_reminders_by_the_time_it_sends_them() {
    use std::time::Duration;
    let db = test_db().await;
    let seen = Arc::new(Mutex::new(Vec::<String>::new()));
    let bodies = seen.clone();
    let app = axum::Router::new().route("/hook", axum::routing::post(move |body: String| {
        let bodies = bodies.clone();
        async move {
            bodies.lock().unwrap().push(body);
            axum::http::StatusCode::NO_CONTENT
        }
    }));
    let listener = tokio::net::TcpListener::bind((outbound_support::peer_ip(),0)).await.unwrap();
    let url = db.state.secrets.seal(&format!("http://{}/hook", listener.local_addr().unwrap())).unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    db.client.execute("INSERT INTO webhook_targets(id,name,url_enc,events) VALUES ('w','test',$1,'[\"cert.replacement_due\"]')", &[&url]).await.unwrap();

    // `end` passes while the worker is held: two certificates end, the third loses a day.
    let now = Utc::now();
    let end = now + chrono::Duration::seconds(5);
    for (id, expires) in [("ended", end), ("unplanned", end), ("open", end + chrono::Duration::days(1))] {
        db.client.execute("INSERT INTO certificates(id,domains,status,source,expires_at) VALUES ($1,'[\"example.test\"]','issued','manual',$2)", &[&id, &expires]).await.unwrap();
    }
    assert_eq!(sweep_due(&db.state, now).await.unwrap(), 3);
    let planned = "UPDATE notifications SET delivery_planned_at=$1 WHERE data->>'certificateId'='unplanned'";
    db.client.execute(planned, &[&Some(now)]).await.unwrap();
    assert_eq!(plan(&db.state, now).await.unwrap(), 2);
    db.client.execute(planned, &[&None::<chrono::DateTime<Utc>>]).await.unwrap();

    let mut client = db.state.db.get().await.unwrap();
    let held = client.transaction().await.unwrap();
    held.query("SELECT id FROM certificates FOR UPDATE", &[]).await.unwrap();
    let worker = nwui_api::notifications::start(db.state.clone());
    wait_for_blocked(&db, 1).await.expect("the pass stops at the held certificate");
    let rest = (end - Utc::now()).to_std().expect("the pass began before the end");
    tokio::time::sleep(rest + Duration::from_millis(100)).await;
    assert!(seen.lock().unwrap().is_empty());
    held.commit().await.unwrap();

    tokio::time::timeout(Duration::from_secs(5), async {
        while db.client.query_one("SELECT count(*) FROM notification_deliveries WHERE status IN ('pending','delivering')", &[])
            .await.unwrap().get::<_, i64>(0) > 0
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.unwrap();
    worker.shutdown().await;
    let rows = db.client.query("SELECT n.data->>'certificateId',d.status FROM notification_deliveries d
        JOIN notifications n ON n.id=d.notification_id ORDER BY 1", &[]).await.unwrap();
    let rows = rows.iter().map(|row| (row.get::<_, &str>(0), row.get::<_, &str>(1))).collect::<Vec<_>>();
    assert_eq!(rows, [("ended", "cancelled"), ("open", "delivered")]);
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 1);
    assert!(seen[0].contains("만료까지 1일 남았습니다"), "{}", seen[0]);
    server.abort();
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn retention_is_bounded_and_preserves_inflight_receipts() {
    let db = test_db().await;
    let now = Utc::now();
    let old = now - chrono::Duration::days(91);
    db.client.execute("INSERT INTO notifications(id,type,severity,title,created_at) SELECT 'old'||n,'cert.issued','success','old',$1 FROM generate_series(1,20501) n",&[&old]).await.unwrap();
    event(&db).await;
    db.client.execute("INSERT INTO notification_deliveries(id,notification_id,channel,target_id,status,lease_owner,lease_until) VALUES ('active','old1','webhook','w','delivering','worker',$1)",&[&(now+chrono::Duration::minutes(1))]).await.unwrap();
    assert_eq!(prune(&db.state, now).await.unwrap(), 20000);
    assert_eq!(prune(&db.state, now).await.unwrap(), 500);
    assert_eq!(
        db.client
            .query_one("SELECT count(*) FROM notifications", &[])
            .await
            .unwrap()
            .get::<_, i64>(0),
        2
    );
    db.client
        .execute(
            "UPDATE notification_deliveries SET status='delivered' WHERE id='active'",
            &[],
        )
        .await
        .unwrap();
    assert_eq!(prune(&db.state, now).await.unwrap(), 1);
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn retention_skips_held_parents_before_the_batch_and_keeps_sibling_history() {
    use chrono::Duration;

    let db = test_db().await;
    let now = chrono::DateTime::from_timestamp(1_800_000_000, 0).unwrap();
    let cutoff = now - Duration::days(90);
    let older = cutoff - Duration::microseconds(1);
    let newer = cutoff + Duration::microseconds(1);
    db.client.execute(
        "INSERT INTO notifications(id,type,severity,title,created_at,dedupe_key) VALUES
            ('held-pending','cert.issued','success','held pending',$1,NULL),
            ('held-delivering','cert.issued','success','held delivering',$1,NULL),
            ('held-failed','cert.issued','success','held failed',$1,NULL),
            ('active','system.disk_low','warning','active',$1,'system.disk_low:active:fixture'),
            ('ordinary-old','cert.issued','success','old',$2,NULL),
            ('ordinary-boundary','cert.issued','success','boundary',$3,NULL),
            ('ordinary-new','cert.issued','success','new',$4,NULL)",
        &[&(cutoff - Duration::days(1)), &older, &cutoff, &newer],
    ).await.unwrap();
    db.client.execute(
        "INSERT INTO notifications(id,type,severity,title,created_at)
         SELECT 'backlog-' || i,'cert.issued','success','held backlog',$1 FROM generate_series(1,1001) i",
        &[&(cutoff - Duration::days(2))],
    ).await.unwrap();
    db.client.batch_execute(
        "INSERT INTO notification_deliveries(id,notification_id,channel,target_id,status,attempts)
         SELECT id,id,'mail','retained',CASE id
            WHEN 'held-delivering' THEN 'held_delivering'
            WHEN 'held-failed' THEN 'held_failed'
            ELSE 'held_pending' END,2
         FROM notifications WHERE id LIKE 'held-%' OR id LIKE 'backlog-%';
         INSERT INTO notification_deliveries(id,notification_id,channel,target_id,status,attempts,last_error,http_status)
         VALUES ('sibling','held-failed','webhook','prior','failed',3,'prior outcome',503)"
    ).await.unwrap();

    assert_eq!(prune(&db.state, now).await.unwrap(), 1);
    let parents = db.client.query(
        "SELECT id FROM notifications WHERE id NOT LIKE 'backlog-%' ORDER BY id", &[],
    ).await.unwrap();
    assert_eq!(parents.iter().map(|row| row.get::<_, &str>(0)).collect::<Vec<_>>(), [
        "active", "held-delivering", "held-failed", "held-pending", "ordinary-boundary", "ordinary-new",
    ]);
    let counts = db.client.query(
        "SELECT status,count(*) FROM notification_deliveries GROUP BY status ORDER BY status", &[],
    ).await.unwrap();
    assert_eq!(counts.iter().map(|row| (row.get::<_, &str>(0), row.get::<_, i64>(1))).collect::<Vec<_>>(), [
        ("failed", 1), ("held_delivering", 1), ("held_failed", 1), ("held_pending", 1002),
    ]);
    let sibling = db.client.query_one(
        "SELECT attempts,last_error,http_status FROM notification_deliveries WHERE id='sibling'", &[],
    ).await.unwrap();
    assert_eq!((sibling.get::<_, i32>(0), sibling.get::<_, &str>(1), sibling.get::<_, i32>(2)), (3, "prior outcome", 503));
    assert_eq!(prune(&db.state, now).await.unwrap(), 0);
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn old_held_dns_event_keeps_its_key_and_prevents_same_round_rediscovery() {
    use chrono::Duration;

    let db = test_db().await;
    let now = chrono::DateTime::from_timestamp(1_800_000_000, 0).unwrap();
    let old = now - Duration::days(91);
    let expires = old + Duration::days(12);
    db.client.execute(
        "INSERT INTO certificates(id,domains,status,source,challenge_type,expires_at)
         VALUES ('c','[\"example.test\"]','issued','acme','dns-01',$1)", &[&expires],
    ).await.unwrap();
    db.client.batch_execute(
        "INSERT INTO mail_recipients(id,address,events)
         VALUES ('m','recipient@example.test','[\"cert.renewal_due\"]');
         INSERT INTO smtp_settings(id,enabled,host,port,from_email)
         VALUES ('current',true,'127.0.0.1',1,'from@example.test')",
    ).await.unwrap();
    assert_eq!(sweep_due(&db.state, old).await.unwrap(), 1);
    assert_eq!(plan(&db.state, old).await.unwrap(), 1);
    let initial = db.client.query_one("SELECT id,dedupe_key FROM notifications", &[]).await.unwrap();
    let id: String = initial.get(0);
    let key: String = initial.get(1);
    assert_eq!(db.client.execute(
        "UPDATE notification_deliveries SET status='held_pending' WHERE notification_id=$1", &[&id],
    ).await.unwrap(), 1);

    assert_eq!(prune(&db.state, now).await.unwrap(), 0);
    // The certificate ended 79 days ago and its reminder was never sent, so the first sweep tells the
    // end. That notice has a key of its own and no receipt.
    for (sweep, inserted) in [(now, 1), (now + Duration::hours(12), 0)] {
        assert_eq!(sweep_due(&db.state, sweep).await.unwrap(), inserted);
        assert_eq!(plan(&db.state, sweep).await.unwrap(), 0);
        assert_eq!(dispatch_once(&db.state, sweep).await.unwrap(), 0);
    }
    let current = db.client.query_one(
        "SELECT n.id,n.dedupe_key,d.status FROM notifications n JOIN notification_deliveries d
         ON d.notification_id=n.id", &[],
    ).await.unwrap();
    assert_eq!((current.get::<_, &str>(0), current.get::<_, &str>(1), current.get::<_, &str>(2)), (id.as_str(), key.as_str(), "held_pending"));
}

/// What the release text advises after an update: delete the recipient and add it again.
#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_recipient_added_again_after_the_end_gets_a_held_reminder_once_and_then_its_rounds() {
    use chrono::Duration;
    let day = Duration::days;
    let db = test_db().await;
    let accepted = Arc::new(Mutex::new(Vec::<String>::new()));
    let bodies = accepted.clone();
    let app = axum::Router::new().route(
        "/hook",
        axum::routing::post(move |body: String| {
            let bodies = bodies.clone();
            async move {
                bodies.lock().unwrap().push(body);
                axum::http::StatusCode::NO_CONTENT
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind((outbound_support::peer_ip(), 0))
        .await
        .unwrap();
    let url = format!("http://{}/hook", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    target(&db, &url).await;
    dns_certificate(&db, end()).await;
    let first = end() + day(-10);
    assert_eq!(sweep_due(&db.state, first).await.unwrap(), 1);
    assert_eq!(plan(&db.state, first).await.unwrap(), 1);
    // Migration 0043 holds what was still open.
    db.client
        .execute(
            "UPDATE notification_deliveries SET status='held_pending'",
            &[],
        )
        .await
        .unwrap();
    assert_eq!(worker_pass(&db, day(0)).await, 1);
    assert_eq!(worker_pass(&db, day(2)).await, 0);
    assert!(accepted.lock().unwrap().is_empty());

    db.client
        .execute("DELETE FROM webhook_targets WHERE id='w'", &[])
        .await
        .unwrap();
    let sealed = db.state.secrets.seal(&url).unwrap();
    db.client
        .execute(
            "INSERT INTO webhook_targets(id,name,url_enc,events)
             VALUES ('again','test',$1,'[\"cert.renewal_due\"]')",
            &[&sealed],
        )
        .await
        .unwrap();
    for at in [day(3), day(3) + Duration::hours(12), day(9)] {
        assert_eq!(worker_pass(&db, at).await, 0, "at {at}");
        let accepted = accepted.lock().unwrap();
        assert_eq!(accepted.len(), 1, "at {at}");
        assert!(accepted[0].contains(ENDED), "{}", accepted[0]);
    }
    let reminder = "example.test — 약 10일 남음";
    assert_eq!(dns_notices(&db).await, [reminder, ENDED]);
    // The reminder was sent, not the notice of the end. The old receipt stays held.
    let receipts: Vec<(String, String, String)> = db
        .client
        .query(
            "SELECT n.body,d.target_id,d.status FROM notification_deliveries d
             JOIN notifications n ON n.id=d.notification_id ORDER BY d.target_id",
            &[],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| (row.get(0), row.get(1), row.get(2)))
        .collect();
    let receipt =
        |target: &str, status: &str| (reminder.to_owned(), target.to_owned(), status.to_owned());
    assert_eq!(
        receipts,
        [receipt("again", "delivered"), receipt("w", "held_pending")]
    );

    assert_eq!(worker_pass(&db, day(11)).await, 1);
    assert_eq!(accepted.lock().unwrap().len(), 2);
    assert_eq!(dns_notices(&db).await, [reminder, ENDED, ENDED]);
    server.abort();
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn unresolved_due_reminder_discovers_new_channel_without_duplicate_feed_rows() {
    let db = test_db().await;
    let now = Utc::now();
    let expires = now + chrono::Duration::days(12);
    db.client.execute("INSERT INTO certificates(id,domains,status,source,challenge_type,expires_at) VALUES ('c','[\"example.test\"]','issued','acme','dns-01',$1)",&[&expires]).await.unwrap();
    db.client.execute("INSERT INTO mail_recipients(id,address,events) VALUES ('m','to@example.test','[\"cert.renewal_due\"]')",&[]).await.unwrap();
    sweep_due(&db.state, now).await.unwrap();
    plan(&db.state, now).await.unwrap();
    dispatch_once(&db.state, now).await.unwrap();
    let (url, seen, server) = receiver().await;
    target(&db, &url).await;
    let later = now + chrono::Duration::hours(12);
    assert_eq!(sweep_due(&db.state, later).await.unwrap(), 0);
    assert_eq!(plan(&db.state, later).await.unwrap(), 1);
    dispatch_once(&db.state, later).await.unwrap();
    assert_eq!(seen.lock().unwrap().len(), 1);
    assert_eq!(
        db.client
            .query_one("SELECT count(*) FROM notifications", &[])
            .await
            .unwrap()
            .get::<_, i64>(0),
        1
    );
    server.abort();
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn audit_concurrency_queued_webhooks_reuse_the_same_keep_alive_connection() {
    use axum::extract::ConnectInfo;
    use std::net::SocketAddr;
    let db = test_db().await;
    let peers = Arc::new(Mutex::new(Vec::new()));
    let seen = peers.clone();
    let app = axum::Router::new().route("/hook", axum::routing::post(move |ConnectInfo(peer): ConnectInfo<SocketAddr>| {
        let seen = seen.clone();
        async move { seen.lock().unwrap().push(peer); axum::http::StatusCode::NO_CONTENT }
    }));
    let listener = tokio::net::TcpListener::bind((outbound_support::peer_ip(),0)).await.unwrap();
    target(&db, &format!("http://{}/hook", listener.local_addr().unwrap())).await;
    let server = tokio::spawn(async move { axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).await.unwrap() });
    for id in ["first", "second"] {
        db.client.execute("INSERT INTO notifications(id,type,severity,title) VALUES ($1,'cert.issued','success','issued')", &[&id]).await.unwrap();
        let now = Utc::now();
        assert_eq!(plan(&db.state, now).await.unwrap(), 1);
        assert_eq!(dispatch_once(&db.state, now).await.unwrap(), 1);
    }
    let connections = peers.lock().unwrap().clone();
    server.abort();
    assert_eq!(connections.len(), 2);
    assert_eq!(connections[0], connections[1], "each delivery rebuilt its client and discarded the keep-alive pool");
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn uploaded_due_replans_current_generation_for_new_recipients_before_seven_days() {
    let db = test_db().await;
    let now = Utc::now();
    let (url, seen, server) = receiver().await;
    target(&db, &url).await;
    db.client.execute("INSERT INTO certificates(id,domains,status,source,expires_at) VALUES
        ('short','[\"example.test\"]','issued','manual',$1),
        ('expired','[]','issued','manual',$2),
        ('long','[]','issued','manual',$3)",
        &[&(now + chrono::Duration::days(3)),&now,&(now + chrono::Duration::days(30) + chrono::Duration::seconds(1))]).await.unwrap();
    let (a,b) = tokio::join!(sweep_due(&db.state, now),sweep_due(&db.state, now));
    assert_eq!(a.unwrap()+b.unwrap(),1);
    assert_eq!(plan(&db.state, now).await.unwrap(),0,"old DNS subscriptions stay unchanged");
    db.client.execute("UPDATE webhook_targets SET events='[\"cert.replacement_due\"]' WHERE id='w'",&[]).await.unwrap();
    assert_eq!(plan(&db.state, now).await.unwrap(),1);
    assert_eq!(dispatch_once(&db.state, now).await.unwrap(),1);
    assert_eq!(seen.lock().unwrap().len(),1);
    let first: chrono::DateTime<Utc> = db.client.query_one("SELECT renewal_notice_sent_at FROM certificates WHERE id='short'",&[]).await.unwrap().get(0);
    db.client.execute("INSERT INTO webhook_targets(id,name,url_enc,events)
        SELECT 'late','late',url_enc,events FROM webhook_targets WHERE id='w'",&[]).await.unwrap();
    let day_one = now + chrono::Duration::days(1);
    assert_eq!(sweep_due(&db.state, day_one).await.unwrap(),1,"long leaf has now entered the 30-day window");
    assert_eq!(db.client.query_one("SELECT data->>'daysLeft' FROM notifications WHERE data->>'certificateId'='short'",&[]).await.unwrap().get::<_,String>(0),"2");
    assert_eq!(plan(&db.state, day_one).await.unwrap(),3);
    assert_eq!(dispatch_once(&db.state, day_one).await.unwrap(),3);
    assert_eq!(seen.lock().unwrap().len(),4);
    assert_eq!(db.client.query_one("SELECT renewal_notice_sent_at FROM certificates WHERE id='short'",&[]).await.unwrap().get::<_,chrono::DateTime<Utc>>(0),first);
    assert_eq!(db.client.query_one("SELECT count(*) FROM notifications WHERE data->>'certificateId'='short'",&[]).await.unwrap().get::<_,i64>(0),1);
    sweep_due(&db.state, now + chrono::Duration::days(3)).await.unwrap();
    assert!(db.client.query_one("SELECT dedupe_key FROM notifications WHERE data->>'certificateId'='short'",&[]).await.unwrap().get::<_,Option<String>>(0).is_none());
    server.abort();
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn retired_and_legacy_incidents_do_not_deliver_and_active_ones_survive_pruning() {
    let db = test_db().await;
    let (url, seen, server) = receiver().await;
    target(&db, &url).await;
    let now = Utc::now();
    let ancient = now - chrono::Duration::days(91);
    db.client.execute("UPDATE webhook_targets SET events='[\"config.apply-skipped\",\"system.disk_low\"]' WHERE id='w'",&[]).await.unwrap();
    db.client.execute("INSERT INTO notifications(id,type,severity,title,created_at,dedupe_key) VALUES
        ('legacy','config.apply-skipped','warning','legacy',$1,'config.apply-skipped:legacy'),
        ('active','system.disk_low','warning','active',$1,'system.disk_low:active:/var/log/nginx'),
        ('retire','config.apply-skipped','warning','retire',$1,'config.apply-skipped:active:fixture')",&[&ancient]).await.unwrap();
    assert_eq!(plan(&db.state, now).await.unwrap(),2);
    db.client.execute("UPDATE notifications SET dedupe_key=NULL WHERE id='retire'",&[]).await.unwrap();
    assert_eq!(dispatch_once(&db.state, now).await.unwrap(),2);
    assert_eq!(seen.lock().unwrap().len(),1);
    assert_eq!(db.client.query_one("SELECT status FROM notification_deliveries WHERE notification_id='retire'",&[]).await.unwrap().get::<_,String>(0),"cancelled");
    assert_eq!(prune(&db.state, now).await.unwrap(),2);
    assert_eq!(db.client.query_one("SELECT id FROM notifications",&[]).await.unwrap().get::<_,String>(0),"active");
    server.abort();
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn uploaded_due_advances_at_seven_days_without_reopening_cancelled_receipts() {
    use chrono::{DateTime, Duration};
    let db = test_db().await;
    let now = DateTime::from_timestamp(1_800_000_000, 0).unwrap();
    let expires = now + Duration::days(30);
    db.client.execute("INSERT INTO certificates(id,domains,status,source,expires_at)
        VALUES ('c','[\"example.test\"]','issued','manual',$1)",&[&expires]).await.unwrap();
    assert_eq!(sweep_due(&db.state, now - Duration::microseconds(1)).await.unwrap(),0);
    assert_eq!(sweep_due(&db.state, now).await.unwrap(),1);
    let head = "SELECT id FROM notifications WHERE dedupe_key IS NOT NULL";
    let first: String = db.client.query_one(head,&[]).await.unwrap().get(0);
    db.client.execute("UPDATE certificates SET renewal_notice_sent_at=$1 WHERE id='c'",&[&now]).await.unwrap();
    db.client.execute("INSERT INTO mail_recipients(id,address,events) VALUES ('m','fixture@example.test','[\"cert.replacement_due\"]')",&[]).await.unwrap();
    db.client.execute("INSERT INTO notification_deliveries(id,notification_id,channel,target_id,status)
        VALUES ('restore-cancelled',$1,'mail','m','cancelled')",&[&first]).await.unwrap();
    let seven_days = now + Duration::days(7);
    let before = seven_days - Duration::microseconds(1);
    assert_eq!(sweep_due(&db.state, before).await.unwrap(),0);
    assert_eq!(plan(&db.state, before).await.unwrap(),0);
    assert_eq!(db.client.query_one("SELECT status FROM notification_deliveries WHERE id='restore-cancelled'",&[]).await.unwrap().get::<_,String>(0),"cancelled");
    assert_eq!(sweep_due(&db.state, seven_days).await.unwrap(),1);
    assert_ne!(db.client.query_one(head,&[]).await.unwrap().get::<_,String>(0),first);
    assert_eq!(plan(&db.state, seven_days).await.unwrap(),1);
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_dns_provider_that_is_added_or_removed_clears_the_time_of_the_last_reminder() {
    use nwui_api::certificates::service;
    use serde_json::json;
    let mut db = test_db().await;
    // The check of the DNS token asks this server for the zone.
    let zones = axum::Router::new().route("/zones", axum::routing::get(async || axum::Json(json!({
        "success":true,"result":[{"id":"z1","name":"example.test"}],"result_info":{"page":1,"total_pages":1}
    }))));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    Arc::make_mut(&mut db.state.config).cloudflare_api_base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, zones).await.unwrap() });
    let sent = chrono::DateTime::from_timestamp(1_800_000_000, 0).unwrap();
    db.client.execute("INSERT INTO certificates(id,domains,status,source,challenge_type,expires_at)
        VALUES ('c','[\"example.test\"]','issued','acme','dns-01',$1)", &[&(sent + chrono::Duration::days(12))]).await.unwrap();
    let by_hand = json!({"domains":["example.test"],"email":"fixture@example.test","challengeType":"dns-01"});
    let mut automatic = by_hand.clone();
    automatic["dnsProvider"] = json!("cloudflare");
    automatic["dnsToken"] = json!("test-token");
    let actor = nwui_api::contracts::Actor { via: None, id: None, label: Some("fixture".into()), ip: None };
    // The second save of each pair changes nothing and keeps the time.
    for (input, cleared) in [(&automatic, true), (&automatic, false), (&by_hand, true), (&by_hand, false)] {
        db.client.execute("UPDATE certificates SET renewal_notice_sent_at=$1", &[&sent]).await.unwrap();
        service::update(&db.state, "c", &service::parse_input(input).unwrap(), &actor).await.unwrap();
        let left: Option<chrono::DateTime<Utc>> =
            db.client.query_one("SELECT renewal_notice_sent_at FROM certificates", &[]).await.unwrap().get(0);
        assert_eq!(left, (!cleared).then_some(sent), "{input}");
    }
    server.abort();
}

/// A certificate that would renew by itself, held after a restore.
async fn held_certificate(db: &TestDb, expires: chrono::DateTime<Utc>) {
    db.client.execute("INSERT INTO certificates(id,domains,status,source,expires_at) VALUES ('c','[\"example.test\"]','issued','acme',$1)",&[&expires]).await.unwrap();
    hold(db, "c").await;
}
async fn hold(db: &TestDb, certificate: &str) {
    db.client.execute("INSERT INTO certificate_restore_holds(id,certificate_id,display_name,kind,step,txt_names)
        VALUES (gen_random_uuid(),$1,$1,'http','queued','[]')",&[&certificate]).await.unwrap();
}
const RELEASE: &str = "UPDATE certificate_restore_holds SET released_at=now() WHERE released_at IS NULL";
const HELD_ENDED: &str = "example.test 인증서가 만료됐습니다. 백업을 복원한 뒤 자동 갱신이 멈춰 있습니다. 인증서 상세에서 「보류 풀기」를 누르세요.";
fn held_reminder(days: i64) -> String {
    format!("example.test 인증서 만료까지 {days}일 남았습니다. 백업을 복원한 뒤 자동 갱신이 멈춰 있습니다. 인증서 상세에서 「보류 풀기」를 누르세요.")
}
/// A webhook that accepts everything, with the messages it got.
async fn message_target(db: &TestDb) -> (Arc<Mutex<Vec<serde_json::Value>>>, tokio::task::JoinHandle<()>) {
    let messages = Arc::new(Mutex::new(Vec::new()));
    let records = messages.clone();
    let app = axum::Router::new().route(
        "/hook",
        axum::routing::post(move |axum::Json(body): axum::Json<serde_json::Value>| {
            let records = records.clone();
            async move {
                records.lock().unwrap().push(body);
                axum::http::StatusCode::NO_CONTENT
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind((outbound_support::peer_ip(), 0)).await.unwrap();
    let url = format!("http://{}/hook", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    target(db, &url).await;
    (messages, server)
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_held_certificate_is_told_every_seven_days_and_once_at_its_end() {
    use chrono::Duration;
    let (day, half) = (Duration::days, Duration::hours(12));
    let db = test_db().await;
    let (messages, server) = message_target(&db).await;
    held_certificate(&db, end()).await;
    for (at, inserted) in [
        (day(-30), 0),
        (day(-30) + half, 1),
        (day(-29), 0),
        (day(-23) + half, 0),
        (day(-22), 1),
        (day(-15), 0),
        (day(-15) + half, 1),
        (day(-7), 1),
        (-half, 0),
        // On the end itself, although the last message is less than 7 days old.
        (day(0), 1),
        (half, 0),
        (day(8), 0),
        (day(60), 0),
        (day(91), 0),
        (day(92), 0),
    ] {
        assert_eq!(worker_pass(&db, at).await, inserted, "at {at}");
    }
    let messages = messages.lock().unwrap();
    let said: Vec<&str> = messages.iter().map(|sent| sent["message"].as_str().unwrap()).collect();
    assert_eq!(said, [held_reminder(30), held_reminder(22), held_reminder(15), held_reminder(7), HELD_ENDED.into()]);
    for sent in messages.iter() {
        assert_eq!((sent["event"].as_str(), sent["title"].as_str()), (Some("cert.renewal_due"), Some("인증서 갱신 보류 중")));
    }
    server.abort();
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn without_a_target_the_bell_shows_a_held_certificate_once_before_and_once_after_its_end() {
    use chrono::Duration;
    let db = test_db().await;
    held_certificate(&db, end()).await;
    let half = Duration::hours(12);
    sweeps(&db, &[(Duration::days(-20), 1), (Duration::days(-12), 0), (-half, 0)]).await;
    let (first, second) = tokio::join!(sweep_due(&db.state, end()), sweep_due(&db.state, end()));
    assert_eq!(first.unwrap() + second.unwrap(), 1, "on the end itself, once for two sweeps");
    sweeps(&db, &[(half, 0), (Duration::days(8), 0)]).await;
    assert_eq!(dns_notices(&db).await, [held_reminder(20), HELD_ENDED.into()]);
    for row in db.client.query("SELECT title,severity::text,link FROM notifications", &[]).await.unwrap() {
        assert_eq!(
            (row.get::<_, &str>(0), row.get::<_, &str>(1), row.get::<_, &str>(2)),
            ("인증서 갱신 보류 중", "warning", "/certificates/c")
        );
    }
    sweeps(&db, &[(Duration::days(80), 0), (Duration::days(91), 0), (Duration::days(92), 0)]).await;
    assert!(dns_notices(&db).await.is_empty());
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn only_an_issued_certificate_that_would_renew_by_itself_gets_the_notice_of_a_hold() {
    let db = test_db().await;
    db.client.execute("INSERT INTO certificates(id,domains,status,source,challenge_type,dns_provider,expires_at)
        SELECT id,'[\"example.test\"]',status::cert_status,source::cert_source,challenge::challenge_type,provider,$1 FROM (VALUES
            ('cloudflare','issued','acme','dns-01','cloudflare'),
            ('failed','failed','acme','http-01',NULL),
            ('free','issued','acme','http-01',NULL),
            ('half','issued','acme','http-01',NULL),
            ('hand','issued','acme','dns-01',NULL),
            ('released','issued','acme','http-01',NULL),
            ('two','issued','acme','http-01',NULL),
            ('uploaded','issued','manual','http-01',NULL)) v(id,status,source,challenge,provider)",&[&end()]).await.unwrap();
    for id in ["half", "released"] {
        hold(&db, id).await;
    }
    db.client.batch_execute(RELEASE).await.unwrap();
    // `gone` has no certificate any more.
    for id in ["cloudflare", "failed", "gone", "half", "hand", "two", "two", "uploaded"] {
        hold(&db, id).await;
    }
    let ten_days = end() - chrono::Duration::days(10);
    assert_eq!(sweep_due(&db.state, ten_days).await.unwrap(), 5);
    let told: Vec<(String, String)> = db.client.query("SELECT data->>'certificateId',title FROM notifications ORDER BY 1", &[])
        .await.unwrap().iter().map(|row| (row.get(0), row.get(1))).collect();
    let held = "인증서 갱신 보류 중";
    assert_eq!(told, [
        ("cloudflare", held), ("half", held), ("hand", "인증서 갱신 필요 (DNS-01)"), ("two", held), ("uploaded", "인증서 교체 필요"),
    ].map(|(id, title)| (id.to_owned(), title.to_owned())));
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn releasing_the_last_hold_ends_the_notice_even_when_it_is_already_planned() {
    use chrono::Duration;
    let first = end() - Duration::days(10);
    for planned in [false, true] {
        for all in [false, true] {
            let db = test_db().await;
            let (messages, server) = message_target(&db).await;
            held_certificate(&db, end()).await;
            hold(&db, "c").await;
            assert_eq!(sweep_due(&db.state, first).await.unwrap(), 1, "one notice for two holds");
            if planned {
                assert_eq!(plan(&db.state, first).await.unwrap(), 1);
            }
            let one = "UPDATE certificate_restore_holds SET released_at=now()
                WHERE id=(SELECT id FROM certificate_restore_holds LIMIT 1)";
            db.client.batch_execute(if all { RELEASE } else { one }).await.unwrap();
            if !planned {
                assert_eq!(plan(&db.state, first).await.unwrap(), usize::from(!all));
            }
            dispatch_once(&db.state, first).await.unwrap();
            let state = format!("planned={planned} all={all}");
            assert_eq!(messages.lock().unwrap().len(), usize::from(!all), "{state}");
            let receipt = db.client.query_opt("SELECT status FROM notification_deliveries", &[]).await.unwrap()
                .map(|row| row.get::<_, String>(0));
            let expected = if !all { Some("delivered") } else if planned { Some("cancelled") } else { None };
            assert_eq!(receipt.as_deref(), expected, "{state}");
            // After the release nothing is said at the end either.
            assert_eq!(worker_pass(&db, Duration::zero()).await, usize::from(!all), "{state}");
            assert_eq!(messages.lock().unwrap().len(), 2 * usize::from(!all), "{state}");
            server.abort();
        }
    }
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_plan_that_waits_for_the_release_of_a_hold_sees_it_released() {
    let db = test_db().await;
    target(&db, "http://127.0.0.1:1/hook").await;
    held_certificate(&db, end()).await;
    let first = end() - chrono::Duration::days(10);
    assert_eq!(sweep_due(&db.state, first).await.unwrap(), 1);
    // As `restore_holds::resolve`: the lock on the certificate first, then its holds.
    let mut other = db.state.db.get().await.unwrap();
    let release = other.transaction().await.unwrap();
    release.query_one("SELECT id FROM certificates WHERE id='c' FOR UPDATE", &[]).await.unwrap();
    release.batch_execute(RELEASE).await.unwrap();
    let state = db.state.clone();
    let planning = tokio::spawn(async move { plan(&state, first).await });
    wait_for_blocked(&db, 1).await.expect("the plan waits for the certificate");
    release.commit().await.unwrap();
    assert_eq!(planning.await.unwrap().unwrap(), 0);
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_renewal_ends_the_notice_of_a_hold_and_a_later_hold_starts_its_own() {
    use chrono::Duration;
    let db = test_db().await;
    let (messages, server) = message_target(&db).await;
    held_certificate(&db, end()).await;
    let first = end() - Duration::days(10);
    assert_eq!(sweep_due(&db.state, first).await.unwrap(), 1);
    assert_eq!(plan(&db.state, first).await.unwrap(), 1);
    // Released and renewed before the message left, then restored and held again.
    db.client.batch_execute(RELEASE).await.unwrap();
    db.client.execute("UPDATE certificates SET expires_at=$1,renewal_notice_sent_at=NULL", &[&(end() + Duration::days(80))]).await.unwrap();
    hold(&db, "c").await;
    dispatch_once(&db.state, first).await.unwrap();
    assert!(messages.lock().unwrap().is_empty());
    assert_eq!(db.client.query_one("SELECT status FROM notification_deliveries", &[]).await.unwrap().get::<_, String>(0), "cancelled");
    assert_eq!(worker_pass(&db, Duration::zero()).await, 0);
    assert_eq!(worker_pass(&db, Duration::days(60)).await, 1);
    assert_eq!(messages.lock().unwrap()[0]["message"], held_reminder(20));
    server.abort();
}

/// The first sweep after a restore: little time left, or the certificate has ended already.
#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_restore_close_to_or_after_the_end_is_told_at_the_first_sweep() {
    use chrono::Duration;
    let day = Duration::days;
    for (with_target, at, told) in [
        (true, day(-3), Some(held_reminder(3))),
        (false, day(-3), Some(held_reminder(3))),
        (true, day(20), Some(HELD_ENDED.to_owned())),
        (false, day(20), Some(HELD_ENDED.to_owned())),
        // Beyond the retention the bell stays silent, as for a DNS-01 reminder. A target is still told.
        (true, day(200), Some(HELD_ENDED.to_owned())),
        (false, day(200), None),
    ] {
        let db = test_db().await;
        let receiver = if with_target { Some(message_target(&db).await) } else { None };
        held_certificate(&db, end()).await;
        let case = format!("target={with_target} at {at}");
        assert_eq!(worker_pass(&db, at).await, usize::from(told.is_some()), "{case}");
        assert_eq!(worker_pass(&db, at + Duration::hours(12)).await, 0, "{case}");
        if at >= Duration::zero() {
            assert_eq!(worker_pass(&db, at + day(8)).await, 0, "{case}: only once after the end");
        }
        assert_eq!(dns_notices(&db).await, told.iter().cloned().collect::<Vec<_>>(), "{case}");
        if let Some((messages, server)) = receiver {
            let messages = messages.lock().unwrap();
            assert_eq!(messages.len(), 1, "{case}");
            assert_eq!(messages[0]["message"].as_str(), told.as_deref(), "{case}");
            server.abort();
        }
    }
}

#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_target_added_after_the_end_of_a_held_certificate_gets_one_message() {
    use chrono::Duration;
    let day = Duration::days;
    let db = test_db().await;
    held_certificate(&db, end()).await;
    assert_eq!(worker_pass(&db, day(-10)).await, 1);
    assert_eq!(worker_pass(&db, day(0)).await, 1);
    let (messages, server) = message_target(&db).await;
    for at in [day(1), day(1) + Duration::hours(12), day(9), day(60), day(89)] {
        assert_eq!(worker_pass(&db, at).await, 0, "at {at}");
        let messages = messages.lock().unwrap();
        assert_eq!(messages.len(), 1, "at {at}");
        assert_eq!(messages[0]["message"], HELD_ENDED);
    }
    server.abort();
}

/// Renewed by hand until its end, then set to renew by itself and held: the old notice is another one.
#[tokio::test]
#[ignore = "real DB: set NWUI_TEST_DATABASE_URL"]
async fn a_dns_reminder_since_the_end_does_not_stand_for_the_notice_of_a_hold() {
    use chrono::Duration;
    let db = test_db().await;
    dns_certificate(&db, end()).await;
    sweeps(&db, &[(Duration::zero(), 1)]).await;
    db.client.batch_execute("UPDATE certificates SET dns_provider='cloudflare'").await.unwrap();
    hold(&db, "c").await;
    sweeps(&db, &[(Duration::hours(12), 1), (Duration::days(1), 0)]).await;
    assert_eq!(dns_notices(&db).await, [ENDED, HELD_ENDED]);
}
