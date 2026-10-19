use crate::proxy::{ProxyEntry, ProxyKind};
use anyhow::{anyhow, bail, ensure, Context, Result};
use std::net::SocketAddr;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use url::Url;

pub struct ChainProxy {
    pub address: SocketAddr,
    shutdown: Option<oneshot::Sender<()>>,
}

impl ChainProxy {
    pub async fn start(upstream: String, target: Option<ProxyEntry>) -> Result<Self> {
        let upstream = Url::parse(&upstream).context("invalid upstream proxy URL")?;
        validate_proxy_url(&upstream)?;
        if target
            .as_ref()
            .is_some_and(|proxy| matches!(proxy.kind, ProxyKind::Https))
        {
            bail!("前置代理链暂不支持 HTTPS 类型的 profile 代理，请使用 SOCKS5 或 HTTP 代理");
        }
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let address = listener.local_addr()?;
        let (shutdown, mut stop) = oneshot::channel();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut stop => break,
                    accepted = listener.accept() => match accepted {
                        Ok((stream, _)) => {
                            let upstream = upstream.clone();
                            let target = target.clone();
                            tokio::spawn(async move {
                                if let Err(error) = serve_client(stream, &upstream, target.as_ref()).await {
                                    eprintln!("[proxy-chain] request failed: {error:#}");
                                }
                            });
                        }
                        Err(error) => eprintln!("[proxy-chain] accept failed: {error}"),
                    }
                }
            }
        });
        Ok(Self {
            address,
            shutdown: Some(shutdown),
        })
    }

    pub fn into_shutdown(mut self) -> oneshot::Sender<()> {
        self.shutdown
            .take()
            .expect("proxy shutdown sender is present")
    }
}

fn validate_proxy_url(url: &Url) -> Result<()> {
    ensure!(
        matches!(url.scheme(), "socks5" | "socks5h" | "http"),
        "前置代理仅支持 socks5、socks5h 或 http"
    );
    ensure!(
        url.host_str().is_some() && url.port_or_known_default().is_some(),
        "前置代理必须包含主机和端口"
    );
    ensure!(
        matches!(url.path(), "" | "/") && url.query().is_none() && url.fragment().is_none(),
        "前置代理地址不能包含路径、查询或片段"
    );
    Ok(())
}

async fn serve_client(
    mut client: TcpStream,
    upstream: &Url,
    target: Option<&ProxyEntry>,
) -> Result<()> {
    let header = read_header(&mut client, 16 * 1024).await?;
    let text = std::str::from_utf8(&header).context("proxy request headers are not UTF-8")?;
    let mut lines = text.split("\r\n");
    let request = lines.next().ok_or_else(|| anyhow!("empty proxy request"))?;
    let mut parts = request.split_whitespace();
    let method = parts.next().unwrap_or("");
    let destination = parts.next().unwrap_or("");
    let version = parts
        .next()
        .ok_or_else(|| anyhow!("invalid proxy request line"))?;
    let (host, port, origin_form) = if method.eq_ignore_ascii_case("CONNECT") {
        let (host, port) = parse_authority(destination, 443)?;
        (host, port, None)
    } else {
        let url = Url::parse(destination).context("expected an absolute HTTP URL")?;
        ensure!(
            url.scheme() == "http",
            "HTTP proxy request has an unsupported URL scheme"
        );
        let host = url
            .host_str()
            .ok_or_else(|| anyhow!("proxy destination has no host"))?
            .to_string();
        let port = url.port_or_known_default().unwrap_or(80);
        let path = if url.path().is_empty() {
            "/"
        } else {
            url.path()
        };
        let origin = format!(
            "{path}{}",
            url.query().map(|q| format!("?{q}")).unwrap_or_default()
        );
        (host, port, Some(origin))
    };

    // An HTTP proxy expects absolute-form requests for plain HTTP. Do not first
    // open a CONNECT tunnel here: it is both unnecessary and can fail even
    // though normal HTTP forwarding through the proxy would work.
    if !method.eq_ignore_ascii_case("CONNECT") && target.is_none() && upstream.scheme() == "http" {
        let mut direct = format!("{method} {destination} {version}\r\n");
        for line in lines {
            if line.is_empty() {
                continue;
            }
            let lowered = line.to_ascii_lowercase();
            if lowered.starts_with("proxy-") {
                continue;
            }
            direct.push_str(line);
            direct.push_str("\r\n");
        }
        let (username, password) = upstream_credentials(upstream);
        if !username.is_empty() || !password.is_empty() {
            let credentials =
                base64::engine::general_purpose::STANDARD.encode(format!("{username}:{password}"));
            direct.push_str(&format!("Proxy-Authorization: Basic {credentials}\r\n"));
        }
        direct.push_str("Connection: keep-alive\r\n\r\n");
        let mut forward = TcpStream::connect((
            upstream.host_str().unwrap(),
            upstream.port_or_known_default().unwrap(),
        ))
        .await?;
        forward.write_all(direct.as_bytes()).await?;
        tokio::io::copy_bidirectional(&mut client, &mut forward).await?;
        return Ok(());
    }

    let mut remote = connect_through_upstream(upstream, target, &host, port).await?;
    if method.eq_ignore_ascii_case("CONNECT") {
        client
            .write_all(b"HTTP/1.1 200 Connection Established\r\nProxy-Agent: niuniu\r\n\r\n")
            .await?;
    } else {
        let mut forwarded = format!("{method} {} {version}\r\n", origin_form.unwrap_or_default());
        for line in lines {
            let lowered = line.to_ascii_lowercase();
            if line.is_empty()
                || lowered.starts_with("proxy-connection:")
                || lowered.starts_with("proxy-authorization:")
            {
                continue;
            }
            forwarded.push_str(line);
            forwarded.push_str("\r\n");
        }
        forwarded.push_str("Connection: keep-alive\r\n\r\n");
        remote.write_all(forwarded.as_bytes()).await?;
    }
    tokio::io::copy_bidirectional(&mut client, &mut remote).await?;
    Ok(())
}

