//! Proxy clients already running on this computer (FlClash, Clash Verge,
//! v2rayN, Hiddify and the like): finds the port each one serves, so a profile
//! can go out through it without its settings being typed in.

use serde::Serialize;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

const HOST: &str = "127.0.0.1";
/// A loopback answer takes microseconds; a listener that says nothing for this
/// long is not a proxy.
const PROBE_TIMEOUT: Duration = Duration::from_millis(600);

/// The ports these clients serve unless the person changed them.
const KNOWN_PORTS: &[(u16, &str)] = &[
  (7890, "FlClash / Clash / mihomo"),
  (7891, "Clash"),
  (7897, "Clash Verge"),
  (10808, "v2rayN / Xray"),
  (10809, "v2rayN / Xray"),
  (2080, "NekoBox / sing-box"),
  (12334, "Hiddify"),
  (20170, "v2rayA"),
  (20171, "v2rayA"),
  (6152, "Surge"),
  (6153, "Surge"),
  (1080, "SOCKS5"),
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LocalProxy {
  /// The client the port belongs to by default; `None` when only the system
  /// settings name the port.
  app: Option<&'static str>,
  host: &'static str,
  port: u16,
  /// `socks5` or `http`, as a stored proxy spells it.
  proxy_type: &'static str,
  needs_auth: bool,
}

/// What answers on a loopback port, asked the way a client of it would.
async fn probe(port: u16) -> Option<(&'static str, bool)> {
  if let Some(needs_auth) = answers_socks5(port).await {
    return Some(("socks5", needs_auth));
  }
  answers_http_connect(port)
    .await
    .map(|needs_auth| ("http", needs_auth))
}

async fn exchange(port: u16, request: &[u8], reply: &mut [u8]) -> Option<usize> {
  tokio::time::timeout(PROBE_TIMEOUT, async {
    let mut stream = TcpStream::connect((HOST, port)).await.ok()?;
    stream.write_all(request).await.ok()?;
    let mut read = 0;
    while read < reply.len() {
      match stream.read(&mut reply[read..]).await.ok()? {
        0 => break,
        n => read += n,
      }
    }
    Some(read)
  })
  .await
  .ok()
  .flatten()
}

/// Offers "no authentication" and "username and password".
async fn answers_socks5(port: u16) -> Option<bool> {
  let mut reply = [0u8; 2];
  let read = exchange(port, &[5, 2, 0, 2], &mut reply).await?;
  match (read, reply) {
    (2, [5, 0]) => Some(false),
    (2, [5, 2]) => Some(true),
    _ => None,
  }
}

/// Asks for a tunnel to a closed loopback port. A proxy tries and answers
/// 200 or a gateway error, or asks for credentials; a plain web server
/// refuses the method or the request itself.
async fn answers_http_connect(port: u16) -> Option<bool> {
  let mut reply = [0u8; 12];
  let request = b"CONNECT 127.0.0.1:1 HTTP/1.1\r\nHost: 127.0.0.1:1\r\n\r\n";
  let read = exchange(port, request, &mut reply).await?;
  let status = std::str::from_utf8(&reply[..read])
    .ok()?
    .strip_prefix("HTTP/1.")?
    .get(2..5)?
    .parse::<u16>()
    .ok()?;
  match status {
    407 => Some(true),
    200 | 403 | 502..=504 => Some(false),
    _ => None,
  }
}

/// The loopback port in a `host:port` or URL, whichever the settings hold.
fn loopback_port(address: &str) -> Option<u16> {
  let address = if address.contains("://") {
    address.to_string()
  } else {
    format!("http://{address}")
  };
  let url = url::Url::parse(&address).ok()?;
  matches!(url.host_str()?, "127.0.0.1" | "localhost" | "[::1]")
    .then(|| url.port())
    .flatten()
}

/// The loopback ports in the output of `scutil --proxy`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn scutil_ports(output: &str) -> Vec<u16> {
  let value = |key: &str| {
    output.lines().find_map(|line| {
      let (name, value) = line.split_once(" : ")?;
      (name.trim() == key).then(|| value.trim())
    })
  };
  let mut ports = Vec::new();
  for scheme in ["SOCKS", "HTTPS", "HTTP"] {
    if value(&format!("{scheme}Enable")) != Some("1") {
      continue;
    }
    let (Some(host), Some(port)) = (
      value(&format!("{scheme}Proxy")),
      value(&format!("{scheme}Port")),
    ) else {
      continue;
    };
    ports.extend(loopback_port(&format!("{host}:{port}")));
  }
  ports
}

