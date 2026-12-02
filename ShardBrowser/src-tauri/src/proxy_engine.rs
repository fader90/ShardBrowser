use crate::licensing::ProxyRoute;
use crate::proxy::ProxyEntry;
use anyhow::{anyhow, bail, ensure, Context, Result};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
#[cfg(any(all(windows, target_env = "msvc"), test))]
use std::path::Path;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{atomic::{AtomicU8, Ordering}, Arc};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::oneshot;
use url::Url;

pub struct ProxyEngine {
    pub address: std::net::SocketAddr,
    shutdown: Option<oneshot::Sender<()>>,
    diagnostics: Arc<EngineDiagnostics>,
}

#[derive(Default)]
struct EngineDiagnostics {
    issues: AtomicU8,
}

impl EngineDiagnostics {
    // Keep only fixed categories. Engine logs may contain node addresses or
    // credentials, so never retain or return their raw text.
    fn observe(&self, message: &str) {
        let message = message.to_ascii_lowercase();
        let mut issues = 0;
        if ["authentication failed", "authentication error", "auth failed", "invalid password", "status code: 403", "status code: 407"].iter().any(|value| message.contains(value)) {
            issues |= 1;
        }
        if ["x509:", "failed to verify certificate", "tls: handshake", "certificate verify"].iter().any(|value| message.contains(value)) {
            issues |= 2;
        }
        if ["no recent network activity", "handshake timeout", "handshake did not complete"].iter().any(|value| message.contains(value)) {
            issues |= 4;
        }
        if ["no such host", "name resolution", "missing default domain resolver", "lookup failed"].iter().any(|value| message.contains(value)) {
            issues |= 8;
        }
        if message.contains("connection refused") {
            issues |= 16;
        }
        if ["network is unreachable", "no route to host", "network unreachable"].iter().any(|value| message.contains(value)) {
            issues |= 32;
        }
        if message.contains("udp") && ["not supported", "unsupported", "command not supported"].iter().any(|value| message.contains(value)) {
            issues |= 64;
        }
        if message.contains("outbound/hysteria2[") && message.contains("context deadline exceeded") {
            issues |= 128;
        }
        self.issues.fetch_or(issues, Ordering::Relaxed);
    }

    fn hint(&self) -> Option<&'static str> {
        let issues = self.issues.load(Ordering::Relaxed);
        if issues & 1 != 0 { Some("代理认证失败，请核对 Hysteria2 认证字符串或后续代理用户名和密码") }
        else if issues & 2 != 0 { Some("代理 TLS 证书校验或握手失败，请核对 SNI、证书与系统时间") }
        else if issues & 64 != 0 { Some("前一跳不支持 UDP 转发，Hysteria2 的 QUIC 连接无法建立") }
        else if issues & 4 != 0 { Some("Hysteria2 UDP/QUIC 握手超时，请检查节点 UDP 端口、网络 UDP 可达性及混淆配置") }
        else if issues & 128 != 0 { Some("Hysteria2 连接超时，请检查节点 UDP 端口、UDP/QUIC 通路及 SNI、混淆配置") }
        else if issues & 8 != 0 { Some("代理节点或目标域名解析失败") }
        else if issues & 16 != 0 { Some("代理链连接被拒绝，请检查节点地址、端口及服务状态") }
        else if issues & 32 != 0 { Some("代理链网络不可达，请检查前置节点和后续节点间的路由") }
        else { None }
    }
}
struct PrivateConfigDirectory(PathBuf);
impl Drop for PrivateConfigDirectory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn engine_path() -> Result<PathBuf> {
    let name = if cfg!(windows) {
        "sing-box.exe"
    } else {
        "sing-box"
    };
    if let Some(app) = crate::app_handle() {
        use tauri::Manager;
        if let Ok(root) = app.path().resource_dir() {
            let path = root.join("resources/sing-box").join(name);
            if path.is_file() {
                return Ok(path);
            }
        }
    }
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources/sing-box")
        .join(name);
    if path.is_file() {
        return Ok(path);
    }
    // The portable Windows EXE carries its own engine instead of depending on
    // a resource directory next to the executable.
    let root = crate::runtime::runtime_dir()?.join("proxy-engine-1.14.3");
    std::fs::create_dir_all(&root)?;
    let binary = root.join(name);
    let embedded = include_bytes!(env!("NIUNIU_PROXY_ENGINE_PATH"));
    if !std::fs::read(&binary).is_ok_and(|data| Sha256::digest(data) == Sha256::digest(embedded)) {
        let staging = root.join(format!("engine-{}.tmp", uuid::Uuid::new_v4()));
        std::fs::write(&staging, embedded)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&staging, std::fs::Permissions::from_mode(0o700))?;
        }
        if binary.exists() {
            std::fs::remove_file(&binary)?;
        }
        std::fs::rename(staging, &binary)?;
        std::fs::write(
            root.join("COPYING"),
            include_bytes!("../resources/sing-box/COPYING"),
        )?;
    }
    #[cfg(all(windows, target_env = "msvc"))]
    install_packaged_vc_runtime(&root)?;
    Ok(binary)
}

