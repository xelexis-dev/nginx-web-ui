//! Durable offline restore intent. A marker in either root blocks every normal boot.
use super::{fresh, key_file, layout::{self, RESTORE_MARKER, Roots, admit_restored_boot}, mounts, paths, pair::Pair, postgres};
use anyhow::{Context, Result, ensure};
use std::{fs::{self, File}, path::{Path, PathBuf}};
use uuid::Uuid;

pub(crate) struct Target {
    roots: Roots,
    _locks: layout::RootLocks,
}

impl Target {
    pub(crate) fn empty() -> Result<Self> {
        paths::validate_env()?;
        let roots = Roots { db: paths::PGROOT.into(), app: paths::APPROOT.into(), architecture: paths::architecture()?.into() };
        let check = || -> Result<()> {
            admit_restored_boot(&roots).context("restore_incomplete")?;
            for root in [&roots.db, &roots.app] {
                ensure!(layout::genuinely_empty(root).context("not_empty")?, "not_empty");
            }
            Ok(())
        };
        layout::validate_roots(&roots).context("restore_incomplete")?;
        check()?;
        let mounts = mounts::Table::read().context("restore_incomplete")?;
        for root in [&roots.db, &roots.app] {
            mounts.require_mount(root, false).context("restore_incomplete")?;
        }
        let locks = layout::lock_roots(&roots).context("restore_incomplete")?;
        check()?;
        Ok(Self { roots, _locks: locks })
    }

    pub(crate) fn key_path(&self, key: &[u8; 32]) -> Result<PathBuf> {
        let path = paths::startup_data_key_file(&self.roots.app).context("key_mismatch")?;
        let default = self.roots.app.join("secrets/data_key");
        if path != default {
            ensure!(!path.starts_with(&self.roots.app) && !path.starts_with(&self.roots.db), "key_mismatch");
            let material = key_file::read_key_file(&path, key_file::KeyPolicy::Override).context("key_mismatch")?;
            let encoded = std::str::from_utf8(&material.bytes).context("key_mismatch")?;
            let mut decoded = [0; 32];
            hex::decode_to_slice(crate::crypto::js_trim(encoded), &mut decoded).context("key_mismatch")?;
            use subtle::ConstantTimeEq;
            ensure!(bool::from(decoded.ct_eq(key)), "key_mismatch");
        }
        Ok(path)
    }

    pub(crate) fn begin(&self, id: Uuid) -> Result<()> {
        let intent = serde_json::to_vec(&serde_json::json!({"archiveId": id, "phase": "restoring"}))?;
        for root in [&self.roots.db, &self.roots.app] {
            fresh::atomic_material(&root.join(RESTORE_MARKER), &intent, 0o600, false)?;
        }
        Ok(())
    }

    pub(crate) async fn provision(&self, work: &Path) -> Result<(Pair, postgres::Private)> {
        Ok(fresh::provision_restore(&self.roots, work).await?)
    }

    pub(crate) fn write_key(&self, key_path: &Path, key: &[u8; 32]) -> Result<()> {
        if key_path == self.roots.app.join("secrets/data_key") {
            fresh::atomic_material(key_path, hex::encode(key).as_bytes(), 0o600, false)?;
        }
        ensure!(self.key_path(key)? == key_path, "key_mismatch");
        Ok(())
    }

    pub(crate) fn password(&self) -> Result<String> {
        Ok(fresh::database_password(&self.roots)?)
    }

    pub(crate) fn finish(self, mut pair: Pair) -> Result<()> {
        pair.encryption_key_required = true;
        fresh::finish_pair(&self.roots, &mut pair)?;
        layout::validate_restored_pair(&self.roots, &pair, &|data| Ok(postgres::read_control(17, data)?.system_identifier))?;
        for root in [&self.roots.db, &self.roots.app] {
            fs::remove_file(root.join(RESTORE_MARKER))?;
            File::open(root)?.sync_all()?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn either_marker_blocks_admission_including_partial_creation_or_removal() {
        let temp = tempfile::tempdir().unwrap();
        let roots = Roots { db: temp.path().join("db"), app: temp.path().join("app"), architecture: "arm64".into() };
        for root in [&roots.db, &roots.app] {
            fs::create_dir(root).unwrap();
        }
        for root in [&roots.db, &roots.app] {
            assert!(admit_restored_boot(&roots).is_ok());
            fs::write(root.join(RESTORE_MARKER), b"incomplete").unwrap();
            assert_eq!(admit_restored_boot(&roots).unwrap_err().code, "restore_incomplete");
            fs::remove_file(root.join(RESTORE_MARKER)).unwrap();
        }
        assert!(admit_restored_boot(&roots).is_ok());
    }
}

pub(crate) fn workspace() -> super::error::Result<PathBuf> {
    fresh::workspace()
}
