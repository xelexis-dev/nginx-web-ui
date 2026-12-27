//! Typed protocol dispatch; the writer callback owns durable phase transitions and audits.
use super::confirmation::Budget;
use super::{journal::{Admission,Operation,Phase},protocol::{Op,OpResult,Request},store::PublisherStore};
use crate::{config::RuntimeConfig,control::model::{ApplyResult,NotStarted}};
use std::{sync::{Arc,atomic::{AtomicBool,Ordering}},time::Duration};

pub(super) struct Dispatcher {
    pub config:Arc<RuntimeConfig>,pub store:PublisherStore,pub ready:AtomicBool,
    mutator:tokio::sync::Mutex<()>,
}
fn failed(error:impl std::fmt::Display)->OpResult {OpResult::Failed{code:"publish_failed".into(),output:error.to_string()}}
/// The operation may already be live, so its outcome is unknown rather than failed.
fn unconfirmed()->OpResult {OpResult::Failed{code:"unconfirmed".into(),output:"발행기의 작업 완료를 확인할 수 없습니다.".into()}}
fn unreadable(error:impl std::fmt::Display)->OpResult {
    eprintln!("[publisher] operation record could not be read: {error:#}");
    unconfirmed()
}
fn admission_failed(error:anyhow::Error)->OpResult {
    let error=super::capacity::stage_error(error);
    if super::capacity::is_full(&error){super::capacity::result()}else{failed(error)}
}
fn persist_failed(store:&PublisherStore,operation:&Operation,error:anyhow::Error)->OpResult {
    let error=super::capacity::stage_error(error);
    if super::capacity::is_full(&error)&&operation.never_live() {
        if let Err(error)=operation.remove_unwritten(store){return failed(error);}
        return super::capacity::result();
    }
    failed(error)
}
/// The record decides whether an apply or a rollback never started; neither the code nor the text of its answer can.
fn mark_not_started(mut result:OpResult,never_live:bool)->OpResult {
    if let OpResult::Ok{apply:Some(apply),..}=&mut result {
        if apply.not_started.is_some() && !never_live {
            // The text of a marked answer says that nginx is unchanged, so the mark alone cannot be dropped.
            eprintln!("[publisher] an operation that may have written live files returned as not started");
            return failed("The operation record does not prove that nothing was written");
        }
        if !apply.ok && apply.not_started.is_none() && never_live {apply.not_started=Some(NotStarted::Refused);}
    }
    result
}
fn missing(error:&anyhow::Error)->bool {error.downcast_ref::<std::io::Error>().is_some_and(|e|e.kind()==std::io::ErrorKind::NotFound)}
pub(super) fn status(store:&PublisherStore,id:&str)->OpResult {
    match Operation::load(store,id) {
        Ok(operation) if !operation.terminal()=>OpResult::Ok{apply:None,skipped:Vec::new(),uncertain:operation.uncertain||operation.commit_unknown,phase:"running".into()},
        Ok(operation) => operation.result.map(|mut value| {
            if value["phase"].as_str() == Some("boot-published") {
                value["skipped"] = serde_json::Value::Array(Vec::new());
            }
            serde_json::from_value(value).unwrap_or_else(unreadable)
        }).unwrap_or(OpResult::Unknown),
        Err(error) if missing(&error)=>OpResult::Unknown,
        Err(error)=>unreadable(error),
    }
}
fn digest(request:&Request)->anyhow::Result<String> {
    Ok(super::store::digest(&serde_json::to_vec(&(&request.op,&request.actor))?))
}
impl Dispatcher {
    pub fn new(config:RuntimeConfig,store:PublisherStore)->Arc<Self> {Arc::new(Self{config:Arc::new(config),store,ready:AtomicBool::new(false),mutator:tokio::sync::Mutex::new(())})}

