use crate::{settings, store};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::net::SocketAddr;
use std::path::PathBuf;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProxyKind {
    Socks5,
    Http,
    Https,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProxyEntry {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub kind: ProxyKind,
    pub host: String,
    pub port: u16,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    /// "PL", "US", …
    #[serde(default)]
    pub country: String,
    /// Free-form note.
    #[serde(default)]
    pub notes: String,
}

impl ProxyEntry {
    /// Build `--proxy-server=<scheme>://[user:pass@]host:port` for ShardX.
    pub fn to_proxy_server_arg(&self) -> String {
        let scheme = match self.kind {
            ProxyKind::Socks5 => "socks5",
            ProxyKind::Http => "http",
            ProxyKind::Https => "https",
        };
        let host = self.host.trim_matches(['[', ']']);
        let host_port = if host.contains(':') { format!("[{host}]:{}", self.port) } else { format!("{host}:{}", self.port) };
        if self.username.is_empty() && self.password.is_empty() {
            format!("{scheme}://{host_port}")
        } else {
            let user =
                url::form_urlencoded::byte_serialize(self.username.as_bytes()).collect::<String>();
            let pass =
                url::form_urlencoded::byte_serialize(self.password.as_bytes()).collect::<String>();
            format!("{scheme}://{user}:{pass}@{host_port}")
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ProxyStore {
    #[serde(default)]
    pub proxies: Vec<ProxyEntry>,
}

pub fn load() -> Result<ProxyStore> {
    let path = store::proxies_path()?;
    if !path.exists() {
        return Ok(ProxyStore::default());
    }
    let body = fs::read_to_string(&path)?;
    decode_store(&body)
}

fn decode_store(body: &str) -> Result<ProxyStore> {
    serde_json::from_str(body).context("代理配置无法读取，原文件已保留 / Invalid proxy store; original file preserved")
}

fn save(s: &ProxyStore) -> Result<()> {
    let body = serde_json::to_string_pretty(s)?;
    fs::write(store::proxies_path()?, body)?;
    Ok(())
}

pub fn list() -> Result<Vec<ProxyEntry>> {
    Ok(load()?.proxies)
}

pub fn upsert(mut entry: ProxyEntry) -> Result<ProxyEntry> {
    if entry.id.is_empty() {
        entry.id = uuid::Uuid::new_v4().to_string();
    }
    let mut s = load()?;
    if let Some(slot) = s.proxies.iter_mut().find(|p| p.id == entry.id) {
        *slot = entry.clone();
    } else {
        s.proxies.push(entry.clone());
    }
    save(&s)?;
    Ok(entry)
}

/// Upsert that reuses an entry with the same kind/host/port/username.
pub fn upsert_dedup(mut entry: ProxyEntry) -> Result<ProxyEntry> {
    let mut s = load()?;
    if let Some(existing) = s.proxies.iter().find(|p| {
        p.kind == entry.kind
            && p.host == entry.host
            && p.port == entry.port
            && p.username == entry.username
    }) {
        return Ok(existing.clone());
    }
    if entry.id.is_empty() {
        entry.id = uuid::Uuid::new_v4().to_string();
    }
    s.proxies.push(entry.clone());
    save(&s)?;
    Ok(entry)
}

pub fn delete(id: &str) -> Result<()> {
    let mut s = load()?;
    s.proxies.retain(|p| p.id != id);
    save(&s)?;
    // Also wipe persisted test history.
    let mut hs = load_history()?;
    if hs.by_proxy.remove(id).is_some() {
        save_history(&hs)?;
    }
    Ok(())
}

pub fn get(id: &str) -> Result<Option<ProxyEntry>> {
    Ok(load()?.proxies.into_iter().find(|p| p.id == id))
}

/// SOCKS5/HTTP CONNECT probe; returns RTT in ms on success.
pub async fn probe(entry: &ProxyEntry) -> Result<u128> {
    tokio::time::timeout(std::time::Duration::from_secs(8), probe_inner(entry))
        .await.context("proxy handshake timeout")?
}

async fn probe_inner(entry: &ProxyEntry) -> Result<u128> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;
    use tokio::time::{timeout, Duration, Instant};

    let started = Instant::now();
    if matches!(entry.kind, ProxyKind::Https) {
        // HTTPS proxy authentication must travel inside TLS, just as it does
        // for real browser traffic. A plain CONNECT leaks credentials and
        // incorrectly reports every TLS-only proxy as broken.
        let relay = crate::proxy_engine::ProxyEngine::start(crate::licensing::ProxyRoute {
            primary: entry.to_proxy_server_arg(), pre_proxy: None,
        }, None).await?;
        let client = reqwest::Client::builder()
            .no_proxy()
            .proxy(reqwest::Proxy::all(format!("http://{}", relay.address))?)
            .timeout(Duration::from_secs(8))
            .build()?;
        // The local mixed listener may acknowledge CONNECT before its remote
        // dial finishes. Complete a TLS request through the tunnel to prove
        // that the remote proxy authenticated and forwarded the connection.
        client.get("https://example.com/").send().await
            .context("HTTPS proxy tunnel failed")?;
        return Ok(started.elapsed().as_millis());
    }
    let mut stream = timeout(Duration::from_secs(8), TcpStream::connect((entry.host.trim_matches(['[', ']']), entry.port)))
        .await
        .context("connect timeout")??;

    match entry.kind {
        ProxyKind::Socks5 => {
            // RFC 1928 §3 greeting
            let auth_method: u8 = if entry.username.is_empty() {
                0x00
            } else {
                0x02
            };
            stream.write_all(&[0x05, 0x01, auth_method]).await?;
            let mut resp = [0u8; 2];
            stream.read_exact(&mut resp).await?;
            if resp[0] != 0x05 {
                anyhow::bail!("not SOCKS5");
            }
            if resp[1] == 0xFF {
                anyhow::bail!("no acceptable auth method");
            }
            if auth_method == 0x02 {
                // RFC 1929 user/pass sub-negotiation
                let mut buf = vec![0x01u8];
                buf.push(entry.username.len() as u8);
                buf.extend_from_slice(entry.username.as_bytes());
                buf.push(entry.password.len() as u8);
                buf.extend_from_slice(entry.password.as_bytes());
                stream.write_all(&buf).await?;
                let mut auth_resp = [0u8; 2];
                stream.read_exact(&mut auth_resp).await?;
                if auth_resp[1] != 0x00 {
                    anyhow::bail!("auth failed");
                }
            }
        }
        ProxyKind::Http | ProxyKind::Https => {
            // CONNECT with Basic auth; read until CRLFCRLF to avoid clipping headers.
            use base64::{engine::general_purpose::STANDARD, Engine as _};
            let mut req = String::from(
                "CONNECT example.com:443 HTTP/1.1\r\n\
                 Host: example.com:443\r\n",
            );
            if !entry.username.is_empty() || !entry.password.is_empty() {
                let creds = format!("{}:{}", entry.username, entry.password);
                let encoded = STANDARD.encode(creds.as_bytes());
                req.push_str(&format!("Proxy-Authorization: Basic {encoded}\r\n"));
            }
            req.push_str("Proxy-Connection: keep-alive\r\n\r\n");
            stream.write_all(req.as_bytes()).await?;

            // Read until CRLFCRLF or 4 KB cap.
            let mut buf = Vec::with_capacity(512);
            let mut tmp = [0u8; 256];
            let head: String = loop {
                let n = timeout(Duration::from_secs(8), stream.read(&mut tmp))
                    .await
                    .context("read timeout")??;
                if n == 0 {
                    break String::from_utf8_lossy(&buf).to_string();
                }
                buf.extend_from_slice(&tmp[..n]);
                if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.len() > 4096 {
                    break String::from_utf8_lossy(&buf).to_string();
                }
            };
            let first_line = head.lines().next().unwrap_or("");
            if !first_line.starts_with("HTTP/1.1 200") && !first_line.starts_with("HTTP/1.0 200") {
                anyhow::bail!("CONNECT failed: {first_line}");
            }
        }
    }
    Ok(started.elapsed().as_millis())
}

// ---- Bulk import ----
//
// Accepted: socks5://user:pass@host:port, user:pass@host:port, host:port:user:pass,
//           host:port@user:pass, host:port. A trailing `#` is the proxy's name
//           (`#facebook`); `country=X` and `note=Y` there are still read, for
//           lines exported by older builds, but the country a proxy reports is
//           filled in by its test. Whole-line `#` comments are skipped.
//           SOCKS5 when no scheme given.

/// Parse a single proxy line for inline (unsaved) use by the API.
pub fn parse_single(line: &str) -> Option<ProxyEntry> {
    parse_one(line.trim(), &ProxyKind::Socks5)
}

pub fn parse_bulk(text: &str, default_kind: ProxyKind) -> Vec<ProxyEntry> {
    let mut out = Vec::new();
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(p) = parse_one(line, &default_kind) {
            out.push(p);
        }
    }
    out
}

fn parse_one(line: &str, default_kind: &ProxyKind) -> Option<ProxyEntry> {
    // Optional trailing `# country=US note=foo`.
    let (main, comment) = match line.find('#') {
        Some(i) => (line[..i].trim(), Some(line[i + 1..].trim())),
        None => (line, None),
    };
    let (kind, rest) = if let Some(r) = main.strip_prefix("socks5://") {
        (ProxyKind::Socks5, r)
    } else if let Some(r) = main.strip_prefix("https://") {
        (ProxyKind::Https, r)
    } else if let Some(r) = main.strip_prefix("http://") {
        (ProxyKind::Http, r)
    } else {
        (default_kind.clone(), main)
    };

    let (host_part, user, pass) = if let Some((u, hp)) = rest.split_once('@') {
        let (un, pw) = u.split_once(':').unwrap_or((u, ""));
        (hp.to_string(), un.to_string(), pw.to_string())
    } else {
        // host:port or host:port:user:pass
        let parts: Vec<&str> = rest.split(':').collect();
        match parts.len() {
            2 => (rest.to_string(), String::new(), String::new()),
            4 => (
                format!("{}:{}", parts[0], parts[1]),
                parts[2].to_string(),
                parts[3].to_string(),
            ),
            _ => return None,
        }
    };

    let (host, port_s) = host_part.rsplit_once(':')?;
    let port: u16 = port_s.parse().ok()?;
    let mut country = String::new();
    let mut notes = String::new();
    // The comment is the name; `key=value` is only for lines older builds wrote.
    let mut name_parts: Vec<&str> = Vec::new();
    if let Some(c) = comment {
        for kv in c.split_whitespace() {
            if let Some(v) = kv.strip_prefix("country=") {
                country = v.to_string();
            } else if let Some(v) = kv.strip_prefix("note=") {
                notes = v.to_string();
            } else {
                name_parts.push(kv.trim_start_matches('#'));
            }
        }
    }
    let name = name_parts.join(" ");
    Some(ProxyEntry {
        // ID assigned now so pre-save test snapshots key under the kept uuid.
        id: uuid::Uuid::new_v4().to_string(),
        name: if name.is_empty() {
            format!("{host}:{port}")
        } else {
            name
        },
        kind,
        host: host.to_string(),
        port,
        username: user,
        password: pass,
        country,
        notes,
    })
}

/// Save many entries; returns count actually persisted (deduped on host:port:user).
pub fn bulk_save(entries: Vec<ProxyEntry>) -> Result<usize> {
    let mut store_data = load()?;
    let mut added = 0usize;
    for mut e in entries {
        let dup = store_data
            .proxies
            .iter()
            .any(|x| x.host == e.host && x.port == e.port && x.username == e.username);
        if dup {
            continue;
        }
        if e.id.is_empty() {
            e.id = uuid::Uuid::new_v4().to_string();
        }
        store_data.proxies.push(e);
        added += 1;
    }
    save(&store_data)?;
    Ok(added)
}

// ---- UDP probe (SOCKS5 UDP_ASSOCIATE; RFC 1928 §7) ----

/// Resolve a public STUN server to IPv4 (probe target for the UDP relay).
async fn resolve_stun_ipv4() -> Result<(std::net::Ipv4Addr, u16)> {
    const HOSTS: &[&str] = &[
        "stun.l.google.com:19302",
        "stun1.l.google.com:19302",
        "stun.cloudflare.com:3478",
    ];
    for h in HOSTS {
        if let Ok(addrs) = tokio::net::lookup_host(*h).await {
            for a in addrs {
                if let std::net::IpAddr::V4(v4) = a.ip() {
                    return Ok((v4, a.port()));
                }
            }
        }
    }
    anyhow::bail!("no STUN server resolved to IPv4")
}

/// Can THIS process send UDP at all? Answers the question the relay probe
/// cannot: a VPN or firewall that passes TCP and drops UDP — and some do it
/// per application, so the browser may be allowed where the launcher is not —
/// looks exactly like a proxy without a relay. One STUN request straight out.
pub async fn can_send_udp_directly() -> bool {
    use tokio::net::UdpSocket;
    use tokio::time::{timeout, Duration};
    let Ok((ip, port)) = resolve_stun_ipv4().await else {
        return false;
    };
    let Ok(sock) = UdpSocket::bind("0.0.0.0:0").await else {
        return false;
    };
    let mut req = vec![0x00u8, 0x01, 0x00, 0x00, 0x21, 0x12, 0xA4, 0x42];
    req.extend_from_slice(&uuid::Uuid::new_v4().as_bytes()[..12]);
    if sock.send_to(&req, (ip, port)).await.is_err() {
        return false;
    }
    let mut buf = [0u8; 512];
    matches!(
        timeout(Duration::from_secs(4), sock.recv_from(&mut buf)).await,
        Ok(Ok((n, _))) if n >= 20
    )
}

pub async fn probe_udp(entry: &ProxyEntry) -> Result<u128> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpStream, UdpSocket};
    use tokio::time::{timeout, Duration, Instant};

    if !matches!(entry.kind, ProxyKind::Socks5) {
        anyhow::bail!("UDP probe only supported for SOCKS5");
    }
    let started = Instant::now();
    let mut tcp = timeout(
        Duration::from_secs(8),
        TcpStream::connect((entry.host.trim_matches(['[', ']']), entry.port)),
    )
    .await
    .context("connect timeout")??;

    let auth_method: u8 = if entry.username.is_empty() {
        0x00
    } else {
        0x02
    };
    tcp.write_all(&[0x05, 0x01, auth_method]).await?;
    let mut greet = [0u8; 2];
    tcp.read_exact(&mut greet).await?;
    if greet[1] == 0xFF {
        anyhow::bail!("no acceptable auth method");
    }
    if auth_method == 0x02 {
        let mut buf = vec![0x01u8];
        buf.push(entry.username.len() as u8);
        buf.extend_from_slice(entry.username.as_bytes());
        buf.push(entry.password.len() as u8);
        buf.extend_from_slice(entry.password.as_bytes());
        tcp.write_all(&buf).await?;
        let mut ar = [0u8; 2];
        tcp.read_exact(&mut ar).await?;
        if ar[1] != 0x00 {
            anyhow::bail!("auth failed");
        }
    }
    // UDP_ASSOCIATE: cmd=0x03, ATYP=IPv4, addr=0.0.0.0, port=0
    tcp.write_all(&[0x05, 0x03, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
        .await?;
    let mut hdr = [0u8; 4];
    tcp.read_exact(&mut hdr).await?;
    if hdr[1] != 0x00 {
        anyhow::bail!("UDP_ASSOCIATE refused (rep={:#x})", hdr[1]);
    }
    let bind_addr: SocketAddr = match hdr[3] {
        0x01 => {
            // IPv4
            let mut ip = [0u8; 4];
            tcp.read_exact(&mut ip).await?;
            let mut p = [0u8; 2];
            tcp.read_exact(&mut p).await?;
            let port = u16::from_be_bytes(p);
            let v4 = std::net::Ipv4Addr::from(ip);
            // 0.0.0.0 → fall back to TCP peer (where the relay lives).
            if v4.is_unspecified() {
                let peer = tcp.peer_addr()?;
                SocketAddr::new(peer.ip(), port)
            } else {
                SocketAddr::new(std::net::IpAddr::V4(v4), port)
            }
        }
        0x04 => {
            let mut ip = [0u8; 16];
            tcp.read_exact(&mut ip).await?;
            let mut p = [0u8; 2];
            tcp.read_exact(&mut p).await?;
            SocketAddr::new(
                std::net::IpAddr::V6(std::net::Ipv6Addr::from(ip)),
                u16::from_be_bytes(p),
            )
        }
        _ => anyhow::bail!("unsupported ATYP in UDP reply"),
    };

    // Probe with STUN binding request (DNS-port-53 often blocked, STUN passes).
    let (stun_ip, stun_port) = resolve_stun_ipv4()
        .await
        .context("could not resolve a STUN server to probe UDP with")?;

    // Not connect(): a connected UDP socket accepts datagrams only from the
    // exact address it was pointed at, and a relay is free to answer from
    // another one — RFC 1928 names BND.ADDR as where to SEND, not as where
    // replies come from. Behind a VPN that rewrites source addresses this is
    // the difference between a working relay and a silent timeout.
    let udp = UdpSocket::bind(if bind_addr.is_ipv6() { "[::]:0" } else { "0.0.0.0:0" }).await?;
    let mut pkt: Vec<u8> = Vec::with_capacity(32);
    // SOCKS5 UDP header: RSV(2)=0, FRAG=0, ATYP=IPv4, DST=<stun>, PORT.
    pkt.extend_from_slice(&[0, 0, 0, 0x01]);
    pkt.extend_from_slice(&stun_ip.octets());
    pkt.extend_from_slice(&stun_port.to_be_bytes());
    // STUN Binding Request (RFC 5389): type=0x0001, magic 0x2112A442, 12B txid.
    let mut stun = vec![0x00u8, 0x01, 0x00, 0x00, 0x21, 0x12, 0xA4, 0x42];
    stun.extend_from_slice(&uuid::Uuid::new_v4().as_bytes()[..12]);
    pkt.extend_from_slice(&stun);
    udp.send_to(&pkt, bind_addr)
        .await
        .with_context(|| format!("could not send UDP to the relay at {bind_addr}"))?;

    // A relay bound to this socket's source port answers only this socket, so
    // whatever arrives here is ours; the source is logged rather than trusted.
    let mut buf = vec![0u8; 1500];
    let (n, from) = timeout(Duration::from_secs(6), udp.recv_from(&mut buf))
        .await
        .context(
            "no UDP came back within 6s. Either the proxy does not relay UDP, \
             or this machine cannot send UDP out — a VPN or a firewall that \
             passes TCP and drops UDP looks exactly like a proxy without it",
        )??;
    if from != bind_addr {
        eprintln!("[launcher] UDP relay answered from {from}, associated at {bind_addr}");
    }
    if n < 20 {
        anyhow::bail!("UDP reply too short ({n} bytes)");
    }
    // RFC 1928: dropping TCP control tears down the relay; keep it alive.
    drop(tcp);
    Ok(started.elapsed().as_millis())
}

// ---- Geo lookup ----

#[derive(Debug, Clone, Serialize)]
pub struct GeoInfo {
    pub ip: String,
    pub country: String,
    /// ISO 3166-1 alpha-2.
    pub country_code: String,
    pub region: String,
    pub city: String,
    pub isp: String,
    pub timezone: String,
    pub latitude: f64,
    pub longitude: f64,
    pub provider: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct NetworkCheck {
    pub ip: String,
    pub latency_ms: u128,
    pub country_code: String,
}

/// Read the public IP and the time taken to request it through the selected route.
pub async fn network_check(entry: Option<&ProxyEntry>) -> Result<NetworkCheck> {
    if let Some(entry) = entry {
        anyhow::ensure!(
            !entry.host.trim().is_empty() && entry.port != 0,
            "Invalid proxy host or port"
        );
    }
    // “Direct” means no profile proxy. Keep the authorization-level upstream
    // route: with it enabled, direct traffic exits through the front proxy.
    // A selected profile proxy is appended after that route by ProxyEngine.
    let relay = match crate::licensing::next_upstream_proxy()? {
        Some(route) => Some(crate::proxy_engine::ProxyEngine::start(route, entry.cloned()).await?),
        None => None,
    };
    let http_proxy = relay
        .as_ref()
        .map(|relay| format!("http://{}", relay.address));
    let result = network_check_via(
        entry,
        http_proxy.as_deref(),
        &provider_chain(&preferred_geo_provider()),
    )
    .await;
    match (result, relay.as_ref().and_then(|relay| relay.diagnostic_hint())) {
        (Err(error), Some(hint)) => Err(error.context(hint)),
        (result, _) => result,
    }
}

async fn network_check_via(
    entry: Option<&ProxyEntry>,
    http_proxy: Option<&str>,
    providers: &[String],
) -> Result<NetworkCheck> {
    let mut failures = Vec::new();
    for provider in providers {
        let started = tokio::time::Instant::now();
        // A local relay already includes the selected proxy in its chain.
        let target = if http_proxy.is_some() { None } else { entry };
        match geo_check_one_with_proxy(target, provider, http_proxy).await {
            Ok(info) => {
                if info.ip.parse::<std::net::IpAddr>().is_err() {
                    failures.push(format!("{provider}: IP service returned an invalid IP"));
                    continue;
                }
                return Ok(NetworkCheck {
                    ip: info.ip,
                    latency_ms: started.elapsed().as_millis(),
                    country_code: info.country_code,
                });
            }
            Err(error) => failures.push(format!("{provider}: {error:#}")),
        }
    }
    anyhow::bail!("IP check failed: {}", failures.join("; "))
}

fn preferred_geo_provider() -> String {
    let local = settings::load().ok().and_then(|s| s.geo_checker);
    match local.as_deref() {
        Some("ipwho.is") | None => configured_geo_provider(),
        Some(custom) => custom.to_string(),
    }
}

/// Probe IP/country the world sees when traffic exits the proxy.
pub async fn geo_check(entry: &ProxyEntry, provider_override: Option<String>) -> Result<GeoInfo> {
    geo_check_via(Some(entry), provider_override).await
}

/// Every provider we know, chosen provider first. ip-api is plain HTTP on the
/// free tier, and a proxy that refuses port 80 or rewrites HTTP fails on it
/// alone — the other two are HTTPS, so the chain gets an answer anyway.
fn provider_chain(chosen: &str) -> Vec<String> {
    let all = ["ip-api.com", "ipapi.co", "ipwho.is"];
    let mut out = vec![chosen.to_string()];
    out.extend(all.iter().filter(|p| **p != chosen).map(|p| p.to_string()));
    out
}

pub fn configured_geo_provider() -> String {
    crate::licensing::network_config().geo_provider
}

fn selected_geo_provider(provider_override: Option<String>) -> String {
    provider_override.filter(|value| !value.is_empty()).unwrap_or_else(|| {
        let local = settings::load().ok().and_then(|settings| settings.geo_checker);
        match local.as_deref() {
            Some("ipwho.is") | None => configured_geo_provider(),
            Some(custom) => custom.to_string(),
        }
    })
}

async fn first_geo_success<F>(checks: Vec<F>) -> Result<GeoInfo>
where F: std::future::Future<Output = Result<GeoInfo>> {
    use futures_util::StreamExt;
    let mut pending = futures_util::stream::iter(checks).buffer_unordered(3);
    let mut failures = Vec::new();
    while let Some(result) = pending.next().await {
        match result {
            Ok(info) => return Ok(info),
            Err(error) => failures.push(error.to_string()),
        }
    }
    anyhow::bail!("every geo source failed — {}", failures.join("; "))
}

/// Keep the preferred source first, but give fallbacks a chance within the
/// launcher's five-second budget instead of waiting eight seconds per source.
/// Every request follows exactly the same profile/local relay route.
pub(crate) async fn geo_check_for_launch(entry: Option<&ProxyEntry>, http_proxy: Option<&str>) -> Result<GeoInfo> {
    let entry = if http_proxy.is_some() { None } else { entry };
    let checks = provider_chain(&selected_geo_provider(None)).into_iter().enumerate()
        .map(|(index, provider)| async move {
            tokio::time::sleep(std::time::Duration::from_millis(index as u64 * 300)).await;
            geo_check_one_with_proxy(entry, &provider, http_proxy).await
                .with_context(|| format!("{provider} geo lookup"))
        }).collect();
    first_geo_success(checks).await
}

/// Probe geo through `entry` if Some, else direct. Tries the chosen provider,
/// then the others; the error carries what each one said.
pub async fn geo_check_via(
    entry: Option<&ProxyEntry>,
    provider_override: Option<String>,
) -> Result<GeoInfo> {
    let chosen = selected_geo_provider(provider_override);

    let mut failures = Vec::new();
    for provider in provider_chain(&chosen) {
        match geo_check_one(entry, &provider).await {
            Ok(info) => {
                if !failures.is_empty() {
                    eprintln!(
                        "[launcher] geo: {provider} answered after {} failed: {}",
                        failures.len(),
                        failures.join("; ")
                    );
                }
                return Ok(info);
            }
            Err(e) => failures.push(format!("{provider}: {e}")),
        }
    }
    anyhow::bail!("every geo source failed — {}", failures.join("; "))
}

pub async fn geo_check_through_local_proxy(proxy_url: &str, provider_override: Option<String>) -> Result<GeoInfo> {
    let chosen = provider_override.filter(|value| !value.is_empty()).unwrap_or_else(configured_geo_provider);
    let mut failures = Vec::new();
    for provider in provider_chain(&chosen) {
        match geo_check_one_with_http_proxy(&provider, Some(proxy_url)).await {
            Ok(info) => return Ok(info),
            Err(error) => failures.push(format!("{provider}: {error}")),
        }
    }
    anyhow::bail!("every geo source failed — {}", failures.join("; "))
}

async fn geo_check_one(entry: Option<&ProxyEntry>, provider: &str) -> Result<GeoInfo> {
    geo_check_one_with_proxy(entry, provider, None).await
}

async fn geo_check_one_with_http_proxy(provider: &str, http_proxy: Option<&str>) -> Result<GeoInfo> {
    geo_check_one_with_proxy(None, provider, http_proxy).await
}

fn geo_proxy_url(proxy_url: &str) -> String {
    proxy_url
        .strip_prefix("socks5://")
        .map(|rest| format!("socks5h://{rest}"))
        .unwrap_or_else(|| proxy_url.to_string())
}

async fn geo_check_one_with_proxy(entry: Option<&ProxyEntry>, provider: &str, http_proxy: Option<&str>) -> Result<GeoInfo> {
    let url = match provider {
        "ip-api.com" => "http://ip-api.com/json/?fields=status,message,query,country,countryCode,regionName,city,isp,timezone,lat,lon",
        "ipapi.co" => "https://ipapi.co/json/",
        "ipwho.is" => "https://ipwho.is/",
        _ => "http://ip-api.com/json/?fields=status,message,query,country,countryCode,regionName,city,isp,timezone,lat,lon",
    };

    let mut builder = reqwest::Client::builder().timeout(std::time::Duration::from_secs(8));
    if let Some(entry) = entry {
        let scheme = match entry.kind {
            ProxyKind::Socks5 => "socks5h", // DNS via proxy
            ProxyKind::Http => "http",
            ProxyKind::Https => "https",
        };
        let proxy_url = if entry.username.is_empty() && entry.password.is_empty() {
            format!("{scheme}://{}:{}", entry.host, entry.port)
        } else {
            let user =
                url::form_urlencoded::byte_serialize(entry.username.as_bytes()).collect::<String>();
            let pass =
                url::form_urlencoded::byte_serialize(entry.password.as_bytes()).collect::<String>();
            format!("{scheme}://{user}:{pass}@{}:{}", entry.host, entry.port)
        };
        let proxy = reqwest::Proxy::all(&proxy_url).context("bad proxy URL")?;
        builder = builder.proxy(proxy);
    } else if let Some(proxy_url) = http_proxy {
        let proxy_url = geo_proxy_url(proxy_url);
        builder = builder.proxy(reqwest::Proxy::all(&proxy_url).context("invalid local proxy URL")?);
    } else {
        // Direct check: bypass any system proxy.
        builder = builder.no_proxy();
    }
    let client = builder.build()?;

    let body: serde_json::Value = client.get(url).send().await?.error_for_status()?.json().await?;

    let s = |v: &serde_json::Value, k: &str| {
        v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string()
    };
    let f = |v: &serde_json::Value, k: &str| v.get(k).and_then(|x| x.as_f64()).unwrap_or(0.0);
    // A provider over its quota answers 200 with an error object. Parsed as a
    // success that gave no fields, it fell through as "no location" and the
    // chain stopped trying — the profile then launched on the host's clock.
    if body.get("error").and_then(|v| v.as_bool()) == Some(true)
        || body.get("success").and_then(|v| v.as_bool()) == Some(false)
    {
        let why = body
            .get("reason")
            .or_else(|| body.get("message"))
            .and_then(|v| v.as_str())
            .unwrap_or("refused");
        anyhow::bail!("{provider}: {why}");
    }

    let info = match provider {
        "ip-api.com" => {
            if s(&body, "status") == "fail" {
                anyhow::bail!("ip-api.com: {}", s(&body, "message"));
            }
            GeoInfo {
                ip: s(&body, "query"),
                country: s(&body, "country"),
                country_code: s(&body, "countryCode"),
                region: s(&body, "regionName"),
                city: s(&body, "city"),
                isp: s(&body, "isp"),
                timezone: s(&body, "timezone"),
                latitude: f(&body, "lat"),
                longitude: f(&body, "lon"),
                provider: provider.to_string(),
            }
        }
        "ipapi.co" => GeoInfo {
            ip: s(&body, "ip"),
            country: s(&body, "country_name"),
            country_code: s(&body, "country_code"),
            region: s(&body, "region"),
            city: s(&body, "city"),
            isp: s(&body, "org"),
            timezone: s(&body, "timezone"),
            latitude: f(&body, "latitude"),
            longitude: f(&body, "longitude"),
            provider: provider.to_string(),
        },
        "ipwho.is" => GeoInfo {
            ip: s(&body, "ip"),
            country: s(&body, "country"),
            country_code: s(&body, "country_code"),
            region: s(&body, "region"),
            city: s(&body, "city"),
            isp: body
                .get("connection")
                .and_then(|c| c.get("isp"))
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string(),
            timezone: body
                .get("timezone")
                .and_then(|t| t.get("id"))
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string(),
            latitude: f(&body, "latitude"),
            longitude: f(&body, "longitude"),
            provider: provider.to_string(),
        },
        _ => GeoInfo {
            ip: s(&body, "query"),
            country: s(&body, "country"),
            country_code: s(&body, "countryCode"),
            region: String::new(),
            city: String::new(),
            isp: String::new(),
            timezone: String::new(),
            latitude: 0.0,
            longitude: 0.0,
            provider: provider.to_string(),
        },
    };
    // Every provider names the address it saw. Without one there is nothing to
    // trust in the rest of the object, so the next provider gets a turn.
    if info.ip.trim().is_empty() {
        anyhow::bail!("{provider}: answered without an IP");
    }
    Ok(info)
}

#[cfg(test)]
mod network_check_tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};
    use tokio::time::{timeout, Duration};

    async fn delayed_geo(delay: Duration, successful: bool) -> Result<GeoInfo> {
        tokio::time::sleep(delay).await;
        anyhow::ensure!(successful, "provider unavailable");
        Ok(GeoInfo { ip: "203.0.113.8".into(), country: "Japan".into(), country_code: "JP".into(),
            region: String::new(), city: String::new(), isp: String::new(), timezone: "Asia/Tokyo".into(),
            latitude: 35.0, longitude: 139.0, provider: "fallback".into() })
    }

    #[tokio::test]
    async fn launch_geo_fallback_finishes_while_the_preferred_provider_is_stalled() {
        let result = timeout(Duration::from_secs(1), first_geo_success(vec![
            delayed_geo(Duration::from_secs(30), true),
            delayed_geo(Duration::ZERO, false),
            delayed_geo(Duration::from_millis(1), true),
        ])).await.unwrap().unwrap();
        assert_eq!(result.timezone, "Asia/Tokyo");
        assert_eq!(result.provider, "fallback");
    }

    #[tokio::test]
    async fn launch_geo_failures_are_reported_instead_of_fabricating_location() {
        let result = first_geo_success(vec![
            delayed_geo(Duration::ZERO, false), delayed_geo(Duration::ZERO, false),
        ]).await.unwrap_err();
        assert!(result.to_string().contains("every geo source failed"));
        assert_eq!(result.to_string().matches("provider unavailable").count(), 2);
    }

    #[test]
    fn local_socks_geo_queries_resolve_dns_through_the_proxy() {
        assert_eq!(geo_proxy_url("socks5://127.0.0.1:1234"), "socks5h://127.0.0.1:1234");
        assert_eq!(geo_proxy_url("socks5h://127.0.0.1:1234"), "socks5h://127.0.0.1:1234");
        assert_eq!(geo_proxy_url("http://127.0.0.1:1234"), "http://127.0.0.1:1234");
    }

    #[test]
    fn damaged_proxy_store_is_an_error_instead_of_an_empty_list() {
        assert!(decode_store("{truncated").is_err());
        assert!(decode_store(r#"{"proxies":"invalid"}"#).is_err());
        assert!(decode_store(r#"{"proxies":[]}"#).unwrap().proxies.is_empty());
    }

    #[test]
    fn ipv6_proxy_arguments_are_valid_urls_with_credentials_preserved() {
        let mut proxy = entry("[::1]:1080".parse().unwrap(), ProxyKind::Socks5);
        for host in ["::1", "[::1]"] {
            proxy.host = host.into();
            let value = url::Url::parse(&proxy.to_proxy_server_arg()).unwrap();
            assert_eq!(value.host_str(), Some("[::1]"));
            assert_eq!(value.port(), Some(1080));
            assert_eq!(value.username(), "user");
            assert_eq!(value.password(), Some("p%40ss%3Aword"));
        }
    }

    #[tokio::test]
    async fn ipv6_tcp_probe_connects_to_a_socks_proxy() {
        let listener = TcpListener::bind("[::1]:0").await.unwrap();
        let mut proxy = entry(listener.local_addr().unwrap(), ProxyKind::Socks5);
        proxy.username.clear(); proxy.password.clear();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut hello = [0; 3]; stream.read_exact(&mut hello).await.unwrap();
            assert_eq!(hello, [5, 1, 0]); stream.write_all(&[5, 0]).await.unwrap();
        });
        probe(&proxy).await.unwrap(); server.await.unwrap();
    }

    #[tokio::test]
    async fn https_probe_starts_tls_instead_of_sending_plaintext_credentials() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = entry(listener.local_addr().unwrap(), ProxyKind::Https);
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut first = [0; 3]; stream.read_exact(&mut first).await.unwrap();
            assert_eq!(first[0], 22, "The first bytes must be a TLS handshake, never CONNECT or authentication");
            assert_eq!(first[1], 3);
        });
        assert!(timeout(Duration::from_secs(10), probe(&proxy)).await.unwrap().is_err());
        server.await.unwrap();
    }

    #[tokio::test]
    #[ignore = "Requires access to a public IP service"]
    async fn live_direct_ip_request() {
        // No personal proxy: use the license-level upstream when enabled,
        // otherwise use the host network.
        let result = network_check(None).await.unwrap();
        assert!(result.ip.parse::<std::net::IpAddr>().is_ok());
        println!("Live IP request succeeded: {} ms", result.latency_ms);
    }

    fn entry(address: SocketAddr, kind: ProxyKind) -> ProxyEntry {
        ProxyEntry {
            id: String::new(),
            name: String::new(),
            kind,
            host: address.ip().to_string(),
            port: address.port(),
            username: "user".into(),
            password: "p@ss:word".into(),
            country: String::new(),
            notes: String::new(),
        }
    }

    async fn header(socket: &mut TcpStream) -> String {
        timeout(Duration::from_secs(3), async {
            let mut bytes = Vec::new();
            while !bytes.ends_with(b"\r\n\r\n") {
                assert!(bytes.len() < 8192);
                bytes.push(socket.read_u8().await.unwrap());
            }
            String::from_utf8(bytes).unwrap()
        })
        .await
        .unwrap()
    }

    async fn reply(socket: &mut TcpStream, status: u16, body: &str) {
        socket.write_all(format!("HTTP/1.1 {status} Result\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
    }

    #[tokio::test]
    async fn http_proxy_reports_exit_ip_and_request_time_with_authentication() {
        use base64::Engine;
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = entry(server.local_addr().unwrap(), ProxyKind::Http);
        let task = tokio::spawn(async move {
            let (mut socket, _) = server.accept().await.unwrap();
            let request = header(&mut socket).await;
            assert!(request.starts_with("GET http://ip-api.com/"));
            let auth = base64::engine::general_purpose::STANDARD.encode("user:p@ss:word");
            assert!(request.to_ascii_lowercase().contains(&format!(
                "proxy-authorization: basic {}",
                auth.to_ascii_lowercase()
            )));
            tokio::time::sleep(Duration::from_millis(30)).await;
            reply(
                &mut socket,
                200,
                r#"{"status":"success","query":"203.0.113.42","countryCode":"US"}"#,
            )
            .await;
        });
        let result = network_check_via(Some(&proxy), None, &["ip-api.com".into()])
            .await
            .unwrap();
        assert_eq!(result.ip, "203.0.113.42");
        assert_eq!(result.country_code, "US");
        assert!(result.latency_ms >= 30);
        task.await.unwrap();
    }

    #[tokio::test]
    async fn socks5_proxy_uses_remote_dns_and_password_authentication() {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = entry(server.local_addr().unwrap(), ProxyKind::Socks5);
        let task = tokio::spawn(async move {
            let (mut socket, _) = server.accept().await.unwrap();
            assert_eq!(socket.read_u8().await.unwrap(), 5);
            let mut methods = vec![0; socket.read_u8().await.unwrap() as usize];
            socket.read_exact(&mut methods).await.unwrap();
            assert!(methods.contains(&2));
            socket.write_all(&[5, 2]).await.unwrap();
            assert_eq!(socket.read_u8().await.unwrap(), 1);
            let mut user = vec![0; socket.read_u8().await.unwrap() as usize];
            socket.read_exact(&mut user).await.unwrap();
            let mut password = vec![0; socket.read_u8().await.unwrap() as usize];
            socket.read_exact(&mut password).await.unwrap();
            assert_eq!(user, b"user");
            assert_eq!(password, b"p@ss:word");
            socket.write_all(&[1, 0]).await.unwrap();
            let mut connect = [0; 4];
            socket.read_exact(&mut connect).await.unwrap();
            assert_eq!(connect, [5, 1, 0, 3]);
            let mut host = vec![0; socket.read_u8().await.unwrap() as usize];
            socket.read_exact(&mut host).await.unwrap();
            assert_eq!(host, b"ip-api.com");
            assert_eq!(socket.read_u16().await.unwrap(), 80);
            socket
                .write_all(&[5, 0, 0, 1, 127, 0, 0, 1, 0, 0])
                .await
                .unwrap();
            assert!(header(&mut socket).await.starts_with("GET /json/"));
            reply(&mut socket, 200, r#"{"query":"2001:db8::42"}"#).await;
        });
        let result = timeout(
            Duration::from_secs(4),
            network_check_via(Some(&proxy), None, &["ip-api.com".into()]),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(result.ip, "2001:db8::42");
        task.await.unwrap();
    }

    #[tokio::test]
    async fn local_chain_covers_https_and_fallback_latency_excludes_failed_attempt() {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let local_proxy = format!("http://{}", server.local_addr().unwrap());
        let task = tokio::spawn(async move {
            let (mut socket, _) = server.accept().await.unwrap();
            assert!(header(&mut socket)
                .await
                .starts_with("CONNECT ipapi.co:443"));
            tokio::time::sleep(Duration::from_millis(300)).await;
            reply(&mut socket, 502, "{}").await;
            let (mut socket, _) = server.accept().await.unwrap();
            assert!(header(&mut socket)
                .await
                .starts_with("GET http://ip-api.com/"));
            reply(&mut socket, 200, r#"{"query":"198.51.100.7"}"#).await;
        });
        let unreachable = entry("127.0.0.1:1".parse().unwrap(), ProxyKind::Socks5);
        let result = timeout(
            Duration::from_secs(5),
            network_check_via(
                Some(&unreachable),
                Some(&local_proxy),
                &["ipapi.co".into(), "ip-api.com".into()],
            ),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(result.ip, "198.51.100.7");
        assert!(result.latency_ms < 250);
        task.await.unwrap();
    }

    #[tokio::test]
    async fn error_status_and_invalid_ip_are_never_successful_checks() {
        for (status, body) in [
            (407, r#"{"query":"203.0.113.1"}"#),
            (200, r#"{"query":"invalid"}"#),
        ] {
            let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let proxy = entry(server.local_addr().unwrap(), ProxyKind::Http);
            let task = tokio::spawn(async move {
                let (mut socket, _) = server.accept().await.unwrap();
                header(&mut socket).await;
                reply(&mut socket, status, body).await;
            });
            assert!(
                network_check_via(Some(&proxy), None, &["ip-api.com".into()])
                    .await
                    .is_err()
            );
            task.await.unwrap();
        }
    }
}

/// Map ISO-3166 alpha-2 to BCP-47 locale (coarse).
pub fn country_to_locale(cc: &str) -> &'static str {
    match cc.to_ascii_uppercase().as_str() {
        "US" => "en-US",
        "GB" | "UK" => "en-GB",
        "CA" => "en-CA",
        "AU" => "en-AU",
        "NZ" => "en-NZ",
        "IE" => "en-IE",
        "ZA" => "en-ZA",
        "IN" => "en-IN",
        "DE" => "de-DE",
        "AT" => "de-AT",
        "CH" => "de-CH",
        "FR" => "fr-FR",
        "BE" => "fr-BE",
        "ES" => "es-ES",
        "MX" => "es-MX",
        "AR" => "es-AR",
        "CO" => "es-CO",
        "CL" => "es-CL",
        "IT" => "it-IT",
        "NL" => "nl-NL",
        "PL" => "pl-PL",
        "BR" => "pt-BR",
        "PT" => "pt-PT",
        "RO" => "ro-RO",
        "RU" => "ru-RU",
        "BY" => "be-BY",
        "UA" => "uk-UA",
        "TR" => "tr-TR",
        "GR" => "el-GR",
        "CZ" => "cs-CZ",
        "SK" => "sk-SK",
        "HU" => "hu-HU",
        "SE" => "sv-SE",
        "FI" => "fi-FI",
        "NO" => "nb-NO",
        "DK" => "da-DK",
        "BG" => "bg-BG",
        "HR" => "hr-HR",
        "SI" => "sl-SI",
        "RS" => "sr-RS",
        "IL" => "he-IL",
        "SA" | "AE" | "EG" => "ar-SA",
        "ID" => "id-ID",
        "MY" => "ms-MY",
        "PH" => "fil-PH",
        "VN" => "vi-VN",
        "TH" => "th-TH",
        "CN" => "zh-CN",
        "HK" => "zh-HK",
        "TW" => "zh-TW",
        "JP" => "ja-JP",
        "KR" => "ko-KR",
        _ => "en-US",
    }
}

// ---- Test history ----

/// One observation of a proxy's exit state; same-IP consecutive entries collapse.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TestSnapshot {
    pub first_seen: String,
    pub last_seen: String,
    pub ip: String,
    pub country_code: String,
    pub country: String,
    pub region: String,
    pub city: String,
    pub isp: String,
    pub timezone: String,
    pub latitude: f64,
    pub longitude: f64,
    pub tcp_ms: Option<u128>,
    pub udp_ms: Option<u128>,
    pub udp_error: Option<String>,
    /// Why there is no geo on this snapshot. Without it a failed probe reads
    /// as "no country", and the profile quietly launches on the host's clock.
    #[serde(default)]
    pub geo_error: Option<String>,
    pub provider: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct HistoryStore {
    #[serde(default)]
    by_proxy: HashMap<String, Vec<TestSnapshot>>,
}

fn history_path() -> Result<PathBuf> {
    Ok(store::config_root()?.join("proxies-history.json"))
}

fn load_history() -> Result<HistoryStore> {
    let path = history_path()?;
    if !path.exists() {
        return Ok(HistoryStore::default());
    }
    let body = fs::read_to_string(&path)?;
    Ok(serde_json::from_str(&body).unwrap_or_default())
}

fn save_history(s: &HistoryStore) -> Result<()> {
    let body = serde_json::to_string_pretty(s)?;
    fs::write(history_path()?, body)?;
    Ok(())
}

/// Persist a test result; same-IP entries collapse, capped at 50 per proxy.
fn record_test(proxy_id: &str, mut snap: TestSnapshot) -> Result<TestSnapshot> {
    if proxy_id.is_empty() {
        if snap.first_seen.is_empty() {
            snap.first_seen = snap.last_seen.clone();
        }
        return Ok(snap);
    }
    let mut hs = load_history()?;
    let entries = hs.by_proxy.entry(proxy_id.into()).or_default();
    if let Some(last) = entries.last_mut() {
        if !snap.ip.is_empty() && last.ip == snap.ip {
            last.last_seen = snap.last_seen.clone();
            last.tcp_ms = snap.tcp_ms;
            last.udp_ms = snap.udp_ms;
            last.udp_error = snap.udp_error.clone();
            let out = last.clone();
            save_history(&hs)?;
            return Ok(out);
        }
    }
    if snap.first_seen.is_empty() {
        snap.first_seen = snap.last_seen.clone();
    }
    entries.push(snap.clone());
    if entries.len() > 50 {
        let drop = entries.len() - 50;
        entries.drain(..drop);
    }
    save_history(&hs)?;
    Ok(snap)
}

pub fn history(proxy_id: &str) -> Result<Vec<TestSnapshot>> {
    let hs = load_history()?;
    Ok(hs.by_proxy.get(proxy_id).cloned().unwrap_or_default())
}

pub fn latest_test(proxy_id: &str) -> Option<TestSnapshot> {
    load_history()
        .ok()
        .and_then(|hs| hs.by_proxy.get(proxy_id).and_then(|v| v.last().cloned()))
}

fn unix_now() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let s = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("@{s}")
}

/// Run TCP + UDP + geo, persist into history, auto-fill country tag.
pub async fn full_test(entry: &ProxyEntry) -> Result<TestSnapshot> {
    let now = unix_now();

    let tcp_res = probe(entry).await;
    let udp_res = if matches!(entry.kind, ProxyKind::Socks5) {
        Some(probe_udp(entry).await)
    } else {
        None
    };
    let geo_res = geo_check(entry, None).await;

    // TCP failure → zero geo so snapshot reads "Failed, no IP".
    let tcp_failed = tcp_res.is_err();
    let geo_error = match (&geo_res, tcp_failed) {
        (_, true) => tcp_res
            .as_ref()
            .err()
            .map(|e| format!("proxy unreachable: {e}")),
        (Err(e), false) => Some(e.to_string()),
        (Ok(_), false) => None,
    };
    let (ip, country_code, country, region, city, isp, tz, lat, lng, provider) =
        match (&geo_res, tcp_failed) {
            (Ok(g), false) => (
                g.ip.clone(),
                g.country_code.clone(),
                g.country.clone(),
                g.region.clone(),
                g.city.clone(),
                g.isp.clone(),
                g.timezone.clone(),
                g.latitude,
                g.longitude,
                g.provider.clone(),
            ),
            _ => (
                String::new(),
                String::new(),
                String::new(),
                String::new(),
                String::new(),
                String::new(),
                String::new(),
                0.0,
                0.0,
                String::new(),
            ),
        };

    let snap = TestSnapshot {
        first_seen: String::new(),
        last_seen: now,
        ip,
        country_code,
        country,
        region,
        city,
        isp,
        timezone: tz,
        latitude: lat,
        longitude: lng,
        tcp_ms: tcp_res.ok(),
        udp_ms: udp_res.as_ref().and_then(|r| r.as_ref().ok().copied()),
        udp_error: udp_res
            .as_ref()
            .and_then(|r| r.as_ref().err().map(|e| e.to_string())),
        geo_error,
        provider,
    };

    let recorded = record_test(&entry.id, snap)?;

    // Backfill empty country tag on the stored entry.
    if !recorded.country_code.is_empty() {
        let mut store_data = load()?;
        if let Some(p) = store_data.proxies.iter_mut().find(|p| p.id == entry.id) {
            if p.country.is_empty() || p.country == "—" {
                p.country = recorded.country_code.clone();
                save(&store_data)?;
            }
        }
    }

    Ok(recorded)
}

/// Fallback country → IANA timezone for providers that omit timezone.
pub fn country_to_timezone(cc: &str) -> &'static str {
    match cc.to_ascii_uppercase().as_str() {
        "US" => "America/New_York",
        "CA" => "America/Toronto",
        "GB" | "UK" => "Europe/London",
        "DE" => "Europe/Berlin",
        "FR" => "Europe/Paris",
        "ES" => "Europe/Madrid",
        "IT" => "Europe/Rome",
        "NL" => "Europe/Amsterdam",
        "PL" => "Europe/Warsaw",
        "PT" => "Europe/Lisbon",
        "RO" => "Europe/Bucharest",
        "RU" => "Europe/Moscow",
        "UA" => "Europe/Kyiv",
        "TR" => "Europe/Istanbul",
        "GR" => "Europe/Athens",
        "CZ" => "Europe/Prague",
        "HU" => "Europe/Budapest",
        "SE" => "Europe/Stockholm",
        "FI" => "Europe/Helsinki",
        "NO" => "Europe/Oslo",
        "DK" => "Europe/Copenhagen",
        "CH" => "Europe/Zurich",
        "AT" => "Europe/Vienna",
        "BR" => "America/Sao_Paulo",
        "AR" => "America/Argentina/Buenos_Aires",
        "MX" => "America/Mexico_City",
        "AU" => "Australia/Sydney",
        "NZ" => "Pacific/Auckland",
        "IN" => "Asia/Kolkata",
        "ID" => "Asia/Jakarta",
        "MY" => "Asia/Kuala_Lumpur",
        "SG" => "Asia/Singapore",
        "TH" => "Asia/Bangkok",
        "VN" => "Asia/Ho_Chi_Minh",
        "CN" => "Asia/Shanghai",
        "HK" => "Asia/Hong_Kong",
        "TW" => "Asia/Taipei",
        "JP" => "Asia/Tokyo",
        "KR" => "Asia/Seoul",
        "IL" => "Asia/Jerusalem",
        "SA" => "Asia/Riyadh",
        "AE" => "Asia/Dubai",
        _ => "UTC",
    }
}