/// The ports a client registered as the system proxy, which is how a changed
/// port is still found.
async fn system_ports() -> Vec<u16> {
  crate::system_proxy::https_proxy()
    .and_then(|address| loopback_port(&address))
    .into_iter()
    .chain(network_settings_ports().await)
    .collect()
}

/// macOS keeps the proxies in its network settings, per protocol.
#[cfg(target_os = "macos")]
async fn network_settings_ports() -> Vec<u16> {
  match tokio::process::Command::new("/usr/sbin/scutil")
    .arg("--proxy")
    .output()
    .await
  {
    Ok(output) => scutil_ports(&String::from_utf8_lossy(&output.stdout)),
    Err(_) => Vec::new(),
  }
}

#[cfg(not(target_os = "macos"))]
async fn network_settings_ports() -> Vec<u16> {
  Vec::new()
}

async fn detect(candidates: Vec<(u16, Option<&'static str>)>) -> Vec<LocalProxy> {
  let probes = candidates.into_iter().map(|(port, app)| async move {
    let (proxy_type, needs_auth) = probe(port).await?;
    Some(LocalProxy {
      app,
      host: HOST,
      port,
      proxy_type,
      needs_auth,
    })
  });
  futures_util::future::join_all(probes)
    .await
    .into_iter()
    .flatten()
    .collect()
}

#[tauri::command]
pub async fn detect_local_proxies() -> Vec<LocalProxy> {
  let mut candidates: Vec<(u16, Option<&'static str>)> = Vec::new();
  for port in system_ports().await {
    let known = KNOWN_PORTS.iter().find(|(p, _)| *p == port);
    candidates.push((port, known.map(|(_, app)| *app)));
  }
  candidates.extend(KNOWN_PORTS.iter().map(|(port, app)| (*port, Some(*app))));
  let mut seen = std::collections::HashSet::new();
  candidates.retain(|(port, _)| seen.insert(*port));
  detect(candidates).await
}

#[cfg(test)]
mod tests {
  use super::*;
  use tokio::net::TcpListener;

  /// A listener that answers every connection with `reply`.
  async fn serve(reply: &'static [u8]) -> u16 {
    let listener = TcpListener::bind((HOST, 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
      while let Ok((mut stream, _)) = listener.accept().await {
        let mut request = [0u8; 256];
        let _ = stream.read(&mut request).await;
        let _ = stream.write_all(reply).await;
      }
    });
    port
  }

  #[tokio::test]
  async fn proxies_are_told_from_other_listeners() {
    assert_eq!(probe(serve(&[5, 0]).await).await, Some(("socks5", false)));
    assert_eq!(probe(serve(&[5, 2]).await).await, Some(("socks5", true)));
    assert_eq!(
      probe(serve(b"HTTP/1.1 502 Bad Gateway\r\n\r\n").await).await,
      Some(("http", false))
    );
    assert_eq!(
      probe(serve(b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n").await).await,
      Some(("http", true))
    );
    assert_eq!(
      probe(serve(b"HTTP/1.1 405 Method Not Allowed\r\n\r\n").await).await,
      None,
      "a web server"
    );
    assert_eq!(probe(serve(b"SSH-2.0-OpenSSH\r\n").await).await, None);
  }

  #[tokio::test]
  async fn a_silent_or_closed_port_is_no_proxy() {
    let silent = TcpListener::bind((HOST, 0)).await.unwrap();
    assert_eq!(probe(silent.local_addr().unwrap().port()).await, None);
    let closed = {
      let listener = TcpListener::bind((HOST, 0)).await.unwrap();
      listener.local_addr().unwrap().port()
    };
    assert_eq!(probe(closed).await, None);
  }

  #[test]
  fn system_settings_give_only_enabled_loopback_ports() {
    let output = "<dictionary> {\n  HTTPEnable : 1\n  HTTPPort : 7899\n  HTTPProxy : 127.0.0.1\n  \
      HTTPSEnable : 0\n  HTTPSPort : 7000\n  HTTPSProxy : 127.0.0.1\n  \
      SOCKSEnable : 1\n  SOCKSPort : 1080\n  SOCKSProxy : proxy.example.com\n}";
    assert_eq!(scutil_ports(output), [7899]);
    assert_eq!(loopback_port("http://localhost:7890"), Some(7890));
    assert_eq!(loopback_port("127.0.0.1:7890"), Some(7890));
    assert_eq!(loopback_port("proxy.example.com:7890"), None);
  }
}
