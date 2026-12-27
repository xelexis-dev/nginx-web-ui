//! Certificate-only publication uses the publisher's durable live view, never saved drafts.
use crate::{contracts,control::model,state::AppState};
use super::{confirmation,journal,store::PublisherStore};
use std::time::Duration;

// Match the original validation allowance for uncached name lookups.
const COLD_PRECHECK_LIMIT: Duration = Duration::from_secs(30);
// Require a faster repeat after warming DNS to protect the reload window.
const WARM_PRECHECK_LIMIT: Duration = Duration::from_secs(7);

#[cfg(test)]
tokio::task_local! {
    static TEST_PRECHECK_LIMITS: Option<(Duration, Duration)>;
}

pub(super) async fn deploy(
    state: &AppState,
    store: &PublisherStore,
    operation: &mut journal::Operation,
    id: &str,
    digest: &str,
    actor: &contracts::Actor,
    budget: &confirmation::Budget,
) -> anyhow::Result<model::ApplyResult> {
    #[cfg(test)]
    let limits = TEST_PRECHECK_LIMITS
        .try_with(|limits| *limits)
        .ok()
        .flatten();
    deploy_core(
        state,
        store,
        operation,
        id,
        digest,
        actor,
        budget,
        #[cfg(test)]
        None,
        #[cfg(test)]
        limits,
    )
    .await
}
async fn deploy_core(
    state:&AppState,store:&PublisherStore,operation:&mut journal::Operation,id:&str,digest:&str,
    actor:&contracts::Actor,budget:&confirmation::Budget,
    #[cfg(test)] resolve:Option<&(dyn Fn(&str,u16)->Vec<std::net::IpAddr>+Send+Sync)>,
    #[cfg(test)] precheck_limits: Option<(std::time::Duration, std::time::Duration)>,
)->anyhow::Result<model::ApplyResult> {
    use super::{apply,files,journal::Phase,store::Origin};
    use anyhow::{Context,ensure};
    use std::{collections::BTreeMap,time::Instant};
    let mut client=budget.admit(state.db.get()).await??;
    let tx=client.build_transaction().isolation_level(tokio_postgres::IsolationLevel::RepeatableRead).start().await?;
    let mut _files_owner=None;
    let mut audit_submitted=false;let mut live_started=false;let mut sql_committed=false;let mut observation=None;
    let result=async {
        apply::lock_tables(&tx,budget.admission_deadline()).await?;
        _files_owner=Some(budget.admit(super::nginx_lock::acquire(&state.config)).await??);
        ensure!(operation.phase==Phase::Intent && operation.next.is_none(),"Certificate deploy already started");
        operation.previous_uncertain=confirmation::uncertain(&state.config).await;
        operation.save(store)?;
        let previous_uncertain=operation.previous_uncertain;
        let live=model::RenderedConfig {
            conf:files::managed_files(&state.config.nginx_conf_dir,files::ManagedKind::Conf).await?,
            stream:files::managed_files(&state.config.nginx_stream_dir,files::ManagedKind::Stream).await?,
        };
        let consumers=files::certificate_consumers(&state.config,&live)?;
        let requested=apply::certificate_material(&tx,state,id,Some(digest)).await?;
        let empty=std::collections::BTreeSet::new();
        let linked=consumers.get(id).unwrap_or(&empty);
        if linked.is_empty() {
            apply::certificate_activation_notice(&tx,id,digest,linked).await?;
            let applied=model::ApplyResult{ok:true,output:String::new(),rolled_back_to:None,not_started:None};
            save_result(store,operation,successful_result(&applied,previous_uncertain))?;
            // No audit row is part of this transaction, so a failure here is always audited.
            apply::set_completion_timeout(&tx,budget).await?;commit(tx,budget,&mut false).await?;
            operation.advance(store,Phase::Done)?;
            return Ok(applied);
        }
        let refusal = match super::vocab::validate(&state.config, &live.conf, &live.stream) {
            Err(error) => Some((error.to_string(), true)),
            Ok(()) if !matches!(confirmation::nginx_running(&state.config).await, Ok(confirmation::NginxState::Running)) =>
                Some(("nginx 프로세스를 확인하지 못해 인증서를 적용하지 않았습니다. 잠시 후 다시 시도하세요.".into(), false)),
            Ok(()) => {
                let limits = (COLD_PRECHECK_LIMIT, WARM_PRECHECK_LIMIT);
                #[cfg(test)]
                let limits = precheck_limits.unwrap_or(limits);
                let (cold_limit, warm_limit) = limits;
                let check = |started: Instant, limit: Duration| {
                    super::command::execute_until(
                        store.clone(),
                        state.config.nginx_bin.clone(),
                        vec!["-t".into()],
                        budget.containment_deadline().min(started + limit),
                    )
                };
                let started = Instant::now();
                let checked = match check(started, cold_limit).await {
                    Ok(_) if started.elapsed() > warm_limit => {
                        budget.forward()?;
                        check(Instant::now(), warm_limit).await
                    }
                    result => result,
                };
                match checked {
                    Ok(_) => {
                        budget.forward()?;
                        None
                    }
                    Err(error) => {
                        let reason = precheck_reason(
                            &tx,
                            &state.config,
                            &live,
                            error.detail.as_deref().unwrap_or_default(),
                        )
                        .await?;
                        Some((
                            if reason.trim().is_empty() {
                                error.message.into()
                            } else {
                                reason
                            },
                            false,
                        ))
                    }
                }
            }
        };
        if let Some((output, vocabulary_rejected)) = refusal {
            apply::set_completion_timeout(&tx,budget).await?;
            let applied=model::ApplyResult{ok:false,output,rolled_back_to:None,not_started:None};
            apply::certificate_audit(&tx,actor,id,false,&applied.output).await?;
            save_result(store,operation,successful_result(&applied,previous_uncertain))?;commit(tx,budget,&mut audit_submitted).await?;
            if vocabulary_rejected {
                operation.advance(store,Phase::Done)?;
            }
            return Ok(applied);
        }
        apply::certificate_activation_notice(&tx,id,digest,linked).await?;
        let previous=store.ensure_previous(&state.config,operation).await?;let old=store.payload(&previous)?;
        ensure!(files::capture_payload_files(&state.config).await?==old.files,"Live payload differs from its durable generation");
        let mut materials=vec![requested];let mut digests=BTreeMap::from([(id.to_owned(),digest.to_owned())]);
        for other in consumers.keys().filter(|other|other.as_str()!=id) {
            materials.push(apply::certificate_material(&tx,state,other,None).await?);
            let row=tx.query_one("SELECT cert_pem,key_pem FROM certificates WHERE id=$1 AND status='issued'",&[other]).await?;
            let cert:Option<String>=row.get(0);let key:Option<String>=row.get(1);
            digests.insert(other.clone(),model::certificate_content_digest(&cert.context("Missing certificate")?,&key.context("Missing certificate key")?));
        }
        budget.forward()?;
        let mut next_files=BTreeMap::new();
        for(prefix,entries)in [("conf",&live.conf),("stream",&live.stream)] {
            next_files.extend(entries.iter().map(|(name,bytes)|(format!("{prefix}/{name}"),bytes.clone())));
        }
        // The boot-owned loopback upstream file is outside managed_files and must stay byte-identical.
        if let Some(bytes)=old.files.get("conf/00-runtime-upstreams.conf") {
            next_files.insert("conf/00-runtime-upstreams.conf".into(),bytes.clone());
        }
        for material in materials {
            next_files.insert(format!("certs/{}/fullchain.pem",material.id),material.cert_pem.into_bytes());
            next_files.insert(format!("certs/{}/privkey.pem",material.id),material.key_pem.into_bytes());
        }
        let next=uuid::Uuid::new_v4().to_string();
        let capacity=super::capacity::StageBudget::new(&state.config,operation,&old.files,!previous_uncertain);
        store.stage_with_budget(&next,Origin::Publisher,old.manifest.model_digest,digests,next_files,&capacity)?;
        operation.previous=Some(previous);operation.next=Some(next.clone());operation.uncertain=true;
        operation.advance(store,Phase::PayloadStaged)?;budget.forward()?;
        operation.advance(store,Phase::LiveWriting)?;live_started=true;
        // write_live persists A8 before replacing any member of the complete payload.
        budget.forward()?;
        store.write_live(&state.config,operation).await?;
        budget.forward()?;
        let first=uuid::Uuid::new_v4().to_string();confirmation::publish(&state.config,&first).await?;
        let output=super::command::execute_until(store.clone(),state.config.nginx_bin.clone(),vec!["-t".into()],budget.containment_deadline().min(std::time::Instant::now()+Duration::from_secs(30))).await.map_err(command_error)?;
        operation.advance(store,Phase::Validated)?;
        budget.forward()?;
        let witness=confirmation::Witness::from_config(&state.config)?;
        witness.confirm_with(&state.config,&first,budget.ack_deadline()?,store,|phase|operation.advance(store,if phase==0{Phase::P}else{Phase::C})).await?;
        let (notices, inspected) = target_notices_core(state,budget,#[cfg(test)] resolve).await;
        let mut output=output;for notice in &notices{output.push_str(&format!("\n\n{notice}"));}
        observation = Some((notices, inspected && !previous_uncertain));
        let applied=model::ApplyResult{ok:true,output,rolled_back_to:None,not_started:None};
        save_result(store,operation,successful_result(&applied,previous_uncertain))?;
        tokio::time::timeout_at(budget.completion_deadline().into(), async {
            apply::set_completion_timeout(&tx,budget).await?;
            apply::certificate_audit(&tx,actor,id,true,&applied.output).await
        }).await.context("설정 적용의 완료 대기 시간이 지났습니다.")??;
        commit(tx,budget,&mut audit_submitted).await?;sql_committed=true;
        operation.uncertain=operation.previous_uncertain;operation.advance(store,Phase::DbCommitted)?;store.select(&next)?;
        if !operation.previous_uncertain {confirmation::clear_uncertain(&state.config).await?;}
        operation.advance(store,Phase::Done)?;
        Ok::<_,anyhow::Error>(applied)
    }.await;
    let result=match result {
        Err(error)=>{
            let failed=if super::capacity::is_full(&error){super::capacity::result()}else if error.to_string()=="stale_material"{super::protocol::OpResult::StaleMaterial}else{super::protocol::OpResult::Failed{code:"publish_failed".into(),output:failure_output(&error,!live_started)}};
            save_result(store,operation,failed)?;
            if sql_committed {
                // Known SQL commit can only finish; restoring would contradict its durable outcome.
                operation.uncertain=true;let _=operation.save(store);let _=confirmation::begin_uncertain(&state.config).await;
                Err(error)
            }else if live_started {
                if audit_submitted&&operation.phase==Phase::C {operation.advance(store,Phase::CommitUnknown)?;}
                let previous=operation.previous.clone().context("Missing durable previous certificate payload")?;
                operation.begin_restore(store,&previous,"certificate deployment failed")?;
                let restored=super::recovery::finish_restore(&state.config,store,operation,Instant::now()+budget.remaining().min(confirmation::RESTORE_RESERVE)).await;
                match restored {
                    Ok(())=>Err(error),
                    // Recovery can still confirm the restore and return the recorded deployment reason.
                    Err(restore)=>Err(restore.context(format!("{error:#}; 이전 인증서의 동작을 확인하지 못했습니다."))),
                }
            }else{
                if matches!(operation.phase,Phase::Intent|Phase::PayloadStaged) {
                    operation.advance(store,Phase::Done)?;
                }
                Err(error)
            }
        },
        other=>other,
    };
    if let Err(error)=&result {
        if !audit_submitted {
            // The prior RR transaction has rolled back; reuse this checkout (including pool size1).
            let audit=async {
                let tx=client.transaction().await?;tx.batch_execute("SET LOCAL statement_timeout='2000ms'; SET LOCAL lock_timeout='2000ms'").await?;
                apply::certificate_audit(&tx,actor,id,false,&format!("{error:#}")).await?;tx.commit().await?;Ok::<_,anyhow::Error>(())
            };
            let _=tokio::time::timeout(budget.remaining().min(Duration::from_secs(3)),audit).await;
        }
    }
    drop(client);
    if result.as_ref().is_ok_and(|applied| applied.ok) && let Some((notices, conclusive)) = observation {
        if conclusive {
            apply::reconcile_cert_advisory(state, &notices, budget).await;
        } else {
            apply::record_cert_advisory(state, &notices, budget).await;
        }
    }
    result
}

fn successful_result(applied:&model::ApplyResult,uncertain:bool)->super::protocol::OpResult {
    super::protocol::OpResult::Ok{apply:Some(applied.clone()),skipped:Vec::new(),uncertain,phase:"done".into()}
}
fn save_result(store:&PublisherStore,operation:&mut journal::Operation,result:super::protocol::OpResult)->anyhow::Result<()> {
    operation.result=Some(serde_json::to_value(result)?);operation.save(store)
}

pub(super) fn failure_output(error: &anyhow::Error, before_live_write: bool) -> String {
    if let Some(cause) = error.chain().next()
        && (cause.is::<tokio_postgres::Error>() || cause.is::<deadpool_postgres::PoolError>())
    {
        eprintln!("[publisher] certificate deployment database error: {error:#}");
        return if before_live_write && super::apply::database_time_over(error) {
            "다른 설정 작업을 처리 중이어서 인증서를 적용하지 못했습니다.".into()
        } else {
            "데이터베이스를 사용할 수 없어 인증서를 적용하지 못했습니다.".into()
        };
    }
    error.to_string()
}

fn command_error(error:crate::upgrade::StepError)->anyhow::Error {
    anyhow::anyhow!(error.detail.unwrap_or_else(||format!("{}: {}",error.code,error.message)))
}
async fn precheck_reason(
    tx: &deadpool_postgres::Transaction<'_>,
    config: &crate::config::RuntimeConfig,
    live: &model::RenderedConfig,
    output: &str,
) -> anyhow::Result<String> {
    use super::containment::{self, Unit};
    if output == "nginx command timed out" {
        return Ok("nginx 설정 검증 명령의 제한 시간이 지났습니다.".into());
    }
    let reason = containment::reason(output, &[]);
    let Some((target, _)) = reason.split_once("host not found in upstream \"").and_then(|(_, quoted)| quoted.split_once('"')) else {
        return Ok(reason);
    };
    let target = target.rsplit_once(':').filter(|(_, port)| port.parse::<u16>().is_ok()).map_or(target, |(host, _)| host);
    let Some(units) = containment::attribute(output, config, live) else { return Ok(reason); };
    let owner = match units.as_slice() {
        [Unit::ConfFile(file)] => {
            let Some(id) = file.strip_prefix("server-").and_then(|name| name.strip_suffix(".conf")) else { return Ok(reason); };
            tx.query_opt("SELECT server_name FROM nginx_servers WHERE id=$1", &[&id]).await?
                .and_then(|row| row.get::<_, &str>(0).split_whitespace().next().map(|name| format!("서버 {name}")))
        }
        [Unit::StreamFile(file)] => {
            let Some(id) = file.strip_prefix("stream-").and_then(|name| name.strip_suffix(".conf")) else { return Ok(reason); };
            tx.query_opt("SELECT listen, protocol::text FROM nginx_streams WHERE id=$1", &[&id]).await?
                .map(|row| format!("Stream {}/{}", row.get::<_, i32>(0), row.get::<_, String>(1).to_ascii_uppercase()))
        }
        [Unit::UpstreamBlock(name)] => Some(format!("Upstream {name}")),
        _ => None,
    };
    Ok(owner.map(|owner| format!("{owner}의 대상 이름 {target}의 주소를 찾지 못했습니다. 대상이 켜져 있는지 확인하세요.")).unwrap_or(reason))
}

/// `submitted` turns true only once COMMIT is sent; before that the transaction has certainly not taken effect.
async fn commit(tx:deadpool_postgres::Transaction<'_>,budget:&confirmation::Budget,submitted:&mut bool)->anyhow::Result<()> {
    use anyhow::Context;
    budget.after_confirmation(false)?;
    *submitted=true;
    tokio::time::timeout_at(budget.completion_deadline().into(),tx.commit()).await
        .context("설정 DB 커밋 결과를 확인하지 못했습니다.")?.context("설정 DB 커밋 결과를 확인하지 못했습니다.")?;Ok(())
}
async fn target_notices_core(
    state: &AppState,
    budget: &confirmation::Budget,
    #[cfg(test)] resolve: Option<&(dyn Fn(&str, u16) -> Vec<std::net::IpAddr> + Send + Sync)>,
) -> (Vec<String>, bool) {
    let deadline = budget.post_confirmation_scan_deadline();
    #[cfg(test)]
    let inspection=if let Some(resolve)=resolve {
        async {
            anyhow::ensure!(std::time::Instant::now() < deadline, "설정 대상 재검사 시간이 지났습니다.");
            let live=model::RenderedConfig{conf:super::files::managed_files(&state.config.nginx_conf_dir,super::files::ManagedKind::Conf).await?,stream:super::files::managed_files(&state.config.nginx_stream_dir,super::files::ManagedKind::Stream).await?};
            let scan=crate::control::guard_targets::scan(&state.config,&live.conf,&live.stream,resolve);
            anyhow::ensure!(std::time::Instant::now() < deadline, "설정 대상 재검사 시간이 지났습니다.");
            Ok::<_,anyhow::Error>((live,scan,Vec::<String>::new()))
        }.await
    }else{super::apply::inspect_targets(state.config.clone(),deadline,&Default::default()).await};
    #[cfg(not(test))]
    let inspection=super::apply::inspect_targets(state.config.clone(),deadline,&Default::default()).await;
    match inspection {
        Ok((live,scan,_)) if !scan.is_empty()=>(vec![format!("인증서 배포 후 대상 재검사 경고: {}. 현재 설정 파일은 그대로 유지했습니다. 다음 일반 설정 적용·재시작에서 다시 검사합니다.",super::apply::target_hit_summary(&live,&scan))], true),
        Ok(_)=>(Vec::new(), true),
        Err(error)=>(vec![format!("인증서 배포 후 대상 재검사를 완료하지 못했습니다. 배포는 완료됐으며 다음 설정 적용에서 다시 확인하세요. ({error:#})")], false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::{apply,files,store::{self,Origin},journal::{Admission,Operation,Phase}};
    use std::{collections::BTreeMap,path::Path,time::{Duration,Instant}};
    use serde_json::json;

    fn actor()->contracts::Actor {contracts::Actor{via: None,id:None,label:Some("certificate-fixture".into()),ip:None}}
    fn pair()->(String,String) {
        let pair=rcgen::generate_simple_self_signed(vec!["example.test".into()]).unwrap();
        (pair.cert.pem(),pair.signing_key.serialize_pem())
    }
    fn operation(store:&PublisherStore)->Operation {
        let Admission::New(operation)=Operation::admit(store,&uuid::Uuid::new_v4().to_string(),&"a".repeat(64)).unwrap() else{panic!()};operation
    }
    fn fake_state(temp:&Path,url:&str)->AppState {
        use super::super::test_helpers::restart_guard;
        let paths=restart_guard::paths(temp);let nginx=restart_guard::Nginx::new(temp);
        let extra=restart_guard::api_config(&nginx,&paths,"1");
        let config=crate::config::RuntimeConfig::read(|key|extra.iter().find(|(name,_)|*name==key).map(|(_,value)|value.clone()).or_else(||match key {
            "DATABASE_URL"=>Some(url.into()),"AUTH_SECRET"=>Some("cert-deploy-test-only".into()),
            "DATA_KEY_FILE"=>Some(temp.join("key").display().to_string()),"NWUI_CONTAINER"=>Some("1".into()),"API_DB_POOL_SIZE"=>Some("1".into()),_=>None,
        })).unwrap();
        std::fs::write(&config.data_key_file,"A5".repeat(32)).unwrap();let mut state=AppState::new(config).unwrap();super::super::test_helpers::nginx::witness(&mut state);
        // The existing double supplies fresh P/C; -T additionally exposes the trusted main.
        let bin=temp.join("nginx");let old=std::fs::read_to_string(&bin).unwrap();
        let prefix=format!("#!/bin/sh\nif [ \"$1\" = -T ]; then printf '# configuration file %s:\\n' '{}'; exit 0; fi\nif [ \"$1\" = -t ]; then printf 'fixture config ok\\n' >&2; fi\n",state.config.nginx_main_conf.display());
        std::fs::write(bin,old.replacen("#!/bin/sh\n",&prefix,1)).unwrap();state
    }
    async fn connect(url:&str)->tokio_postgres::Client {
        let(client,connection)=tokio_postgres::connect(url,tokio_postgres::NoTls).await.unwrap();tokio::spawn(connection);client
    }
    struct Fixture {
        temp:tempfile::TempDir,state:AppState,client:tokio_postgres::Client,store:PublisherStore,
        cert:String,digest:String,old:String,old_files:BTreeMap<String,Vec<u8>>,new_cert:String,new_key:String,
    }
    impl Fixture {
        async fn new(linked:bool)->Self {
            let admin=std::env::var("NWUI_TEST_DATABASE_URL").expect("NWUI_TEST_DATABASE_URL");let name=format!("nwui_cert_{}",uuid::Uuid::new_v4().simple());
            connect(&admin).await.batch_execute(&format!("CREATE DATABASE {name}")).await.unwrap();
            let(base,_)=admin.rsplit_once('/').unwrap();let url=format!("{base}/{name}");
            let temp=tempfile::tempdir().unwrap();let state=fake_state(temp.path(),&url);let client=connect(&url).await;
            crate::migrations::run(&state.db,Path::new(concat!(env!("CARGO_MANIFEST_DIR"),"/../../packages/db/drizzle"))).await.unwrap();
            let store=PublisherStore::open_test_root(&temp.path().join("publisher-state")).unwrap();
            let cert=uuid::Uuid::new_v4().to_string();let(old_cert,old_key)=pair();let(new_cert,new_key)=pair();let sealed=state.secrets.seal(&new_key).unwrap();
            client.execute("INSERT INTO certificates(id,domains,status,source,cert_pem,key_pem) VALUES($1,$2,'issued','manual',$3,$4)",&[&cert,&json!(["example.test"]),&new_cert,&sealed]).await.unwrap();
            let digest=model::certificate_content_digest(&new_cert,&sealed);
            let mut old_files=BTreeMap::new();
            if linked {
                let cert_path=state.config.certs_dir.join(&cert).join("fullchain.pem");let key_path=state.config.certs_dir.join(&cert).join("privkey.pem");
                old_files.insert("conf/server-live.conf".into(),format!("server {{ listen 18081 ssl; server_name example.test; ssl_certificate {}; ssl_certificate_key {}; location / {{ proxy_pass http://192.0.2.44:9000; }} }}\n",cert_path.display(),key_path.display()).into_bytes());
                old_files.insert("stream/stream-live.conf".into(),b"server { listen 18082; proxy_pass 192.0.2.44:9001; }\n".to_vec());
                old_files.insert(format!("certs/{cert}/fullchain.pem"),old_cert.into_bytes());old_files.insert(format!("certs/{cert}/privkey.pem"),old_key.into_bytes());
            }
            let old=uuid::Uuid::new_v4().to_string();store.stage(&old,Origin::Publisher,Some(store::digest(b"saved fixture")),BTreeMap::new(),old_files.clone()).unwrap();store.select(&old).unwrap();
            files::restore_payload_files(&state.config,&old_files).await.unwrap();
            Self{temp,state,client,store,cert,digest,old,old_files,new_cert,new_key}
        }
        async fn run(&self,digest:&str)->(anyhow::Result<model::ApplyResult>,Operation) {
            let _store=self.store.lock(Duration::from_secs(3)).await.unwrap();let _apply=self.state.runtime.apply_lock.lock().await;
            let mut op=operation(&self.store);let result=deploy(&self.state,&self.store,&mut op,&self.cert,digest,&actor(),&confirmation::Budget::new()).await;(result,op)
        }
        async fn audit(&self)->Vec<tokio_postgres::Row> {self.client.query("SELECT actor_label,\"after\",id FROM audit_logs WHERE action='nginx:apply' AND target=$1",&[&self.cert]).await.unwrap()}
        fn reloads(&self)->usize {std::fs::read_to_string(self.temp.path().join("calls")).unwrap_or_default().lines().filter(|line|line.ends_with("start -s reload")).count()}
        async fn unchanged(&self) {assert!(files::capture_payload_files(&self.state.config).await.unwrap()==self.old_files,"live bytes changed");}
        async fn restart_preserves_result(&self,op:&Operation) {
            let result=Operation::load(&self.store,&op.id).unwrap().result;
            let _store=self.store.lock(Duration::from_secs(3)).await.unwrap();
            super::super::recovery::before_start(&self.state.config,&self.store).await.unwrap();
            let after=Operation::load(&self.store,&op.id).unwrap();
            assert_eq!(after.result,result,"restart must preserve the completed certificate outcome");
            assert_eq!(after.phase,Phase::Done);
        }

    }
    #[tokio::test]
    async fn certificate_advisory_can_run_after_confirmation_at_146_seconds() {
        let (_temp, state, _, _) = super::super::adoption::tests::fixture();
        let budget = confirmation::Budget::with_elapsed(Duration::from_secs(280), Duration::from_secs(146));
        assert!(budget.forward().is_err());
        let (notices, inspected) = target_notices_core(&state, &budget, None).await;
        assert!(inspected);
        assert!(notices.is_empty());
        assert_eq!(budget.completion_deadline() - budget.post_confirmation_scan_deadline(), Duration::from_secs(5));
    }

    #[tokio::test]
    #[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
    async fn apply_begin_failure_discards_the_open_transaction_connection() {
        let fixture = Fixture::new(false).await;
        let pid = |row: tokio_postgres::Row| row.get::<_, i32>(0);
        let old_pid = {
            let client = fixture.state.db.get().await.unwrap();
            pid(client.query_one("SELECT pg_backend_pid()", &[]).await.unwrap())
        };
        let mut drift = fixture.old_files.clone();
        drift.insert("conf/server-drift.conf".into(), b"server { listen 19010; }".to_vec());
        files::restore_payload_files(&fixture.state.config, &drift).await.unwrap();
        let _store = fixture.store.lock(Duration::from_secs(3)).await.unwrap();
        let _apply = fixture.state.runtime.apply_lock.lock().await;
        let command = super::super::protocol::Op::ApplySaved { label: None, expected_saved_digest: None };
        let result = apply::mutate(&fixture.state, &fixture.store, operation(&fixture.store), command, &actor(), &confirmation::Budget::new()).await;
        assert!(matches!(result, super::super::protocol::OpResult::Failed { code, output }
            if code == "publish_failed" && output.contains("Live files differ")));
        let client = fixture.state.db.get().await.unwrap();
        assert_ne!(pid(client.query_one("SELECT pg_backend_pid()", &[]).await.unwrap()), old_pid);
        assert_eq!(files::capture_payload_files(&fixture.state.config).await.unwrap(), drift);
        assert_eq!(fixture.reloads(), 0);
    }

    /// An apply or a rollback through the dispatcher, `elapsed` into its 280 seconds.
    async fn dispatched(f: &Fixture, op: super::super::protocol::Op, elapsed: Duration) -> (super::super::protocol::OpResult, Operation) {
        dispatched_with_limits(f, op, elapsed, None).await
    }

    async fn dispatched_with_limits(
        f: &Fixture,
        op: super::super::protocol::Op,
        elapsed: Duration,
        precheck_limits: Option<(Duration, Duration)>,
    ) -> (super::super::protocol::OpResult, Operation) {
        use super::super::{
            dispatcher::Dispatcher,
            protocol::{Actor, Request},
        };
        let dispatcher = Dispatcher::new(f.state.config.as_ref().clone(), f.store.clone());
        dispatcher
            .ready
            .store(true, std::sync::atomic::Ordering::Release);
        let id = uuid::Uuid::new_v4().to_string();
        let request = Request {
            v: 1,
            id: id.clone(),
            op,
            deadline_ms: 280_000,
            actor: Actor {
                via: None,
                user_id: None,
                label: Some("apply-fixture".into()),
                ip: None,
            },
        };
        let (state, store) = (f.state.clone(), f.store.clone());
        let result = dispatcher
            .dispatch(request, move |request, op, _| async move {
                let budget = confirmation::Budget::with_elapsed(Duration::from_secs(280), elapsed);
                TEST_PRECHECK_LIMITS
                    .scope(
                        precheck_limits,
                        super::super::coordinator::execute(&state, &store, request, op, budget),
                    )
                    .await
            })
            .await;
        (result, Operation::load(&f.store, &id).unwrap())
    }
    fn saved() -> super::super::protocol::Op {
        super::super::protocol::Op::ApplySaved { label: None, expected_saved_digest: None }
    }
    /// The single audit row of an operation.
    async fn audited(f: &Fixture, op: &Operation) -> serde_json::Value {
        let rows = f.client.query("SELECT \"after\" FROM audit_logs WHERE id=$1", &[&op.id]).await.unwrap();
        assert_eq!(rows.len(), 1);
        rows[0].get(0)
    }

    #[tokio::test]
    #[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
    async fn a_time_over_before_the_first_write_answers_that_nginx_is_unchanged() {
        use super::super::protocol::{Op, OpResult};
        let f = Fixture::new(true).await;
        let payloads = || crate::db_upgrade::files::snapshot(&f.store.root.join("payloads")).unwrap();
        let before = payloads();
        let late = Duration::from_secs(29);
        let unnamed = format!("{}\n잠시 후 다시 시도하세요.", model::PREPARATION_TIME_OVER);
        let is_timeout = |result: &OpResult| matches!(result, OpResult::Ok { apply: Some(apply), .. }
            if !apply.ok && apply.output == unnamed && apply.not_started == Some(model::NotStarted::Timeout));

        f.client.batch_execute("BEGIN; LOCK TABLE upstreams IN ACCESS EXCLUSIVE MODE").await.unwrap();
        let (tables, tables_op) = dispatched(&f, saved(), late).await;
        let rollback = Op::RollbackSnapshot { snapshot_id: uuid::Uuid::new_v4().to_string() };
        let (rollback, rollback_op) = dispatched(&f, rollback, late).await;
        f.client.batch_execute("ROLLBACK").await.unwrap();
        assert!(is_timeout(&tables), "{}", serde_json::to_string(&tables).unwrap());
        assert!(is_timeout(&rollback), "{}", serde_json::to_string(&rollback).unwrap());

        let files = super::super::nginx_lock::acquire(&f.state.config).await.unwrap();
        let (waited, waited_op) = dispatched(&f, saved(), late).await;
        // The fixture waits one second for this lock, so here the wait ends long before the 30 seconds.
        let (refused, refused_op) = dispatched(&f, saved(), Duration::ZERO).await;
        drop(files);
        assert!(is_timeout(&waited), "{}", serde_json::to_string(&waited).unwrap());
        assert!(matches!(refused, OpResult::Failed { code, output } if code == "publish_failed" && output.contains("1초 안에 끝나지 않아")));

        // The only connection comes free after the 30 seconds, so not even the first statement was sent.
        let held = f.state.db.get().await.unwrap();
        let release = async {
            while f.state.db.status().waiting == 0 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            // Longer than the second that is left; the audit row then waits up to two seconds of its own.
            tokio::time::sleep(Duration::from_millis(1_500)).await;
            drop(held);
        };
        let ((unconnected, unconnected_op), ()) = tokio::join!(dispatched(&f, saved(), late), release);
        assert!(is_timeout(&unconnected), "{}", serde_json::to_string(&unconnected).unwrap());

        for op in [&tables_op, &rollback_op, &waited_op, &refused_op, &unconnected_op] {
            assert!(op.phase == Phase::Done && op.next.is_none());
            let row = audited(&f, op).await;
            assert_eq!(row["ok"], false);
            assert!(!row["output"].as_str().unwrap().contains("그대로"), "the audit log keeps the cause: {row}");
        }
        f.unchanged().await;
        assert_eq!(payloads(), before);
        assert_eq!(f.reloads(), 0);
    }

    #[tokio::test]
    #[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
    async fn a_database_limit_counts_as_time_over_only_in_the_last_second() {
        let f = Fixture::new(false).await;
        f.client.batch_execute("BEGIN; LOCK TABLE upstreams IN ACCESS EXCLUSIVE MODE").await.unwrap();
        let client = f.state.db.get().await.unwrap();
        for (sql, limit) in [
            ("BEGIN; SET LOCAL lock_timeout='20ms'; LOCK TABLE upstreams IN SHARE MODE", true),
            ("BEGIN; SET LOCAL statement_timeout='20ms'; SELECT pg_sleep(5)", true),
            ("BEGIN; SELECT * FROM no_such_table", false),
        ] {
            for (elapsed, last_second) in [(29_500, true), (25_000, false)] {
                let error = client.batch_execute(sql).await.unwrap_err();
                client.batch_execute("ROLLBACK").await.unwrap();
                let text = error.to_string();
                let budget = confirmation::Budget::with_elapsed(Duration::from_secs(280), Duration::from_millis(elapsed));
                let error = apply::LookupDelays::default().preparation_failed(error.into(), &budget);
                assert_eq!(error.downcast_ref::<apply::TimeOver>().is_some(), limit && last_second, "{sql}");
                assert_eq!(error.to_string(), text);
            }
        }
    }

    #[tokio::test]
    #[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
    async fn a_known_refusal_outlives_the_failed_rollback_of_its_transaction() {
        use super::super::protocol::OpResult;
        use std::os::unix::process::CommandExt;
        let f = Fixture::new(true).await;
        let foreign = std::process::Command::new("/bin/sleep").arg("30").process_group(0).spawn().unwrap();
        let foreign = super::super::nginx_start_tests::Process(foreign);
        std::fs::write(f.temp.path().join(".fake-nginx.pid"), foreign.0.id().to_string()).unwrap();
        let files = super::super::nginx_lock::acquire(&f.state.config).await.unwrap();
        let disconnect = async {
            // The apply waits for the files with its transaction open; short pauses between statements do not count.
            let ended = loop {
                let rows = f.client.query("SELECT pid,pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND state='idle in transaction' AND state_change<clock_timestamp()-interval '200 milliseconds'", &[]).await.unwrap();
                if !rows.is_empty() {
                    break rows.iter().map(|row| row.get::<_, i32>(0)).collect::<Vec<_>>();
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            };
            // That was only a signal. A rollback that comes before the connection has ended would still succeed.
            while !f.client.query("SELECT 1 FROM pg_stat_activity WHERE pid=ANY($1)", &[&ended]).await.unwrap().is_empty() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            drop(files);
        };
        let ((result, op), ()) = tokio::join!(dispatched(&f, saved(), Duration::ZERO), disconnect);
        assert!(matches!(&result, OpResult::Ok { apply: Some(apply), .. }
            if !apply.ok && apply.output.starts_with("nginx 프로세스를 확인하지 못해") && apply.not_started == Some(model::NotStarted::Refused)),
            "{}", serde_json::to_string(&result).unwrap());
        assert_eq!(audited(&f, &op).await["ok"], false);
        f.unchanged().await;
    }

    #[tokio::test]
    #[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
    async fn live_files_changed_by_hand_are_never_reported_as_not_started() {
        use super::super::protocol::OpResult;
        let f = Fixture::new(false).await;
        let mut drift = f.old_files.clone();
        drift.insert("conf/server-drift.conf".into(), b"server { listen 19010; }".to_vec());
        files::restore_payload_files(&f.state.config, &drift).await.unwrap();
        let (result, op) = dispatched(&f, saved(), Duration::ZERO).await;
        assert!(matches!(result, OpResult::Failed { code, output } if code == "publish_failed" && output.contains("Live files differ")));
        assert_eq!(op.result.unwrap()["code"], "publish_failed");
        assert_eq!(files::capture_payload_files(&f.state.config).await.unwrap(), drift);
    }

    #[tokio::test]
    async fn certificate_target_warning_is_a_completed_observation() {
        let temp = tempfile::tempdir().unwrap();
        let state = fake_state(temp.path(), "postgres://unused@127.0.0.1:1/unused");
        std::fs::create_dir_all(&state.config.nginx_conf_dir).unwrap();
        let live = state.config.nginx_conf_dir.join("server-target.conf");
        let contents = b"server { listen 18090; location / { proxy_pass http://127.0.0.1:3001; } }";
        std::fs::write(&live, contents).unwrap();
        let (warnings, inspected) = target_notices_core(&state, &confirmation::Budget::new(), None).await;
        assert!(inspected);
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains("server-target.conf"));
        assert_eq!(std::fs::read(live).unwrap(), contents);
    }

    #[tokio::test]
    async fn expired_advisory_scan_is_a_warning() {
        let (_temp, state, _, _) = super::super::adoption::tests::fixture();
        let budget = confirmation::Budget::with_elapsed(Duration::from_secs(280), Duration::from_secs(185));
        let (warnings, inspected) = target_notices_core(&state, &budget, None).await;
        assert!(!inspected);
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains("배포는 완료됐으며"));
    }

    #[tokio::test]
    #[ignore="requires disposable NWUI_TEST_DATABASE_URL"]
    async fn durable_deploy_preserves_live_only_routes_drafts_and_audit_parity() {
        let f=Fixture::new(true).await;
        f.client.execute("INSERT INTO nginx_servers(id,server_name,listen,config) VALUES('draft','draft.example.test',18090,$1)",&[&json!({"proxyPass":"http://192.0.2.88:9000"})]).await.unwrap();
        f.client.execute("INSERT INTO applied_config(id,data) VALUES('current',$1)",&[&json!({"fixture":"unchanged marker"})]).await.unwrap();
        apply::reconcile_cert_advisory(&f.state, &["previous warning".into()], &confirmation::Budget::new()).await;
        let(result,op)=f.run(&f.digest).await;let result=result.unwrap();assert!(result.ok);assert_eq!(result.output,"fixture config ok\n");assert!(result.rolled_back_to.is_none());
        let active = f.client.query_one("SELECT count(dedupe_key) FROM notifications WHERE type='config.apply-notice'", &[]).await.unwrap();
        assert_eq!(active.get::<_, i64>(0), 0);
        let live=files::capture_payload_files(&f.state.config).await.unwrap();
        for(name,bytes)in &f.old_files{if name.starts_with("conf/")||name.starts_with("stream/"){assert!(live.get(name)==Some(bytes),"config changed: {name}");}}
        assert!(live[&format!("certs/{}/fullchain.pem",f.cert)]==f.new_cert.as_bytes());assert!(live[&format!("certs/{}/privkey.pem",f.cert)]==f.new_key.as_bytes());
        assert!(!op.previous_uncertain,"confirmed baseline must be stamped before writes");assert_eq!(op.phase,Phase::Done);assert_eq!(op.previous.as_deref(),Some(f.old.as_str()));assert_eq!(f.store.manifest().unwrap().current,op.next);assert_eq!(f.reloads(),2);assert!(!confirmation::uncertain(&f.state.config).await);
        assert_eq!(f.client.query_one("SELECT data FROM applied_config WHERE id='current'",&[]).await.unwrap().get::<_,serde_json::Value>(0),json!({"fixture":"unchanged marker"}));
        assert_eq!(f.client.query_one("SELECT count(*) FROM config_snapshots",&[]).await.unwrap().get::<_,i64>(0),0);
        assert_eq!(f.client.query_one("SELECT server_name FROM nginx_servers WHERE id='draft'",&[]).await.unwrap().get::<_,String>(0),"draft.example.test");
        let audit=f.audit().await;assert_eq!(audit.len(),1);assert_eq!(audit[0].get::<_,String>(0),"certificate-fixture");assert_eq!(audit[0].get::<_,serde_json::Value>(1),json!({"source":"certificate","certificateId":f.cert,"ok":true,"output":result.output}));
    }
    #[tokio::test]
    #[ignore="requires disposable NWUI_TEST_DATABASE_URL"]
    async fn certificate_only_success_does_not_settle_prior_config_uncertainty() {
        for linked in [true,false] {
            let f=Fixture::new(linked).await;confirmation::begin_uncertain(&f.state.config).await.unwrap();
            apply::reconcile_cert_advisory(&f.state, &["previous warning".into()], &confirmation::Budget::new()).await;
            let(result,op)=f.run(&f.digest).await;assert!(result.unwrap().ok);
            assert!(confirmation::uncertain(&f.state.config).await,"certificate deploy cannot settle a prior config DB commit");
            assert!(op.previous_uncertain);assert_eq!(op.result.as_ref().unwrap()["uncertain"],true);
            let active = f.client.query_one("SELECT count(dedupe_key) FROM notifications WHERE type='config.apply-notice'", &[]).await.unwrap();
            assert_eq!(active.get::<_, i64>(0), 1);
            if linked {assert!(op.uncertain);assert_eq!(op.phase,Phase::Done);}
        }
    }
    #[tokio::test]
    #[ignore="requires disposable NWUI_TEST_DATABASE_URL"]
    async fn stale_material_is_rejected_without_live_changes() {
        let f=Fixture::new(true).await;let(result,op)=f.run(&"0".repeat(64)).await;assert_eq!(result.unwrap_err().to_string(),"stale_material");f.unchanged().await;
        assert!(!Operation::load(&f.store,&op.id).unwrap().previous_uncertain,"Intent must carry the observed A8 even on an early refusal");assert!(op.next.is_none());assert_eq!(f.reloads(),0);assert!(!confirmation::uncertain(&f.state.config).await);
        f.restart_preserves_result(&op).await;
    }
    #[tokio::test]
    #[ignore="requires disposable NWUI_TEST_DATABASE_URL"]
    async fn cert_advisory_only_recurs_after_an_observed_change_or_recovery() {
        let f = Fixture::new(false).await;
        let notices = |strings: &[&str]| strings.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        for (observed, expected, active) in [
            (notices(&["b", "a"]), 1_i64, 1_i64),
            (notices(&["a", "a", "b"]), 1, 1),
            (notices(&["c"]), 2, 1),
            (notices(&["a", "b"]), 3, 1),
            (notices(&[]), 3, 0),
            (notices(&["b", "a"]), 4, 1),
        ] {
            apply::reconcile_cert_advisory(&f.state, &observed, &confirmation::Budget::new()).await;
            let row = f.client.query_one("SELECT count(*), count(dedupe_key) FROM notifications WHERE type='config.apply-notice'", &[]).await.unwrap();
            assert_eq!(row.get::<_,i64>(0), expected);
            assert_eq!(row.get::<_,i64>(1), active);
        }
        assert!(f.run(&f.digest).await.0.unwrap().ok);
        assert_eq!(f.client.query_one("SELECT count(dedupe_key) FROM notifications WHERE type='config.apply-notice'", &[]).await.unwrap().get::<_,i64>(0), 1);
    }
    #[tokio::test]
    #[ignore="requires disposable NWUI_TEST_DATABASE_URL"]
    async fn no_live_consumer_only_emits_the_existing_activation_notice() {
        let f=Fixture::new(false).await;f.client.execute("INSERT INTO nginx_servers(id,server_name,listen,certificate_id,config) VALUES('draft','example.test',18090,$1,$2)",&[&f.cert,&json!({"proxyPass":"http://192.0.2.44:9000"})]).await.unwrap();
        let(result,op)=f.run(&f.digest).await;assert!(result.unwrap().ok);f.unchanged().await;assert!(op.next.is_none());assert_eq!(f.reloads(),0);assert!(!confirmation::uncertain(&f.state.config).await);
        assert_eq!(f.client.query_one("SELECT count(*) FROM notifications WHERE type='config.apply-needed'",&[]).await.unwrap().get::<_,i64>(0),1);
        f.restart_preserves_result(&op).await;
    }
    #[tokio::test]
    #[ignore="requires disposable NWUI_TEST_DATABASE_URL"]
    async fn vocabulary_refusal_is_false_and_audited_without_touching_live_bytes() {
        let mut f=Fixture::new(true).await;let bytes=f.old_files.get_mut("conf/server-live.conf").unwrap();bytes.extend_from_slice(b"include /fixture/not-generated;\n");
        apply::reconcile_cert_advisory(&f.state, &["previous warning".to_owned()], &confirmation::Budget::new()).await;
        files::restore_payload_files(&f.state.config,&f.old_files).await.unwrap();
        f.client.execute("INSERT INTO nginx_servers(id,server_name,listen,certificate_id,config) VALUES('unapplied','draft.test',18090,$1,$2)",&[&f.cert,&json!({"proxyPass":"http://192.0.2.44:9000"})]).await.unwrap();
        let(result,op)=f.run(&f.digest).await;let result=result.unwrap();assert!(!result.ok);assert!(result.output.contains("nginx vocabulary"));f.unchanged().await;assert!(op.next.is_none());assert_eq!(f.reloads(),0);
        let audit=f.audit().await;assert_eq!(audit.len(),1);assert_eq!(audit[0].get::<_,serde_json::Value>(1)["ok"],false);
        assert_eq!(f.client.query_one("SELECT count(*) FROM notifications WHERE type='config.apply-needed'",&[]).await.unwrap().get::<_,i64>(0),0,"rejected live vocabulary must not commit the rolled-back activation notice");
        assert_eq!(f.client.query_one("SELECT count(dedupe_key) FROM notifications WHERE type='config.apply-notice'", &[]).await.unwrap().get::<_,i64>(0), 1);
        f.restart_preserves_result(&op).await;
    }
    #[tokio::test]
    #[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
    async fn foreign_pid_refuses_apply_without_writing_or_fencing() {
        use super::super::{dispatcher::Dispatcher, protocol::{Actor, Op, OpResult, Request}};
        use std::{os::unix::process::CommandExt, sync::atomic::Ordering};
        let f = Fixture::new(true).await;
        let foreign = std::process::Command::new("/bin/sleep").arg("30").process_group(0).spawn().unwrap();
        let foreign = super::super::nginx_start_tests::Process(foreign);
        std::fs::write(f.temp.path().join(".fake-nginx.pid"), foreign.0.id().to_string()).unwrap();
        let before = crate::db_upgrade::files::snapshot(&f.store.root.join("payloads")).unwrap();
        let dispatcher = Dispatcher::new(f.state.config.as_ref().clone(), f.store.clone());
        dispatcher.ready.store(true, Ordering::Release);
        let id = uuid::Uuid::new_v4().to_string();
        let request = Request {
            // The product's own limit (`OPERATION` in confirmation.rs): a shorter one than its restore reserve refuses before nginx is looked at.
            v: 1, id: id.clone(), deadline_ms: 280_000,
            op: Op::ApplySaved { label: None, expected_saved_digest: None },
            actor: Actor { via: None, user_id: None, label: Some("apply-fixture".into()), ip: None },
        };
        let state = f.state.clone();
        let store = f.store.clone();
        let result = dispatcher.dispatch(request, move |request, op, budget| async move {
            super::super::coordinator::execute(&state, &store, request, op, budget).await
        }).await;
        assert!(matches!(result, OpResult::Ok { apply: Some(result), uncertain: false, .. }
            if !result.ok && result.output == "nginx 프로세스를 확인하지 못해 설정을 적용하지 않았습니다. 잠시 후 다시 시도하세요."));
        let op = Operation::load(&f.store, &id).unwrap();
        assert!(op.terminal() && op.next.is_none());
        assert!(dispatcher.ready.load(Ordering::Acquire));
        assert_eq!(f.store.manifest().unwrap().current.as_deref(), Some(f.old.as_str()));
        assert_eq!(crate::db_upgrade::files::snapshot(&f.store.root.join("payloads")).unwrap(), before);
        assert_eq!(f.reloads(), 0);
        f.unchanged().await;
        assert_eq!(unsafe { libc::kill(foreign.0.id() as i32, 0) }, 0);
    }

    #[tokio::test]
    #[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
    async fn uncertain_nginx_refuses_before_staging_or_certificate_activation() {
        let f = Fixture::new(true).await;
        f.client.execute(
            "INSERT INTO nginx_servers(id,server_name,listen,certificate_id,config) VALUES('draft','draft.test',18090,$1,$2)",
            &[&f.cert, &json!({"proxyPass":"http://192.0.2.44:9000"})],
        ).await.unwrap();
        let foreign = super::super::identity_fixture::FakeMaster::spawn(&f.temp.path().join("foreign.pid"), true);
        std::fs::write(f.temp.path().join(".fake-nginx.pid"), foreign.pid().to_string()).unwrap();

        // With no selected previous payload, ensure_previous would create and select one.
        let mut manifest = f.store.manifest().unwrap();
        manifest.current = None;
        crate::db_upgrade::files::atomic_json(&f.store.root.join("manifest.json"), &manifest).unwrap();
        let manifest = std::fs::read(f.store.root.join("manifest.json")).unwrap();
        let payloads = crate::db_upgrade::files::snapshot(&f.store.root.join("payloads")).unwrap();
        let (result, op) = f.run(&f.digest).await;
        let result = result.unwrap();
        assert!(!result.ok);
        assert_eq!(result.output, "nginx 프로세스를 확인하지 못해 인증서를 적용하지 않았습니다. 잠시 후 다시 시도하세요.");
        assert_eq!(op.phase, Phase::Intent);
        assert!(op.next.is_none());
        f.unchanged().await;
        assert_eq!(std::fs::read(f.store.root.join("manifest.json")).unwrap(), manifest);
        assert_eq!(crate::db_upgrade::files::snapshot(&f.store.root.join("payloads")).unwrap(), payloads);
        assert_eq!(f.reloads(), 0);
        assert!(!confirmation::uncertain(&f.state.config).await);
        let audit = f.audit().await;
        assert_eq!(audit.len(), 1);
        assert_eq!(audit[0].get::<_, serde_json::Value>(1)["ok"], false);
        assert_eq!(f.client.query_one("SELECT count(*) FROM notifications WHERE type='config.apply-needed'", &[]).await.unwrap().get::<_, i64>(0), 0);
    }

    #[tokio::test]
    #[ignore="requires disposable NWUI_TEST_DATABASE_URL"]
    async fn report_only_target_scan_keeps_the_config_and_records_the_warning() {
        let mut f=Fixture::new(true).await;
        let bytes=f.old_files.get_mut("conf/server-live.conf").unwrap();*bytes=String::from_utf8(bytes.clone()).unwrap().replace("192.0.2.44:9000","100.100.100.200:9000").into_bytes();
        let generation=uuid::Uuid::new_v4().to_string();f.store.stage(&generation,Origin::Publisher,None,BTreeMap::new(),f.old_files.clone()).unwrap();f.store.select(&generation).unwrap();f.old=generation;
        files::restore_payload_files(&f.state.config,&f.old_files).await.unwrap();
        let(result,_)=f.run(&f.digest).await;let result=result.unwrap();assert!(result.ok);assert!(result.output.contains("대상 재검사 경고"));assert!(result.output.contains("server-live.conf"));assert_eq!(f.reloads(),2);
        assert!(std::fs::read(f.state.config.nginx_conf_dir.join("server-live.conf")).unwrap()==f.old_files["conf/server-live.conf"]);
        let audit=f.audit().await;assert_eq!(audit.len(),1);assert!(audit[0].get::<_,serde_json::Value>(1)["output"].as_str().unwrap().contains("100.100.100.200"));
        assert_eq!(f.client.query_one("SELECT count(*) FROM notifications WHERE type='config.apply-notice'",&[]).await.unwrap().get::<_,i64>(0),1);
    }
    #[tokio::test]
    #[ignore="requires disposable NWUI_TEST_DATABASE_URL"]
    async fn only_a_commit_that_was_sent_counts_as_submitted() {
        let f=Fixture::new(false).await;let mut client=f.state.db.get().await.unwrap();
        let expired=confirmation::Budget::with_elapsed(Duration::from_secs(280),Duration::from_secs(279));
        for (budget,rejected,submitted) in [(expired,false,false),(confirmation::Budget::new(),true,true),(confirmation::Budget::new(),false,true)] {
            let tx=client.transaction().await.unwrap();
            apply::certificate_audit(&tx,&actor(),&f.cert,true,"fixture").await.unwrap();
            // A deferred constraint fails inside COMMIT itself, after it was sent.
            if rejected {tx.batch_execute("CREATE TABLE commit_fixture(a int UNIQUE DEFERRABLE INITIALLY DEFERRED); INSERT INTO commit_fixture VALUES(1),(1)").await.unwrap();}
            let mut sent=false;let result=commit(tx,&budget,&mut sent).await;
            assert_eq!(sent,submitted);assert_eq!(result.is_ok(),submitted&&!rejected);
        }
        assert_eq!(f.audit().await.len(),1,"only the accepted COMMIT may leave its audit row");
    }
    #[tokio::test]
    #[ignore="requires disposable NWUI_TEST_DATABASE_URL"]
    async fn a_target_warning_under_prior_uncertainty_is_recorded_beside_earlier_ones() {
        let mut f=Fixture::new(true).await;
        let bytes=f.old_files.get_mut("conf/server-live.conf").unwrap();*bytes=String::from_utf8(bytes.clone()).unwrap().replace("192.0.2.44:9000","100.100.100.200:9000").into_bytes();
        let generation=uuid::Uuid::new_v4().to_string();f.store.stage(&generation,Origin::Publisher,None,BTreeMap::new(),f.old_files.clone()).unwrap();f.store.select(&generation).unwrap();f.old=generation;
        files::restore_payload_files(&f.state.config,&f.old_files).await.unwrap();
        confirmation::begin_uncertain(&f.state.config).await.unwrap();
        apply::reconcile_cert_advisory(&f.state, &["previous warning".into()], &confirmation::Budget::new()).await;
        let(result,op)=f.run(&f.digest).await;let result=result.unwrap();
        assert!(result.ok&&result.output.contains("대상 재검사 경고"),"{}",result.output);assert!(op.previous_uncertain);
        let active=f.client.query("SELECT body FROM notifications WHERE type='config.apply-notice' AND dedupe_key IS NOT NULL ORDER BY created_at,id",&[]).await.unwrap().into_iter().map(|row|row.get::<_,String>(0)).collect::<Vec<_>>();
        assert_eq!(active.len(),2,"{active:?}");
        assert!(active.iter().any(|body|body=="previous warning"),"an uncertain state must not close an earlier warning");
        assert!(active.iter().any(|body|body.contains("server-live.conf")));
    }
    #[tokio::test]
    async fn restore_must_not_clear_uncertainty_inherited_from_an_older_unknown_commit() {
        let temp=tempfile::tempdir().unwrap();let state=fake_state(temp.path(),"postgres://unused@127.0.0.1:1/unused");
        let store=PublisherStore::open_test_root(&temp.path().join("publisher-state")).unwrap();let old=uuid::Uuid::new_v4().to_string();let next=uuid::Uuid::new_v4().to_string();
        for id in [&old,&next]{store.stage(id,Origin::Publisher,None,BTreeMap::new(),BTreeMap::new()).unwrap();}store.select(&old).unwrap();
        let mut prior=operation(&store);prior.previous=Some(old.clone());prior.next=Some(next.clone());prior.restore_target=Some(old.clone());prior.phase=Phase::Done;prior.commit_unknown=true;prior.uncertain=true;prior.save(&store).unwrap();
        let mut op=operation(&store);op.previous_uncertain=true;op.previous=Some(old.clone());op.next=Some(next);op.phase=Phase::P;op.uncertain=true;op.save(&store).unwrap();op.begin_restore(&store,&old,"certificate deploy failed").unwrap();confirmation::begin_uncertain(&state.config).await.unwrap();
        let _store=store.lock(Duration::from_secs(3)).await.unwrap();let _files=super::super::nginx_lock::acquire(&state.config).await.unwrap();
        super::super::recovery::finish_restore(&state.config,&store,&mut op,Instant::now()+confirmation::RESTORE_RESERVE).await.unwrap();
        assert!(confirmation::uncertain(&state.config).await,"certificate-only restore cannot settle the earlier config DB commit");
    }
    #[tokio::test]
    #[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
    async fn certificate_database_failures_keep_the_cause_in_the_audit() {
        use super::super::protocol::{Op, OpResult};
        let f = Fixture::new(true).await;
        let command = || Op::DeployCertificate { certificate_id: f.cert.clone(), content_digest: f.digest.clone() };
        let unavailable = "데이터베이스를 사용할 수 없어 인증서를 적용하지 못했습니다.";

        f.client.batch_execute("BEGIN; LOCK TABLE upstreams IN ACCESS EXCLUSIVE MODE").await.unwrap();
        let (locked, op) = dispatched(&f, command(), Duration::from_secs(29)).await;
        f.client.batch_execute("ROLLBACK").await.unwrap();
        assert!(matches!(locked, OpResult::Failed { code, output }
            if code == "publish_failed" && output == "다른 설정 작업을 처리 중이어서 인증서를 적용하지 못했습니다."));
        assert_eq!(op.phase, Phase::Done);
        let audit = f.audit().await;
        assert_eq!(audit.len(), 1);
        let row: serde_json::Value = audit[0].get(1);
        let cause = row["output"].as_str().unwrap();
        assert!(cause.starts_with("db error") && cause.contains(" timeout"), "{row}");

        f.client.batch_execute(
            "CREATE FUNCTION reject_certificate_success() RETURNS trigger LANGUAGE plpgsql AS $$
             BEGIN
                 IF NEW.\"after\"->>'ok' = 'true' THEN RAISE EXCEPTION 'fixture audit refusal'; END IF;
                 RETURN NEW;
             END; $$;
             CREATE TRIGGER reject_certificate_success BEFORE INSERT ON audit_logs
             FOR EACH ROW EXECUTE FUNCTION reject_certificate_success()",
        ).await.unwrap();
        let (after_write, op) = dispatched(&f, command(), Duration::ZERO).await;
        assert!(matches!(after_write, OpResult::Failed { code, output } if code == "publish_failed" && output == unavailable));
        assert_eq!(op.phase, Phase::Done);
        assert_eq!(op.restore_target.as_deref(), Some(f.old.as_str()));
        f.unchanged().await;
        let audit = f.audit().await;
        assert_eq!(audit.len(), 2);
        assert!(audit.iter().any(|row| row.get::<_, serde_json::Value>(1)["output"].as_str()
            .is_some_and(|output| output.contains("fixture audit refusal"))));

        let bin = f.temp.path().join("nginx");
        let script = std::fs::read_to_string(&bin).unwrap();
        let guard = "#!/bin/sh\nif [ \"$1\" = -T ]; then echo fixture-restore-refusal >&2; exit 1; fi\n";
        std::fs::write(&bin, script.replacen("#!/bin/sh\n", guard, 1)).unwrap();

        // Stop at deployment's return, before the dispatcher can persist its unconfirmed result.
        let (failed, interrupted) = f.run(&f.digest).await;
        let cause = format!("{:#}", failed.unwrap_err());
        assert!(cause.contains("fixture audit refusal") && cause.contains("fixture-restore-refusal"), "{cause}");
        assert_eq!(interrupted.phase, Phase::RestoreWriting);
        let stored = Operation::load(&f.store, &interrupted.id).unwrap();
        assert_eq!(stored.result.as_ref().unwrap()["output"].as_str(), Some(unavailable));

        std::fs::write(bin, script).unwrap();
        {
            let _store = f.store.lock(Duration::from_secs(3)).await.unwrap();
            let _files = super::super::nginx_lock::acquire(&f.state.config).await.unwrap();
            super::super::recovery::after_start(&f.state.config, &f.store).await.unwrap();
        }
        let recovered = Operation::load(&f.store, &interrupted.id).unwrap();
        assert_eq!(recovered.phase, Phase::Done);
        assert_eq!(recovered.restore_target.as_deref(), Some(f.old.as_str()));
        assert!(matches!(super::super::dispatcher::status(&f.store, &recovered.id),
            OpResult::Failed { code, output } if code == "publish_failed" && output == unavailable));
        f.unchanged().await;

        f.state.db.close();
        let (closed, op) = dispatched(&f, command(), Duration::ZERO).await;
        assert!(matches!(closed, OpResult::Failed { code, output } if code == "publish_failed" && output == unavailable));
        assert_eq!(op.phase, Phase::Done);
        assert!(op.next.is_none());
        assert_eq!(f.audit().await.len(), 3);
    }

    #[test]
    fn certificate_precheck_limits() {
        assert_eq!(COLD_PRECHECK_LIMIT, Duration::from_secs(30));
        assert_eq!(WARM_PRECHECK_LIMIT, Duration::from_secs(7));
    }

    #[tokio::test]
    #[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
    async fn renewal_rechecks_only_after_a_slow_successful_precheck() {
        use super::super::protocol::{Op, OpResult};

        let limits = (Duration::from_secs(5), Duration::from_millis(1500));
        let timeout = "nginx 설정 검증 명령의 제한 시간이 지났습니다.";
        for (first, second, checks, refusal) in [
            ("sleep 3.25", ":", "old\nold\nnew\n", None),
            ("sleep 3.25", "exec sleep 3.25", "old\nold\n", Some(timeout)),
            (":", ":", "old\nnew\n", None),
            (
                "sleep 3.25; echo 'nginx: [emerg] fixture precheck refusal' >&2; exit 1",
                ":",
                "old\n",
                Some("nginx: [emerg] fixture precheck refusal"),
            ),
        ] {
            let f = Fixture::new(true).await;
            let bin = f.temp.path().join("nginx");
            let log = f.temp.path().join("prechecks");
            let cert = f.state.config.certs_dir.join(&f.cert).join("fullchain.pem");
            let old_cert = f.temp.path().join("old-cert");
            std::fs::copy(&cert, &old_cert).unwrap();
            let script = std::fs::read_to_string(&bin).unwrap();
            let guard = format!(
                "#!/bin/sh
if [ \"$1\" = -t ]; then
    if ! cmp -s '{}' '{}'; then
        echo new >> '{}'
    elif [ -e '{}' ]; then
        echo old >> '{}'
        {second}
    else
        echo old >> '{}'
        {first}
    fi
fi
",
                cert.display(),
                old_cert.display(),
                log.display(),
                log.display(),
                log.display(),
                log.display(),
            );
            std::fs::write(&bin, script.replacen("#!/bin/sh\n", &guard, 1)).unwrap();
            let command = Op::DeployCertificate {
                certificate_id: f.cert.clone(),
                content_digest: f.digest.clone(),
            };
            let (result, op) =
                dispatched_with_limits(&f, command, Duration::ZERO, Some(limits)).await;
            let OpResult::Ok {
                apply: Some(result),
                uncertain: false,
                ..
            } = result
            else {
                panic!("unexpected certificate deployment response");
            };
            assert_eq!(result.ok, refusal.is_none(), "{}", result.output);
            assert_eq!(std::fs::read_to_string(log).unwrap(), checks);
            assert_eq!(op.phase, Phase::Done);
            assert!(!confirmation::uncertain(&f.state.config).await);
            if let Some(reason) = refusal {
                assert_eq!(result.output, reason);
                assert!(op.next.is_none());
                assert_eq!(f.reloads(), 0);
                f.unchanged().await;
                let audits = f.audit().await;
                assert_eq!(audits.len(), 1);
                let audit: serde_json::Value = audits[0].get(1);
                assert_eq!(audit["ok"], false);
                assert_eq!(audit["output"], reason);
            } else {
                assert_eq!(std::fs::read_to_string(cert).unwrap(), f.new_cert);
                assert_eq!(f.reloads(), 2);
            }
        }
    }

    #[tokio::test]
    #[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
    async fn a_renewal_waits_when_nginx_refuses_the_live_files() {
        use super::super::protocol::{Op, OpResult};
        let mut f = Fixture::new(true).await;
        f.client.batch_execute(
            "INSERT INTO nginx_servers(id,server_name,listen) VALUES('live','blog.example.com shop.example.com gallery.example.com support.example.com archive.example.com',18081);
             INSERT INTO nginx_streams(id,listen,proxy_pass) VALUES('live',18082,'blog-app:80');",
        ).await.unwrap();
        f.client.execute("INSERT INTO nginx_servers(id,server_name,listen,certificate_id) VALUES('draft','draft.test',18090,$1)", &[&f.cert]).await.unwrap();
        f.old_files.insert("conf/upstreams.conf".into(), b"upstream backend {\n    server blog-app:80;\n}\n".to_vec());
        let old = uuid::Uuid::new_v4().to_string();
        f.store.stage(&old, Origin::Publisher, None, BTreeMap::new(), f.old_files.clone()).unwrap();
        f.store.select(&old).unwrap();
        files::restore_payload_files(&f.state.config, &f.old_files).await.unwrap();

        let marker = f.state.config.nginx_conf_dir.join(confirmation::UNCERTAIN);
        assert!(!marker.exists());
        let mut original_marker = None;
        let payloads = || crate::db_upgrade::files::snapshot(&f.store.root.join("payloads")).unwrap();
        let original_payloads = payloads();
        let bin = f.temp.path().join("nginx");
        let script = std::fs::read_to_string(&bin).unwrap();
        let conf = f.state.config.nginx_conf_dir.display();
        let stream = f.state.config.nginx_stream_dir.display();
        let refusal = |target: &str, file: &str, line| format!("nginx: [emerg] host not found in upstream \"{target}\" in {file}:{line}");
        let line = refusal("blog-app:80", &format!("{conf}/server-live.conf"), 1);
        let second_line = refusal("other-app", &format!("{conf}/server-live.conf"), 1);
        let message = |owner: &str| format!("{owner}의 대상 이름 blog-app의 주소를 찾지 못했습니다. 대상이 켜져 있는지 확인하세요.");
        let command = || Op::DeployCertificate { certificate_id: f.cert.clone(), content_digest: f.digest.clone() };

        let mut seen_audits = std::collections::BTreeSet::new();
        for (output, expected, remove_server) in [
            (Some(String::new()), "nginx 설정 검증을 완료하지 못했습니다.".into(), false),
            (Some(line.clone()), message("서버 blog.example.com"), false),
            (Some(format!("nginx: [warn] unrelated\n{line}\n{second_line}\nnginx: configuration test failed")), message("서버 blog.example.com"), false),
            (Some(refusal("blog-app", &format!("{conf}/upstreams.conf"), 2)), message("Upstream backend"), false),
            (Some(refusal("blog-app:80", &format!("{stream}/stream-live.conf"), 1)), message("Stream 18082/TCP"), false),
            (Some(refusal("blog-app", &format!("{conf}/unmanaged.conf"), 1)), refusal("blog-app", &format!("{conf}/unmanaged.conf"), 1), false),
            (Some("nginx: [emerg] unrelated refusal\nnginx: configuration test failed".into()), "nginx: [emerg] unrelated refusal".into(), false),
            (None, "nginx 설정 검증 명령의 제한 시간이 지났습니다.".into(), false),
            (Some(line.clone()), line.clone(), true),
        ] {
            if remove_server {
                f.client.execute("DELETE FROM nginx_servers WHERE id='live'", &[]).await.unwrap();
            }
            let expect_timeout = output.is_none();
            let action = output.map_or_else(|| "exec /bin/sleep 30".into(), |output| format!("printf '%s\\n' '{output}' >&2; exit 1"));
            let guard = format!("#!/bin/sh\nif [ \"$1\" = -t ]; then {action}; fi\n");
            std::fs::write(&bin, script.replacen("#!/bin/sh\n", &guard, 1)).unwrap();
            let started = Instant::now();
            let limits =
                expect_timeout.then_some((Duration::from_secs(2), Duration::from_millis(1500)));
            let (result, op) = dispatched_with_limits(&f, command(), Duration::ZERO, limits).await;
            if expect_timeout {
                let elapsed = started.elapsed();
                assert!(elapsed < Duration::from_secs(10), "precheck timeout took {elapsed:?}");
            }
            assert!(matches!(result, OpResult::Ok { apply: Some(ref apply), uncertain, .. }
                if !apply.ok && apply.output == expected && uncertain == original_marker.is_some()), "{}", serde_json::to_string(&result).unwrap());
            assert_eq!(op.phase, Phase::Done);
            assert!(op.next.is_none());
            let audits = f.audit().await;
            assert_eq!(audits.len(), seen_audits.len() + 1);
            let mut added = audits.iter().filter(|row| seen_audits.insert(row.get::<_, String>(2)));
            let audit: serde_json::Value = added.next().unwrap().get(1);
            assert!(added.next().is_none());
            assert_eq!(audit["ok"], false);
            assert_eq!(audit["output"].as_str(), Some(expected.as_str()));
            if let Some(original) = &original_marker {
                assert_eq!(&std::fs::read(&marker).unwrap(), original);
            } else {
                assert!(!marker.exists());
                confirmation::begin_uncertain(&f.state.config).await.unwrap();
                original_marker = Some(std::fs::read(&marker).unwrap());
            }
        }

        assert_eq!(f.reloads(), 0);
        assert_eq!(payloads(), original_payloads);
        assert_eq!(f.store.manifest().unwrap().current.as_deref(), Some(old.as_str()));
        f.unchanged().await;
        assert_eq!(f.client.query_one("SELECT count(*) FROM notifications WHERE type='config.apply-needed'", &[]).await.unwrap().get::<_, i64>(0), 0);

        std::fs::write(&bin, script).unwrap();
        let (result, op) = dispatched(&f, command(), Duration::ZERO).await;
        assert!(matches!(result, OpResult::Ok { apply: Some(apply), .. } if apply.ok));
        assert_eq!(op.phase, Phase::Done);
        assert_eq!(f.reloads(), 2);
        assert_eq!(f.client.query_one("SELECT count(*) FROM notifications WHERE type='config.apply-needed'", &[]).await.unwrap().get::<_, i64>(0), 1);
    }

    #[tokio::test]
    #[ignore = "requires disposable NWUI_TEST_DATABASE_URL"]
    async fn a_name_lost_after_the_check_restores_as_before() {
        let f = Fixture::new(true).await;
        let checked_material = f.temp.path().join("checked-material");
        let previous = f.temp.path().join("previous.pem");
        std::fs::write(&previous, &f.old_files[&format!("certs/{}/fullchain.pem", f.cert)]).unwrap();
        let live = f.state.config.certs_dir.join(&f.cert).join("fullchain.pem");
        let path = f.state.config.nginx_conf_dir.join("server-live.conf");
        let line = format!("nginx: [emerg] host not found in upstream \"blog-app:80\" in {}:1", path.display());
        let bin = f.temp.path().join("nginx");
        let script = std::fs::read_to_string(&bin).unwrap();
        let guard = format!(
            "#!/bin/sh\nif [ \"$1\" = -t ]; then\n  if cmp -s '{}' '{}'; then\n    echo old >> '{}'\n  else\n    echo new >> '{}'\n    printf '%s\\n' '{}' >&2\n    exit 1\n  fi\nfi\n",
            live.display(), previous.display(), checked_material.display(), checked_material.display(), line,
        );
        std::fs::write(bin, script.replacen("#!/bin/sh\n", &guard, 1)).unwrap();

        let (result, op) = f.run(&f.digest).await;
        assert!(result.unwrap_err().to_string().contains(&line));
        let checked = std::fs::read_to_string(checked_material).unwrap();
        assert_eq!(checked.lines().take(2).collect::<Vec<_>>(), ["old", "new"]);
        assert_eq!(op.phase, Phase::Done);
        assert_eq!(op.restore_target.as_deref(), Some(f.old.as_str()));
        assert!(!confirmation::uncertain(&f.state.config).await);
        assert_eq!(f.reloads(), 2);
        f.unchanged().await;
    }

    #[tokio::test]
    #[ignore="requires disposable NWUI_TEST_DATABASE_URL"]
    async fn frozen_validation_failure_restores_all_material_without_containment() {
        let f=Fixture::new(true).await;let old_pem=f.temp.path().join("previous.pem");std::fs::write(&old_pem,&f.old_files[&format!("certs/{}/fullchain.pem",f.cert)]).unwrap();
        let bin=f.temp.path().join("nginx");let script=std::fs::read_to_string(&bin).unwrap();let live=f.state.config.certs_dir.join(&f.cert).join("fullchain.pem");
        let guard=format!("#!/bin/sh\nif [ \"$1\" = -t ] && ! cmp -s '{}' '{}'; then echo bad-material >&2; exit 1; fi\n",live.display(),old_pem.display());std::fs::write(bin,script.replacen("#!/bin/sh\n",&guard,1)).unwrap();
        f.client.execute("INSERT INTO certificate_jobs(id,certificate_id,kind,mode,state,payload_enc,actor,deploy_pending) VALUES('deploy',$1,'http','renew','cleanup','','{}',true)",&[&f.cert]).await.unwrap();
        let(result,op)=f.run(&f.digest).await;assert!(result.is_err());f.unchanged().await;assert_eq!(op.phase,Phase::Done);assert_eq!(op.restore_target.as_deref(),Some(f.old.as_str()));assert_eq!(f.reloads(),2);assert!(!confirmation::uncertain(&f.state.config).await);assert!(!f.temp.path().join("quarantine").exists());
        assert!(f.client.query_one("SELECT deploy_pending FROM certificate_jobs WHERE id='deploy'",&[]).await.unwrap().get::<_,bool>(0));
        let saved=Operation::load(&f.store,&op.id).unwrap();let result:super::super::protocol::OpResult=serde_json::from_value(saved.result.unwrap()).unwrap();
        assert!(matches!(result,super::super::protocol::OpResult::Failed{output,..} if output.contains("bad-material")),"restore must never replay the intended success");
    }
    #[tokio::test]
    #[ignore="requires disposable NWUI_TEST_DATABASE_URL"]
    async fn a8_creation_failure_prevents_the_first_live_material_write() {
        let f=Fixture::new(true).await;std::fs::create_dir(f.state.config.nginx_conf_dir.join(confirmation::UNCERTAIN)).unwrap();
        let(result,_)=f.run(&f.digest).await;assert!(result.is_err());f.unchanged().await;assert_eq!(f.reloads(),0);
    }
    #[tokio::test]
    #[ignore="requires disposable NWUI_TEST_DATABASE_URL"]
    async fn every_live_certificate_is_validated_before_any_write() {
        let mut f=Fixture::new(true).await;let other=uuid::Uuid::new_v4().to_string();
        let pair=pair();f.client.execute("INSERT INTO certificates(id,domains,status,source,cert_pem,key_pem) VALUES($1,$2,'failed','manual',$3,$4)",&[&other,&json!(["other.test"]),&pair.0,&pair.1]).await.unwrap();
        let other_conf=String::from_utf8(f.old_files["conf/server-live.conf"].clone()).unwrap().replace(&f.cert,&other).replace("18081","18083");f.old_files.insert("conf/server-other.conf".into(),other_conf.into_bytes());
        f.old_files.insert(format!("certs/{other}/fullchain.pem"),pair.0.into_bytes());f.old_files.insert(format!("certs/{other}/privkey.pem"),pair.1.into_bytes());
        let generation=uuid::Uuid::new_v4().to_string();f.store.stage(&generation,Origin::Publisher,None,BTreeMap::new(),f.old_files.clone()).unwrap();f.store.select(&generation).unwrap();f.old=generation;files::restore_payload_files(&f.state.config,&f.old_files).await.unwrap();
        let(result,_)=f.run(&f.digest).await;assert!(result.is_err());f.unchanged().await;assert_eq!(f.reloads(),0);
    }
    #[tokio::test]
    async fn target_diagnostic_io_failure_is_a_notice_not_a_deploy_error() {
        let temp=tempfile::tempdir().unwrap();let mut state=fake_state(temp.path(),"postgres://unused@127.0.0.1:1/unused");
        let path=temp.path().join("not-a-directory");std::fs::write(&path,b"keep").unwrap();std::sync::Arc::get_mut(&mut state.config).unwrap().nginx_conf_dir=path.clone();
        let (notices, inspected) = target_notices_core(&state, &confirmation::Budget::new(), None).await;
        assert!(!inspected);
        assert_eq!(notices.len(), 1);
        assert!(notices[0].contains("재검사를 완료하지 못했습니다"));
        assert_eq!(std::fs::read(path).unwrap(), b"keep");
    }
    #[tokio::test]
    async fn persisted_forward_and_restore_crash_images_never_adopt_mixed_material() {
        let phases=[Phase::Intent,Phase::PayloadStaged,Phase::LiveWriting,Phase::Validated,Phase::P,Phase::C,Phase::CommitUnknown,Phase::DbCommitted,Phase::RestoreIntent,Phase::RestoreWriting,Phase::RestoreValidated,Phase::R1,Phase::R2,Phase::Restored];
        for phase in phases {
            let(_temp,config,store,old,sample)=super::super::recovery::tests::durable_fixture();
            let mut next_files=store.payload(&old).unwrap().files;
            for(name,bytes)in store.payload(&sample).unwrap().files{if name.starts_with("certs/"){next_files.insert(name,bytes);}}
            let next=uuid::Uuid::new_v4().to_string();store.stage(&next,Origin::Publisher,None,BTreeMap::new(),next_files).unwrap();
            let mut op=super::super::recovery::tests::unfinished(&store,&old,&next,phase);
            if phase==Phase::CommitUnknown {op.commit_unknown=true;op.save(&store).unwrap();}
            let restore=matches!(phase,Phase::RestoreIntent|Phase::RestoreWriting|Phase::RestoreValidated|Phase::R1|Phase::R2|Phase::Restored);
            if restore {op.restore_target=Some(old.clone());op.restore_reason=Some("interrupted certificate deployment".into());op.save(&store).unwrap();}
            let mut live=store.payload(if matches!(phase,Phase::Intent|Phase::PayloadStaged){&old}else{&next}).unwrap().files;
            if matches!(phase,Phase::LiveWriting|Phase::RestoreWriting){let name=live.keys().find(|name|name.ends_with("privkey.pem")).unwrap().clone();live.insert(name.clone(),store.payload(&old).unwrap().files[&name].clone());}
            if !matches!(phase,Phase::Intent|Phase::PayloadStaged){confirmation::begin_uncertain(&config).await.unwrap();}
            files::restore_payload_files(&config,&live).await.unwrap();super::super::recovery::before_start(&config,&store).await.unwrap_or_else(|error|panic!("first recovery {phase:?}: {error:#}"));
            let expected=if matches!(phase,Phase::C|Phase::CommitUnknown|Phase::DbCommitted){&next}else{&old};
            assert!(files::capture_payload_files(&config).await.unwrap()==store.payload(expected).unwrap().files,"mixed payload at {phase:?}");assert_eq!(store.manifest().unwrap().current.as_ref(),Some(expected));
            super::super::recovery::before_start(&config,&store).await.unwrap_or_else(|error|panic!("second recovery {phase:?}: {error:#}"));
            assert_eq!(store.manifest().unwrap().current.as_ref(),Some(expected),"second recovery must not select a discarded staged payload: {phase:?}");
            assert!(files::capture_payload_files(&config).await.unwrap()==store.payload(expected).unwrap().files);
            if !matches!(phase,Phase::Intent|Phase::PayloadStaged){assert!(confirmation::uncertain(&config).await,"a fresh running-nginx acknowledgement has not happened");}
        }
    }

    #[tokio::test]
    #[ignore="requires disposable NWUI_TEST_DATABASE_URL"]
    async fn a29_real_pg_apply_rollback_boot_and_certificate_refuse_before_live_and_retry_after_space_freed() {
        use std::sync::Arc;
        use super::super::capacity::{self,Available};
        let mut f=Fixture::new(true).await;
        let server=uuid::Uuid::new_v4().to_string();
        f.client.execute("INSERT INTO nginx_servers(id,server_name,listen,config) VALUES($1,'capacity.example.test',18081,$2)",&[&server,&json!({"proxyPass":"http://127.0.0.1:19000"})]).await.unwrap();
        let saved={let client=f.state.db.get().await.unwrap();model::load_snapshot(&client).await.unwrap()};
        let snapshot=uuid::Uuid::new_v4().to_string();let data=serde_json::to_value(&saved).unwrap();
        f.client.execute("INSERT INTO config_snapshots(id,label,data) VALUES($1,'capacity snapshot',$2)",&[&snapshot,&data]).await.unwrap();
        let before=std::fs::read(f.store.root.join("manifest.json")).unwrap();let count=std::fs::read_dir(f.store.root.join("payloads")).unwrap().count();
        let a8=std::fs::read(f.state.config.nginx_conf_dir.join(".nwui-apply-uncertain")).ok();
        f.store.capacity_probe=Some(Arc::new(||Ok(Available{block_size:4096,bytes:0,inodes:Some(0)})));
        for command in [super::super::protocol::Op::ApplySaved{label:None,expected_saved_digest:None},super::super::protocol::Op::RollbackSnapshot{snapshot_id:snapshot.clone()}] {
            let _store=f.store.lock(Duration::from_secs(3)).await.unwrap();let _apply=f.state.runtime.apply_lock.lock().await;
            let op=operation(&f.store);let id=op.id.clone();
            let result=apply::mutate(&f.state,&f.store,op,command,&actor(),&confirmation::Budget::new()).await;
            assert!(matches!(result,super::super::protocol::OpResult::Failed{ref code,ref output}if code=="publisher_storage_full"&&output==capacity::OUTPUT));
            let closed=Operation::load(&f.store,&id).unwrap();assert_eq!(closed.phase,Phase::Done);assert_eq!(closed.result.unwrap()["code"],"publisher_storage_full");
            assert_eq!(f.client.query_one("SELECT count(*) FROM audit_logs WHERE id=$1",&[&id]).await.unwrap().get::<_,i64>(0),1);
            f.unchanged().await;
        }
        let admitted=crate::nonroot::Admitted{master_bin:f.state.config.nginx_bin.clone(),control_bin:f.state.config.nginx_bin.clone(),conf_path:f.state.config.nginx_main_conf.clone(),conf_mismatch:false};
        let error=super::super::prepare::prepare(f.state.config.as_ref().clone(),&f.state.secrets,f.state.db.clone(),f.store.clone(),&admitted,super::super::boot::BootMode::Conversion).await.unwrap_err();assert_eq!(error.code,"publisher_storage_full");
        let(result,op)=f.run(&f.digest).await;assert!(capacity::is_full(&result.err().expect("certificate refusal")));assert_eq!(op.phase,Phase::Done);assert_eq!(op.result.as_ref().unwrap()["code"],"publisher_storage_full");
        f.restart_preserves_result(&op).await;f.unchanged().await;assert_eq!(f.reloads(),0);assert_eq!(f.audit().await.len(),1);
        assert_eq!(std::fs::read(f.store.root.join("manifest.json")).unwrap(),before);assert_eq!(std::fs::read_dir(f.store.root.join("payloads")).unwrap().count(),count);
        assert_eq!(std::fs::read(f.state.config.nginx_conf_dir.join(".nwui-apply-uncertain")).ok(),a8);
        assert_eq!(f.client.query_one("SELECT count(*) FROM applied_config",&[]).await.unwrap().get::<_,i64>(0),0);
        assert_eq!(f.client.query_one("SELECT count(*) FROM config_snapshots",&[]).await.unwrap().get::<_,i64>(0),1);
        let after={let client=f.state.db.get().await.unwrap();model::load_snapshot(&client).await.unwrap()};assert_eq!(serde_json::to_value(after).unwrap(),data);
        f.store.capacity_probe=Some(Arc::new(||Ok(Available{block_size:4096,bytes:u64::MAX,inodes:None})));
        let _store=f.store.lock(Duration::from_secs(3)).await.unwrap();let _apply=f.state.runtime.apply_lock.lock().await;
        let result=apply::mutate(&f.state,&f.store,operation(&f.store),super::super::protocol::Op::ApplySaved{label:None,expected_saved_digest:None},&actor(),&confirmation::Budget::new()).await;
        assert!(matches!(result,super::super::protocol::OpResult::Ok{apply:Some(ref result),..}if result.ok));
        assert!(f.state.config.nginx_conf_dir.join(format!("server-{server}.conf")).exists());assert!(!confirmation::uncertain(&f.state.config).await);
    }

    #[path="g13_cert_deploy_tests.rs"] mod g13_dns;

}
