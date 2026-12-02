//! License-service traffic only. Browser/profile proxies are never changed.
use anyhow::Result;
use std::time::Duration;

pub(super) struct Transport {
    client: reqwest::Client,
    timeout: Duration,
}

impl Transport {
    pub(super) fn new(timeout: Duration) -> Result<Self> {
        // Build per operation: system/environment proxy settings may change while
        // the app stays open. A process-wide client would retain the old route.
        Ok(Self { client: Self::builder(timeout).build()?, timeout })
    }

    fn builder(timeout: Duration) -> reqwest::ClientBuilder {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(3).min(timeout / 2))
            .timeout(timeout)
            .redirect(reqwest::redirect::Policy::none())
    }

    pub(super) async fn post(
        &self, url: String, body: &serde_json::Value, trigger: &str,
    ) -> Result<reqwest::Response> {
        self.send(self.client.post(url).header("X-License-Trigger", trigger).json(body).build()?).await
    }

    pub(super) async fn get(&self, url: String) -> Result<reqwest::Response> {
        self.send(self.client.get(url).build()?).await
    }

    async fn send(&self, request: reqwest::Request) -> Result<reqwest::Response> {
        let retry = request.try_clone();
        match self.client.execute(request).await {
            Ok(response) => Ok(response),
            // A proxy can reject CONNECT/SOCKS negotiation before any license
            // request is sent. Retry only connection-establishment failures.
            // Never replay a POST after a read timeout, HTTP error or bad reply.
            Err(error) if error.is_connect() && retry.is_some() => {
                let direct = Self::builder(self.timeout).no_proxy().build()?;
                let response = direct.execute(retry.unwrap()).await
                    .map_err(|_| super::service_unavailable())?;
                eprintln!("[license] connection route failed; license-service-only direct fallback connected");
                Ok(response)
            }
            // Do not include URLs, activation credentials or proxy credentials.
            Err(_) => Err(super::service_unavailable()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, atomic::{AtomicUsize, Ordering}};

    fn service(status: u16, delay: Duration) -> (String, Arc<AtomicUsize>, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let hits = Arc::new(AtomicUsize::new(0));
        let count = hits.clone();
        let thread = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            let mut request = vec![];
            let mut byte = [0];
            while socket.read_exact(&mut byte).is_ok() {
                request.push(byte[0]);
                if request.ends_with(b"\r\n\r\n") { break; }
            }
            let headers = String::from_utf8_lossy(&request).to_lowercase();
            let length: usize = headers.lines().find_map(|line| line.strip_prefix("content-length:"))
                .map(|value| value.trim().parse().unwrap()).unwrap_or(0);
            let mut body = vec![0; length];
            socket.read_exact(&mut body).unwrap();
            if headers.starts_with("post ") {
                assert!(headers.contains("x-license-trigger:"));
                assert_eq!(serde_json::from_slice::<serde_json::Value>(&body).unwrap()["nonce"], "fixture");
            }
            count.fetch_add(1, Ordering::SeqCst);
            std::thread::sleep(delay);
            let _ = write!(socket, "HTTP/1.1 {status} Test\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{{\"ok\":true}}");
        });
        (url, hits, thread)
    }

    #[tokio::test]
    async fn socks_refusal_falls_back_once_and_keeps_license_request_intact() {
        let (url, hits, server) = service(200, Duration::ZERO);
        let proxy = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = proxy.local_addr().unwrap();
        let relay = std::thread::spawn(move || {
            let (mut socket, _) = proxy.accept().unwrap();
            socket.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            let mut greeting = [0; 3]; socket.read_exact(&mut greeting).unwrap();
            assert_eq!(greeting, [5, 1, 0]);
            socket.write_all(&[5, 0]).unwrap();
            let mut request = [0; 10]; socket.read_exact(&mut request).unwrap();
            assert_eq!(&request[..4], &[5, 1, 0, 1]);
            // Same SOCKS5 error observed with the user's node: connection refused.
            socket.write_all(&[5, 5, 0, 1, 0, 0, 0, 0, 0, 0]).unwrap();
        });
        let transport = Transport {
            client: Transport::builder(Duration::from_secs(3))
                .proxy(reqwest::Proxy::all(format!("socks5h://{address}")).unwrap()).build().unwrap(),
            timeout: Duration::from_secs(3),
        };
        let response = transport.post(format!("{url}/v1/refresh"), &serde_json::json!({"nonce":"fixture"}), "manual").await.unwrap();
        assert_eq!(response.status(), 200);
        assert_eq!(response.json::<serde_json::Value>().await.unwrap()["ok"], true);
        server.join().unwrap(); relay.join().unwrap();
        assert_eq!(hits.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn working_socks_route_is_used_without_direct_replay() {
        let (url, hits, server) = service(200, Duration::ZERO);
        let proxy = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = proxy.local_addr().unwrap();
        let relay = std::thread::spawn(move || {
            let (mut socket, _) = proxy.accept().unwrap();
            socket.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            let mut greeting = [0; 3]; socket.read_exact(&mut greeting).unwrap();
            assert_eq!(greeting, [5, 1, 0]);
            socket.write_all(&[5, 0]).unwrap();
            let mut request = [0; 10]; socket.read_exact(&mut request).unwrap();
            assert_eq!(&request[..4], &[5, 1, 0, 1]);
            let target = std::net::SocketAddrV4::new(
                std::net::Ipv4Addr::new(request[4], request[5], request[6], request[7]),
                u16::from_be_bytes([request[8], request[9]]),
            );
            let mut upstream = std::net::TcpStream::connect(target).unwrap();
            socket.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).unwrap();
            let mut client_read = socket.try_clone().unwrap();
            let mut upstream_write = upstream.try_clone().unwrap();
            let upload = std::thread::spawn(move || { let _ = std::io::copy(&mut client_read, &mut upstream_write); });
            let _ = std::io::copy(&mut upstream, &mut socket);
            let _ = socket.shutdown(std::net::Shutdown::Both);
            upload.join().unwrap();
        });
        let transport = Transport {
            client: Transport::builder(Duration::from_secs(3))
                .proxy(reqwest::Proxy::all(format!("socks5h://{address}")).unwrap()).build().unwrap(),
            timeout: Duration::from_secs(3),
        };
        let response = transport.get(format!("{url}/health")).await.unwrap();
        assert_eq!(response.json::<serde_json::Value>().await.unwrap()["ok"], true);
        relay.join().unwrap(); server.join().unwrap();
        assert_eq!(hits.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn http_errors_and_post_read_timeouts_are_not_replayed() {
        for (status, delay, timeout) in [
            (401, Duration::ZERO, Duration::from_secs(2)),
            (200, Duration::from_millis(300), Duration::from_millis(100)),
        ] {
            let (url, hits, server) = service(status, delay);
            let transport = Transport {
                client: Transport::builder(timeout).no_proxy().build().unwrap(), timeout,
            };
            let result = transport.post(format!("{url}/v1/activate"), &serde_json::json!({"nonce":"fixture"}), "activate").await;
            if status == 401 { assert_eq!(result.unwrap().status(), 401); }
            else { assert_eq!(result.unwrap_err().to_string(), super::super::service_unavailable().to_string()); }
            server.join().unwrap();
            assert_eq!(hits.load(Ordering::SeqCst), 1);
        }
    }

    #[tokio::test]
    async fn health_uses_same_transport_and_never_follows_redirects() {
        let (url, hits, server) = service(302, Duration::ZERO);
        let transport = Transport {
            client: Transport::builder(Duration::from_secs(2)).no_proxy().build().unwrap(),
            timeout: Duration::from_secs(2),
        };
        assert_eq!(transport.get(format!("{url}/health")).await.unwrap().status(), 302);
        server.join().unwrap();
        assert_eq!(hits.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    #[ignore = "explicit opt-in external license health request, no activation credentials"]
    async fn external_license_health() {
        let url = std::env::var("NIUNIU_LICENSE_SMOKE_URL").expect("explicit health URL required");
        let response = Transport::new(Duration::from_secs(12)).unwrap().get(url).await.unwrap();
        assert!(response.status().is_success());
        assert_eq!(response.json::<serde_json::Value>().await.unwrap()["ok"], true);
        println!("PASS: real license health via current route / connection-only fallback");
    }
}
