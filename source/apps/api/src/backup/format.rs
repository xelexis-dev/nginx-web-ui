//! Version 1 envelope. All integers are big-endian. The header is public, the key bundle
//! and manifest are the last two encrypted frames, and SHA-256 closes the envelope.
use std::collections::BTreeMap;
use std::io::{Read, Seek, SeekFrom, Write};

use aes_gcm::aead::{Nonce, Tag};
use aes_gcm::{AeadInOut, Aes256Gcm, KeyInit};
use anyhow::{Result, ensure};
use chrono::{DateTime, Utc};
use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

const MAGIC: &[u8; 8] = b"NWUIBK\x00\x01";
const HEADER_LEN: usize = 56;
pub const DUMP_CHUNK: usize = 1024 * 1024;
const MAX_MANIFEST: usize = 4 * DUMP_CHUNK;
const DUMP: u8 = 1;
const KEYS: u8 = 2;
const MANIFEST: u8 = 3;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Header {
    pub archive_id: Uuid,
    pub key_id: Uuid,
    pub created_at: DateTime<Utc>,
    pub size_bytes: u64,
}

impl Header {
    fn encode(&self) -> [u8; HEADER_LEN] {
        let mut bytes = [0; HEADER_LEN];
        bytes[..8].copy_from_slice(MAGIC);
        bytes[8..24].copy_from_slice(self.archive_id.as_bytes());
        bytes[24..40].copy_from_slice(self.key_id.as_bytes());
        bytes[40..48].copy_from_slice(&self.created_at.timestamp_millis().to_be_bytes());
        bytes[48..].copy_from_slice(&self.size_bytes.to_be_bytes());
        bytes
    }

    fn decode(bytes: [u8; HEADER_LEN]) -> Result<Self> {
        ensure!(bytes[..8] == MAGIC[..], "verify_failed");
        let timestamp = i64::from_be_bytes(bytes[40..48].try_into()?);
        Ok(Self {
            archive_id: Uuid::from_slice(&bytes[8..24])?,
            key_id: Uuid::from_slice(&bytes[24..40])?,
            created_at: DateTime::from_timestamp_millis(timestamp)
                .ok_or_else(|| anyhow::anyhow!("verify_failed"))?,
            size_bytes: u64::from_be_bytes(bytes[48..].try_into()?),
        })
    }
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MigrationReceipt {
    pub created_at: i64,
    pub hash: String,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    pub product_version: String,
    pub product_sha: String,
    pub min_reader_version: String,
    pub architecture: String,
    pub pg_major: u32,
    pub migration_journal: Vec<MigrationReceipt>,
    pub schema_sha256: String,
    pub table_row_counts: BTreeMap<String, u64>,
    pub sealed_broken_sha256: String,
    pub sealed_broken_counts: BTreeMap<String, u64>,
    pub runtime_settings: BTreeMap<String, Option<String>>,
    pub runtime_settings_sha256: String,
    pub dump_sha256: String,
    pub key_bundle_sha256: String,
    pub captured: Vec<String>,
    pub excluded: Vec<String>,
}

impl Manifest {
    pub(super) fn archive_details(&self) -> serde_json::Value {
        serde_json::json!({
            "productVersion": self.product_version,
            "minReaderVersion": self.min_reader_version,
            "architecture": self.architecture,
            "pgMajor": self.pg_major,
            "migrationLevel": self.migration_journal.len(),
            "sealedBrokenCounts": self.sealed_broken_counts,
        })
    }
}

fn cipher(header: &Header, key: &[u8; 32]) -> Result<Aes256Gcm> {
    let mut derived = [0; 32];
    Hkdf::<Sha256>::new(Some(header.archive_id.as_bytes()), key)
        .expand(b"nginx-web-ui backup archive v1", &mut derived)
        .map_err(|_| anyhow::anyhow!("verify_failed"))?;
    Ok(Aes256Gcm::new(&derived.into()))
}

fn frame_context(
    header: &Header,
    index: u64,
    frame: &[u8; 5],
) -> (Nonce<Aes256Gcm>, [u8; HEADER_LEN + 13]) {
    let mut nonce = Nonce::<Aes256Gcm>::default();
    nonce[4..].copy_from_slice(&index.to_be_bytes());
    let mut aad = [0; HEADER_LEN + 13];
    aad[..HEADER_LEN].copy_from_slice(&header.encode());
    // Size is only known when the final frame is written. That frame authenticates it.
    if frame[0] != MANIFEST {
        aad[48..HEADER_LEN].fill(0);
    }
    aad[HEADER_LEN..HEADER_LEN + 8].copy_from_slice(&index.to_be_bytes());
    aad[HEADER_LEN + 8..].copy_from_slice(frame);
    (nonce, aad)
}

pub struct Writer<F> {
    file: F,
    header: Header,
    cipher: Aes256Gcm,
    index: u64,
    dump_hash: Sha256,
}

impl<F: Read + Write + Seek> Writer<F> {
    pub fn new(mut file: F, header: Header, key: &[u8; 32]) -> Result<Self> {
        ensure!(header.size_bytes == 0, "create_failed");
        file.write_all(&header.encode())?;
        let cipher = cipher(&header, key)?;
        Ok(Self {
            file,
            header,
            cipher,
            index: 0,
            dump_hash: Sha256::new(),
        })
    }

