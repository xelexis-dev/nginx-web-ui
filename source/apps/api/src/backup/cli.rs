use std::{
    fs::File,
    io::{self, Read, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
};

use anyhow::{Context, Result, ensure};
use uuid::Uuid;

use super::{Runtime, acquire_db_lock, code, files, format, keys, restore, service};

const USAGE: &str = "nwui-backup create [--label LABEL] | list | verify FILE [--key-file FILE|- | --local-key] | delete FILE | key list | key rotate | key retire ID | key export ID [--confirm-saved] | restore FILE --key-file FILE|-";

pub async fn run_cli(args: &[String]) -> u8 {
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let result = execute(&args).await;
    if let Err(error) = result {
        let reason = code(&error);
        if reason == "usage" {
            eprintln!("{USAGE}");
        }
        eprintln!("{reason}");
        return match (args.first() == Some(&"restore"), reason) {
            (_, "backup_busy") => 75,
            (_, "usage") => 2,
            (true, "not_empty") => 3,
            (true, "verify_failed") => 4,
            (true, "backup_newer") => 5,
            (true, "key_mismatch") => 6,
            (true, "restore_incomplete") => 7,
            (true, "auth_secret_headroom") => 8,
            _ => 1,
        };
    }
    0
}

async fn execute(args: &[&str]) -> Result<()> {
    if matches!(args, [] | ["--help"] | ["-h"]) {
        println!("{USAGE}");
        return Ok(());
    }
    ensure!(unsafe { libc::geteuid() } == 0, "backup_root_required");
    if let ["verify", path, flags @ ..] = args {
        return service::operation(verify(path, flags)).await;
    }
    if let ["restore", archive, "--key-file", key_file] = args {
        return service::operation(restore::run(archive, key_file)).await.map_err(|e| {
            if code(&e) == "backup_timeout" { e.context("restore_incomplete") } else { e }
        });
    }
    ensure!(args.first() != Some(&"restore"), "usage");
    let lock = service::lock()?;
    if matches!(args, ["list"]) {
        println!("{}", serde_json::to_string_pretty(&lock.scan()?)?);
        return Ok(());
    }
    let runtime = Runtime::load()?;
    let mut connection = runtime.connect().await?;
    let db = &mut connection.client;
    acquire_db_lock(db).await?;
    match args {
        ["create"] | ["create", "--label", _] => {
            let file = service::create(
                &runtime,
                db,
                &lock,
                files::Kind::Cli,
                args.get(2).copied(),
                None,
            )
            .await?;
            println!("{}", file.name);
        }
        ["delete", name] => service::delete(db, &lock, name, None, false).await?,
        ["key", "list"] => println!("{}", serde_json::to_string_pretty(&keys::list(db).await?)?),
        ["key", "rotate"] => println!("{}", keys::rotate(db, &runtime.secrets, None).await?),
        ["key", "retire", id] => keys::retire(db, &lock, key_id(id)?, None).await?,
        ["key", "export", id] => {
            let id = key_id(id)?;
            let tx = db.transaction().await?;
            let key = keys::show(&tx, &runtime.secrets, id, None, false).await?;
            tx.commit().await?;
            io::stdout()
                .lock()
                .write_all(keys::export_text(id, &key).as_bytes())?;
        }
        ["key", "export", id, "--confirm-saved"] => {
            let tx = db.transaction().await?;
            keys::confirm_saved(&tx, key_id(id)?, None).await?;
            tx.commit().await?;
        }
        _ => anyhow::bail!("usage"),
    }
    Ok(())
}

fn key_id(id: &str) -> Result<Uuid> {
    id.parse().context("backup_key_missing")
}

pub(super) fn open_regular(path: &str) -> io::Result<File> {
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.nlink() != 1 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid input file",
        ));
    }
    Ok(file)
}

async fn verify(path: &str, flags: &[&str]) -> Result<()> {
    let mut file = if !path.contains('/') && path.starts_with("nwui-backup-") {
        let dir = files::Directory::active().context("backup_location_unavailable")?;
        files::open_download(std::os::fd::AsFd::as_fd(dir.file()), path)?.0
    } else {
        open_regular(path).context("verify_failed")?
    };
    let header = format::read_header(&mut file).context("verify_failed")?;
    let key = match flags {
        [] => None,
        ["--key-file", file] => Some(read_recovery_key(file, header.key_id)?),
        ["--local-key"] => {
            let runtime = Runtime::load()?;
            let connection = runtime.connect().await?;
            Some(keys::lookup(&connection.client, &runtime.secrets, header.key_id).await?)
        }
        _ => anyhow::bail!("usage"),
    };
    service::verify_archive(file, key.as_ref()).await?;
    if key.is_some() {
        println!("verified_with_recovery_key");
    } else {
        println!("envelope_verified_without_key");
    }
    Ok(())
}

pub(super) fn read_recovery_key(path: &str, id: Uuid) -> Result<[u8; 32]> {
    let mut raw = String::new();
    if path == "-" {
        io::stdin().take(256).read_to_string(&mut raw).context("key_mismatch")?;
    } else {
        open_regular(path).context("key_mismatch")?.take(256).read_to_string(&mut raw).context("key_mismatch")?;
    }
    ensure!(raw.len() < 256, "key_mismatch");
    keys::parse_export(&raw, id)
}
