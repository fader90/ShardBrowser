use super::*;
use tauri_plugin_dialog::DialogExt;
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message;

struct Request {
    session: String,
    method: &'static str,
    params: Value,
    reply: oneshot::Sender<Result<Value>>,
}
enum Pending {
    Configure { target: String },
    Reply(oneshot::Sender<Result<Value>>),
}

fn page_setup() -> [(&'static str, Value); 3] {
    [
        ("Page.enable", json!({})),
        ("Page.setInterceptFileChooserDialog", json!({"enabled":true})),
        ("Runtime.runIfWaitingForDebugger", json!({})),
    ]
}

pub(super) async fn start(source: Source) -> Result<()> {
    let version: Value = client()?.get(format!("http://127.0.0.1:{}/json/version", source.port))
        .send().await?.error_for_status()?.json().await?;
    let address = version["webSocketDebuggerUrl"].as_str().context("browser has no event endpoint")?;
    ensure!(address.starts_with(&format!("ws://127.0.0.1:{}/", source.port)), "foreign event endpoint");
    let (mut socket, _) = tokio_tungstenite::connect_async(address).await?;
    socket.send(Message::Text(json!({"id":1,"method":"Target.setAutoAttach","params":{
        "autoAttach":true,"waitForDebuggerOnStart":true,"flatten":true,
        "filter":[{"type":"page"},{"exclude":true}]
    }}).to_string())).await?;
    let (ready_tx, ready_rx) = oneshot::channel();
    tauri::async_runtime::spawn(async move {
        let (tx, mut rx) = mpsc::channel::<Request>(16);
        let mut pending = HashMap::new();
        let mut sessions = HashMap::new();
        let mut sequence = 1u64;
        let mut ready = Some(ready_tx);
        let mut dialogs = tokio::task::JoinSet::new();
        let mut dialog_open = false;
        let result: Result<()> = async {
            loop {
                tokio::select! {
                    request = rx.recv() => {
                        let Some(request) = request else { break; };
                        sequence += 1;
                        socket.send(Message::Text(json!({"id":sequence,"sessionId":request.session,
                            "method":request.method,"params":request.params}).to_string())).await?;
                        pending.insert(sequence, Pending::Reply(request.reply));
                    }
                    Some(_) = dialogs.join_next(), if !dialogs.is_empty() => {
                        dialog_open = false;
                    }
                    message = socket.next() => {
                        let Some(message) = message else { break; };
                        let message = message?;
                        if !message.is_text() { continue; }
                        let value: Value = serde_json::from_str(message.to_text()?)?;
                        if let Some(id) = value["id"].as_u64() {
                            if id == 1 { ensure!(value.get("error").is_none(), "file chooser event subscription failed"); }
                            match pending.remove(&id) {
                                Some(Pending::Reply(reply)) => {
                                    let response = if let Some(error) = value.get("error") {
                                        Err(anyhow::anyhow!("file chooser command failed: {error}"))
                                    } else { Ok(value["result"].clone()) };
                                    let _ = reply.send(response);
                                }
                                Some(Pending::Configure { target }) => {
                                    ensure!(value.get("error").is_none(), "file chooser interception failed");
                                    if source.target_id.as_deref() == Some(target.as_str()) {
                                        if let Some(ready) = ready.take() { let _ = ready.send(Ok(())); }
                                    }
                                }
                                None => {}
                            }
                            continue;
                        }
                        let params = &value["params"];
                        match value["method"].as_str() {
                            Some("Target.attachedToTarget") => {
                                let session = params["sessionId"].as_str().context("missing page session")?.to_string();
                                let target = params["targetInfo"]["targetId"].as_str().context("missing page target")?.to_string();
                                sessions.insert(session.clone(), target.clone());
                                // Queue interception before resuming, but never wait for
                                // a renderer reply to resume a newly paused page. A
                                // same-process target=_blank can otherwise deadlock its
                                // opener while its initial frame is being created.
                                for (method, params) in page_setup() {
                                    sequence += 1;
                                    socket.send(Message::Text(json!({"id":sequence,"sessionId":session,
                                        "method":method,"params":params}).to_string())).await?;
                                    if method == "Page.setInterceptFileChooserDialog" {
                                        pending.insert(sequence, Pending::Configure {
                                            target: target.clone(),
                                        });
                                    }
                                }
                            }
                            Some("Target.detachedFromTarget") => {
                                if let Some(session) = params["sessionId"].as_str() { sessions.remove(session); }
                            }
                            Some("Page.fileChooserOpened") => {
                                let Some(session) = value["sessionId"].as_str() else { continue; };
                                let Some(target) = sessions.get(session) else { continue; };
                                let Some(node) = params["backendNodeId"].as_u64().filter(|node| *node > 0) else { continue; };
                                // One native sheet per profile. Duplicate requests are cancelled.
                                if dialog_open {
                                    sequence += 1;
                                    socket.send(Message::Text(json!({"id":sequence,"sessionId":session,
                                        "method":"DOM.setFileInputFiles","params":{"backendNodeId":node,"files":[]}
                                    }).to_string())).await?;
                                    continue;
                                }
                                dialog_open = true;
                                let (source, tx, session, target, mode) = (source.clone(), tx.clone(),
                                    session.to_string(), target.clone(), params["mode"].clone());
                                dialogs.spawn(async move {
                                    if let Err(error) = choose(&source, &tx, &session, &target, node, mode == "selectMultiple").await {
                                        eprintln!("[native-host] file selection ended: {error:#}");
                                        let _ = request(&tx, &session, "DOM.setFileInputFiles",
                                            json!({"backendNodeId":node,"files":[]})).await;
                                    }
                                });
                            }
                            Some("Page.javascriptDialogOpening") => {
                                let Some(session) = value["sessionId"].as_str() else { continue; };
                                let Some(target) = sessions.get(session) else { continue; };
                                if dialog_open {
                                    sequence += 1;
                                    socket.send(Message::Text(json!({"id":sequence,"sessionId":session,
                                        "method":"Page.handleJavaScriptDialog","params":{"accept":false}
                                    }).to_string())).await?;
                                    continue;
                                }
                                dialog_open = true;
                                let (source, tx, session, target, params) = (source.clone(), tx.clone(),
                                    session.to_string(), target.clone(), params.clone());
                                dialogs.spawn(async move {
                                    #[cfg(target_os = "windows")]
                                    // Chromium's own modal cannot receive keyboard activation
                                    // after reparenting. Keep it hidden until CDP acknowledges
                                    // the workbench dialog response, including error/cancel paths.
                                    let _visibility = windows::DialogVisibility::new(source.pid, &source.session);
                                    let response = javascript_dialog(&source, &target, params).await
                                        .unwrap_or_else(|error| {
                                            eprintln!("[native-host] javascript dialog ended: {error:#}");
                                            json!({"accept":false})
                                        });
                                    if let Err(error) = request(&tx, &session, "Page.handleJavaScriptDialog", response).await {
                                        eprintln!("[native-host] javascript dialog response failed: {error:#}");
                                    }
                                });
                            }
                            _ => {}
                        }
                    }
                }
            }
            Ok(())
        }.await;
        if let Some(ready) = ready {
            let _ = ready.send(Err(anyhow::anyhow!("native file chooser initialization ended: {result:?}")));
        } else if let Err(error) = result {
            eprintln!("[native-host] file chooser event connection ended: {error:#}");
        }
        dialogs.abort_all();
    });
    tokio::time::timeout(Duration::from_secs(10), ready_rx).await???;
    Ok(())
}

async fn request(tx: &mpsc::Sender<Request>, session: &str, method: &'static str, params: Value) -> Result<Value> {
    let (reply, result) = oneshot::channel();
    tx.send(Request { session: session.into(), method, params, reply }).await?;
    tokio::time::timeout(Duration::from_secs(10), result).await??
}

fn attributes(value: &Value) -> HashMap<&str, &str> {
    value["node"]["attributes"].as_array().map(|items| items.chunks_exact(2)
        .filter_map(|pair| Some((pair[0].as_str()?, pair[1].as_str()?))).collect()).unwrap_or_default()
}

async fn choose(source: &Source, tx: &mpsc::Sender<Request>, session: &str, target: &str,
    node: u64, multiple: bool) -> Result<()> {
    select_requester(source, target).await?;
    let description = request(tx, session, "DOM.describeNode", json!({"backendNodeId":node})).await?;
    let attributes = attributes(&description);
    let directory = attributes.contains_key("webkitdirectory");
    let app = crate::app_handle().context("application closed")?;
    let window = crate::main_window().context("workspace window closed")?;
    let mut dialog = app.dialog().file().set_parent(&window).set_title("选择上传文件");
    // Preserve explicit filename extension filters. MIME wildcards remain
    // selectable because file chooser accept attributes are advisory.
    let extensions: Vec<_> = attributes.get("accept").into_iter().flat_map(|value| value.split(','))
        .filter_map(|value| value.trim().strip_prefix('.'))
        .filter(|value| !value.is_empty() && value.chars().all(|c| c.is_ascii_alphanumeric())).collect();
    if !extensions.is_empty() { dialog = dialog.add_filter("网页接受的文件", &extensions); }
    let (selected, result) = oneshot::channel();
    if directory {
        dialog.pick_folder(move |value| { let _ = selected.send(value.map(|value| vec![value])); });
    } else if multiple {
        dialog.pick_files(move |value| { let _ = selected.send(value); });
    } else {
        dialog.pick_file(move |value| { let _ = selected.send(value.map(|value| vec![value])); });
    }
    let files = result.await?.unwrap_or_default().into_iter()
        .map(|file| file.into_path().map(|path| path.to_string_lossy().into_owned()))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    // Recheck after the user chooses; closing/restarting a profile must never
    // send the selected paths into its replacement session.
    descriptor(source)?;
    request(tx, session, "DOM.setFileInputFiles", json!({"backendNodeId":node,"files":files})).await?;
    Ok(())
}

async fn select_requester(source: &Source, target: &str) -> Result<()> {
    {
        let mut guard = host().lock().await;
        let host = guard.as_mut().context("workspace closed")?;
        let live = host.sources.get_mut(&source.profile_id).context("profile closed")?;
        ensure!(live.pid == source.pid && live.session == source.session, "stale file chooser session");
        live.target_id = Some(target.into());
        host.select(&source.profile_id)?;
    }
    // A page can request a dialog while another profile or application is
    // active. Restore its workbench before attaching a native sheet, and keep
    // the shell selection in sync with the native input destination.
    crate::show_native_profile(&source.profile_id);
    Ok(())
}

#[cfg(target_os = "macos")]
extern "C" {
    fn shardx_native_host_dialog(parent: *mut std::ffi::c_void, payload: *const i8,
        context: *mut std::ffi::c_void,
        completion: extern "C" fn(*mut std::ffi::c_void, *const i8));
}
#[cfg(target_os = "macos")]
extern "C" fn dialog_completed(context: *mut std::ffi::c_void, payload: *const i8) {
    let result = unsafe { std::ffi::CStr::from_ptr(payload) };
    let sender = unsafe { Box::from_raw(context as *mut oneshot::Sender<Result<Value>>) };
    let _ = sender.send(serde_json::from_slice(result.to_bytes()).map_err(Into::into));
}

async fn javascript_dialog(source: &Source, target: &str, mut params: Value) -> Result<Value> {
    select_requester(source, target).await?;
    params["title"] = json!(params["url"].as_str().unwrap_or("网页提示"));
    #[cfg(target_os = "macos")]
    let payload = std::ffi::CString::new(serde_json::to_vec(&params)?)?;
    let window = crate::main_window().context("workspace window closed")?;
    let (sender, result) = oneshot::channel::<Result<Value>>();
    let parent = window.clone();
    window.run_on_main_thread(move || {
        #[cfg(target_os = "macos")]
        match parent.ns_view() {
            Ok(view) => unsafe { shardx_native_host_dialog(view, payload.as_ptr(),
                Box::into_raw(Box::new(sender)) as *mut _, dialog_completed) },
            Err(error) => { let _ = sender.send(Err(anyhow::anyhow!("{error}"))); }
        }
        #[cfg(target_os = "windows")]
        {
            let value = parent.hwnd().map_err(anyhow::Error::from)
                .and_then(|handle| windows::javascript_dialog(handle.0 as usize, params));
            let _ = sender.send(value);
        }
    })?;
    let value = result.await??;
    descriptor(source)?;
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paused_pages_are_resumed_in_the_setup_batch_without_waiting_for_a_reply() {
        let setup = page_setup();
        assert_eq!(setup.map(|(method, _)| method), [
            "Page.enable", "Page.setInterceptFileChooserDialog", "Runtime.runIfWaitingForDebugger",
        ]);
        assert_eq!(page_setup()[1].1["enabled"], true);
    }
    #[test]
    fn file_attributes_preserve_directory_multiple_and_accept_values() {
        let node = json!({"node":{"attributes":["type","file","webkitdirectory","","accept",".txt,image/*"]}});
        let parsed = attributes(&node);
        assert_eq!(parsed.get("type"), Some(&"file"));
        assert!(parsed.contains_key("webkitdirectory"));
        assert_eq!(parsed.get("accept"), Some(&".txt,image/*"));
        assert!(attributes(&json!({})).is_empty());
    }
}