#[cfg(any(all(windows, target_env = "msvc"), test))]
fn install_vc_runtime_files(
    package_dir: &Path,
    target_dir: &Path,
    files: &serde_json::Map<String, Value>,
) -> Result<usize> {
    let mut verified = Vec::new();
    for (name, expected_hash) in files {
        let path = Path::new(name);
        ensure!(
            path.components().count() == 1
                && path.file_name().and_then(|value| value.to_str()) == Some(name.as_str())
                && matches!(path.extension().and_then(|value| value.to_str()), Some(ext) if ext.eq_ignore_ascii_case("dll") || ext.eq_ignore_ascii_case("manifest")),
            "invalid Visual C++ runtime file name"
        );
        let expected_hash = expected_hash
            .as_str()
            .context("invalid Visual C++ runtime hash")?;
        ensure!(
            expected_hash.len() == 64
                && expected_hash.bytes().all(|value| value.is_ascii_hexdigit()),
            "invalid Visual C++ runtime hash"
        );
        let source = std::fs::read(package_dir.join(name))
            .with_context(|| format!("read packaged runtime file {name}"))?;
        let actual_hash = Sha256::digest(&source)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        ensure!(actual_hash.eq_ignore_ascii_case(expected_hash), "packaged runtime file hash mismatch: {name}");
        verified.push((name.clone(), source));
    }
    ensure!(
        files.contains_key("msvcp140.dll") && files.contains_key("vcruntime140.dll"),
        "package is missing the Visual C++ runtime files"
    );

    std::fs::create_dir_all(target_dir)?;
    let mut installed = 0;
    for (name, contents) in verified {
        let target = target_dir.join(&name);
        if std::fs::read(&target).is_ok_and(|existing| existing == contents) {
            continue;
        }
        let staging = target_dir.join(format!(".{name}.{}.tmp", uuid::Uuid::new_v4()));
        if let Err(error) = std::fs::write(&staging, &contents) {
            let _ = std::fs::remove_file(&staging);
            return Err(error).with_context(|| format!("stage runtime file {name}"));
        }
        if target.exists() {
            if let Err(error) = std::fs::remove_file(&target) {
                let _ = std::fs::remove_file(&staging);
                return Err(error).with_context(|| format!("replace runtime file {name}"));
            }
        }
        if let Err(error) = std::fs::rename(&staging, &target) {
            let _ = std::fs::remove_file(&staging);
            return Err(error).with_context(|| format!("install runtime file {name}"));
        }
        installed += 1;
    }
    Ok(installed)
}

#[cfg(all(windows, target_env = "msvc"))]
fn install_packaged_vc_runtime(target_dir: &Path) -> Result<()> {
    let package_dir = std::env::current_exe()?
        .parent()
        .context("launcher executable has no parent directory")?
        .to_path_buf();
    let provenance_path = package_dir.join("BUILD-PROVENANCE.json");
    if !provenance_path.is_file() {
        return Ok(());
    }
    let provenance: Value = serde_json::from_slice(&std::fs::read(provenance_path)?)?;
    let files = provenance
        .get("vc_runtime_files")
        .and_then(Value::as_object)
        .context("package is missing Visual C++ runtime provenance")?;
    install_vc_runtime_files(&package_dir, target_dir, files)?;
    Ok(())
}

fn decode(value: &str) -> String {
    url::form_urlencoded::parse(format!("value={}", value.replace('+', "%2B")).as_bytes())
        .next()
        .map(|(_, value)| value.into_owned())
        .unwrap_or_default()
}

