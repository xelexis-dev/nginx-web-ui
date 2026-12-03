//! Read the committed PG17 selector during startup.
use super::{StepError,selector};
use crate::db_upgrade::layout::Roots;
use std::path::Path;
fn mismatch()->StepError {StepError{code:"pair_mismatch",message:"이전 선택 기록과 복구 권한이 다릅니다. 모든 데이터를 보존했습니다.",detail:None}}
fn exists(path:&Path)->Result<bool,StepError>{match std::fs::symlink_metadata(path){Ok(_)=>Ok(true),Err(e)if e.kind()==std::io::ErrorKind::NotFound=>Ok(false),Err(_)=>Err(mismatch())}}
pub(crate) fn is_committed(roots:&Roots)->Result<bool,StepError> {
    let path=roots.app.join(".nwui-auto/active-v1.json");if !exists(&path)?{return Ok(false);}Ok(selector::read_selector(&roots.app)?.active_major==17)
}