    fn frame(&mut self, kind: u8, bytes: &mut [u8]) -> Result<()> {
        let mut frame = [kind; 5];
        frame[1..].copy_from_slice(&(u32::try_from(bytes.len())?).to_be_bytes());
        let (nonce, aad) = frame_context(&self.header, self.index, &frame);
        let tag = self
            .cipher
            .encrypt_inout_detached(&nonce, &aad, bytes.into())
            .map_err(|_| anyhow::anyhow!("create_failed"))?;
        self.file.write_all(&frame)?;
        self.file.write_all(bytes)?;
        self.file.write_all(&tag)?;
        self.index = self
            .index
            .checked_add(1)
            .ok_or_else(|| anyhow::anyhow!("create_failed"))?;
        Ok(())
    }

    pub fn dump_chunk(&mut self, bytes: &mut [u8]) -> Result<()> {
        ensure!(
            !bytes.is_empty() && bytes.len() <= DUMP_CHUNK,
            "create_failed"
        );
        self.dump_hash.update(&*bytes);
        self.frame(DUMP, bytes)
    }

    pub fn finish(
        mut self,
        data_key: &[u8; 32],
        mut manifest: Manifest,
    ) -> Result<(F, Header, [u8; 32])> {
        ensure!(self.index > 0, "create_failed");
        let mut bundle = *data_key;
        self.frame(KEYS, &mut bundle)?;
        manifest.key_bundle_sha256 = hex::encode(Sha256::digest(data_key));
        manifest.dump_sha256 = hex::encode(self.dump_hash.clone().finalize());
        manifest.runtime_settings_sha256 = hex::encode(Sha256::digest(serde_json::to_vec(
            &manifest.runtime_settings,
        )?));
        let mut bytes = serde_json::to_vec(&manifest)?;
        ensure!(bytes.len() <= MAX_MANIFEST, "create_failed");
        self.header.size_bytes = self.file.stream_position()? + 5 + bytes.len() as u64 + 16 + 32;
        self.frame(MANIFEST, &mut bytes)?;
        self.file.seek(SeekFrom::Start(0))?;
        self.file.write_all(&self.header.encode())?;
        self.file.seek(SeekFrom::Start(0))?;
        let mut hash = Sha256::new();
        let mut remaining = self.header.size_bytes - 32;
        let mut buffer = vec![0; DUMP_CHUNK];
        while remaining > 0 {
            let length = remaining.min(DUMP_CHUNK as u64) as usize;
            self.file.read_exact(&mut buffer[..length])?;
            hash.update(&buffer[..length]);
            remaining -= length as u64;
        }
        let digest: [u8; 32] = hash.finalize().into();
        self.file.write_all(&digest)?;
        Ok((self.file, self.header, digest))
    }
}

pub fn read_header(file: &mut (impl Read + Seek)) -> Result<Header> {
    let size = file.seek(SeekFrom::End(0))?;
    file.seek(SeekFrom::Start(0))?;
    let mut bytes = [0; HEADER_LEN];
    file.read_exact(&mut bytes)?;
    let header = Header::decode(bytes)?;
    ensure!(
        size == header.size_bytes && size > HEADER_LEN as u64 + 32,
        "verify_failed"
    );
    Ok(header)
}

pub struct Reader<F> {
    file: F,
    pub header: Header,
    cipher: Option<Aes256Gcm>,
    index: u64,
    dump_done: bool,
    keys: Option<[u8; 32]>,
    dump_hash: Sha256,
    hash: Sha256,
    pub digest: Option<[u8; 32]>,
    pub manifest: Option<Manifest>,
}

impl<F: Read + Seek> Reader<F> {
    pub fn new(mut file: F, key: Option<&[u8; 32]>) -> Result<Self> {
        let header = read_header(&mut file)?;
        let cipher = key.map(|key| cipher(&header, key)).transpose()?;
        let mut hash = Sha256::new();
        hash.update(header.encode());
        Ok(Self {
            file,
            header,
            cipher,
            index: 0,
            dump_done: false,
            keys: None,
            dump_hash: Sha256::new(),
            hash,
            digest: None,
            manifest: None,
        })
    }

