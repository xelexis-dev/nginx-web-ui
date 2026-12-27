//! Container volume pressure. An incomplete sample cannot prove a mount recovered.
use crate::state::AppState;
use anyhow::{Context, ensure};
use serde_json::json;
use std::{
    collections::BTreeMap,
    mem::MaybeUninit,
    os::{fd::AsRawFd, unix::fs::MetadataExt},
    path::Path,
    time::Duration,
};

const OPTIONAL_CACHE: &str = "/var/cache/nginx";
const VOLUMES: [&str; 5] = [
    "/var/lib/nginx-web-ui",
    "/var/lib/postgresql/data",
    "/var/log/nginx",
    "/var/log/nginx-web-ui",
    OPTIONAL_CACHE,
];
const PREFIX: &str = "system.disk_low:active:";
const GIB: u64 = 1 << 30;
const MIB: u64 = 1 << 20;

#[derive(Clone, Copy)]
struct Space {
    device: u64,
    available: u64,
    capacity: u64,
}
fn probe(path: &Path) -> anyhow::Result<Option<Space>> {
    let Some(file) = crate::nonroot::sampling_directory(path)? else {
        return Ok(None);
    };
    let metadata = file.metadata()?;
    let mut vfs = MaybeUninit::<libc::statvfs>::uninit();
    if unsafe { libc::fstatvfs(file.as_raw_fd(), vfs.as_mut_ptr()) } != 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    let vfs = unsafe { vfs.assume_init() };
    let bytes = |blocks| {
        u128::from(blocks)
            .checked_mul(u128::from(vfs.f_frsize))
            .and_then(|total| u64::try_from(total).ok())
            .context("Invalid volume size")
    };
    let available = bytes(vfs.f_bavail)?;
    let capacity = bytes(vfs.f_blocks)?;
    ensure!(
        metadata.is_dir() && capacity > 0 && available <= capacity,
        "Invalid volume statistics"
    );
    Ok(Some(Space {
        device: metadata.dev(),
        available,
        capacity,
    }))
}

#[derive(Clone, Copy)]
enum Volume {
    Present(Space),
    Absent,
    Unknown,
}

type Sample = [Volume; VOLUMES.len()];

fn sample() -> Sample {
    VOLUMES.map(|path| match probe(Path::new(path)) {
        Ok(Some(space)) => Volume::Present(space),
        Ok(None) if path == OPTIONAL_CACHE => Volume::Absent,
        Ok(None) => {
            eprintln!("[notifications] required volume missing at {path}");
            Volume::Unknown
        }
        Err(error) => {
            eprintln!("[notifications] volume sample unavailable for {path}: {error}");
            Volume::Unknown
        }
    })
}

fn labels(mask: u8) -> Vec<&'static str> {
    VOLUMES
        .into_iter()
        .enumerate()
        .filter_map(|(index, label)| (mask & (1 << index) != 0).then_some(label))
        .collect()
}

fn groups(sample: &Sample) -> (BTreeMap<u8, Space>, u8) {
    let mut devices = BTreeMap::<u64, (u8, Space)>::new();
    let mut unknown = 0;
    for (index, value) in sample.iter().enumerate() {
        let bit = 1 << index;
        if let Volume::Present(space) = value {
            let (mask, group) = devices.entry(space.device).or_insert((0, *space));
            *mask |= bit;
            group.available = group.available.min(space.available);
            group.capacity = group.capacity.min(space.capacity);
        } else if matches!(value, Volume::Unknown) {
            unknown |= bit;
        }
    }
    (devices.into_values().collect(), unknown)
}

