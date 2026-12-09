//! Still Bird engine for the Electron shell.
//!
//! Electron's main process starts this binary and writes one JSON request per
//! line to stdin: `{"id":1,"cmd":"scan_folder","args":{"path":"…"}}`. Each
//! request runs on its own thread and answers with one line on stdout:
//! `{"id":1,"ok":…}` or `{"id":1,"error":"…"}`. A long request may first write
//! event lines, `{"id":1,"event":"scan_progress","data":…}`: a scan reports how
//! far it is, and with `scan_photos` hands over the photos it has finished with.
//! The engine exits when stdin closes, so it never outlives the window that
//! started it.

use std::io::{self, BufRead, Write};
use std::sync::{Arc, Mutex};
use std::thread;

use serde::Deserialize;
use serde_json::{json, Value};
use still_session::BrowseSession;

mod dispatch;

#[derive(Deserialize)]
struct Request {
    id: u64,
    cmd: String,
    #[serde(default)]
    args: Value,
}

fn main() {
    let session = Arc::new(BrowseSession::new());
    let out = Arc::new(Mutex::new(io::stdout()));
    let stdin = io::stdin();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let request: Request = match serde_json::from_str(&line) {
            Ok(request) => request,
            Err(error) => {
                eprintln!("still-engine: ignored a request that was not valid JSON: {error}");
                continue;
            }
        };
        let session = Arc::clone(&session);
        let out = Arc::clone(&out);
        let scan_ticket = dispatch::prepare_scan(&session, &request.cmd);
        thread::spawn(move || {
            let write = |line: Value| {
                let Ok(mut text) = serde_json::to_string(&line) else { return };
                text.push('\n');
                let mut out = out.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                if out.write_all(text.as_bytes()).and_then(|_| out.flush()).is_err() {
                    std::process::exit(0);
                }
            };
            let id = request.id;
            let emit = |event: &str, data: Value| write(json!({ "id": id, "event": event, "data": data }));
            write(match dispatch::run_prepared(&session, &request.cmd, request.args, scan_ticket, &emit) {
                Ok(value) => json!({ "id": id, "ok": value }),
                Err(error) => json!({ "id": id, "error": error }),
            });
        });
    }
}