    /// Returns only authenticated dump bytes; a keyless caller walks the envelope in one pass.
    /// Keep any emitted bytes private until reaching and validating the final frame.
    pub fn next_dump(&mut self) -> Result<Option<Vec<u8>>> {
        if self.digest.is_some() {
            return Ok(None);
        }
        loop {
            let mut frame = [0; 5];
            self.file.read_exact(&mut frame)?;
            let length = u32::from_be_bytes(frame[1..].try_into()?) as usize;
            let limit = match frame[0] {
                DUMP if !self.dump_done => DUMP_CHUNK,
                KEYS if !self.dump_done && self.index > 0 && length == 32 => 32,
                MANIFEST if self.dump_done => MAX_MANIFEST,
                _ => anyhow::bail!("verify_failed"),
            };
            ensure!(length > 0 && length <= limit, "verify_failed");
            let mut bytes = vec![0; length];
            self.file.read_exact(&mut bytes)?;
            let mut tag = Tag::<Aes256Gcm>::default();
            self.file.read_exact(&mut tag)?;
            self.hash.update(frame);
            self.hash.update(&bytes);
            self.hash.update(tag);
            if let Some(cipher) = &self.cipher {
                let (nonce, aad) = frame_context(&self.header, self.index, &frame);
                cipher
                    .decrypt_inout_detached(&nonce, &aad, bytes.as_mut_slice().into(), &tag)
                    .map_err(|_| anyhow::anyhow!(if self.index == 0 { "key_mismatch" } else { "verify_failed" }))?;
            }
            self.index = self
                .index
                .checked_add(1)
                .ok_or_else(|| anyhow::anyhow!("verify_failed"))?;
            match frame[0] {
                DUMP if self.cipher.is_some() => {
                    self.dump_hash.update(&bytes);
                    return Ok(Some(bytes));
                }
                DUMP => {}
                KEYS => {
                    self.dump_done = true;
                    if self.cipher.is_some() {
                        self.keys = Some(bytes.as_slice().try_into()?);
                    }
                }
                MANIFEST => {
                    let mut digest = [0; 32];
                    self.file.read_exact(&mut digest)?;
                    ensure!(
                        self.file.stream_position()? == self.header.size_bytes
                            && digest[..] == self.hash.clone().finalize()[..],
                        "verify_failed"
                    );
                    if let Some(keys) = &self.keys {
                        let manifest: Manifest = serde_json::from_slice(&bytes)?;
                        ensure!(
                            manifest.dump_sha256 == hex::encode(self.dump_hash.clone().finalize())
                                && manifest.key_bundle_sha256 == hex::encode(Sha256::digest(keys))
                                && manifest.runtime_settings_sha256
                                    == hex::encode(Sha256::digest(serde_json::to_vec(
                                        &manifest.runtime_settings
                                    )?)),
                            "verify_failed"
                        );
                        self.manifest = Some(manifest);
                    }
                    self.digest = Some(digest);
                    return Ok(None);
                }
                _ => unreachable!(),
            }
        }
    }