fn upstream_credentials(url: &Url) -> (String, String) {
    let decode = |value: &str| {
        url::form_urlencoded::parse(format!("v={value}").as_bytes())
            .next()
            .map(|(_, value)| value.into_owned())
            .unwrap_or_default()
    };
    (decode(url.username()), decode(url.password().unwrap_or("")))
}

async fn read_header(stream: &mut TcpStream, max: usize) -> Result<Vec<u8>> {
    let mut out = Vec::with_capacity(512);
    while out.len() < max {
        let byte = stream
            .read_u8()
            .await
            .context("proxy client closed before request headers")?;
        out.push(byte);
        if out.ends_with(b"\r\n\r\n") {
            return Ok(out);
        }
    }
    bail!("proxy request headers exceed limit")
}

fn parse_authority(value: &str, default_port: u16) -> Result<(String, u16)> {
    if let Ok(url) = Url::parse(&format!("tcp://{value}")) {
        let host = url
            .host_str()
            .ok_or_else(|| anyhow!("missing destination host"))?
            .to_string();
        return Ok((host, url.port().unwrap_or(default_port)));
    }
    bail!("invalid destination authority")
}

async fn connect_through_upstream(
    upstream: &Url,
    target: Option<&ProxyEntry>,
    host: &str,
    port: u16,
) -> Result<TcpStream> {
    let (hop_host, hop_port) = match target {
        Some(proxy) => (proxy.host.as_str(), proxy.port),
        None => (host, port),
    };
    let stream = match upstream.scheme() {
        "socks5" | "socks5h" => {
            let mut stream = TcpStream::connect((
                upstream.host_str().unwrap(),
                upstream.port_or_known_default().unwrap(),
            ))
            .await?;
            let (username, password) = upstream_credentials(upstream);
            socks5_connect(&mut stream, &username, &password, hop_host, hop_port).await?;
            stream
        }
        "http" => {
            let mut stream = TcpStream::connect((
                upstream.host_str().unwrap(),
                upstream.port_or_known_default().unwrap(),
            ))
            .await?;
            let (username, password) = upstream_credentials(upstream);
            http_connect(&mut stream, hop_host, hop_port, &username, &password).await?;
            stream
        }
        _ => bail!("unsupported upstream proxy scheme"),
    };
    let Some(target) = target else {
        return Ok(stream);
    };
    match target.kind {
        ProxyKind::Socks5 => {
            let mut stream = stream;
            socks5_connect(&mut stream, &target.username, &target.password, host, port).await?;
            Ok(stream)
        }
        ProxyKind::Http => {
            let mut stream = stream;
            http_connect(&mut stream, host, port, &target.username, &target.password).await?;
            Ok(stream)
        }
        ProxyKind::Https => bail!("HTTPS profile proxy is not supported in chained mode"),
    }
}