fn reconcile(sample: &Sample, active: &[u8]) -> (Vec<u8>, Vec<(u8, u64)>) {
    let (groups, unknown) = groups(sample);
    let retire = active
        .iter()
        .copied()
        .filter(|mask| match groups.get(mask) {
            Some(group) => {
                group.available >= (2 * GIB).min(group.capacity / 5)
                    && (unknown == 0 || !active.iter().any(|old| old != mask && old & mask != 0))
            }
            None => unknown == 0,
        })
        .collect();
    let raised = groups
        .into_iter()
        .filter_map(|(mask, group)| {
            if active.contains(&mask) || (unknown != 0 && active.iter().any(|old| old & mask != 0))
            {
                return None;
            }
            (group.available < GIB.min(group.capacity / 10)).then_some((mask, group.available))
        })
        .collect();
    (retire, raised)
}

async fn record(
    state: &AppState,
    sample: &Sample,
    stop: &StopSignal,
    shutdown: &StopSignal,
) -> anyhow::Result<()> {
    let mut client = state.db.get().await?;
    let tx = client.transaction().await?;
    let rows = tx
        .query(
            "SELECT dedupe_key FROM notifications WHERE starts_with(dedupe_key,$1)",
            &[&PREFIX],
        )
        .await?;
    let active = rows
        .iter()
        .map(|row| {
            let key: &str = row.get(0);
            key[PREFIX.len()..].split(',').fold(0, |mask, label| {
                mask | VOLUMES
                    .iter()
                    .position(|path| *path == label)
                    .map_or(0, |index| 1 << index)
            })
        })
        .collect::<Vec<_>>();
    let (retire, raised) = reconcile(sample, &active);
    for mask in retire {
        let key = format!("{PREFIX}{}", labels(mask).join(","));
        tx.execute("UPDATE notifications SET dedupe_key=NULL,delivery_planned_at=now() WHERE dedupe_key=$1", &[&key]).await?;
    }
    for (mask, bytes) in raised {
        let paths = labels(mask);
        let key = format!("{PREFIX}{}", paths.join(","));
        let mib = bytes / MIB;
        let body = format!(
            "{} 여유 공간이 {mib}MiB입니다. 공간을 확보하세요.",
            paths.join(", ")
        );
        let data = json!({"volumes":paths,"availableMiB":mib});
        tx.execute("INSERT INTO notifications(id,type,severity,title,body,data,dedupe_key)
            VALUES($1,'system.disk_low','warning','디스크 공간 부족',$2,$3,$4) ON CONFLICT(dedupe_key) DO NOTHING",
            &[&uuid::Uuid::new_v4().to_string(),&body,&data,&key]).await?;
    }
    if !*stop.borrow() && !*shutdown.borrow() {
        tx.commit().await?;
    }
    Ok(())
}

type StopSignal = tokio::sync::watch::Receiver<bool>;

pub(super) async fn run(state: AppState, stop: StopSignal, shutdown: StopSignal) {
    until_stopped(
        stop.clone(),
        shutdown.clone(),
        sample_loop(state, stop, shutdown),
    )
    .await;
}

async fn until_stopped(
    mut stop: StopSignal,
    mut shutdown: StopSignal,
    work: impl std::future::Future<Output = ()>,
) {
    // The blocking probe can outlive this future. It owns no DB state.
    tokio::select! {
        biased;
        _ = stop.wait_for(|stop| *stop) => {}
        _ = shutdown.wait_for(|stop| *stop) => {}
        _ = work => {}
    }
}