    /// The owned task retains every admission guard if its caller disconnects/cancels.
    pub async fn dispatch<F,Fut>(self:&Arc<Self>,request:Request,execute:F)->OpResult
    where F:FnOnce(Request,Operation,Budget)->Fut+Send+'static,Fut:std::future::Future<Output=OpResult>+Send+'static {
        let budget=Budget::with_limit(Duration::from_millis(request.deadline_ms as u64));
        let this=self.clone();
        match tokio::spawn(async move {this.dispatch_owned(request,budget,execute).await}).await {
            Ok(result)=>result,
            Err(error)=>{
                self.ready.store(false,Ordering::Release);
                eprintln!("[publisher] operation task ended early: {error}");
                unconfirmed()
            },
        }
    }
    /// Full storage has a code of its own, which also follows a restore. Without a live write it is a refusal that never started.
    async fn storage_refusal(&self,result:OpResult,unwritten:bool)->OpResult {
        if !unwritten || !matches!(&result,OpResult::Failed{code,..}if code=="publisher_storage_full") {return result;}
        super::capacity::not_started(super::confirmation::uncertain(&self.config).await)
    }
    async fn dispatch_owned<F,Fut>(&self,request:Request,budget:Budget,execute:F)->OpResult
    where F:FnOnce(Request,Operation,Budget)->Fut,Fut:std::future::Future<Output=OpResult> {
        match &request.op {
            Op::Hello=>return OpResult::Ok{apply:None,skipped:Vec::new(),uncertain:crate::publisher::confirmation::uncertain(&self.config).await,
                phase:if self.ready.load(Ordering::Acquire)&&super::poison::check(&self.store).is_ok(){"ready"}else{"starting"}.into()},
            Op::OperationStatus{operation_id}=>return status(&self.store,operation_id),
            _=>{},
        }
        if !self.ready.load(Ordering::Acquire) {return OpResult::Unavailable;}
        if super::poison::check(&self.store).is_err() {return OpResult::Unavailable;}
        if matches!(request.op,Op::ValidateLive) {
            let wait=budget.remaining().min(Duration::from_secs(3));
            let _files=match crate::publisher::nginx_lock::acquire_with_wait(&self.config,wait).await {Ok(files)=>files,Err(_)=>return OpResult::Busy};
            let result=super::command::execute(self.store.clone(),self.config.nginx_bin.clone(),vec!["-t".into()],budget.remaining().min(Duration::from_secs(30))).await;
            let apply=match result {Ok(output)=>ApplyResult{ok:true,output,rolled_back_to:None,not_started:None},Err(error)=>ApplyResult{ok:false,output:error.detail.clone().unwrap_or_else(||error.to_string()),rolled_back_to:None,not_started:None}};
            return OpResult::Ok{apply:Some(apply),skipped:Vec::new(),uncertain:crate::publisher::confirmation::uncertain(&self.config).await,phase:"done".into()};
        }
        let _mutator=match budget.admit(self.mutator.lock()).await {Ok(owner)=>owner,Err(_)=>return OpResult::Busy};
        let wait=match budget.admission_remaining(){Ok(wait)=>wait,Err(_)=>return OpResult::Busy};
        let _store_lock=match budget.admit(self.store.lock(wait)).await {Ok(Ok(owner))=>owner,Ok(Err(_))=>return OpResult::Unavailable,Err(_)=>return OpResult::Busy};
        let command=match digest(&request){Ok(digest)=>digest,Err(error)=>return failed(error)};
        match Operation::load(&self.store,&request.id) {
            Ok(operation)=>return if operation.command_digest==command {status(&self.store,&request.id)}else{OpResult::Conflict},
            Err(error) if missing(&error)=>{},Err(error)=>return failed(error),
        }
        match super::journal::operations(&self.store) {
            Ok(operations) if operations.iter().any(|operation|!operation.terminal())=>{
                // Both locks are held, so no running operation owns this record; only the restart recovery can close it.
                self.ready.store(false,Ordering::Release);
                eprintln!("[publisher] an unfinished operation record blocks new operations");
                return OpResult::Unavailable;
            },
            Err(error)=>return failed(error),_=>{},
        }
        let markable=matches!(request.op,Op::ApplySaved{..}|Op::RollbackSnapshot{..});
        let operation=match Operation::admit(&self.store,&request.id,&command) {Ok(Admission::New(operation))=>operation,Ok(Admission::Replay(replay))=>return status(&self.store,&replay.id),Ok(Admission::Conflict)=>return OpResult::Conflict,Err(error)=>return self.storage_refusal(admission_failed(error),markable).await};
        let id=request.id.clone();
        let mut result=execute(request,operation,budget).await;
        let mut operation=match Operation::load(&self.store,&id){
            Ok(operation)=>operation,
            Err(error)=>{
                // Whether it finished is unknown here; only the restart recovery can close it.
                self.ready.store(false,Ordering::Release);
                return unreadable(error);
            },
        };
        let never_live=operation.never_live();
        if markable {result=mark_not_started(self.storage_refusal(result,never_live).await,never_live);}
        let no_write=operation.phase==Phase::Intent && operation.next.is_none();
        if !operation.terminal() && !no_write {
            self.ready.store(false,Ordering::Release);
            let original=match &result {OpResult::Failed{code,..}|OpResult::BadRequest{code}=>code.as_str(),OpResult::Ok{..}=>"ok",OpResult::Busy=>"busy",OpResult::Conflict=>"conflict",OpResult::StaleMaterial=>"stale-material",OpResult::Unknown=>"unknown",OpResult::Unavailable=>"unavailable"};
            eprintln!("[publisher] unfinished operation returned {original}");
            if original != "unconfirmed" {
                result=unconfirmed();
            }
        }
        let finished=if operation.terminal() {operation.result.take()} else {None};
        operation.result=match serde_json::to_value(&result){Ok(result)=>Some(result),Err(error)=>return failed(error)};
        // No-consumer and rejected requests close atomically with their complete result.
        let persisted=if no_write {operation.advance(&self.store,Phase::Done)} else {operation.save(&self.store)};
        if let Err(error)=persisted {
            // The stored record already closed this operation; failing to rewrite it changes nothing live.
            if let Some(recorded)=finished.and_then(|value|serde_json::from_value(value).ok()) {
                eprintln!("[publisher] finished operation keeps its stored result: {error:#}");
                // On a full disk this save fails too; the person still gets the mark that the record proves.
                return if markable {mark_not_started(self.storage_refusal(recorded,never_live).await,never_live)} else {recorded};
            }
            // Live files may already have changed; a failed save proves neither outcome.
            if !operation.terminal() && !no_write {
                eprintln!("[publisher] unfinished operation could not store its result: {error:#}");
                return result;
            }
            // It keeps the storage code only after the unwritten record is gone.
            return self.storage_refusal(persist_failed(&self.store,&operation,error),markable).await;
        }
        if operation.terminal(){
            let a8_clear=!super::confirmation::uncertain(&self.config).await;
            super::journal::collect_completed(&self.store,a8_clear);
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn request(id:&str,op:Op)->Request {Request{v:1,id:id.into(),op,deadline_ms:280000,actor:super::super::protocol::Actor{via: None,user_id:None,label:Some("fixture".into()),ip:None}}}
    fn fixture()->(tempfile::TempDir,Arc<Dispatcher>) {
        let (temp,config,store,_,_)=super::super::recovery::tests::durable_fixture();
        (temp,Dispatcher::new(config,store))
    }
    fn no_write_result()->OpResult {OpResult::Ok{apply:Some(ApplyResult{ok:true,output:"no live consumers".into(),rolled_back_to:None,not_started:None}),skipped:Vec::new(),uncertain:false,phase:"done".into()}}
    #[test]
    fn a29_full_intent_and_refusal_record_errors_allow_the_same_id_to_retry() {
        for code in [libc::ENOSPC,libc::EDQUOT] {
            assert!(matches!(admission_failed(std::io::Error::from_raw_os_error(code).into()),OpResult::Failed{code,..}if code=="publisher_storage_full"));
            let (_root,dispatcher)=fixture();let id=uuid::Uuid::new_v4().to_string();
            let Admission::New(operation)=Operation::admit(&dispatcher.store,&id,&"a".repeat(64)).unwrap() else{panic!()};
            let result=persist_failed(&dispatcher.store,&operation,std::io::Error::from_raw_os_error(code).into());
            assert!(matches!(result,OpResult::Failed{code,..}if code=="publisher_storage_full"));assert!(super::super::journal::operations(&dispatcher.store).unwrap().is_empty());
            assert!(matches!(Operation::admit(&dispatcher.store,&id,&"a".repeat(64)).unwrap(),Admission::New(_)));
        }
    }
    #[test]
    fn a29_full_filesystem_cannot_discard_a_record_after_a_live_write() {
        let (_root,dispatcher)=fixture();let id=uuid::Uuid::new_v4().to_string();
        let Admission::New(mut operation)=Operation::admit(&dispatcher.store,&id,&"a".repeat(64)).unwrap() else{panic!()};
        operation.previous=Some(uuid::Uuid::new_v4().to_string());operation.next=Some(uuid::Uuid::new_v4().to_string());operation.phase=Phase::LiveWriting;operation.save(&dispatcher.store).unwrap();
        let before=serde_json::to_value(Operation::load(&dispatcher.store,&id).unwrap()).unwrap();
        assert!(operation.remove_unwritten(&dispatcher.store).is_err());
        assert!(matches!(persist_failed(&dispatcher.store,&operation,std::io::Error::from_raw_os_error(libc::ENOSPC).into()),OpResult::Failed{code,..}if code=="publish_failed"));
        assert_eq!(serde_json::to_value(Operation::load(&dispatcher.store,&id).unwrap()).unwrap(),before);
    }
    #[tokio::test]
    async fn g11_poisoned_slot_is_unavailable_without_admitting_or_changing_files() {
        for op in [Op::ApplySaved{label:None,expected_saved_digest:None},Op::ValidateLive] {
            let (_temp,dispatcher)=fixture();dispatcher.ready.store(true,Ordering::Release);
            dispatcher.store.directory("ops").unwrap();
            let pid=std::process::id();let ticks=super::super::poison::start_ticks(pid).unwrap().unwrap();
            super::super::poison::mark(&dispatcher.store,pid,ticks).unwrap();
            let before=crate::db_upgrade::files::snapshot(&dispatcher.store.root).unwrap();let id=uuid::Uuid::new_v4().to_string();
            let result=dispatcher.dispatch(request(&id,op),|_,_,_|async{panic!("poisoned slot must not dispatch")}).await;
            assert!(matches!(result,OpResult::Unavailable),"{}",serde_json::to_string(&result).unwrap());
            assert_eq!(crate::db_upgrade::files::snapshot(&dispatcher.store.root).unwrap(),before);
            assert!(!crate::publisher::confirmation::uncertain(&dispatcher.config).await);
        }
    }
    #[tokio::test]
    async fn g11_unsafe_store_lock_is_unavailable_without_admitting_or_changing_files() {
        use std::os::unix::fs::PermissionsExt;
        let (_temp,dispatcher)=fixture();dispatcher.ready.store(true,Ordering::Release);
        dispatcher.store.directory("ops").unwrap();
        std::fs::set_permissions(dispatcher.store.root.join(".mutator.lock"),std::fs::Permissions::from_mode(0o666)).unwrap();
        let before=crate::db_upgrade::files::snapshot(&dispatcher.store.root).unwrap();let id=uuid::Uuid::new_v4().to_string();
        let result=dispatcher.dispatch(request(&id,Op::ApplySaved{label:None,expected_saved_digest:None}),|_,_,_|async{panic!("unsafe store must not dispatch")}).await;
        assert!(matches!(result,OpResult::Unavailable),"{}",serde_json::to_string(&result).unwrap());
        assert_eq!(crate::db_upgrade::files::snapshot(&dispatcher.store.root).unwrap(),before);
        assert!(!crate::publisher::confirmation::uncertain(&dispatcher.config).await);
    }
    fn apply_answer(ok:bool,not_started:Option<NotStarted>)->OpResult {
        OpResult::Ok{apply:Some(ApplyResult{ok,output:"nginx 설정은 그대로입니다.".into(),rolled_back_to:None,not_started}),skipped:Vec::new(),uncertain:false,phase:"done".into()}
    }
    /// The executor takes its record through `phases` and answers; returns that answer and the one a status question gets.
    async fn answered(op:Op,phases:&'static [Phase],answer:OpResult)->(serde_json::Value,serde_json::Value) {
        let (_root,dispatcher)=fixture();dispatcher.ready.store(true,Ordering::Release);let store=dispatcher.store.clone();let id=uuid::Uuid::new_v4().to_string();
        let result=dispatcher.dispatch(request(&id,op),move |_,mut operation,_|async move {
            let current=store.manifest().unwrap().current.unwrap();
            if !phases.is_empty() {operation.previous=Some(current.clone());operation.next=Some(current.clone());}
            for phase in phases {
                if *phase==Phase::RestoreIntent {operation.begin_restore(&store,&current,"fixture").unwrap();}else{operation.advance(&store,*phase).unwrap();}
            }
            answer
        }).await;
        (serde_json::to_value(result).unwrap(),serde_json::to_value(status(&dispatcher.store,&id)).unwrap())
    }
    const REFUSED_AT_ONCE:&[Phase]=&[];
    const DISCARDED:&[Phase]=&[Phase::PayloadStaged,Phase::Done];
    const RESTORED:&[Phase]=&[Phase::PayloadStaged,Phase::LiveWriting,Phase::RestoreIntent,Phase::RestoreWriting,Phase::RestoreValidated,Phase::R1,Phase::R2,Phase::Restored,Phase::Done];
    const COMMITTED:&[Phase]=&[Phase::PayloadStaged,Phase::LiveWriting,Phase::Validated,Phase::P,Phase::C,Phase::DbCommitted,Phase::Done];
    fn saved()->Op {Op::ApplySaved{label:None,expected_saved_digest:None}}
    #[tokio::test]
    async fn a_failure_without_a_live_write_is_marked_from_the_record() {
        for phases in [REFUSED_AT_ONCE,DISCARDED] {
            for op in [saved(),Op::RollbackSnapshot{snapshot_id:uuid::Uuid::new_v4().to_string()}] {
                let (answer,stored)=answered(op,phases,apply_answer(false,None)).await;
                assert_eq!(answer["apply"]["notStarted"],"refused");assert_eq!(stored,answer);
            }
        }
        let (answer,stored)=answered(saved(),&[],apply_answer(false,Some(NotStarted::Timeout))).await;
        assert_eq!(answer["apply"]["notStarted"],"timeout");assert_eq!(stored,answer);
        let deploy=Op::DeployCertificate{certificate_id:uuid::Uuid::new_v4().to_string(),content_digest:"a".repeat(64)};
        for (op,answer) in [(deploy,apply_answer(false,None)),(saved(),apply_answer(true,None)),(saved(),failed("Live files differ from the selected durable payload"))] {
            let expected=serde_json::to_value(&answer).unwrap();
            assert_eq!(answered(op,&[],answer).await.0,expected,"no other answer changes");
        }
    }
    fn storage_commands()->[(Op,bool);3] {
        let id=||uuid::Uuid::new_v4().to_string();
        [(saved(),true),(Op::RollbackSnapshot{snapshot_id:id()},true),(Op::DeployCertificate{certificate_id:id(),content_digest:"a".repeat(64)},false)]
    }
    /// A marked refusal, or the plain storage code; the sentence is the same in both.
    fn assert_storage(answer:&serde_json::Value,marked:bool,case:&str) {
        use super::super::capacity::OUTPUT;
        if marked {
            assert_eq!(answer["apply"],json!({"ok":false,"output":OUTPUT,"notStarted":"refused"}),"{case}");
        } else {
            assert_eq!((&answer["code"],&answer["output"]),(&json!("publisher_storage_full"),&json!(OUTPUT)),"{case}");
        }
    }
    #[tokio::test]
    async fn full_storage_without_a_live_write_is_a_refusal_that_never_started() {
        for (op,marked) in storage_commands() {
            let (answer,stored)=answered(op,DISCARDED,super::super::capacity::result()).await;
            assert_storage(&answer,marked,"staging");assert_eq!(stored,answer);
        }
        let (answer,stored)=answered(saved(),RESTORED,super::super::capacity::result()).await;
        assert_storage(&answer,false,"after a restore");assert_eq!(stored,answer);
    }
    #[tokio::test]
    async fn a_record_that_does_not_fit_on_the_disk_gives_the_same_refusal() {
        for (op,marked) in storage_commands() {
            let (_root,dispatcher)=fixture();dispatcher.ready.store(true,Ordering::Release);
            dispatcher.store.records_full.store(true,Ordering::Release);
            let answer=dispatcher.dispatch(request(&uuid::Uuid::new_v4().to_string(),op),|_,_,_|async{panic!("nothing was admitted")}).await;
            assert_storage(&serde_json::to_value(answer).unwrap(),marked,"admission");
            assert!(super::super::journal::operations(&dispatcher.store).unwrap().is_empty());
        }
        for (op,marked) in storage_commands() {
            let (_root,dispatcher)=fixture();dispatcher.ready.store(true,Ordering::Release);let full=dispatcher.store.records_full.clone();
            let answer=dispatcher.dispatch(request(&uuid::Uuid::new_v4().to_string(),op),move |_,_,_|async move{full.store(true,Ordering::Release);apply_answer(false,None)}).await;
            assert_storage(&serde_json::to_value(answer).unwrap(),marked,"closing save");
            assert!(super::super::journal::operations(&dispatcher.store).unwrap().is_empty());assert!(dispatcher.ready.load(Ordering::Acquire));
        }
        for (op,marked) in storage_commands() {
            let (_root,dispatcher)=fixture();dispatcher.ready.store(true,Ordering::Release);let store=dispatcher.store.clone();
            let answer=dispatcher.dispatch(request(&uuid::Uuid::new_v4().to_string(),op),move |_,mut operation,_|async move{
                let result=super::super::capacity::result();
                operation.next=store.manifest().unwrap().current;operation.advance(&store,Phase::PayloadStaged).unwrap();
                operation.result=Some(serde_json::to_value(&result).unwrap());operation.advance(&store,Phase::Done).unwrap();
                store.records_full.store(true,Ordering::Release);
                result
            }).await;
            assert_storage(&serde_json::to_value(answer).unwrap(),marked,"rewriting a finished record");
        }
    }
    #[tokio::test]
    async fn an_operation_that_wrote_live_files_never_says_that_nginx_is_unchanged() {
        for phases in [RESTORED,COMMITTED] {
            for mark in [NotStarted::Timeout,NotStarted::Refused] {
                let (answer,stored)=answered(saved(),phases,apply_answer(false,Some(mark))).await;
                assert_eq!(answer["code"],"publish_failed");assert!(!answer.to_string().contains("그대로"),"{answer}");assert_eq!(stored,answer);
            }
        }
        let plain=serde_json::to_value(apply_answer(false,None)).unwrap();
        assert_eq!(answered(saved(),RESTORED,apply_answer(false,None)).await.0,plain,"a restored apply keeps its answer and gets no mark");
    }
    #[tokio::test]
    async fn every_unresolved_mutation_result_is_unconfirmed_and_fences_following_operations() {
        let mut results=vec![OpResult::Busy,OpResult::Conflict,OpResult::StaleMaterial,OpResult::Unknown,OpResult::Unavailable,OpResult::BadRequest{code:"fixture_bad".into()},OpResult::Failed{code:"publish_failed".into(),output:"private diagnostics".into()}];
        for ok in [false,true] {results.push(OpResult::Ok{apply:Some(ApplyResult{ok,output:"private diagnostics".into(),rolled_back_to:None,not_started:None}),skipped:Vec::new(),uncertain:true,phase:"incomplete".into()});}
        results.push(OpResult::Ok{apply:None,skipped:Vec::new(),uncertain:true,phase:"incomplete".into()});
        for original in results {
            let (_root,dispatcher)=fixture();dispatcher.ready.store(true,Ordering::Release);let store=dispatcher.store.clone();let config=dispatcher.config.clone();let id=uuid::Uuid::new_v4().to_string();
            let result=dispatcher.dispatch(request(&id,Op::ApplySaved{label:None,expected_saved_digest:None}),move |_,mut operation,_|async move {
                let current=store.manifest().unwrap().current.unwrap();operation.previous=Some(current.clone());operation.next=Some(current);
                operation.advance(&store,Phase::PayloadStaged).unwrap();operation.advance(&store,Phase::LiveWriting).unwrap();super::super::confirmation::begin_uncertain(&config).await.unwrap();original
            }).await;
            assert!(matches!(result,OpResult::Failed{code,output}if code=="unconfirmed"&&output=="발행기의 작업 완료를 확인할 수 없습니다."));assert!(!dispatcher.ready.load(Ordering::Acquire));
            let operation=Operation::load(&dispatcher.store,&id).unwrap();assert!(!operation.terminal());assert_eq!(operation.result.unwrap()["code"],"unconfirmed");assert!(super::super::confirmation::uncertain(&dispatcher.config).await);
            assert!(matches!(dispatcher.dispatch(request(&uuid::Uuid::new_v4().to_string(),Op::ApplySaved{label:None,expected_saved_digest:None}),|_,_,_|async{panic!("unresolved publisher cannot dispatch")}).await,OpResult::Unavailable));
        }
    }
    #[tokio::test]
    async fn a_finished_operation_is_never_reported_failed_when_its_record_cannot_be_saved_or_read() {
        for unreadable in [false,true] {
            let (_root,dispatcher)=fixture();dispatcher.ready.store(true,Ordering::Release);
            let store=dispatcher.store.clone();let id=uuid::Uuid::new_v4().to_string();
            let result=dispatcher.dispatch(request(&id,Op::ApplySaved{label:None,expected_saved_digest:None}),move |_,mut operation,_|async move {
                operation.next=store.manifest().unwrap().current;operation.phase=Phase::DbCommitted;
                operation.result=Some(serde_json::to_value(no_write_result()).unwrap());
                operation.advance(&store,Phase::Done).unwrap();
                if unreadable {std::fs::write(store.directory("ops").unwrap().join(format!("{}.json",operation.id)),b"{").unwrap();}
                // Larger than a control record, so the closing save is refused after the operation finished.
                OpResult::Ok{apply:Some(ApplyResult{ok:true,output:"x".repeat(crate::db_upgrade::files::CONTROL_FILE_LIMIT),rolled_back_to:None,not_started:None}),skipped:Vec::new(),uncertain:false,phase:"done".into()}
            }).await;
            if unreadable {
                assert!(matches!(&result,OpResult::Failed{code,..}if code=="unconfirmed"),"an unreadable record proves neither success nor failure");
                assert!(matches!(status(&dispatcher.store,&id),OpResult::Failed{code,..}if code=="unconfirmed"));
            } else {
                assert_eq!(serde_json::to_value(&result).unwrap(),serde_json::to_value(no_write_result()).unwrap());
                assert_eq!(serde_json::to_value(status(&dispatcher.store,&id)).unwrap(),serde_json::to_value(result).unwrap());
            }
            assert_eq!(dispatcher.ready.load(Ordering::Acquire),!unreadable,"only an unreadable record needs the restart recovery");
        }
    }
    #[tokio::test]
    async fn an_unfinished_operation_stays_unconfirmed_when_its_record_cannot_be_saved() {
        let (_root,dispatcher)=fixture();dispatcher.ready.store(true,Ordering::Release);
        let store=dispatcher.store.clone();let id=uuid::Uuid::new_v4().to_string();
        let result=dispatcher.dispatch(request(&id,Op::ApplySaved{label:None,expected_saved_digest:None}),move |_,mut operation,_|async move {
            let current=store.manifest().unwrap().current.unwrap();operation.previous=Some(current.clone());operation.next=Some(current);
            // The record exactly fills a control file, so it can be read but no result fits any more.
            operation.phase=Phase::LiveWriting;operation.restore_reason=Some(String::new());
            let used=serde_json::to_vec(&operation).unwrap().len();
            operation.restore_reason=Some("x".repeat(crate::db_upgrade::files::CONTROL_FILE_LIMIT-used));
            operation.save(&store).unwrap();
            OpResult::Failed{code:"publish_failed".into(),output:"private diagnostics".into()}
        }).await;
        assert!(matches!(&result,OpResult::Failed{code,output}if code=="unconfirmed"&&output=="발행기의 작업 완료를 확인할 수 없습니다."),"{}",serde_json::to_string(&result).unwrap());
        assert!(!dispatcher.ready.load(Ordering::Acquire));
        let stored=Operation::load(&dispatcher.store,&id).unwrap();
        assert_eq!(stored.phase,Phase::LiveWriting);assert!(stored.result.is_none(),"the closing save must have been refused");
        assert!(matches!(dispatcher.dispatch(request(&uuid::Uuid::new_v4().to_string(),Op::ApplySaved{label:None,expected_saved_digest:None}),|_,_,_|async{panic!("unresolved publisher cannot dispatch")}).await,OpResult::Unavailable));
    }
    #[tokio::test]
    async fn an_operation_without_writes_that_cannot_be_closed_asks_for_recovery_at_the_next_one() {
        let (_root,dispatcher)=fixture();dispatcher.ready.store(true,Ordering::Release);let id=uuid::Uuid::new_v4().to_string();
        // Larger than a control record: the operation wrote nothing, but closing its record is refused.
        let result=dispatcher.dispatch(request(&id,Op::ApplySaved{label:None,expected_saved_digest:None}),|_,_,_|async{
            OpResult::Failed{code:"publish_failed".into(),output:"x".repeat(crate::db_upgrade::files::CONTROL_FILE_LIMIT)}
        }).await;
        assert!(matches!(result,OpResult::Failed{code,..}if code=="publish_failed"));
        assert_eq!(Operation::load(&dispatcher.store,&id).unwrap().phase,Phase::Intent);
        assert!(dispatcher.ready.load(Ordering::Acquire));
        assert!(matches!(dispatcher.dispatch(request(&uuid::Uuid::new_v4().to_string(),Op::ApplySaved{label:None,expected_saved_digest:None}),|_,_,_|async{panic!("an unfinished record must not dispatch")}).await,OpResult::Unavailable));
        assert!(!dispatcher.ready.load(Ordering::Acquire),"only the restart recovery closes the record");
    }
    #[tokio::test]
    async fn an_operation_task_that_ends_early_is_unconfirmed_and_fences_the_publisher() {
        let (_root,dispatcher)=fixture();dispatcher.ready.store(true,Ordering::Release);
        let result=dispatcher.dispatch(request(&uuid::Uuid::new_v4().to_string(),Op::ApplySaved{label:None,expected_saved_digest:None}),|_,_,_|async{panic!("fixture ends the task")}).await;
        assert!(matches!(result,OpResult::Failed{code,..}if code=="unconfirmed"));
        assert!(!dispatcher.ready.load(Ordering::Acquire));
    }
    #[tokio::test]
    async fn hello_reports_starting_or_ready_and_the_exact_a8_marker_state() {
        let (_temp,dispatcher)=fixture();let id=uuid::Uuid::new_v4().to_string();
        let result=dispatcher.dispatch(request(&id,Op::Hello),|_,_,_|async{panic!("Hello must not mutate")}).await;
        assert!(matches!(result,OpResult::Ok{phase,uncertain:false,..} if phase=="starting"));
        dispatcher.ready.store(true,Ordering::Release);
        crate::publisher::confirmation::begin_uncertain(&dispatcher.config).await.unwrap();
        let result=dispatcher.dispatch(request(&id,Op::Hello),|_,_,_|async{panic!("Hello must not mutate")}).await;
        assert!(matches!(result,OpResult::Ok{phase,uncertain:true,..} if phase=="ready"));
    }
    #[test]
    fn operation_status_replays_the_final_result_or_reports_running_and_unknown() {
        let (_temp,dispatcher)=fixture();let id=uuid::Uuid::new_v4().to_string();
        assert!(matches!(status(&dispatcher.store,&id),OpResult::Unknown));
        let Admission::New(mut operation)=Operation::admit(&dispatcher.store,&id,&"a".repeat(64)).unwrap() else{panic!()};
        assert!(matches!(status(&dispatcher.store,&id),OpResult::Ok{phase,..} if phase=="running"));
        let final_result=OpResult::Failed{code:"fixture".into(),output:"unchanged\n문자열".into()};
        operation.result=Some(serde_json::to_value(&final_result).unwrap());operation.advance(&dispatcher.store,Phase::Done).unwrap();
        assert_eq!(serde_json::to_value(status(&dispatcher.store,&id)).unwrap(),serde_json::to_value(final_result).unwrap());
    }
    #[tokio::test]
    async fn same_command_replays_once_across_deadline_changes_and_a_different_command_conflicts() {
        use std::sync::atomic::AtomicUsize;
        let (_temp,dispatcher)=fixture();dispatcher.ready.store(true,Ordering::Release);
        let calls=Arc::new(AtomicUsize::new(0));let id=uuid::Uuid::new_v4().to_string();
        for deadline in [280000,279000] {
            let mut req=request(&id,Op::ApplySaved{label:None,expected_saved_digest:None});req.deadline_ms=deadline;
            let calls=calls.clone();
            let result=dispatcher.dispatch(req,move |_,_,_|async move{calls.fetch_add(1,Ordering::SeqCst);no_write_result()}).await;
            assert_eq!(serde_json::to_value(result).unwrap(),serde_json::to_value(no_write_result()).unwrap());
        }
        assert_eq!(calls.load(Ordering::SeqCst),1);
        assert!(!crate::publisher::confirmation::uncertain(&dispatcher.config).await,"no-consumer success changes no live byte");
        let result=dispatcher.dispatch(request(&id,Op::ApplySaved{label:Some("different".into()),expected_saved_digest:None}),|_,_,_|async{panic!("conflicting command must not run")}).await;
        assert!(matches!(result,OpResult::Conflict));
    }
    #[tokio::test]
    async fn admission_uses_the_request_deadline_and_does_not_journal_a_busy_request() {
        let (_temp,dispatcher)=fixture();dispatcher.ready.store(true,Ordering::Release);
        let _held=dispatcher.mutator.lock().await;let id=uuid::Uuid::new_v4().to_string();
        let mut req=request(&id,Op::ApplySaved{label:None,expected_saved_digest:None});req.deadline_ms=1;
        let result=dispatcher.dispatch(req,|_,_,_|async{panic!("busy request must not run")}).await;
        assert!(matches!(result,OpResult::Busy));assert!(Operation::load(&dispatcher.store,&id).is_err());
        assert!(!crate::publisher::confirmation::uncertain(&dispatcher.config).await);
    }
    #[tokio::test]
    async fn validate_live_returns_apply_some_and_never_calls_the_mutating_backend() {
        let (_temp,dispatcher)=fixture();dispatcher.ready.store(true,Ordering::Release);
        std::fs::write(&dispatcher.config.nginx_bin,"#!/bin/sh\n[ \"$*\" = -t ] || exit 9\nprintf 'validated live\\n'\n").unwrap();
        let result=dispatcher.dispatch(request(&uuid::Uuid::new_v4().to_string(),Op::ValidateLive),|_,_,_|async{panic!("validate is read-only")}).await;
        let value=serde_json::to_value(result).unwrap();assert_eq!(value["status"],"ok");assert_eq!(value["apply"]["ok"],true);
        assert_eq!(value["apply"]["output"],"validated live\n");assert!(!crate::publisher::confirmation::uncertain(&dispatcher.config).await);
    }
    #[tokio::test]
    async fn completed_mutations_collect_results_and_payloads_but_keep_all_referenced_generations(){
        use super::super::store::Origin;use std::collections::BTreeMap;
        let (_root,dispatcher)=fixture();dispatcher.ready.store(true,Ordering::Release);
        super::super::confirmation::begin_uncertain(&dispatcher.config).await.unwrap();
        let current=uuid::Uuid::new_v4().to_string();let uncertain=uuid::Uuid::new_v4().to_string();
        for id in [&current,&uncertain]{dispatcher.store.stage(id,Origin::Publisher,None,BTreeMap::new(),BTreeMap::new()).unwrap();}dispatcher.store.select(&current).unwrap();
        let previous=dispatcher.store.manifest().unwrap().previous.unwrap();
        let Admission::New(mut exempt)=Operation::admit(&dispatcher.store,&uuid::Uuid::new_v4().to_string(),&"a".repeat(64)).unwrap()else{panic!()};
        exempt.phase=Phase::Done;exempt.next=Some(uncertain.clone());exempt.uncertain=true;exempt.created_at=chrono::Utc::now()-chrono::Duration::hours(48);exempt.save(&dispatcher.store).unwrap();
        for _ in 0..103{
            let store=dispatcher.store.clone();let id=uuid::Uuid::new_v4().to_string();
            let result=dispatcher.dispatch(request(&id,Op::ApplySaved{label:None,expected_saved_digest:None}),move |_,mut operation,_|async move{
                let next=uuid::Uuid::new_v4().to_string();store.stage(&next,Origin::Publisher,None,BTreeMap::new(),BTreeMap::new()).unwrap();operation.next=Some(next);operation.phase=Phase::DbCommitted;operation.advance(&store,Phase::Done).unwrap();no_write_result()
            }).await;assert!(matches!(result,OpResult::Ok{..}));
        }
        assert_eq!(super::super::journal::operations(&dispatcher.store).unwrap().len(),101);
        // Two original fixture payloads + current + uncertain + 100 retained results.
        assert!(std::fs::read_dir(dispatcher.store.directory("payloads").unwrap()).unwrap().count()<=104);
        for id in [&current,&previous,&uncertain]{assert!(dispatcher.store.payload(id).is_ok());}assert!(Operation::load(&dispatcher.store,&exempt.id).is_ok());
    }
    #[tokio::test]
    async fn gc_failure_cannot_replace_the_completed_mutation_result(){
        let (_root,dispatcher)=fixture();dispatcher.ready.store(true,Ordering::Release);
        std::fs::write(dispatcher.store.root.join("manifest.json"),b"invalid GC manifest").unwrap();
        let id=uuid::Uuid::new_v4().to_string();let result=dispatcher.dispatch(request(&id,Op::ApplySaved{label:None,expected_saved_digest:None}),|_,_,_|async{no_write_result()}).await;
        assert_eq!(serde_json::to_value(result).unwrap(),serde_json::to_value(no_write_result()).unwrap());assert!(Operation::load(&dispatcher.store,&id).unwrap().terminal());
    }

    #[tokio::test]
    async fn a28_terminal_uncertainty_expires_only_when_a8_is_absent(){
        use super::super::store::Origin;use std::collections::BTreeMap;
        for (uncertain,unknown,derived) in [(true,false,false),(false,true,false),(true,false,true)] {
            let (_root,dispatcher)=fixture();dispatcher.ready.store(true,Ordering::Release);
            let payload=uuid::Uuid::new_v4().to_string();
            if derived {let source=dispatcher.store.manifest().unwrap().current.unwrap();dispatcher.store.stage_derived(&payload,&source,"fixture derivation",BTreeMap::new()).unwrap();}
            else {dispatcher.store.stage(&payload,Origin::Publisher,None,BTreeMap::new(),BTreeMap::new()).unwrap();}
            let Admission::New(mut old)=Operation::admit(&dispatcher.store,&uuid::Uuid::new_v4().to_string(),&"a".repeat(64)).unwrap()else{panic!()};
            old.phase=Phase::Done;old.next=Some(payload.clone());old.uncertain=uncertain;old.commit_unknown=unknown;old.created_at=chrono::Utc::now()-chrono::Duration::hours(48);old.save(&dispatcher.store).unwrap();
            super::super::confirmation::begin_uncertain(&dispatcher.config).await.unwrap();
            let marker=dispatcher.config.nginx_conf_dir.join(".nwui-apply-uncertain");
            for directory in [false,true] {
                if directory {std::fs::remove_file(&marker).unwrap();std::fs::create_dir(&marker).unwrap();}
                let result=dispatcher.dispatch(request(&uuid::Uuid::new_v4().to_string(),Op::ApplySaved{label:None,expected_saved_digest:None}),|_,_,_|async{no_write_result()}).await;
                assert!(matches!(result,OpResult::Ok{..}));assert!(Operation::load(&dispatcher.store,&old.id).is_ok());assert!(dispatcher.store.payload(&payload).is_ok());
            }
            std::fs::remove_dir(&marker).unwrap();
            let result=dispatcher.dispatch(request(&uuid::Uuid::new_v4().to_string(),Op::ApplySaved{label:None,expected_saved_digest:None}),|_,_,_|async{no_write_result()}).await;
            assert!(matches!(result,OpResult::Ok{..}));
            assert!(Operation::load(&dispatcher.store,&old.id).is_err(),"A8-clear supersedes old terminal uncertainty");
            assert!(!dispatcher.store.root.join("payloads").join(payload).exists());
        }
    }
    #[tokio::test]
    async fn a28_dispatch_never_sweeps_an_unreferenced_payload(){
        let (_root,dispatcher)=fixture();dispatcher.ready.store(true,Ordering::Release);let store=dispatcher.store.clone();let orphan=uuid::Uuid::new_v4().to_string();let id=orphan.clone();
        let result=dispatcher.dispatch(request(&uuid::Uuid::new_v4().to_string(),Op::ApplySaved{label:None,expected_saved_digest:None}),move |_,_,_|async move{
            store.stage(&id,super::super::store::Origin::Publisher,None,Default::default(),Default::default()).unwrap();no_write_result()
        }).await;
        assert!(matches!(result,OpResult::Ok{..}));assert!(dispatcher.store.payload(&orphan).is_ok());
    }

}