async fn http_connect(
    stream: &mut TcpStream,
    host: &str,
    port: u16,
    username: &str,
    password: &str,
) -> Result<()> {
    let authority = if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    };
    let auth = if username.is_empty() && password.is_empty() {
        String::new()
    } else {
        let value =
            base64::engine::general_purpose::STANDARD.encode(format!("{username}:{password}"));
        format!("Proxy-Authorization: Basic {value}\r\n")
    };
    stream.write_all(format!("CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\n{auth}Proxy-Connection: Keep-Alive\r\n\r\n").as_bytes()).await?;
    let response = read_header(stream, 16 * 1024).await?;
    let first = std::str::from_utf8(&response)?.lines().next().unwrap_or("");
    ensure!(
        first.split_whitespace().nth(1) == Some("200"),
        "HTTP proxy refused CONNECT"
    );
    Ok(())
}

async fn socks5_connect(
    stream: &mut TcpStream,
    username: &str,
    password: &str,
    host: &str,
    port: u16,
) -> Result<()> {
    let authenticated = !username.is_empty() || !password.is_empty();
    if authenticated {
        ensure!(
            username.len() <= 255 && password.len() <= 255,
            "SOCKS5 credentials exceed protocol limit"
        );
    }
    if authenticated {
        stream.write_all(&[5, 2, 0, 2]).await?;
    } else {
        stream.write_all(&[5, 1, 0]).await?;
    }
    let mut method = [0u8; 2];
    stream.read_exact(&mut method).await?;
    ensure!(
        method[0] == 5 && method[1] != 0xff,
        "SOCKS5 proxy rejected authentication methods"
    );
    if method[1] == 2 {
        let mut auth = vec![1, username.len() as u8];
        auth.extend_from_slice(username.as_bytes());
        auth.push(password.len() as u8);
        auth.extend_from_slice(password.as_bytes());
        stream.write_all(&auth).await?;
        let mut reply = [0u8; 2];
        stream.read_exact(&mut reply).await?;
        ensure!(reply == [1, 0], "SOCKS5 proxy authentication failed");
    } else {
        ensure!(
            method[1] == 0 && !authenticated,
            "SOCKS5 proxy selected an unsupported method"
        );
    }
    let mut request = vec![5, 1, 0];
    if let Ok(ip) = host.parse::<std::net::Ipv4Addr>() {
        request.push(1);
        request.extend_from_slice(&ip.octets());
    } else if let Ok(ip) = host.parse::<std::net::Ipv6Addr>() {
        request.push(4);
        request.extend_from_slice(&ip.octets());
    } else {
        ensure!(
            host.len() <= 255,
            "destination hostname exceeds SOCKS5 limit"
        );
        request.push(3);
        request.push(host.len() as u8);
        request.extend_from_slice(host.as_bytes());
    }
    request.extend_from_slice(&port.to_be_bytes());
    stream.write_all(&request).await?;
    let mut header = [0u8; 4];
    stream.read_exact(&mut header).await?;
    ensure!(
        header[0] == 5 && header[1] == 0,
        "SOCKS5 proxy could not connect to destination"
    );
    let address_len = match header[3] {
        1 => 4,
        4 => 16,
        3 => {
            let mut n = [0];
            stream.read_exact(&mut n).await?;
            n[0] as usize
        }
        _ => bail!("invalid SOCKS5 response"),
    };
    let mut rest = vec![0u8; address_len + 2];
    stream.read_exact(&mut rest).await?;
    Ok(())
}

