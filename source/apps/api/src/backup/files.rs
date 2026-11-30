use std::ffi::{CStr, CString};
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, BorrowedFd, FromRawFd, IntoRawFd, RawFd};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Component, Path};

use anyhow::{Context, Result, ensure};
use chrono::{DateTime, TimeDelta, Utc};
use serde::Serialize;

use super::format::{self, Header};
use crate::db_upgrade::{mounts, paths};

const EXTERNAL: &str = "/var/backups/nginx-web-ui";
const API_GID: u32 = 10001;
pub const BACKUP_FD: RawFd = 5;
const PROBE_PREFIX: &str = ".nwui-backup-probe-";
const RATE: &CStr = c".delete-rate";
const RATE_PARTIAL: &CStr = c".delete-rate.partial";
const MAX_ENTRIES: usize = 100_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Scheduled,
    Manual,
    Cli,
}

impl Kind {
    pub(super) fn parse(value: &str) -> Option<Self> {
        match value {
            "scheduled" => Some(Self::Scheduled),
            "manual" => Some(Self::Manual),
            "cli" => Some(Self::Cli),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Scheduled => "scheduled",
            Self::Manual => "manual",
            Self::Cli => "cli",
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Archive {
    pub name: String,
    pub kind: Kind,
    #[serde(flatten)]
    pub header: Header,
}

pub fn name(header: &Header, kind: Kind) -> String {
    format!(
        "nwui-backup-{}-{}-{}.nwbk",
        header.created_at.format("%Y%m%dT%H%M%SZ"),
        kind.as_str(),
        &header.archive_id.simple().to_string()[..8]
    )
}

fn name_kind(name: &str) -> Option<Kind> {
    let name = name.strip_prefix("nwui-backup-")?.strip_suffix(".nwbk")?;
    let mut parts = name.split('-');
    let date = parts.next()?;
    if date.len() != 16 || chrono::NaiveDateTime::parse_from_str(date, "%Y%m%dT%H%M%SZ").is_err() {
        return None;
    }
    let kind = Kind::parse(parts.next()?)?;
    let short = parts.next()?;
    (short.len() == 8
        && short
            .bytes()
            .all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
        && parts.next().is_none())
    .then_some(kind)
}

fn check(ret: libc::c_int) -> io::Result<libc::c_int> {
    if ret >= 0 {
        Ok(ret)
    } else {
        Err(io::Error::last_os_error())
    }
}

fn open_at(dir: RawFd, name: &CStr, flags: libc::c_int) -> io::Result<File> {
    let fd = check(unsafe {
        libc::openat(
            dir,
            name.as_ptr(),
            flags | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
            0o600,
        )
    })?;
    Ok(unsafe { File::from_raw_fd(fd) })
}

fn checked_leaf(dir: RawFd, name: &CStr, mode: u32, gid: u32) -> Result<File> {
    let file = open_at(dir, name, libc::O_RDONLY)?;
    let meta = file.metadata()?;
    ensure!(
        meta.is_file()
            && meta.nlink() == 1
            && meta.uid() == 0
            && meta.gid() == gid
            && meta.mode() & 0o7777 == mode,
        "backup_location_unavailable"
    );
    Ok(file)
}

pub(crate) fn inherit(file: &File, fd: RawFd) -> io::Result<()> {
    check(unsafe { libc::dup2(file.as_raw_fd(), fd) })?;
    check(unsafe { libc::fcntl(fd, libc::F_SETFD, 0) })?;
    Ok(())
}

pub(crate) fn high_fd(file: &File) -> io::Result<File> {
    let fd = check(unsafe { libc::fcntl(file.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 6) })?;
    Ok(unsafe { File::from_raw_fd(fd) })
}

/// E3 opens a validated archive through the inherited read-only descriptor.
pub fn open_download(dir: BorrowedFd<'_>, archive: &str) -> Result<(File, Header)> {
    let kind = name_kind(archive).ok_or_else(|| anyhow::anyhow!("backup_file_invalid"))?;
    let mut file = checked_leaf(dir.as_raw_fd(), &CString::new(archive)?, 0o640, API_GID)?;
    let header = format::read_header(&mut file)?;
    ensure!(name(&header, kind) == archive, "backup_file_invalid");
    std::io::Seek::rewind(&mut file)?;
    Ok((file, header))
}

pub struct Directory(File);
pub struct Lock(Directory);

impl Directory {
    pub(super) fn configured_location() -> Result<&'static str> {
        let table = mounts::Table::read()?;
        Ok(if table.points().any(|path| path == Path::new(EXTERNAL)) { "external" } else { "internal" })
    }

    pub fn active() -> Result<Self> {
        let app = Path::new(paths::APPROOT);
        let pg = Path::new(paths::PGROOT);
        let external = Path::new(EXTERNAL);
        let table = mounts::Table::read()?;
        #[cfg(test)]
        let fixture = tests::ACTIVE_LOCATION.take();
        #[cfg(test)]
        let (app, pg, external, table) = fixture.as_ref().map_or((app, pg, external, &table),
            |(app, pg, external, table)| (app.as_path(), pg.as_path(), external.as_path(), table));
        let mounted = table.points().any(|path| path == external);
        if mounted {
            table.require_mount(external, false)?;
            table.distinct(&[app, pg, external])?;
            Self::open(external, false)
        } else {
            table.distinct(&[app, pg])?;
            Self::open(&app.join("backups"), true)
        }
    }

    pub(crate) fn open(path: &Path, create: bool) -> Result<Self> {
        let mut dir = open_at(libc::AT_FDCWD, c"/", libc::O_RDONLY | libc::O_DIRECTORY)?;
        let mut components = path.components().peekable();
        ensure!(
            components.next() == Some(Component::RootDir),
            "backup_location_unavailable"
        );
        while let Some(Component::Normal(component)) = components.next() {
            let parent = dir.metadata()?;
            ensure!(
                parent.uid() == 0 && parent.mode() & 0o022 == 0,
                "backup_location_unavailable"
            );
            let leaf = CString::new(component.as_encoded_bytes())?;
            let last = components.peek().is_none();
            if last && create {
                match check(unsafe { libc::mkdirat(dir.as_raw_fd(), leaf.as_ptr(), 0o750) }) {
                    Ok(_) => dir.sync_all()?,
                    Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                    Err(error) => return Err(error.into()),
                }
            }
            dir = open_at(dir.as_raw_fd(), &leaf, libc::O_RDONLY | libc::O_DIRECTORY)?;
        }
        let meta = dir.metadata()?;
        ensure!(
            meta.uid() == 0 && meta.mode() & 0o022 == 0,
            "backup_location_unavailable"
        );
        if meta.gid() != API_GID {
            check(unsafe { libc::fchown(dir.as_raw_fd(), 0, API_GID) })?;
        }
        if meta.mode() & 0o7777 != 0o750 {
            check(unsafe { libc::fchmod(dir.as_raw_fd(), 0o750) })?;
        }
        let meta = dir.metadata()?;
        ensure!(
            meta.uid() == 0 && meta.gid() == API_GID && meta.mode() & 0o7777 == 0o750,
            "backup_location_unavailable"
        );
        Ok(Self(dir))
    }

    pub fn file(&self) -> &File {
        &self.0
    }

    pub fn try_lock(self) -> Result<Lock> {
        match check(unsafe { libc::flock(self.0.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) }) {
            Ok(_) => Ok(Lock(self)),
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => anyhow::bail!("backup_busy"),
            Err(error) => Err(error.into()),
        }
    }

    fn fd(&self) -> RawFd {
        self.0.as_raw_fd()
    }

    fn create(&self, name: &CStr) -> io::Result<File> {
        open_at(self.fd(), name, libc::O_RDWR | libc::O_CREAT | libc::O_EXCL)
    }

    fn unlink(&self, name: &CStr) -> io::Result<()> {
        check(unsafe { libc::unlinkat(self.fd(), name.as_ptr(), 0) })?;
        self.0.sync_all()
    }

    pub(crate) fn probe(&self, check: impl FnOnce(&File, &str) -> io::Result<()>) -> Result<()> {
        let nonce = format!("{PROBE_PREFIX}{}", uuid::Uuid::new_v4().simple());
        let leaf = CString::new(nonce.as_str())?;
        let mut probe = self.create(&leaf)?;
        let result = (|| -> Result<()> {
            infer_archive_permissions(&probe)?;
            probe.write_all(b"probe")?;
            check(&high_fd(self.file())?, &nonce)?;
            Ok(())
        })();
        self.unlink(&leaf)?;
        result
    }

    fn names(&self) -> Result<Vec<CString>> {
        struct Stream(*mut libc::DIR);
        impl Drop for Stream {
            fn drop(&mut self) {
                unsafe {
                    libc::closedir(self.0);
                }
            }
        }
        let fd = open_at(self.fd(), c".", libc::O_RDONLY | libc::O_DIRECTORY)?.into_raw_fd();
        let ptr = unsafe { libc::fdopendir(fd) };
        if ptr.is_null() {
            let error = io::Error::last_os_error();
            unsafe {
                libc::close(fd);
            }
            return Err(error.into());
        }
        let stream = Stream(ptr);
        let mut names = Vec::new();
        loop {
            unsafe {
                *libc::__errno_location() = 0;
            }
            let entry = unsafe { libc::readdir(stream.0) };
            if entry.is_null() {
                let error = io::Error::last_os_error();
                ensure!(error.raw_os_error() == Some(0), error);
                return Ok(names);
            }
            let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) };
            if !matches!(name.to_bytes(), b"." | b"..") {
                ensure!(names.len() < MAX_ENTRIES, "backup_location_unavailable");
                names.push(name.to_owned());
            }
        }
    }
}