    pub fn data_key(&self) -> Option<[u8; 32]> {
        self.digest.and(self.keys)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    const KEY: [u8; 32] = [7; 32];
    const DATA_KEY: [u8; 32] = [19; 32];

    fn fixture() -> Vec<u8> {
        let header = Header {
            archive_id: Uuid::new_v4(),
            key_id: Uuid::new_v4(),
            created_at: DateTime::from_timestamp(1790000000, 0).unwrap(),
            size_bytes: 0,
        };
        let manifest: Manifest = serde_json::from_value(serde_json::json!({
            "productVersion":"2.3.0","productSha":"fixture","minReaderVersion":"2.3.0","architecture":"arm64",
            "pgMajor":17,"migrationJournal":[],"schemaSha256":"fixture","tableRowCounts":{"public.users":4},
            "sealedBrokenSha256":"fixture","sealedBrokenCounts":{"users.totp_secret":1},"runtimeSettings":{},
            "dumpSha256":"","keyBundleSha256":"","runtimeSettingsSha256":"","captured":[],"excluded":[]
        })).unwrap();
        let mut writer = Writer::new(Cursor::new(Vec::new()), header, &KEY).unwrap();
        writer.dump_chunk(&mut b"part 1".to_vec()).unwrap();
        writer.dump_chunk(&mut b"part 2".to_vec()).unwrap();
        let (file, _, _) = writer.finish(&DATA_KEY, manifest).unwrap();
        file.into_inner()
    }

    fn walk(bytes: Vec<u8>, key: Option<&[u8; 32]>) -> Result<Reader<Cursor<Vec<u8>>>> {
        let mut reader = Reader::new(Cursor::new(bytes), key)?;
        assert!(reader.data_key().is_none());
        while reader.next_dump()?.is_some() {}
        Ok(reader)
    }

    #[test]
    fn envelope_and_authenticated_round_trip() {
        let bytes = fixture();
        let reader = walk(bytes.clone(), Some(&KEY)).unwrap();
        assert_eq!(reader.data_key(), Some(DATA_KEY));
        assert_eq!(
            reader.manifest.unwrap().sealed_broken_counts["users.totp_secret"],
            1
        );
        let keyless = walk(bytes.clone(), None).unwrap();
        assert!(keyless.manifest.is_none());
        assert!(keyless.data_key().is_none());
        assert!(walk(bytes, Some(&DATA_KEY)).is_err());
    }

    #[test]
    fn header_chunk_trailer_and_truncation_are_refused() {
        let bytes = fixture();
        for offset in [
            0,
            11,
            31,
            42,
            55,
            HEADER_LEN,
            HEADER_LEN + 5,
            bytes.len() - 1,
        ] {
            let mut tampered = bytes.clone();
            tampered[offset] ^= 1;
            assert!(
                walk(tampered.clone(), Some(&KEY)).is_err(),
                "keyed {offset}"
            );
            assert!(walk(tampered, None).is_err(), "keyless {offset}");
        }
        assert!(walk(bytes[..bytes.len() - 1].to_vec(), None).is_err());
    }

    #[test]
    fn recomputing_the_public_digest_cannot_hide_a_changed_header() {
        let mut bytes = fixture();
        bytes[47] ^= 1;
        let trailer = bytes.len() - 32;
        let checksum = Sha256::digest(&bytes[..trailer]);
        bytes[trailer..].copy_from_slice(&checksum);
        assert!(walk(bytes.clone(), None).is_ok());
        assert!(walk(bytes, Some(&KEY)).is_err());
    }

    #[test]
    fn keyed_verification_compares_the_decrypted_manifest_digest() {
        let mut bytes = fixture();
        let header = read_header(&mut Cursor::new(&bytes)).unwrap();
        let cipher = cipher(&header, &KEY).unwrap();
        let start = HEADER_LEN + 2 * (5 + 6 + 16) + (5 + 32 + 16);
        let frame: [u8; 5] = bytes[start..start + 5].try_into().unwrap();
        assert_eq!(frame[0], MANIFEST);
        let end = bytes.len() - 32 - 16;
        let (nonce, aad) = frame_context(&header, 3, &frame);
        let mut tag = Tag::<Aes256Gcm>::default();
        tag.copy_from_slice(&bytes[end..end + 16]);
        let body = &mut bytes[start + 5..end];
        cipher
            .decrypt_inout_detached(&nonce, &aad, (&mut *body).into(), &tag)
            .unwrap();
        let digest = br#""dumpSha256":""#;
        let offset = body
            .windows(digest.len())
            .position(|s| s == digest)
            .unwrap()
            + digest.len();
        body[offset] = if body[offset] == b'0' { b'1' } else { b'0' };
        let tag = cipher
            .encrypt_inout_detached(&nonce, &aad, body.into())
            .unwrap();
        bytes[end..end + 16].copy_from_slice(&tag);
        let hash = Sha256::digest(&bytes[..end + 16]);
        bytes[end + 16..].copy_from_slice(&hash);
        assert!(walk(bytes.clone(), None).is_ok());
        assert!(walk(bytes, Some(&KEY)).is_err());
    }
}
