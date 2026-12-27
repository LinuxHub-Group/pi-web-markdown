//! Standalone browser host. The desktop app links only the library.

use std::env;
use std::io::{self, ErrorKind};
use std::net::{IpAddr, Ipv4Addr};
use std::path::{Path, PathBuf};
use tokio::net::TcpListener;

const HELP: &str = r#"Pi MD — local Markdown reader

Usage:
  node server.mjs [folder] [options]
  pi-md-server [folder] [options]

Options:
  -p, --port <port>         server port (default 30142, 0 for automatic, env PI_MD_PORT)
  -H, --hostname <host>     loopback only (default 127.0.0.1, env PI_MD_HOSTNAME)
      --no-open             do not open the browser (env PI_MD_NO_OPEN=1)
  -h, --help                show this help

The folder defaults to PI_MD_ROOT or the current directory.

Examples:
  node server.mjs D:\notes
  node server.mjs "D:\My Docs" --port 8080 --no-open"#;

fn setting(key: &str) -> Option<String> {
    env::var(key).ok().filter(|s| !s.is_empty())
}

fn loopback(host: &str) -> Result<IpAddr, String> {
    if host.eq_ignore_ascii_case("localhost") {
        return Ok(Ipv4Addr::LOCALHOST.into());
    }
    let host = if host == "[::1]" { "::1" } else { host };
    host.parse::<IpAddr>()
        .ok()
        .filter(IpAddr::is_loopback)
        .ok_or_else(|| format!("Expected a loopback address, got {host}"))
}

async fn bind(host: IpAddr, port: u16) -> io::Result<TcpListener> {
    let mut current = port;
    loop {
        match TcpListener::bind((host, current)).await {
            Err(err)
                if err.kind() == ErrorKind::AddrInUse
                    && port != 0
                    && current < port.saturating_add(20) =>
            {
                current += 1;
            }
            result => return result,
        }
    }
}

async fn run() -> Result<(), String> {
    let mut port = setting("PI_MD_PORT").unwrap_or_else(|| "30142".into());
    let mut host = setting("PI_MD_HOSTNAME").unwrap_or_else(|| "127.0.0.1".into());
    let mut open = setting("PI_MD_NO_OPEN").as_deref() != Some("1");
    let mut root = None;
    let mut args = env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--port" | "-p" => port = args.next().ok_or("Missing port")?,
            "--hostname" | "-H" => host = args.next().ok_or("Missing hostname")?,
            "--no-open" => open = false,
            "--help" | "-h" => {
                println!("{HELP}");
                return Ok(());
            }
            _ if arg.starts_with("--port=") => port = arg[7..].into(),
            _ if arg.starts_with("--hostname=") => host = arg[11..].into(),
            _ if !arg.starts_with('-') && root.is_none() => root = Some(arg),
            _ => {}
        }
    }
    let root = PathBuf::from(
        root.or_else(|| setting("PI_MD_ROOT"))
            .unwrap_or_else(|| ".".into()),
    );
    let host = loopback(&host)?;
    let port = port
        .parse::<u16>()
        .map_err(|_| format!("Invalid port: {port}"))?;
    let dist = Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist");
    let (root, app) = pi_md_server::browser(&root, &dist, setting("PI_MD_CONTROL_TOKEN"))?;
    let listener = bind(host, port)
        .await
        .map_err(|e| format!("Could not listen on {host}:{port}: {e}"))?;
    let addr = listener.local_addr().map_err(|e| e.to_string())?;
    let url = format!("http://{addr}");
    println!("[pi-md] reading  {}", root.display());
    if port != 0 && port != addr.port() {
        println!(
            "[pi-md] note     port {port} was busy, using {}",
            addr.port()
        );
    }
    println!("[pi-md] open      {url}");
    if open {
        let _ = open::that_detached(&url);
    }
    axum::serve(listener, app).await.map_err(|e| e.to_string())
}

#[tokio::main(worker_threads = 2)]
async fn main() {
    // Only a supervising launcher supplies this private pipe. An abrupt parent
    // exit also closes it on Windows, where POSIX signals are not available.
    if setting("PI_MD_EXIT_ON_STDIN_CLOSE").as_deref() == Some("1") {
        std::thread::spawn(|| {
            let _ = io::copy(&mut io::stdin().lock(), &mut io::sink());
            std::process::exit(0);
        });
    }
    if let Err(message) = run().await {
        eprintln!("[pi-md] {message}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_loopback_addresses_are_accepted() {
        for host in ["localhost", "127.0.0.1", "127.0.0.2", "::1", "[::1]"] {
            assert!(loopback(host).unwrap().is_loopback());
        }
        for host in [
            "0.0.0.0",
            "::",
            "192.0.2.1",
            "example.com",
            "localhost.example.com",
        ] {
            assert!(loopback(host).is_err());
        }
    }

    #[tokio::test]
    async fn port_zero_and_busy_port() {
        let host = Ipv4Addr::LOCALHOST.into();
        let first = bind(host, 0).await.unwrap();
        let port = first.local_addr().unwrap().port();
        assert_ne!(port, 0);
        if port < u16::MAX {
            let second = bind(host, port).await.unwrap();
            assert!(second.local_addr().unwrap().port() > port);
        }
    }
}