fn validate_partial(meta: &std::fs::Metadata) -> Result<()> {
    ensure!(
        meta.is_file()
            && meta.nlink() == 1
            && meta.uid() == 0
            && matches!(
                (meta.gid(), meta.mode() & 0o7777),
                (0 | API_GID, 0o600) | (API_GID, 0o640)
            ),
        "backup_location_unavailable"
    );
    Ok(())
}

fn probe_name(name: &str) -> bool {
    name.strip_prefix(PROBE_PREFIX).is_some_and(|suffix| {
        suffix.len() == 32
            && suffix
                .bytes()
                .all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
    })
}

pub fn check_access_probe(name: &str) -> Result<()> {
    ensure!(
        unsafe { libc::geteuid() } == API_GID && probe_name(name),
        "invalid backup access probe"
    );
    let fd = BACKUP_FD;
    let flags = check(unsafe { libc::fcntl(fd, libc::F_GETFL) })?;
    ensure!(
        flags & libc::O_ACCMODE == libc::O_RDONLY && flags & libc::O_DIRECTORY != 0,
        "invalid backup descriptor"
    );
    let name = CString::new(name)?;
    let other = CString::new(format!("{}-mutation", name.to_str()?))?;
    let mut bytes = Vec::new();
    checked_leaf(fd, &name, 0o640, API_GID)?
        .take(6)
        .read_to_end(&mut bytes)?;
    ensure!(bytes == b"probe", "backup probe unreadable");
    let denied = |result: io::Result<()>| -> Result<()> {
        ensure!(
            result.is_err_and(|error| error.raw_os_error() == Some(libc::EACCES)),
            "unsafe backup descriptor"
        );
        Ok(())
    };
    denied(open_at(fd, &name, libc::O_WRONLY).map(|_| ()))?;
    denied(open_at(fd, &other, libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL).map(|_| ()))?;
    denied(check(unsafe { libc::renameat(fd, name.as_ptr(), fd, other.as_ptr()) }).map(|_| ()))?;
    denied(check(unsafe { libc::unlinkat(fd, name.as_ptr(), 0) }).map(|_| ()))
}

