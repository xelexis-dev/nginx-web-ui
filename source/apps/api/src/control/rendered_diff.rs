//! Read-only comparison of the configuration renderer's two setting snapshots.
use super::{
    internal_targets::referenced_upstream,
    line_diff,
    model::{self, ConfigSnapshotData, RenderOutcome, SkippedKind, SkippedRecord},
    pending, render,
};
use crate::{auth::principal::db_unavailable, error::ApiError, state::AppState};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

const MAX_FILE_BYTES: usize = 128 * 1024;
const MAX_RESPONSE_BYTES: usize = 512 * 1024;
const MAX_FILES: usize = 200;
const MAX_COMPARISON_WORK: usize = 2_000_000;
const COMPUTE_LIMIT: Duration = Duration::from_secs(5);
static ADMISSION: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

pub(crate) const NODE_PATH: &str = "/api/v1/pending/rendered-diff";
pub(crate) const VIEW_PATH: &str = "/apply/rendered-diff";

struct CancelOnDrop(std::sync::Arc<AtomicBool>);
impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

pub(crate) async fn read(state: &AppState) -> Result<Value, ApiError> {
    let Ok(Ok(permit)) = tokio::time::timeout(Duration::from_secs(2), ADMISSION.acquire()).await else {
        return Ok(json!({"status":"busy"}));
    };
    let uncertain = model::apply_uncertain(&state.config).await;
    let mut client = state.db.get().await.map_err(|_| db_unavailable())?;
    let tx = client.build_transaction()
        .isolation_level(tokio_postgres::IsolationLevel::RepeatableRead)
        .read_only(true)
        .start().await.map_err(|_| db_unavailable())?;
    let marker: Option<Value> = tx.query_opt("SELECT data FROM applied_config WHERE id='current'", &[])
        .await.map_err(|_| db_unavailable())?.map(|row| row.get(0));
    let saved = model::load_snapshot(&tx).await.map_err(|_| db_unavailable())?;
    let certs = model::load_certificate_refs(&tx).await.map_err(|_| db_unavailable())?;
    tx.commit().await.map_err(|_| db_unavailable())?;
    drop(client);

    let uncertain = uncertain || model::apply_uncertain(&state.config).await;
    let baseline = if uncertain { "uncertain" } else if marker.is_none() { "none" } else { "applied" };
    let config = state.config.clone();
    let cancelled = CancelOnDrop(std::sync::Arc::new(AtomicBool::new(false)));
    let cancellation = cancelled.0.clone();
    super::internal_targets::blocking(move || {
        let _permit = permit;
        let deadline = Instant::now() + COMPUTE_LIMIT;
        let stop = || Instant::now() >= deadline || cancellation.load(Ordering::Relaxed);
        let dns = crate::dns_guard::status(&config);
        let applied = marker.as_ref().filter(|_| !uncertain).map(pending::snapshot_from_value);
        let last_skipped = marker.as_ref().map(pending::skipped_from_value).unwrap_or_default();
        let before = applied.as_ref().map(|data| model::render_preview_until(&config, data, &certs, &dns, &stop))
            .transpose().map_err(|_| ApiError::internal())?.unwrap_or_default();
        let after = model::render_preview_until(&config, &saved, &certs, &dns, &stop)
            .map_err(|_| ApiError::internal())?;
        let checked_at = chrono::Utc::now().to_rfc3339();
        let response = Projection { applied: applied.as_ref(), saved: &saved, last_skipped: &last_skipped, baseline, checked_at: &checked_at };
        Ok(compare(response, &before, &after, &stop))
    }).await?
}

struct Projection<'a> {
    applied: Option<&'a ConfigSnapshotData>,
    saved: &'a ConfigSnapshotData,
    last_skipped: &'a [SkippedRecord],
    baseline: &'static str,
    checked_at: &'a str,
}

#[derive(Clone, Copy)]
enum FileKind { Server, Stream, Upstreams }

