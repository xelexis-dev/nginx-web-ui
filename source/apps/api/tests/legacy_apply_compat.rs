mod auth_support;
use auth_support::*;
use nwui_api::{contracts::Actor, control::{model, resources::{self, Mutation, Resource}}};
use serde_json::{Value,json};

fn cases() -> Vec<Value> {
    serde_json::from_str(include_str!("fixtures/legacy-apply-inputs.json")).unwrap()
}

#[tokio::test]
#[ignore = "real PostgreSQL: NWUI_TEST_DATABASE_URL"]
async fn legacy_stored_real_ip_and_targets_render_released_119_bytes() {
    let db=test_db().await;
    let mut failures=vec![];
    for case in cases() {
        db.client.batch_execute("DELETE FROM nginx_servers").await.unwrap();
        db.client.execute("INSERT INTO nginx_servers(id,server_name,listen,config) VALUES('legacy','legacy.test',18081,$1)", &[&case["config"]]).await.unwrap();
        let client=db.state.db.get().await.unwrap();
        let data=model::ConfigSnapshotData { servers:resources::list(&**client,Resource::Server).await.unwrap(),upstreams:vec![],streams:vec![] };drop(client);
        let rendered=nwui_api::publisher::test_support::render_for_apply(&db.state.config,&data,&[]);
        let actual=rendered.rendered.conf.get("server-legacy.conf").map(|b|String::from_utf8(b.clone()).unwrap());
        let expected=case["expected"].as_str().expect("released-render capture missing");
        let reasons:Vec<&str>=rendered.skipped.iter().map(|s|s.reason.as_str()).collect();
        let target=case["config"]["proxyPass"].as_str().unwrap();
        // With a backslash at its end the target took the `;` of its line, and the whole apply was refused.
        let as_told=if target.ends_with('\\') {
            actual.is_none()&&reasons==[format!("Invalid proxy_pass target: \"{target}\"")]
        } else {
            actual.as_deref()==Some(expected)
        };
        if !as_told {
            failures.push(format!("{}: skipped={:?}, actual={actual:?}",case["name"],rendered.skipped));
        }
        assert_eq!(db.client.query_one("SELECT config FROM nginx_servers WHERE id='legacy'",&[]).await.unwrap().get::<_,Value>(0),case["config"]);
    }
    assert!(failures.is_empty(),"{}",failures.join("\n"));
}

#[tokio::test]
#[ignore = "real PostgreSQL: NWUI_TEST_DATABASE_URL"]
async fn legacy_untouched_real_ip_and_targets_remain_editable_but_changes_are_strict() {
    let db=test_db().await;
    let actor=Actor{via: None,id:None,label:Some("legacy-save".into()),ip:None};
    let mut failures=vec![];
    for case in cases() {
        db.client.batch_execute("DELETE FROM nginx_servers").await.unwrap();
        let cfg=&case["config"];
        db.client.execute("INSERT INTO nginx_servers(id,server_name,listen,config) VALUES('legacy','legacy.test',18081,$1)", &[cfg]).await.unwrap();
        for multiple in [false,true] {
            let mut raw=json!({"serverName":"edited.test","listen":18081,"proxyPass":cfg["proxyPass"],"realIp":cfg["realIp"]});
            if multiple {
                raw["targetMode"]=json!("locations");
                raw["locations"]=json!([{"path":"/","mode":"direct","proxyPass":cfg["proxyPass"]}]);
            }
            let field=if cfg.get("realIp").is_some(){"realIp"}else if multiple{"locations"}else{"proxyPass"};
            let target=cfg["proxyPass"].as_str().unwrap();
            // Such a server is left out at apply, so a save asks for the correction of its target first.
            let to_correct=target.ends_with('\\');
            let stored:Value=db.client.query_one("SELECT to_jsonb(s) FROM nginx_servers s WHERE id='legacy'",&[]).await.unwrap().get(0);
            let saved=resources::mutate(&db.state,Resource::Server,Mutation::Update,Some("legacy"),raw.clone(),&actor).await;
            match saved {
                Err(error) if to_correct=>{
                    assert_eq!(error.status,400,"{error:?}");
                    let place=if multiple{"경로 1 (/): "}else{""};
                    assert_eq!(error.field_errors.as_ref().unwrap()[field],format!("{place}Invalid proxy_pass target: \"{target}\""));
                    assert_eq!(db.client.query_one("SELECT to_jsonb(s) FROM nginx_servers s WHERE id='legacy'",&[]).await.unwrap().get::<_,Value>(0),stored);
                }
                Ok(_) if to_correct=>failures.push(format!("{} multiple={multiple}: accepted",case["name"])),
                Err(error)=>failures.push(format!("{} multiple={multiple}: {error:?}",case["name"])),
                Ok(row)=>{
                    assert_eq!(row["config"]["realIp"],cfg["realIp"],"stored realIp rewritten");
                    assert_eq!(row["config"]["locations"][0]["proxyPass"],cfg["proxyPass"]);
                }
            }
            let mut changed=raw.clone();
            if cfg.get("realIp").is_some() {
                changed["realIp"]=json!({"preset":"new-typo"});
            } else if multiple {
                changed["locations"][0]["proxyPass"]=json!(format!("{}changed",cfg["proxyPass"].as_str().unwrap()));
            } else {
                changed["proxyPass"]=json!(format!("{}changed",cfg["proxyPass"].as_str().unwrap()));
            }
            let before:Value=db.client.query_one("SELECT to_jsonb(s) FROM nginx_servers s WHERE id='legacy'",&[]).await.unwrap().get(0);
            let error=resources::mutate(&db.state,Resource::Server,Mutation::Update,Some("legacy"),changed,&actor).await.expect_err("new malformed value accepted");
            assert_eq!(error.status,400,"{error:?}");
            assert!(error.field_errors.as_ref().is_some_and(|fields| fields.contains_key(field)),"{error:?}");
            assert_eq!(db.client.query_one("SELECT to_jsonb(s) FROM nginx_servers s WHERE id='legacy'",&[]).await.unwrap().get::<_,Value>(0),before);
            if to_correct {
                let correct=json!(target.trim_end_matches('\\'));
                let mut corrected=raw.clone();
                if multiple { corrected["locations"][0]["proxyPass"]=correct.clone(); } else { corrected["proxyPass"]=correct.clone(); }
                let row=resources::mutate(&db.state,Resource::Server,Mutation::Update,Some("legacy"),corrected,&actor).await.expect("a corrected target is saved");
                assert_eq!(row["config"]["locations"][0]["proxyPass"],correct);
                db.client.execute("UPDATE nginx_servers SET config=$1 WHERE id='legacy'",&[cfg]).await.unwrap();
            }
        }
    }
    assert!(failures.is_empty(),"{}",failures.join("\n"));
}