async fn sample_loop(state: AppState, stop: StopSignal, shutdown: StopSignal) {
    let mut timer = tokio::time::interval(Duration::from_secs(5 * 60));
    timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        timer.tick().await;
        match tokio::task::spawn_blocking(sample).await {
            Ok(sample) => {
                if *stop.borrow() || *shutdown.borrow() {
                    break;
                }
                if let Err(error) = record(&state, &sample, &stop, &shutdown).await {
                    eprintln!("[notifications] disk incident write failed: {error:#}");
                }
            }
            Err(error) => eprintln!("[notifications] volume sampler failed: {error}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn space(device: u64, available: u64, capacity: u64) -> Volume {
        Volume::Present(Space {
            device,
            available,
            capacity,
        })
    }

    #[test]
    fn disk_thresholds_have_hysteresis_at_small_and_large_capacity() {
        for capacity in [GIB / 2, 20 * GIB] {
            let enter = GIB.min(capacity / 10);
            let recover = (2 * GIB).min(capacity / 5);
            let at = |available| [space(1, available, capacity); VOLUMES.len()];
            let mask = 31;
            assert!(reconcile(&at(enter), &[]).1.is_empty());
            assert_eq!(reconcile(&at(enter - 1), &[]).1, vec![(mask, enter - 1)]);
            assert_eq!(reconcile(&at(recover - 1), &[mask]), (vec![], vec![]));
            assert_eq!(reconcile(&at(recover), &[mask]), (vec![mask], vec![]));
        }
    }

    #[test]
    fn disk_partial_samples_freeze_overlaps_and_handle_disjoint_volumes() {
        let small = space(1, 1, GIB);
        let other = space(2, 1, GIB);
        let healthy = space(2, GIB, GIB);
        let sample = [
            small,
            Volume::Unknown,
            other,
            Volume::Unknown,
            Volume::Unknown,
        ];
        assert_eq!(reconcile(&sample, &[0b00011]), (vec![], vec![(0b00100, 1)]));
        assert_eq!(
            reconcile(
                &[
                    small,
                    Volume::Unknown,
                    healthy,
                    Volume::Unknown,
                    Volume::Unknown
                ],
                &[0b00011, 0b00100]
            ),
            (vec![0b00100], vec![])
        );
        let grouped = [small, space(1, GIB, GIB), healthy, healthy, healthy];
        assert_eq!(reconcile(&grouped, &[]), (vec![], vec![(0b00011, 1)]));
        let changed = [small, healthy, healthy, healthy, healthy];
        assert_eq!(
            reconcile(&changed, &[0b00011]),
            (vec![0b00011], vec![(0b00001, 1)])
        );
    }

    #[test]
    fn absent_optional_cache_allows_observed_topology_changes() {
        let low = space(1, 1, GIB);
        let healthy = space(2, GIB, GIB);
        let known = [low, healthy, healthy, healthy, Volume::Absent];
        assert_eq!(reconcile(&known, &[3]), (vec![3], vec![(1, 1)]));
        let unknown = [low, healthy, healthy, healthy, Volume::Unknown];
        assert_eq!(reconcile(&unknown, &[3]), (vec![], vec![]));
    }

    #[test]
    fn reliable_absence_requires_an_open_parent_and_an_absent_leaf() {
        let dir = tempfile::tempdir().unwrap();
        let parent = dir.path().canonicalize().unwrap();
        assert!(probe(&parent.join("missing")).unwrap().is_none());
        assert!(probe(&parent.join("missing/cache")).is_err());
        std::os::unix::fs::symlink("missing", parent.join("cache")).unwrap();
        assert!(probe(&parent.join("cache")).is_err());
    }

    #[tokio::test]
    async fn either_stop_signal_cancels_a_pending_sample_before_recording() {
        for global in [false, true] {
            let (stop, stopped) = tokio::sync::watch::channel(false);
            let (shutdown, shutting_down) = tokio::sync::watch::channel(false);
            let (started, running) = tokio::sync::oneshot::channel();
            let (sample, sampled) = tokio::sync::oneshot::channel::<()>();
            let worker = tokio::spawn(until_stopped(stopped, shutting_down, async {
                started.send(()).unwrap();
                sampled.await.unwrap();
                panic!("sample recorded after a stop signal");
            }));
            running.await.unwrap();
            if global {
                shutdown.send(true).unwrap();
            } else {
                stop.send(true).unwrap();
            }
            let _ = sample.send(());
            tokio::time::timeout(Duration::from_secs(1), worker)
                .await
                .unwrap()
                .unwrap();
        }
    }
}
