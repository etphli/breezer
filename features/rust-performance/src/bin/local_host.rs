use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::env;
use std::fs::File;
use std::io::{self, BufRead, Read, Write};
use std::os::fd::{AsFd, AsRawFd};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};
use std::thread;
use std::time::{Duration, Instant};

const ORIGIN: &str = "chrome-extension://namgcidocfgliiedlkdafcmifpdfiakj/";
const CONFIG_DIRECTORY: &str = "Library/Application Support/io.github.etphli.breezer-integrations";
const MAX_REQUEST: usize = 16 * 1024 * 1024;
// Leave enough room to write both header and body before Node starts reading.
const MAX_HANDOFF_BODY: usize = 512 - 4;
const MAX_LOCAL_FILE: u64 = 64 * 1024;
const TOGGLES: [&str; 3] = ["enabled", "dashboardEnabled", "allowAI"];

fn main() -> ExitCode {
    let host = env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(Path::to_path_buf));
    let Some(host) = host else {
        return ExitCode::FAILURE;
    };
    let args: Vec<_> = env::args_os().skip(1).collect();
    let result = if args.as_slice() == [ORIGIN] {
        serve(&host)
    } else if args.as_slice() == ["--discover"] {
        Err(node_command(&host, "--discover").exec())
    } else {
        eprintln!("Breezer AI rejected the native messaging origin.");
        return ExitCode::FAILURE;
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("Breezer local host: {error}");
            ExitCode::FAILURE
        }
    }
}

fn serve(host: &Path) -> io::Result<()> {
    let home = env::var_os("HOME").map(PathBuf::from);
    let directory = home
        .filter(|path| path.is_absolute())
        .map(|path| path.join(CONFIG_DIRECTORY));
    // Leave any later frames in the original stdin pipe for Node after exec.
    let mut input = File::from(io::stdin().as_fd().try_clone_to_owned()?);
    while let Some(frame) = match read_frame(&mut input) {
        Ok(frame) => frame,
        Err(error) if error.kind() == io::ErrorKind::InvalidData => {
            write_frame(
                &mut io::stdout().lock(),
                &json!({"type":"error","error":"Invalid native messaging frame."}),
            )?;
            return Err(error);
        }
        Err(error) => return Err(error),
    } {
        let response = serde_json::from_slice(&frame)
            .ok()
            .and_then(|message| local_response(&message, directory.as_deref(), system_key));
        if let Some(response) = response {
            write_frame(&mut io::stdout().lock(), &response)?;
            continue;
        }
        drop(input);
        return forward(host, frame);
    }
    Ok(())
}

fn read_frame(input: &mut impl Read) -> io::Result<Option<Vec<u8>>> {
    let mut header = [0; 4];
    let bytes = input.read(&mut header)?;
    if bytes == 0 {
        return Ok(None);
    }
    input.read_exact(&mut header[bytes..])?;
    let length = u32::from_le_bytes(header) as usize;
    if length == 0 || length > MAX_REQUEST {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Invalid native messaging frame.",
        ));
    }
    let mut frame = vec![0; length];
    input.read_exact(&mut frame)?;
    Ok(Some(frame))
}

fn send_bytes(output: &mut impl Write, bytes: &[u8]) -> io::Result<()> {
    output.write_all(&(bytes.len() as u32).to_le_bytes())?;
    output.write_all(bytes)?;
    output.flush()
}

fn write_frame(output: &mut impl Write, value: &Value) -> io::Result<()> {
    send_bytes(output, &serde_json::to_vec(value)?)
}