impl FileKind {
    fn row<'a>(self, data: &'a ConfigSnapshotData, id: &str) -> Option<&'a Value> {
        let rows = match self {
            Self::Server => &data.servers,
            Self::Stream => &data.streams,
            Self::Upstreams => return None,
        };
        rows.iter().find(|row| row["id"] == id)
    }

    fn matches_skip(self, id: &str, record: &SkippedRecord) -> bool {
        match (self, record.kind) {
            (Self::Upstreams, SkippedKind::Upstream) => true,
            (Self::Server, SkippedKind::Server) | (Self::Stream, SkippedKind::Stream) => record.id == id,
            _ => false,
        }
    }

    fn paths(self, id: &str, outcome: &RenderOutcome, data: Option<&ConfigSnapshotData>) -> Vec<String> {
        if matches!(self, Self::Upstreams) {
            return data.into_iter().flat_map(|data| &data.upstreams)
                .filter(|row| row["id"].as_str().is_some_and(|id| outcome.unresolved_upstreams.contains(id)))
                .filter_map(|row| row["name"].as_str().map(str::to_owned)).collect();
        }
        outcome.unresolved_paths.get(id).into_iter().flatten()
            .filter(|path| (path.as_str() == "stream") == matches!(self, Self::Stream))
            .cloned().collect()
    }
}

fn related_upstreams<'a>(row: &Value, snapshot: &'a ConfigSnapshotData) -> impl Iterator<Item = &'a Value> {
    let config = &row["config"];
    let mut references = BTreeSet::new();
    let implicit = config["locations"].as_array().is_none_or(Vec::is_empty);
    for location in render::effective_locations(config) {
        let id = if implicit { row["upstreamId"].as_str() } else { location["upstreamId"].as_str() };
        if let Some(reference) = referenced_upstream(&snapshot.upstreams, id, location["proxyPass"].as_str()) {
            if let Some(id) = reference["id"].as_str() { references.insert(id); }
        }
    }
    snapshot.upstreams.iter().filter(move |row| row["id"].as_str().is_some_and(|id| references.contains(id)))
}

fn dependency_changes(
    previous: Option<&Value>, current: Option<&Value>, applied: Option<&ConfigSnapshotData>, saved: &ConfigSnapshotData,
) -> Vec<String> {
    let (Some(previous), Some(current), Some(applied)) = (previous, current, applied) else { return Vec::new(); };
    changed_upstreams(related_upstreams(previous, applied), related_upstreams(current, saved))
}

fn changed_upstreams<'a>(
    previous: impl IntoIterator<Item = &'a Value>, current: impl IntoIterator<Item = &'a Value>,
) -> Vec<String> {
    let then: BTreeMap<_, _> = previous.into_iter()
        .filter_map(|upstream| Some((upstream["id"].as_str()?, upstream))).collect();
    let now: BTreeMap<_, _> = current.into_iter()
        .filter_map(|upstream| Some((upstream["id"].as_str()?, upstream))).collect();
    then.keys().chain(now.keys()).collect::<BTreeSet<_>>().into_iter()
        .filter(|id| then.get(*id) != now.get(*id))
        .filter_map(|id| now.get(id).or_else(|| then.get(id))?.get("name")?.as_str().map(str::to_owned))
        .collect()
}

fn append(out: &mut Value, key: &str, value: Value, remaining: &mut usize) -> bool {
    let cost = serde_json::to_vec(&value).expect("JSON value serializes").len() + 1;
    let Some(next) = remaining.checked_sub(cost) else { return false; };
    out[key].as_array_mut().expect("response list").push(value);
    *remaining = next;
    true
}