/// Returns no handle when root could not prepare the active location.
fn api_directory() -> Result<BorrowedFd<'static>> {
    ensure!(
        std::env::var("NWUI_BACKUP_FD").as_deref() == Ok("5"),
        "backup_location_unavailable"
    );
    let flags = check(unsafe { libc::fcntl(BACKUP_FD, libc::F_GETFL) })
        .map_err(|_| anyhow::anyhow!("backup_location_unavailable"))?;
    ensure!(
        flags & libc::O_ACCMODE == libc::O_RDONLY && flags & libc::O_DIRECTORY != 0,
        "backup_location_unavailable"
    );
    // api-pre-exec owns this descriptor for the entire server lifetime.
    Ok(unsafe { BorrowedFd::borrow_raw(BACKUP_FD) })
}

pub fn open_api_download(archive: &str) -> Result<(File, Header)> {
    let directory = api_directory()?;
    disk_space(directory.as_raw_fd(), 0)?;
    open_download(directory, archive)
}

pub fn api_space(required: u64) -> Result<(u64, u64)> {
    disk_space(api_directory()?.as_raw_fd(), required).context("backup_location_unavailable")
}

pub fn location_label() -> &'static str {
    if mounts::Table::read().is_ok_and(|table| table.points().any(|path| path == Path::new(EXTERNAL))) {
        EXTERNAL
    } else {
        "/var/lib/nginx-web-ui/backups"
    }
}