fn exec_node(command: &mut Command, frame: &[u8]) -> io::Result<()> {
    let (reader, mut writer) = io::pipe()?;
    send_bytes(&mut writer, frame)?;
    drop(writer);
    let fd = reader.as_raw_fd();
    command.arg(format!("--breezer-handoff-fd={fd}"));
    // Keep this end of the private pipe open across exec. The original stdin
    // and stdout already belong to Chromium, and Node keeps using them.
    unsafe {
        command.pre_exec(move || {
            if libc::fcntl(fd, libc::F_SETFD, 0) < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    Err(command.exec())
}

fn node_command(host: &Path, argument: &str) -> Command {
    let runtime = host.join("../runtime");
    let path = format!("{}:/usr/bin:/bin:/usr/sbin:/sbin", runtime.display());
    let mut command = Command::new(runtime.join("node"));
    command
        .arg(host.join("main.mjs"))
        .arg(argument)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env("PATH", path);
    command
}

fn forward(host: &Path, frame: Vec<u8>) -> io::Result<()> {
    let mut command = node_command(host, ORIGIN);
    if frame.len() <= MAX_HANDOFF_BODY {
        return exec_node(&mut command, &frame);
    }
    let mut child = command.stdin(Stdio::piped()).spawn()?;
    let mut input = child.stdin.take().expect("pipe configured");
    thread::spawn(move || -> io::Result<()> {
        send_bytes(&mut input, &frame)?;
        let mut incoming = io::stdin().lock();
        // Read and write explicitly because Linux's splice-based copy can
        // delay replies on an open native messaging connection.
        loop {
            let chunk = match incoming.fill_buf() {
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                result => result?,
            };
            if chunk.is_empty() {
                return Ok(());
            }
            input.write_all(chunk)?;
            let count = chunk.len();
            incoming.consume(count);
        }
    });
    if child.wait()?.success() {
        return Ok(());
    }
    Err(io::Error::other("Node helper exited unsuccessfully"))
}

fn local_response(
    message: &Value,
    directory: Option<&Path>,
    token: impl FnOnce() -> Option<String>,
) -> Option<Value> {
    let id = message.get("id")?.as_str()?;
    if id.len() > 100
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    {
        return None;
    }
    match message.get("type")?.as_str()? {
        "organato-configure" => invalid_config_reply(message, id),
        "organato-view" => view_reply(message, id, directory?, token),
        _ => None,
    }
}

// The first request on this connection cannot invalidate a running Node list.
// Once a request needs Node, the whole stream stays with that host.
fn invalid_config_reply(message: &Value, id: &str) -> Option<Value> {
    let settings = message.get("settings")?.as_object()?;
    if TOGGLES
        .iter()
        .all(|key| settings.get(*key).is_none_or(Value::is_boolean))
    {
        return None;
    }
    Some(
        json!({ "type": "organato-result", "id": id, "ok": false, "error": "Invalid Organato setting." }),
    )
}

fn read_bounded(path: &Path) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    File::open(path)?
        .take(MAX_LOCAL_FILE + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_LOCAL_FILE {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "File exceeds local host limit",
        ));
    }
    Ok(bytes)
}

fn view_reply(
    message: &Value,
    id: &str,
    directory: &Path,
    token: impl FnOnce() -> Option<String>,
) -> Option<Value> {
    let config = match read_bounded(&directory.join("organato.json")) {
        Ok(bytes) => Some(serde_json::from_slice::<Value>(&bytes).ok()?),
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(_) => return None,
    };
    let mut result = json!({"enabled": false, "dashboardEnabled": true, "allowAI": false});
    if let Some(config) = config {
        for (key, value) in config.as_object()? {
            if !TOGGLES.contains(&key.as_str()) || !value.is_boolean() {
                return None;
            }
            result[key] = value.clone();
        }
    }

    let key = token();
    let dashboard = message.get("dashboardCache").and_then(Value::as_f64) == Some(1.0);
    let revision = if dashboard {
        match read_bounded(&directory.join("organato-cache-revision")) {
            Ok(bytes) if bytes.is_ascii() => String::from_utf8(bytes).ok()?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => String::new(),
            _ => return None,
        }
    } else {
        String::new()
    };
    result["connected"] = Value::Bool(key.is_some());
    if dashboard {
        // Match the Node host's existing cache fingerprint, including null
        // for a missing key. Never include the key in the returned object.
        let value = json!([
            1,
            key,
            result["enabled"],
            result["dashboardEnabled"],
            result["allowAI"],
            revision
        ]);
        let hash = Sha256::digest(serde_json::to_vec(&value).ok()?);
        result["cacheCapability"] = json!(1);
        result["fingerprint"] = Value::String(format!("{hash:x}"));
    }
    Some(json!({ "type": "organato-result", "id": id, "ok": true, "value": result }))
}

fn system_key() -> Option<String> {
    let mut command = Command::new("/usr/bin/security")
        .args([
            "find-generic-password",
            "-s",
            "io.github.etphli.breezer.organato",
            "-a",
            "breezer",
            "-w",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let output = command.stdout.take()?;
    let reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        let mut output = output.take(4096);
        let _ = output.read_to_end(&mut bytes);
        let _ = io::copy(&mut output.into_inner(), &mut io::sink());
        bytes
    });
    let deadline = Instant::now() + Duration::from_secs(30);
    let status = loop {
        match command.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_micros(250)),
            _ => {
                let _ = command.kill();
                let _ = command.wait();
                return None;
            }
        }
    };
    let text = String::from_utf8(reader.join().ok()?).ok()?;
    let key = text.trim();
    let token = key.strip_prefix("org_")?;
    (status.success()
        && token.len() == 43
        && token
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-'))
    .then(|| key.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_config_is_rejected_without_credentials() {
        let message =
            json!({"type":"organato-configure","id":"bad","settings":{"enabled":"false"}});
        let reply =
            local_response(&message, None, || panic!("keychain must stay untouched")).unwrap();
        assert_eq!(reply["error"], "Invalid Organato setting.");
        assert_eq!(reply["id"], "bad");
    }

    #[test]
    fn mutations_and_provider_requests_go_to_node() {
        for message in [
            json!({"type":"organato-configure","id":"config","settings":{"enabled":false}}),
            json!({"type":"chat","id":"chat"}),
            json!({"type":"update-status","id":"update"}),
        ] {
            assert!(
                local_response(&message, None, || panic!("keychain must stay untouched")).is_none()
            );
        }
    }

    #[test]
    fn dashboard_view_matches_the_node_fingerprint() {
        let directory =
            env::temp_dir().join(format!("breezer-local-host-test-{}", std::process::id()));
        std::fs::create_dir(&directory).unwrap();
        std::fs::write(directory.join("organato.json"), br#"{"enabled":false}"#).unwrap();
        let revision = directory.join("organato-cache-revision");
        std::fs::write(&revision, b"stale-revision").unwrap();
        let message = json!({"type":"organato-view","id":"view","dashboardCache":1});
        let reply = local_response(&message, Some(&directory), || {
            std::fs::write(&revision, b"fixture-revision").unwrap();
            Some(format!("org_{}", "x".repeat(43)))
        });
        std::fs::remove_dir_all(directory).unwrap();
        let value = &reply.unwrap()["value"];
        assert_eq!(value["enabled"], false);
        assert_eq!(value["connected"], true);
        assert_eq!(value["cacheCapability"], 1);
        assert_eq!(
            value["fingerprint"],
            "0cd2f610b29a76b17d8dcd1c846104d57d115ccc4f6c6a635bd2bbb43e8007b7"
        );
        assert!(value.get("key").is_none());
    }

    #[test]
    fn native_message_round_trip_rejects_truncation() {
        let mut bytes = Vec::new();
        let value = json!({"type":"organato-view","id":"my-id"});
        write_frame(&mut bytes, &value).unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&read_frame(&mut &bytes[..]).unwrap().unwrap())
                .unwrap(),
            value
        );
        assert!(read_frame(&mut &bytes[..bytes.len() - 1]).is_err());
        assert!(read_frame(&mut &[][..]).unwrap().is_none());
        assert!(read_frame(&mut &[0, 0, 0, 0][..]).is_err());
    }
}