fn compare(input: Projection<'_>, before: &RenderOutcome, after: &RenderOutcome, stop: &dyn Fn() -> bool) -> Value {
    let mut out = json!({
        "status":"ready", "baseline":input.baseline, "checkedAt":input.checked_at,
        "files":[], "namesOnly":[], "renderSkipped":[], "lastApplySkipped":[],
        "remainingEntries":0, "deadlineReached":false, "workLimitReached":false,
    });
    // Leave space for changing the counters and flags in the fixed-size envelope.
    let mut remaining = MAX_RESPONSE_BYTES - serde_json::to_vec(&out).unwrap().len() - 64;
    if stop() {
        out["deadlineReached"] = json!(true);
        return out;
    }
    let mut remaining_entries = 0;
    for (key, items) in [("renderSkipped", after.skipped.as_slice()), ("lastApplySkipped", input.last_skipped)] {
        for item in items {
            if stop() {
                out["deadlineReached"] = json!(true);
                return out;
            }
            let last_skipped = input.last_skipped.iter().any(|previous| previous.id == item.id && previous.kind == item.kind);
            let value = json!({"id":item.id,"label":item.label,"kind":item.kind,"reason":item.reason,
                "keptPrevious":item.kept_previous,"lastApplySkipped":last_skipped});
            remaining_entries += usize::from(!append(&mut out, key, value, &mut remaining));
        }
    }
    let mut budget = MAX_COMPARISON_WORK;
    let mut remaining_hunk_bytes = MAX_RESPONSE_BYTES - MAX_FILE_BYTES;
    let mut detailed = 0;
    for (then, now, family) in [
        (&before.rendered.conf, &after.rendered.conf, FileKind::Server),
        (&before.rendered.stream, &after.rendered.stream, FileKind::Stream),
    ] {
        for file in then.keys().chain(now.keys()).collect::<BTreeSet<_>>() {
            if stop() {
                out["deadlineReached"] = json!(true);
                break;
            }
            let old = then.get(file);
            let new = now.get(file);
            if old == new { continue; }
            let change = if old.is_none() { "added" } else if new.is_none() { "removed" } else { "changed" };
            let (prefix, kind, id) = match family {
                FileKind::Stream => ("stream.d", family, file.trim_start_matches("stream-").trim_end_matches(".conf")),
                _ if file == "upstreams.conf" => ("conf.d", FileKind::Upstreams, "upstreams"),
                _ => ("conf.d", family, file.trim_start_matches("server-").trim_end_matches(".conf")),
            };
            let path = format!("{prefix}/{file}");
            if detailed >= MAX_FILES {
                remaining_entries += usize::from(!append(&mut out, "namesOnly", json!({"path":path,"change":change}), &mut remaining));
                continue;
            }
            let previous = input.applied.and_then(|snapshot| kind.row(snapshot, id));
            let current = kind.row(input.saved, id);
            let label_row = current.or(previous).unwrap_or(&Value::Null);
            let (resource, label) = match kind {
                FileKind::Server => ("server", format!("{}:{}", super::model_render::row_label(label_row, "serverName"), label_row["listen"])) ,
                FileKind::Stream => ("stream", format!("{} :{}", label_row["protocol"].as_str().unwrap_or("?"), label_row["listen"])),
                FileKind::Upstreams => ("upstream", "설정 묶음".into()),
            };
            let unresolved_before = kind.paths(id, before, input.applied);
            let unresolved_after = kind.paths(id, after, Some(input.saved));
            let dependencies = match kind {
                FileKind::Server => dependency_changes(previous, current, input.applied, input.saved),
                FileKind::Upstreams => changed_upstreams(input.applied.into_iter().flat_map(|data| &data.upstreams), &input.saved.upstreams),
                FileKind::Stream => Vec::new(),
            };
            let old_bytes = old.map_or(&[][..], Vec::as_slice);
            let new_bytes = new.map_or(&[][..], Vec::as_slice);
            let oversized = old_bytes.len().max(new_bytes.len()) > MAX_FILE_BYTES;
            let diff = (!oversized).then(|| {
                line_diff::compare(std::str::from_utf8(old_bytes).ok()?, std::str::from_utf8(new_bytes).ok()?, &mut budget, stop)
            }).flatten();
            let omitted = if oversized { Some("size") } else if stop() { Some("deadline") }
                else if diff.is_none() { Some("comparison") } else { None };
            let mut entry = json!({
                "path":path,"id":id,"resource":resource,"label":label,"change":change,
                "beforeBytes":old_bytes.len(),"afterBytes":new_bytes.len(),
                "unresolvedPaths":{"before":unresolved_before,"after":unresolved_after},
                "lastApplySkipped":input.last_skipped.iter().any(|item| kind.matches_skip(id, item)),
                "dependentOn":dependencies,
            });
            if let Some(diff) = diff {
                entry["hunks"] = json!(diff.hunks);
                entry["addedLines"] = json!(diff.added);
                entry["removedLines"] = json!(diff.removed);
                let diff_bytes = serde_json::to_vec(&entry["hunks"]).unwrap().len();
                if diff_bytes > MAX_FILE_BYTES || diff_bytes > remaining_hunk_bytes || !append(&mut out, "files", entry.clone(), &mut remaining) {
                    let fields = entry.as_object_mut().unwrap();
                    for key in ["hunks", "addedLines", "removedLines"] { fields.remove(key); }
                    entry["omitted"] = json!("size");
                } else {
                    remaining_hunk_bytes -= diff_bytes;
                    detailed += 1;
                    continue;
                }
            } else {
                if omitted == Some("comparison") && budget == 0 {
                    out["workLimitReached"] = json!(true);
                }
                entry["omitted"] = json!(omitted);
            }
            if append(&mut out, "files", entry, &mut remaining) {
                detailed += 1;
            } else {
                remaining_entries += usize::from(!append(&mut out, "namesOnly", json!({"path":path,"change":change}), &mut remaining));
            }
        }
    }
    out["deadlineReached"] = json!(stop());
    out["remainingEntries"] = json!(remaining_entries);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_disabled_setting_changes_only_the_field_projection() {
        let config = crate::config::RuntimeConfig::read(|key| match key {
            "AUTH_SECRET" => Some("test-only".into()),
            "DATABASE_URL" => Some("postgres://test@localhost/test".into()),
            _ => None,
        }).unwrap();
        let dns = crate::dns_guard::Descriptor::unavailable(&config.target_dns, "fixture");
        let mut saved = ConfigSnapshotData {
            servers: vec![json!({"id":"s","serverName":"before.test","listen":80,"enabled":false})],
            ..Default::default()
        };
        let applied = saved.clone();
        saved.servers[0]["serverName"] = json!("after.test");
        let before = model::render_preview_with_context(&config, &applied, &[], &dns).unwrap();
        let after = model::render_preview_with_context(&config, &saved, &[], &dns).unwrap();
        assert!(pending::diff_config(Some(&applied), &saved).has_changes);
        let file_diff = compare(Projection { applied: Some(&applied), saved: &saved, last_skipped: &[],
            baseline: "applied", checked_at: "2026-11-01T00:00:00Z" }, &before, &after, &|| false);
        assert_eq!(file_diff["files"], json!([]));
    }

    #[test]
    fn a_renamed_upstream_changes_and_labels_the_dependent_server() {
        let config = crate::config::RuntimeConfig::read(|key| match key {
            "AUTH_SECRET" => Some("test-only".into()),
            "DATABASE_URL" => Some("postgres://test@localhost/test".into()),
            _ => None,
        }).unwrap();
        let dns = crate::dns_guard::Descriptor::unavailable(&config.target_dns, "fixture");
        let mut saved = ConfigSnapshotData {
            upstreams: vec![json!({"id":"pool","name":"old_pool","servers":["192.0.2.1:9000"]})],
            servers: vec![json!({"id":"s","serverName":"app.test","listen":18086,"enabled":true,"upstreamId":"pool","config":{}})],
            ..Default::default()
        };
        let applied = saved.clone();
        saved.upstreams[0]["name"] = json!("new_pool");
        let before = model::render_preview_with_context(&config, &applied, &[], &dns).unwrap();
        let after = model::render_preview_with_context(&config, &saved, &[], &dns).unwrap();
        assert!(before.skipped.is_empty() && after.skipped.is_empty());
        let diff = compare(Projection { applied: Some(&applied), saved: &saved, last_skipped: &[],
            baseline: "applied", checked_at: "2026-11-01T00:00:00Z" }, &before, &after, &|| false);
        assert_eq!(diff["files"][0]["label"], "app.test:18086");
        assert_eq!(diff["files"][0]["dependentOn"], json!(["new_pool"]));
        assert_eq!(diff["files"][0]["change"], "changed");
        assert_eq!(diff["files"][1]["dependentOn"], json!(["new_pool"]));
    }

    #[test]
    fn unresolved_markers_stay_with_their_resource_kind_when_ids_match() {
        let outcome = RenderOutcome {
            unresolved_paths: BTreeMap::from([("shared".into(), vec!["/path".into(), "stream".into()])]),
            unresolved_upstreams: BTreeSet::from(["shared".into()]),
            ..Default::default()
        };
        let data = ConfigSnapshotData {
            upstreams: vec![json!({"id":"shared","name":"pool"})],
            ..Default::default()
        };
        assert_eq!(FileKind::Server.paths("shared", &outcome, Some(&data)), ["/path"]);
        assert_eq!(FileKind::Stream.paths("shared", &outcome, Some(&data)), ["stream"]);
        assert_eq!(FileKind::Upstreams.paths("upstreams", &outcome, Some(&data)), ["pool"]);
    }

    #[test]
    fn files_over_the_limit_are_reported_as_changed_without_diffs() {
        let saved = ConfigSnapshotData::default();
        let skipped = SkippedRecord { id: "broken".into(), kind: SkippedKind::Server,
            label: "broken.test".into(), reason: "test reason".into(), kept_previous: true };
        let mut after = RenderOutcome::default();
        after.skipped.push(skipped.clone());
        for index in 0..202 {
            after.rendered.conf.insert(format!("server-{index:03}.conf"), b"after\n".to_vec());
        }
        after.rendered.conf.insert("server-000.conf".into(), vec![b'a'; MAX_FILE_BYTES + 1]);
        for baseline in ["none", "uncertain"] {
            let diff = compare(Projection { applied: None, saved: &saved, last_skipped: std::slice::from_ref(&skipped),
                baseline, checked_at: "2026-11-01T00:00:00Z" }, &RenderOutcome::default(), &after, &|| false);
            assert_eq!(diff["baseline"], baseline);
            assert_eq!(diff["files"].as_array().unwrap().len(), MAX_FILES);
            assert_eq!(diff["files"][0]["omitted"], "size");
            assert_eq!(diff["files"][0]["change"], "added");
            assert_eq!(diff["files"][0]["afterBytes"], MAX_FILE_BYTES + 1);
            assert_eq!(diff["namesOnly"].as_array().unwrap().len(), 2);
            assert_eq!(diff["renderSkipped"][0]["lastApplySkipped"], true);
        }
    }

    #[test]
    fn total_response_and_deadline_remain_bounded() {
        let saved = ConfigSnapshotData::default();
        let mut after = RenderOutcome::default();
        for index in 0..20 {
            after.rendered.conf.insert(format!("server-{index:03}.conf"), vec![b'a'; 100_000]);
        }
        let input = || Projection { applied: None, saved: &saved, last_skipped: &[],
            baseline: "none", checked_at: "2026-11-01T00:00:00Z" };
        let diff = compare(input(), &RenderOutcome::default(), &after, &|| false);
        assert!(serde_json::to_vec(&diff).unwrap().len() <= MAX_RESPONSE_BYTES);
        assert!(diff["files"].as_array().unwrap().iter().any(|file| file["omitted"] == "size"));
        let stopped = compare(input(), &RenderOutcome::default(), &after, &|| true);
        assert_eq!(stopped["deadlineReached"], true);
    }
}