pub(super) fn read_only_host_mount() -> bool {
    mounts::Table::read().is_ok_and(|table| table.require_mount(Path::new(EXTERNAL), true).is_ok())
}

fn disk_space(fd: RawFd, required: u64) -> Result<(u64, u64)> {
    let mut raw = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    check(unsafe { libc::fstatvfs(fd, raw.as_mut_ptr()) })?;
    let stat = unsafe { raw.assume_init() };
    ensure!(stat.f_flag & libc::ST_RDONLY == 0, "backup_location_unavailable");
    let reserve = (stat.f_blocks / 20).saturating_mul(stat.f_frsize);
    Ok((stat.f_bavail.saturating_mul(stat.f_frsize), required.saturating_add(reserve)))
}


pub(crate) fn infer_archive_permissions(file: &File) -> io::Result<()> {
    check(unsafe { libc::fchown(file.as_raw_fd(), 0, API_GID) })?;
    check(unsafe { libc::fchmod(file.as_raw_fd(), 0o640) })?;
    let meta = file.metadata()?;
    if meta.uid() != 0
        || meta.gid() != API_GID
        || meta.mode() & 0o7777 != 0o640
        || meta.nlink() != 1
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "backup archive permissions did not persist",
        ));
    }
    Ok(())
}

impl Lock {
    fn directory(&self) -> &Directory {
        &self.0
    }

    pub fn available(&self, required: u64) -> Result<()> {
        let (free, needed) = disk_space(self.0.fd(), required)?;
        ensure!(free >= needed, "backup_disk_full");
        Ok(())
    }