pub(crate) fn outbound(proxy: &str, tag: &str, detour: Option<&str>) -> Result<Value> {
    let url = Url::parse(proxy).context("Invalid proxy node")?;
    let host = url
        .host_str()
        .ok_or_else(|| anyhow!("Proxy host is missing"))?;
    let port = url
        .port_or_known_default()
        .ok_or_else(|| anyhow!("Proxy port is missing"))?;
    let mut value =
        json!({ "tag": tag, "server": host.trim_matches(['[', ']']), "server_port": port });
    match url.scheme() {
        "socks5" | "socks5h" => {
            value["type"] = json!("socks");
            value["version"] = json!("5");
            if !url.username().is_empty() {
                value["username"] = json!(decode(url.username()));
            }
            if let Some(password) = url.password() {
                value["password"] = json!(decode(password));
            }
        }
        "http" | "https" => {
            value["type"] = json!("http");
            if !url.username().is_empty() {
                value["username"] = json!(decode(url.username()));
            }
            if let Some(password) = url.password() {
                value["password"] = json!(decode(password));
            }
            if url.scheme() == "https" {
                let params: std::collections::HashMap<_, _> =
                    url.query_pairs().into_owned().collect();
                value["tls"] = json!({ "enabled": true, "server_name": params.get("sni").map(String::as_str).unwrap_or(host.trim_matches(['[', ']'])), "insecure": params.get("insecure").is_some_and(|value| value == "1" || value == "true") });
            }
        }
        "hysteria2" => {
            value["type"] = json!("hysteria2");
            let params: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
            // Hysteria userpass authentication is one combined password.
            // Accept both user:pass and the percent-encoded combined form.
            let mut auth = decode(url.username());
            if let Some(password) = url.password() {
                auth.push(':');
                auth.push_str(&decode(password));
            }
            ensure!(
                !auth.is_empty(),
                "Hysteria 2 认证为空 / Hysteria 2 authentication is missing"
            );
            value["password"] = json!(auth);
            value["tls"] = json!({ "enabled": true, "server_name": params.get("sni").map(String::as_str).unwrap_or(host.trim_matches(['[', ']'])), "insecure": params.get("insecure").is_some_and(|value| value == "1" || value == "true") });
            if let Some(obfs) = params.get("obfs") {
                ensure!(obfs == "salamander", "Unsupported Hysteria 2 obfuscation");
                let password = params
                    .get("obfs-password")
                    .ok_or_else(|| anyhow!("Hysteria 2 obfuscation password is missing"))?;
                value["obfs"] = json!({ "type": "salamander", "password": password });
            }
        }
        _ => bail!("Unsupported proxy protocol"),
    }
    // Leave bandwidth unlimited and congestion control managed by the engine.
    if let Some(detour) = detour {
        value["detour"] = json!(detour);
    }
    Ok(value)
}

pub(crate) fn engine_config(
    route: &ProxyRoute,
    target: Option<&ProxyEntry>,
    port: u16,
) -> Result<Value> {
    let mut outbounds = Vec::new();
    if let Some(pre) = &route.pre_proxy {
        outbounds.push(outbound(pre, "pre", None)?);
    }
    outbounds.push(outbound(
        &route.primary,
        "primary",
        route.pre_proxy.as_ref().map(|_| "pre"),
    )?);
    let final_tag = if let Some(target) = target {
        outbounds.push(outbound(
            &target.to_proxy_server_arg(),
            "browser",
            Some("primary"),
        )?);
        "browser"
    } else {
        "primary"
    };
    Ok(json!({
        "log": { "level": "error", "timestamp": false },
        "inbounds": [{ "type": "mixed", "tag": "local", "listen": "127.0.0.1", "listen_port": port }],
        "outbounds": outbounds,
        "route": { "final": final_tag }
    }))
}

impl ProxyEngine {
    /// The mixed inbound accepts SOCKS5 as well as HTTP. Using HTTP for the
    /// browser discarded UDP capability even when every outbound supported it.
    pub fn browser_proxy(&self) -> ProxyEntry {
        ProxyEntry {
            id: String::new(),
            name: "Local proxy chain".into(),
            kind: crate::proxy::ProxyKind::Socks5,
            host: self.address.ip().to_string(),
            port: self.address.port(),
            username: String::new(),
            password: String::new(),
            country: String::new(),
            notes: String::new(),
        }
    }