use base64::Engine;

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::time::{timeout, Duration};

    #[tokio::test]
    async fn unbound_profile_connects_https_and_plain_http_via_socks_upstream() {
        for connect in [false, true] {
            let upstream = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = upstream.local_addr().unwrap();
            let hop = tokio::spawn(async move {
                let (mut socket, _) = upstream.accept().await.unwrap();
                let mut greeting = [0; 3];
                socket.read_exact(&mut greeting).await.unwrap();
                assert_eq!(greeting, [5, 1, 0]);
                socket.write_all(&[5, 0]).await.unwrap();
                let mut request = [0; 5];
                socket.read_exact(&mut request).await.unwrap();
                assert_eq!(&request[..4], &[5, 1, 0, 3]);
                let mut destination = vec![0; request[4] as usize];
                socket.read_exact(&mut destination).await.unwrap();
                assert_eq!(destination, b"cannot-resolve-locally.invalid");
                assert_eq!(socket.read_u16().await.unwrap(), if connect { 443 } else { 80 });
                socket.write_all(&[5, 0, 0, 1, 127, 0, 0, 1, 0, 0]).await.unwrap();
                if connect {
                    let mut payload = [0; 4];
                    socket.read_exact(&mut payload).await.unwrap();
                    assert_eq!(&payload, b"ping");
                    socket.write_all(b"pong").await.unwrap();
                } else {
                    let header = read_header(&mut socket, 16384).await.unwrap();
                    assert!(header.starts_with(b"GET /check?q=1 HTTP/1.1\r\n"));
                    socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\npong").await.unwrap();
                }
            });
            let chain = ChainProxy::start(format!("socks5h://{address}"), None).await.unwrap();
            let mut client = TcpStream::connect(chain.address).await.unwrap();
            if connect {
                client.write_all(b"CONNECT cannot-resolve-locally.invalid:443 HTTP/1.1\r\nHost: cannot-resolve-locally.invalid\r\n\r\n").await.unwrap();
                let response = timeout(Duration::from_secs(2), read_header(&mut client, 16384)).await.unwrap().unwrap();
                assert!(response.starts_with(b"HTTP/1.1 200"));
                client.write_all(b"ping").await.unwrap();
            } else {
                client.write_all(b"GET http://cannot-resolve-locally.invalid/check?q=1 HTTP/1.1\r\nHost: cannot-resolve-locally.invalid\r\n\r\n").await.unwrap();
            }
            client.shutdown().await.unwrap();
            let mut reply = Vec::new();
            timeout(Duration::from_secs(2), client.read_to_end(&mut reply)).await.unwrap().unwrap();
            assert!(reply.ends_with(b"pong"));
            hop.await.unwrap();
            let _ = chain.into_shutdown().send(());
        }
    }

    #[tokio::test]
    async fn upstream_failure_never_falls_back_to_direct_destination() {
        let destination = TcpListener::bind("127.0.0.1:0").await.unwrap();
        // A recently closed port is unreliable on Windows because the TCP
        // stack may keep the socket reserved. Reject the handshake directly.
        let upstream = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_addr = upstream.local_addr().unwrap();
        let reject = tokio::spawn(async move {
            let (socket, _) = upstream.accept().await.unwrap();
            drop(socket);
        });
        let chain = ChainProxy::start(format!("socks5h://{upstream_addr}"), None).await.unwrap();
        let mut client = TcpStream::connect(chain.address).await.unwrap();
        client.write_all(format!("CONNECT {} HTTP/1.1\r\nHost: example.test\r\n\r\n", destination.local_addr().unwrap()).as_bytes()).await.unwrap();
        let mut first = [0; 1];
        let result = timeout(Duration::from_secs(5), client.read(&mut first)).await.unwrap();
        assert!(!matches!(result, Ok(1)), "The failed route must not establish a CONNECT tunnel");
        reject.await.unwrap();
        assert!(timeout(Duration::from_millis(100), destination.accept()).await.is_err(), "Direct destination must never be contacted");
        let _ = chain.into_shutdown().send(());
    }

    #[tokio::test]
    async fn plain_http_uses_absolute_form_and_upstream_credentials() {
        let upstream = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_addr = upstream.local_addr().unwrap();
        let (captured_tx, captured_rx) = oneshot::channel();
        tokio::spawn(async move {
            let (mut socket, _) = upstream.accept().await.unwrap();
            let request = read_header(&mut socket, 16 * 1024).await.unwrap();
            let _ = captured_tx.send(String::from_utf8(request).unwrap());
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
                .await
                .unwrap();
        });

        let chain = ChainProxy::start(format!("http://user:pass@{upstream_addr}"), None)
            .await
            .unwrap();
        let mut client = TcpStream::connect(chain.address).await.unwrap();
        client.write_all(b"GET http://example.test/path?q=1 HTTP/1.1\r\nHost: example.test\r\nProxy-Authorization: Basic attacker\r\n\r\n").await.unwrap();
        client.shutdown().await.unwrap();
        let mut response = Vec::new();
        timeout(Duration::from_secs(2), client.read_to_end(&mut response))
            .await
            .unwrap()
            .unwrap();
        let forwarded = timeout(Duration::from_secs(2), captured_rx)
            .await
            .unwrap()
            .unwrap();
        assert!(forwarded.starts_with("GET http://example.test/path?q=1 HTTP/1.1\r\n"));
        assert!(forwarded.contains("Proxy-Authorization: Basic dXNlcjpwYXNz\r\n"));
        assert!(!forwarded.contains("attacker"));
        assert!(String::from_utf8(response).unwrap().ends_with("ok"));
        let _ = chain.into_shutdown().send(());
    }
}