    pub fn scan(&self) -> Result<Vec<Archive>> {
        let dir = self.directory();
        let mut archives = Vec::new();
        let mut leftovers = Vec::new();
        for leaf in dir.names()? {
            let text = leaf.to_str()?;
            if leaf.as_c_str() == RATE {
                checked_leaf(dir.fd(), RATE, 0o600, 0)?;
            } else if probe_name(text) {
                // An API restart may be testing access while the root service scans.
                let file = open_at(dir.fd(), &leaf, libc::O_RDONLY);
                let file = match file {
                    Ok(file) => file,
                    Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                    Err(error) => return Err(error.into()),
                };
                let meta = file.metadata()?;
                validate_partial(&meta)?;
                if meta
                    .modified()?
                    .elapsed()
                    .is_ok_and(|age| age.as_secs() > 60)
                {
                    leftovers.push(leaf);
                }
            } else if leaf.as_c_str() == RATE_PARTIAL {
                checked_leaf(dir.fd(), &leaf, 0o600, 0)?;
                leftovers.push(leaf);
            } else if text
                .strip_suffix(".partial")
                .is_some_and(|n| name_kind(n).is_some())
            {
                // A crash can occur between ownership change and chmod after verification.
                let file = open_at(dir.fd(), &leaf, libc::O_RDONLY)?;
                validate_partial(&file.metadata()?)?;
                leftovers.push(leaf);
            } else {
                let kind = name_kind(text)
                    .ok_or_else(|| anyhow::anyhow!("backup_location_unavailable"))?;
                let (_, header) = open_download(std::os::fd::AsFd::as_fd(dir.file()), text)?;
                archives.push(Archive {
                    name: text.to_owned(),
                    kind,
                    header,
                });
            }
        }
        for leaf in leftovers {
            match dir.unlink(&leaf) {
                Ok(()) => eprintln!("[backup] stale temporary file removed"),
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
        }
        archives
            .sort_by(|a, b| (b.header.created_at, &b.name).cmp(&(a.header.created_at, &a.name)));
        Ok(archives)
    }

    pub fn uses_key(&self, key_id: uuid::Uuid) -> Result<bool> {
        if self.scan()?.iter().any(|file| file.header.key_id == key_id) {
            return Ok(true);
        }
        let external = Path::new(EXTERNAL);
        let table = mounts::Table::read()?;
        if !table.points().any(|path| path == external) {
            return Ok(false);
        }
        // Switching to an external mount does not release keys of retained default-volume copies.
        let fallback = Path::new(paths::APPROOT).join("backups");
        match Directory::open(&fallback, false) {
            Ok(directory) => Ok(directory
                .try_lock()?
                .scan()?
                .iter()
                .any(|file| file.header.key_id == key_id)),
            Err(error)
                if error
                    .downcast_ref::<io::Error>()
                    .is_some_and(|e| e.kind() == io::ErrorKind::NotFound) =>
            {
                Ok(false)
            }
            Err(error) => Err(error),
        }
    }

    pub fn partial(&self, name: &str) -> Result<Partial<'_>> {
        ensure!(name_kind(name).is_some(), "backup_file_invalid");
        let name = CString::new(name)?;
        let partial = CString::new(format!("{}.partial", name.to_str()?))?;
        let file = self.0.create(&partial)?;
        Ok(Partial {
            dir: &self.0,
            file,
            name,
            partial,
            published: false,
        })
    }

    pub fn remove(&self, archive: &Archive, via_cli: bool) -> Result<()> {
        let (_, header) = open_download(std::os::fd::AsFd::as_fd(self.0.file()), &archive.name)?;
        ensure!(
            header.archive_id == archive.header.archive_id,
            "backup_file_invalid"
        );
        // docker exec stderr goes to the operator, so record the CLI intent on PID 1 first.
        if via_cli && std::env::var("NWUI_CONTAINER").as_deref() == Ok("1") {
            let mut log = std::fs::OpenOptions::new()
                .append(true)
                .custom_flags(libc::O_NONBLOCK)
                .open("/proc/1/fd/2")?;
            writeln!(
                log,
                "[backup] CLI archive deletion authorized: {}",
                header.archive_id
            )?;
        }
        let leaf = CString::new(archive.name.as_str())?;
        check(unsafe { libc::unlinkat(self.0.fd(), leaf.as_ptr(), 0) })?;
        eprintln!("[backup] archive deleted: {}", header.archive_id);
        self.0.file().sync_all()?;
        Ok(())
    }

    /// The compromised API can alter DB rows; the root rate ledger is kept on disk.
    pub fn charge_delete(&self, now: DateTime<Utc>) -> Result<()> {
        let dir = self.directory();
        let mut history: Vec<i64> = match checked_leaf(dir.fd(), RATE, 0o600, 0) {
            Ok(file) => {
                ensure!(file.metadata()?.len() <= 256, "backup_location_unavailable");
                serde_json::from_reader(file.take(257))?
            }
            Err(error)
                if error
                    .downcast_ref::<io::Error>()
                    .is_some_and(|e| e.kind() == io::ErrorKind::NotFound) =>
            {
                Vec::new()
            }
            Err(error) => return Err(error),
        };
        ensure!(history.len() <= 10, "backup_location_unavailable");
        history.retain(|&time| time > (now - TimeDelta::hours(1)).timestamp_millis());
        if history.len() == 10 {
            let retry_at = history.iter().copied().min().and_then(DateTime::from_timestamp_millis)
                .context("backup_location_unavailable")? + TimeDelta::hours(1);
            return Err(DeleteRateLimited(retry_at).into());
        }
        history.push(now.timestamp_millis());
        let mut file = dir.create(RATE_PARTIAL)?;
        let result = (|| -> Result<()> {
            serde_json::to_writer(&mut file, &history)?;
            file.sync_all()?;
            check(unsafe {
                libc::renameat(dir.fd(), RATE_PARTIAL.as_ptr(), dir.fd(), RATE.as_ptr())
            })?;
            dir.0.sync_all()?;
            Ok(())
        })();
        if result.is_err() {
            let _ = dir.unlink(RATE_PARTIAL);
        }
        result
    }
}