    pub async fn start(route: ProxyRoute, target: Option<ProxyEntry>) -> Result<Self> {
        let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
        let address = listener.local_addr()?;
        let config = engine_config(&route, target.as_ref(), address.port())?;
        let directory = PrivateConfigDirectory(
            std::env::temp_dir().join(format!("niuniu-proxy-{}", uuid::Uuid::new_v4())),
        );
        std::fs::create_dir(&directory.0)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&directory.0, std::fs::Permissions::from_mode(0o700))?;
        }
        let config_path = directory.0.join("route.json");
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        use std::io::Write;
        let mut file = options.open(&config_path)?;
        file.write_all(&serde_json::to_vec(&config)?)?;
        drop(file);
        let engine = engine_path()?;
        let mut check = tokio::process::Command::new(&engine);
        check
            .args(["check", "-c"])
            .arg(&config_path)
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        check.creation_flags(0x08000000);
        let status = tokio::time::timeout(std::time::Duration::from_secs(5), check.status())
            .await
            .context("Proxy configuration check timed out")??;
        if !status.success() {
            bail!("代理节点配置校验失败 / Proxy node configuration is invalid");
        }
        drop(listener);
        let mut command = tokio::process::Command::new(engine);
        command
            .args(["run", "-c"])
            .arg(&config_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        let mut child = command
            .spawn()
            .context("启动代理引擎失败 / Proxy engine could not start")?;
        let diagnostics = Arc::new(EngineDiagnostics::default());
        let stderr = child.stderr.take().context("Proxy engine error stream is missing")?;
        let observer = diagnostics.clone();
        let error_reader = tokio::spawn(async move {
            let mut stderr = stderr;
            let mut chunk = [0u8; 4096];
            let mut tail = Vec::new();
            while let Ok(size) = stderr.read(&mut chunk).await {
                if size == 0 { break; }
                tail.extend_from_slice(&chunk[..size]);
                if tail.len() > 8192 { tail.drain(..tail.len() - 8192); }
                observer.observe(&String::from_utf8_lossy(&tail));
            }
        });
        let mut ready = false;
        for _ in 0..100 {
            if child.try_wait()?.is_some() {
                break;
            }
            let probe = async {
                let mut stream = TcpStream::connect(address).await?;
                stream.write_all(&[5, 1, 0]).await?;
                let mut reply = [0; 2];
                stream.read_exact(&mut reply).await?;
                Ok::<_, std::io::Error>(reply == [5, 0])
            };
            if matches!(
                tokio::time::timeout(std::time::Duration::from_millis(200), probe).await,
                Ok(Ok(true))
            ) {
                ready = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        if !ready {
            let _ = child.kill().await;
            let _ = error_reader.await;
            if let Some(hint) = diagnostics.hint() {
                bail!("代理引擎未就绪：{hint}");
            }
            bail!("代理引擎未就绪 / Proxy engine is not ready");
        }
        let (shutdown, mut stop) = oneshot::channel();
        tokio::spawn(async move {
            tokio::select! { _ = &mut stop => { let _ = child.kill().await; }, _ = child.wait() => {} }
            let _ = child.wait().await;
            let _ = error_reader.await;
            drop(directory);
        });
        Ok(Self {
            address,
            shutdown: Some(shutdown),
            diagnostics,
        })
    }

    pub fn diagnostic_hint(&self) -> Option<&'static str> {
        self.diagnostics.hint()
    }

    pub fn into_shutdown(mut self) -> oneshot::Sender<()> {
        self.shutdown.take().expect("Proxy shutdown sender exists")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::fs;
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn packaged_vc_runtime_is_verified_and_staged_next_to_proxy_engine() {
        let root = std::env::temp_dir().join(format!("niuniu-vc-runtime-test-{}", uuid::Uuid::new_v4()));
        let package = root.join("package");
        let engine = root.join("proxy-engine");
        fs::create_dir_all(&package).unwrap();
        let runtime = [
            ("msvcp140.dll", b"test-msvcp".as_slice()),
            ("vcruntime140.dll", b"test-vcruntime".as_slice()),
            ("Microsoft.VC143.CRT.manifest", b"test-manifest".as_slice()),
        ];
        let files: serde_json::Map<String, Value> = runtime
            .iter()
            .map(|(name, data)| {
                fs::write(package.join(name), data).unwrap();
                let hash = Sha256::digest(data).iter().map(|byte| format!("{byte:02x}")).collect::<String>();
                ((*name).to_string(), Value::String(hash))
            })
            .collect();
        assert_eq!(install_vc_runtime_files(&package, &engine, &files).unwrap(), 3);
        for (name, data) in runtime {
            assert_eq!(fs::read(engine.join(name)).unwrap(), data);
        }
        assert_eq!(install_vc_runtime_files(&package, &engine, &files).unwrap(), 0);

        let missing_main_runtime = files.iter().filter(|(name, _)| name.as_str() != "msvcp140.dll")
            .map(|(name, hash)| (name.clone(), hash.clone())).collect();
        assert!(install_vc_runtime_files(&package, &engine, &missing_main_runtime).is_err());
        let unsafe_file = BTreeMap::from([("../msvcp140.dll".to_string(), Value::String("0".repeat(64)))]);
        assert!(install_vc_runtime_files(&package, &engine, &unsafe_file.into_iter().collect()).is_err());

        // Reject a tampered package before writing any runtime into a fresh target.
        fs::write(package.join("vcruntime140.dll"), b"corrupted").unwrap();
        let fresh_engine = root.join("fresh-engine");
        assert!(install_vc_runtime_files(&package, &fresh_engine, &files).is_err());
        assert!(!fresh_engine.exists());
        fs::remove_dir_all(root).unwrap();
    }

    async fn read_header(stream: &mut TcpStream) -> Vec<u8> {
        let mut value = Vec::new();
        while !value.ends_with(b"\r\n\r\n") {
            value.push(stream.read_u8().await.unwrap());
            assert!(value.len() < 16384);
        }
        value
    }

    async fn origin() -> (std::net::SocketAddr, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let task = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let header = read_header(&mut socket).await;
            assert!(String::from_utf8_lossy(&header).starts_with("GET /health HTTP/1.1"));
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 12\r\nConnection: close\r\n\r\nproxy-routed").await.unwrap();
        });
        (address, task)
    }

    async fn request(
        route: ProxyRoute,
        target: Option<ProxyEntry>,
        destination: std::net::SocketAddr,
    ) {
        let engine = ProxyEngine::start(route, target).await.unwrap();
        let client = reqwest::Client::builder()
            .proxy(reqwest::Proxy::all(format!("http://{}", engine.address)).unwrap())
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let response = client
            .get(format!("http://{destination}/health"))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status().as_u16(), 200);
        assert_eq!(response.text().await.unwrap(), "proxy-routed");
        let address = engine.address;
        let _ = engine.into_shutdown().send(());
        for _ in 0..100 {
            if TcpStream::connect(address).await.is_err() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("Proxy process listener must stop with its owner");
    }

    async fn socks_fixture() -> (std::net::SocketAddr, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let task = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            assert_eq!(socket.read_u8().await.unwrap(), 5);
            let n = socket.read_u8().await.unwrap();
            let mut methods = vec![0; n as usize];
            socket.read_exact(&mut methods).await.unwrap();
            assert!(methods.contains(&2));
            socket.write_all(&[5, 2]).await.unwrap();
            assert_eq!(socket.read_u8().await.unwrap(), 1);
            let len = socket.read_u8().await.unwrap();
            let mut user = vec![0; len as usize];
            socket.read_exact(&mut user).await.unwrap();
            let len = socket.read_u8().await.unwrap();
            let mut password = vec![0; len as usize];
            socket.read_exact(&mut password).await.unwrap();
            assert_eq!(user, b"test-user");
            assert_eq!(password, b"test-pass");
            socket.write_all(&[1, 0]).await.unwrap();
            let mut header = [0; 4];
            socket.read_exact(&mut header).await.unwrap();
            assert_eq!(&header[..3], &[5, 1, 0]);
            let host = match header[3] {
                1 => {
                    let mut ip = [0; 4];
                    socket.read_exact(&mut ip).await.unwrap();
                    std::net::Ipv4Addr::from(ip).to_string()
                }
                3 => {
                    let n = socket.read_u8().await.unwrap();
                    let mut host = vec![0; n as usize];
                    socket.read_exact(&mut host).await.unwrap();
                    String::from_utf8(host).unwrap()
                }
                other => panic!("Unexpected destination type {other}"),
            };
            let port = socket.read_u16().await.unwrap();
            let mut remote = TcpStream::connect((host.as_str(), port)).await.unwrap();
            socket
                .write_all(&[5, 0, 0, 1, 127, 0, 0, 1, 0, 0])
                .await
                .unwrap();
            let _ = tokio::io::copy_bidirectional(&mut socket, &mut remote).await;
        });
        (address, task)
    }

    #[tokio::test]
    async fn real_socks_engine_routes_via_authenticated_node_and_shuts_down() {
        let (destination, origin) = origin().await;
        let (proxy, fixture) = socks_fixture().await;
        request(
            ProxyRoute {
                primary: format!("socks5://test-user:test-pass@{proxy}"),
                pre_proxy: None,
            },
            None,
            destination,
        )
        .await;
        origin.await.unwrap();
        fixture.await.unwrap();
    }

    #[tokio::test]
    async fn unavailable_node_never_connects_directly_to_destination() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let destination = listener.local_addr().unwrap();
        let unused = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = unused.local_addr().unwrap();
        drop(unused);
        let engine = ProxyEngine::start(
            ProxyRoute {
                primary: format!("socks5://{proxy}"),
                pre_proxy: None,
            },
            None,
        )
        .await
        .unwrap();
        let client = reqwest::Client::builder()
            .proxy(reqwest::Proxy::all(format!("http://{}", engine.address)).unwrap())
            .timeout(Duration::from_secs(2))
            .build()
            .unwrap();
        match client
            .get(format!("http://{destination}/health"))
            .send()
            .await
        {
            Ok(response) => assert!(!response.status().is_success()),
            Err(_) => {}
        }
        assert!(
            tokio::time::timeout(Duration::from_millis(150), listener.accept())
                .await
                .is_err()
        );
        let _ = engine.into_shutdown().send(());
    }

    #[tokio::test]
    async fn real_http_engine_routes_authenticated_connect_through_pre_socks() {
        let (destination, origin) = origin().await;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let primary = listener.local_addr().unwrap();
        let http = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let header = String::from_utf8(read_header(&mut socket).await).unwrap();
            assert!(
                header.starts_with(&format!("CONNECT {destination} HTTP/1.1")),
                "{header}"
            );
            assert!(
                header
                    .to_lowercase()
                    .contains("proxy-authorization: basic ")
                    && header.contains("dXNlcjpwQHNz"),
                "HTTP proxy credentials missing"
            );
            let mut remote = TcpStream::connect(destination).await.unwrap();
            socket
                .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                .await
                .unwrap();
            let _ = tokio::io::copy_bidirectional(&mut socket, &mut remote).await;
        });
        let (pre, fixture) = socks_fixture().await;
        request(
            ProxyRoute {
                primary: format!("http://user:p%40ss@{primary}"),
                pre_proxy: Some(format!("socks5://test-user:test-pass@{pre}")),
            },
            None,
            destination,
        )
        .await;
        origin.await.unwrap();
        http.await.unwrap();
        fixture.await.unwrap();
    }

    #[tokio::test]
    async fn actual_three_hop_route_keeps_the_browser_proxy_as_final_exit() {
        let (destination, origin) = origin().await;
        let (pre, first) = socks_fixture().await;
        let (main, second) = socks_fixture().await;
        let (browser, third) = socks_fixture().await;
        let target = ProxyEntry {
            id: "browser".into(),
            name: "Browser exit".into(),
            kind: crate::proxy::ProxyKind::Socks5,
            host: browser.ip().to_string(),
            port: browser.port(),
            username: "test-user".into(),
            password: "test-pass".into(),
            country: String::new(),
            notes: String::new(),
        };
        request(
            ProxyRoute {
                primary: format!("socks5://test-user:test-pass@{main}"),
                pre_proxy: Some(format!("socks5://test-user:test-pass@{pre}")),
            },
            Some(target),
            destination,
        )
        .await;
        origin.await.unwrap();
        first.await.unwrap();
        second.await.unwrap();
        third.await.unwrap();
    }

    #[tokio::test]
    async fn engine_validates_hysteria2_and_https_with_optional_pre_node() {
        for protocol in ["https://user:pass@proxy.example:8443", "hysteria2://secret@hy.example:443?sni=cdn.example&obfs=salamander&obfs-password=secret"] {
            let route = ProxyRoute { primary: protocol.into(), pre_proxy: None };
            let directory = PrivateConfigDirectory(std::env::temp_dir().join(format!("niuniu-engine-test-{}", uuid::Uuid::new_v4())));
            std::fs::create_dir(&directory.0).unwrap();
            let path = directory.0.join("check.json");
            std::fs::write(&path, serde_json::to_vec(&engine_config(&route,None,30179).unwrap()).unwrap()).unwrap();
            let result = tokio::process::Command::new(engine_path().unwrap()).arg("check").arg("-c").arg(path).output().await.unwrap();
            assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
        }
    }

    #[cfg(unix)]
    async fn tls_proxy_fixture(
        protocol: &str,
    ) -> (String, tokio::process::Child, PrivateConfigDirectory) {
        tls_proxy_fixture_with_password(protocol, "fixture-auth").await
    }

    #[cfg(unix)]
    async fn tls_proxy_fixture_with_password(
        protocol: &str,
        password: &str,
    ) -> (String, tokio::process::Child, PrivateConfigDirectory) {
        let directory = PrivateConfigDirectory(
            std::env::temp_dir().join(format!("niuniu-tls-fixture-{}", uuid::Uuid::new_v4())),
        );
        std::fs::create_dir(&directory.0).unwrap();
        let cert = directory.0.join("cert.pem");
        let key = directory.0.join("key.pem");
        let status = std::process::Command::new("openssl")
            .args(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout"])
            .arg(&key)
            .arg("-out")
            .arg(&cert)
            .args(["-days", "1", "-subj", "/CN=localhost"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert!(status.success());
        let port = if protocol == "hysteria2" {
            let socket = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
            socket.local_addr().unwrap().port()
        } else {
            let socket = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            socket.local_addr().unwrap().port()
        };
        let inbound = if protocol == "hysteria2" {
            json!({ "type": "hysteria2", "listen": "127.0.0.1", "listen_port": port,
                "users": [{ "password": password }],
                "tls": { "enabled": true, "certificate_path": cert, "key_path": key } })
        } else {
            json!({ "type": "http", "listen": "127.0.0.1", "listen_port": port,
                "users": [{ "username": "fixture-user", "password": "fixture-auth" }],
                "tls": { "enabled": true, "certificate_path": cert, "key_path": key } })
        };
        let path = directory.0.join("server.json");
        std::fs::write(&path, serde_json::to_vec(&json!({ "log": { "disabled": true }, "inbounds": [inbound], "outbounds": [{ "type": "direct", "tag": "direct" }], "route": { "final": "direct" } })).unwrap()).unwrap();
        let mut child = tokio::process::Command::new(engine_path().unwrap())
            .args(["run", "-c"])
            .arg(&path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        if protocol == "https" {
            let mut ready = false;
            for _ in 0..100 {
                if child.try_wait().unwrap().is_some() {
                    break;
                }
                if TcpStream::connect(("127.0.0.1", port)).await.is_ok() {
                    ready = true;
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            assert!(
                ready,
                "HTTPS fixture must be listening before its client starts"
            );
        } else {
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
        assert!(
            child.try_wait().unwrap().is_none(),
            "TLS fixture server must start"
        );
        let url = if protocol == "hysteria2" {
            let auth = url::form_urlencoded::byte_serialize(password.as_bytes()).collect::<String>();
            format!("hysteria2://{auth}@127.0.0.1:{port}?sni=localhost&insecure=1")
        } else {
            format!("https://fixture-user:fixture-auth@127.0.0.1:{port}?sni=localhost&insecure=1")
        };
        (url, child, directory)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn actual_https_proxy_tunnel_authenticates_and_forwards() {
        let (node, mut server, _directory) = tls_proxy_fixture("https").await;
        let (destination, origin) = origin().await;
        request(
            ProxyRoute {
                primary: node,
                pre_proxy: None,
            },
            None,
            destination,
        )
        .await;
        origin.await.unwrap();
        let _ = server.kill().await;
        let _ = server.wait().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn actual_hysteria2_quic_handshake_and_pre_node_forwarding() {
        let (hy, mut server, _directory) = tls_proxy_fixture("hysteria2").await;
        let (destination, origin) = origin().await;
        request(
            ProxyRoute {
                primary: hy.clone(),
                pre_proxy: None,
            },
            None,
            destination,
        )
        .await;
        origin.await.unwrap();

        let (destination, origin) = self::origin().await;
        let (socks, fixture) = socks_fixture().await;
        request(
            ProxyRoute {
                primary: format!("socks5://test-user:test-pass@{socks}"),
                pre_proxy: Some(hy),
            },
            None,
            destination,
        )
        .await;
        origin.await.unwrap();
        fixture.await.unwrap();
        let _ = server.kill().await;
        let _ = server.wait().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn actual_hysteria2_userpass_authentication_keeps_both_parts() {
        let (hy, mut server, _directory) =
            tls_proxy_fixture_with_password("hysteria2", "fixture-user:p+ass:word").await;
        // Keep the userpass separator unescaped, as in official share links.
        let mut parsed = Url::parse(&hy).unwrap();
        parsed.set_username("fixture-user").unwrap();
        parsed.set_password(Some("p%2Bass%3Aword")).unwrap();
        let (destination, origin) = origin().await;
        request(ProxyRoute { primary: parsed.to_string(), pre_proxy: None }, None, destination).await;
        origin.await.unwrap();
        let _ = server.kill().await;
        let _ = server.wait().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn actual_hysteria2_auth_and_certificate_errors_are_diagnosed() {
        let (hy, mut server, _directory) = tls_proxy_fixture("hysteria2").await;
        for (node, expected) in [
            (hy.replace("fixture-auth@", "wrong-auth@"), "认证失败"),
            (hy.replace("insecure=1", "insecure=0"), "证书"),
        ] {
            let origin = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let relay = ProxyEngine::start(ProxyRoute { primary: node, pre_proxy: None }, None).await.unwrap();
            let client = reqwest::Client::builder()
                .proxy(reqwest::Proxy::all(format!("http://{}", relay.address)).unwrap())
                .timeout(Duration::from_secs(5)).build().unwrap();
            let response = client.get(format!("http://{}/health", origin.local_addr().unwrap())).send().await;
            assert!(!response.is_ok_and(|response| response.status().is_success()));
            tokio::time::timeout(Duration::from_secs(2), async {
                loop {
                    if relay.diagnostic_hint().is_some_and(|hint| hint.contains(expected)) { break; }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            }).await.expect("The error must expose its engine cause, without raw credentials");
            assert!(tokio::time::timeout(Duration::from_millis(50), origin.accept()).await.is_err());
            let _ = relay.into_shutdown().send(());
        }
        let _ = server.kill().await;
        let _ = server.wait().await;
    }

    #[test]
    fn hysteria2_userpass_and_encoded_auth_are_equivalent() {
        for url in [
            "hysteria2://user:p%2Bass%3Aword@hy.example:443",
            "hysteria2://user%3Ap%2Bass%3Aword@hy.example:443",
        ] {
            assert_eq!(outbound(url, "primary", None).unwrap()["password"], "user:p+ass:word");
        }
    }

    #[test]
    fn diagnostics_classify_quic_errors_without_retaining_secrets() {
        let diagnostics = EngineDiagnostics::default();
        diagnostics.observe("outbound/hysteria2[primary]: password=private-secret timeout: no recent network activity");
        assert!(diagnostics.hint().unwrap().contains("UDP/QUIC"));
        assert!(!diagnostics.hint().unwrap().contains("private-secret"));
        diagnostics.observe("authentication failed, status code: 403");
        assert!(diagnostics.hint().unwrap().contains("认证失败"));
        let deadline = EngineDiagnostics::default();
        deadline.observe("open connection using outbound/hysteria2[primary]: context deadline exceeded");
        assert!(deadline.hint().unwrap().contains("Hysteria2 连接超时"));
    }
    #[test]
    fn encodes_https_and_hysteria_routes_without_losing_authentication() {
        let https = outbound("https://user:p%2Bass@proxy.example:8443", "node", None).unwrap();
        assert_eq!(https["password"], "p+ass");
        assert_eq!(https["tls"]["enabled"], true);
        let hy = outbound(
            "hysteria2://secret@hy.example:443?sni=cdn.example&obfs=salamander&obfs-password=x",
            "hy",
            None,
        )
        .unwrap();
        assert_eq!(hy["type"], "hysteria2");
        assert_eq!(hy["password"], "secret");
        assert_eq!(hy["tls"]["server_name"], "cdn.example");
        assert_eq!(hy["obfs"]["password"], "x");
    }
    #[test]
    fn optional_pre_node_has_the_expected_order() {
        let route = ProxyRoute {
            primary: "socks5://primary.example:1080".into(),
            pre_proxy: Some("http://pre.example:8080".into()),
        };
        let config = engine_config(&route, None, 12345).unwrap();
        assert_eq!(config["outbounds"][0]["tag"], "pre");
        assert_eq!(config["outbounds"][1]["detour"], "pre");
        assert_eq!(config["route"]["final"], "primary");
    }
}
