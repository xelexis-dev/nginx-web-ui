//! Shared outbound fixtures: approved private-network peers and pure runtime configuration.
#![allow(dead_code)]
use nwui_api::config::RuntimeConfig;
pub fn peer_ip() -> std::net::IpAddr {
    let socket=std::net::UdpSocket::bind("0.0.0.0:0").unwrap();
    // UDP connect selects a route without sending a packet.
    socket.connect("192.0.2.1:9").expect("run outbound tests through verify-api on a helper network");
    let ip=socket.local_addr().unwrap().ip();
    assert!(matches!(ip,std::net::IpAddr::V4(v) if v.octets()[..2]==[10,213]),"outbound fixtures require the approved 10.213 helper network, got {ip}");
    ip
}
pub fn peer_host() -> String {peer_ip().to_string()}

pub fn runtime_config()->RuntimeConfig {
    RuntimeConfig::read(|key|match key {
        "DATABASE_URL"=>Some("postgresql://127.0.0.1:5432/nwui".into()),
        "AUTH_SECRET"=>Some("outbound-test-secret".into()),
        _=>None,
    }).unwrap()
}

/// A plain-text SMTP server that accepts everything and records the lines it saw.
pub async fn fake_smtp() -> (u16, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let listener = tokio::net::TcpListener::bind((peer_ip(),0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let records = seen.clone();
    tokio::spawn(async move {
        loop {
            let (socket, _) = listener.accept().await.unwrap();
            let records = records.clone();
            tokio::spawn(async move {
                let (read, mut write) = socket.into_split();
                let mut lines = BufReader::new(read).lines();
                write.write_all(b"220 local.test ESMTP\r\n").await.unwrap();
                let mut data = false;
                while let Ok(Some(line)) = lines.next_line().await {
                    records.lock().unwrap().push(line.clone());
                    let reply = if data {
                        if line == "." {
                            data = false;
                            Some("250 accepted\r\n")
                        } else {
                            None
                        }
                    } else if line.starts_with("EHLO") {
                        Some("250-local.test\r\n250 8BITMIME\r\n")
                    } else if line == "DATA" {
                        data = true;
                        Some("354 continue\r\n")
                    } else if line == "QUIT" {
                        Some("221 bye\r\n")
                    } else {
                        Some("250 OK\r\n")
                    };
                    if let Some(reply) = reply
                        && write.write_all(reply.as_bytes()).await.is_err()
                    {
                        break;
                    }
                    if line == "QUIT" {
                        break;
                    }
                }
            });
        }
    });
    (port, seen)
}