#[derive(Debug)]
pub(super) struct DeleteRateLimited(pub DateTime<Utc>);

impl std::fmt::Display for DeleteRateLimited {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("backup_delete_rate_limited")
    }
}

impl std::error::Error for DeleteRateLimited {}

pub struct Partial<'a> {
    dir: &'a Directory,
    pub file: File,
    name: CString,
    partial: CString,
    published: bool,
}

impl Partial<'_> {
    pub fn publish(mut self) -> Result<()> {
        infer_archive_permissions(&self.file)?;
        self.file.sync_all()?;
        check(unsafe {
            libc::renameat2(
                self.dir.fd(),
                self.partial.as_ptr(),
                self.dir.fd(),
                self.name.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        })?;
        self.published = true;
        self.dir.0.sync_all()?;
        Ok(())
    }
}

impl Drop for Partial<'_> {
    fn drop(&mut self) {
        if !self.published {
            let _ = self.dir.unlink(&self.partial);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::{
        fs::{PermissionsExt, symlink},
        process::CommandExt,
    };
    use std::{cell::RefCell, path::PathBuf, process::Command};

    type LocationFixture = (PathBuf, PathBuf, PathBuf, mounts::Table);
    thread_local! {
        pub(super) static ACTIVE_LOCATION: RefCell<Option<LocationFixture>> = const { RefCell::new(None) };
    }

    fn fixture() -> (tempfile::TempDir, std::path::PathBuf) {
        let root = tempfile::tempdir_in("/run").unwrap();
        std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let path = root.path().join("backups");
        (root, path)
    }

    #[test]
    fn a_second_writer_is_busy_and_abandoned_partials_are_removed() {
        let (_root, path) = fixture();
        let lock = Directory::open(&path, true).unwrap().try_lock().unwrap();
        let other = Directory::open(&path, false).unwrap();
        assert_eq!(other.try_lock().err().unwrap().to_string(), "backup_busy");
        let header = Header {
            archive_id: uuid::Uuid::new_v4(),
            key_id: uuid::Uuid::new_v4(),
            created_at: Utc::now(),
            size_bytes: 0,
        };
        let name = name(&header, Kind::Cli);
        let mut partial = lock.partial(&name).unwrap();
        partial.file.write_all(b"incomplete").unwrap();
        assert_eq!(partial.file.metadata().unwrap().mode() & 0o777, 0o600);
        partial.published = true;
        drop(partial);
        drop(lock);
        let lock = Directory::open(&path, false).unwrap().try_lock().unwrap();
        assert!(lock.scan().unwrap().is_empty());
        assert!(std::fs::read_dir(&path).unwrap().next().is_none());
    }

    #[test]
    fn link_and_unexpected_entries_fail_closed() {
        let (root, path) = fixture();
        let lock = Directory::open(&path, true).unwrap().try_lock().unwrap();
        let target = root.path().join("private");
        std::fs::write(&target, "private").unwrap();
        let header = Header {
            archive_id: uuid::Uuid::new_v4(),
            key_id: uuid::Uuid::new_v4(),
            created_at: Utc::now(),
            size_bytes: 0,
        };
        let archive = path.join(name(&header, Kind::Cli));
        symlink(&target, &archive).unwrap();
        assert!(lock.scan().is_err());
        std::fs::remove_file(&archive).unwrap();
        std::fs::hard_link(&target, &archive).unwrap();
        assert!(lock.scan().is_err());
        std::fs::remove_file(&archive).unwrap();
        std::fs::write(path.join("unexpected"), "private").unwrap();
        assert!(lock.scan().is_err());
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "private");
    }

    #[test]
    fn deletion_budget_survives_a_new_lock_and_expires_after_one_hour() {
        let (_root, path) = fixture();
        let lock = Directory::open(&path, true).unwrap().try_lock().unwrap();
        let start = Utc::now();
        for _ in 0..10 {
            lock.charge_delete(start).unwrap();
        }
        drop(lock);
        let lock = Directory::open(&path, false).unwrap().try_lock().unwrap();
        assert_eq!(
            lock.charge_delete(start + TimeDelta::minutes(59))
                .unwrap_err()
                .to_string(),
            "backup_delete_rate_limited"
        );
        assert!(lock.charge_delete(start + TimeDelta::hours(1)).is_ok());
    }

    #[test]
    fn active_location_uses_only_the_exact_external_mount() {
        let (root, _) = fixture();
        let app = root.path().join("app");
        let pg = root.path().join("db");
        let external = root.path().join("external");
        for path in [&app, &pg, &external] {
            std::fs::create_dir(path).unwrap();
        }
        let root_mount = "1 0 0:10 / / rw - tmpfs tmpfs rw\n";
        let external_mount = format!("2 1 0:11 / {} rw - tmpfs tmpfs rw\n", external.display());
        let select = |mounts: &str| {
            let table = mounts::Table::parse(&format!("{root_mount}{mounts}")).unwrap();
            ACTIVE_LOCATION.set(Some((app.clone(), pg.clone(), external.clone(), table)));
            Directory::active()
        };
        let identify = |directory: Directory| directory.file().metadata().unwrap().ino();
        assert_eq!(identify(select("").unwrap()), app.join("backups").metadata().unwrap().ino());
        assert_eq!(identify(select(&external_mount).unwrap()), external.metadata().unwrap().ino());
        for path in [app.join("backups/nested"), pg.join(".nwui-pg15-backup/nested"), external.join("nested")] {
            let nested = format!("3 1 0:12 / {} rw - tmpfs tmpfs rw\n", path.display());
            assert!(select(&format!("{external_mount}{nested}")).is_err(), "{path:?}");
        }
        let nested = format!("3 1 0:12 / {} rw - tmpfs tmpfs rw\n", app.join("backups/nested").display());
        assert!(select(&nested).is_err());
    }

    fn probe_child(file: &File, name: &str) -> io::Result<()> {
        let fd = file.as_raw_fd();
        let mut command = Command::new(std::env::current_exe()?);
        command.args(["--exact", "backup::files::tests::actual_uid_can_only_read_through_fd5_even_with_private_app_root", "--nocapture"])
            .env("NWUI_BACKUP_PROBE_TEST", name).uid(API_GID).gid(API_GID);
        unsafe { command.pre_exec(move || {
            check(libc::dup2(fd, BACKUP_FD))?;
            Ok(())
        }); }
        ensure_child(command)
    }

    #[test]
    fn actual_uid_can_only_read_through_fd5_even_with_private_app_root() {
        if let Ok(name) = std::env::var("NWUI_BACKUP_PROBE_TEST") {
            check_access_probe(&name).unwrap();
            return;
        }
        let (_root, path) = fixture();
        let dir = Directory::open(&path, true).unwrap();
        dir.probe(probe_child).unwrap();
        assert!(std::fs::read_dir(&path).unwrap().next().is_none());
    }

    #[test]
    fn fd5_probe_rejects_a_directory_writable_by_the_api() {
        let (_root, path) = fixture();
        let dir = Directory::open(&path, true).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o770)).unwrap();
        dir.probe(|file, name| {
            let error = probe_child(file, name).expect_err("writable archive directory was accepted");
            assert!(error.to_string().contains("unsafe backup descriptor"), "{error}");
            Ok(())
        }).unwrap();
    }

    fn ensure_child(mut command: Command) -> io::Result<()> {
        let output = command.output()?;
        if output.status.success() {
            return Ok(());
        }
        Err(io::Error::other(
            String::from_utf8_lossy(&output.stderr).into_owned(),
        ))
    }
}
