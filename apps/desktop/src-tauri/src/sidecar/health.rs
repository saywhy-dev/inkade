use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

use super::types::SidecarReadyBeacon;

/// Parses a single stdout JSON line emitted by the Inkade Sidecar on readiness.
pub fn parse_sidecar_ready_line(line: &str) -> Option<SidecarReadyBeacon> {
    let trimmed = line.trim();
    if !trimmed.starts_with('{') {
        return None;
    }
    let beacon: SidecarReadyBeacon = serde_json::from_str(trimmed).ok()?;
    if beacon.kind != "sidecar_ready"
        || beacon.port == 0
        || beacon.pid == 0
        || beacon.server_instance_id.trim().is_empty()
        || beacon.url != format!("http://127.0.0.1:{}", beacon.port)
    {
        return None;
    }
    Some(beacon)
}

pub fn build_internal_shutdown_http_request(port: u16, secret: &str) -> String {
    format!(
        "POST /internal/shutdown HTTP/1.1\r\n\
         Host: 127.0.0.1:{port}\r\n\
         X-Inkade-Sidecar-Secret: {secret}\r\n\
         Content-Length: 0\r\n\
         Connection: close\r\n\r\n"
    )
}

pub fn send_internal_shutdown_request(port: u16, secret: &str) -> Result<u16, String> {
    let addr: SocketAddr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(500))
        .map_err(|err| format!("Failed to connect to sidecar shutdown endpoint: {err}"))?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1000)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(1000)));

    let req = build_internal_shutdown_http_request(port, secret);
    stream
        .write_all(req.as_bytes())
        .map_err(|err| format!("Failed to write shutdown HTTP request: {err}"))?;
    let _ = stream.flush();

    let mut buf = [0u8; 256];
    let n = stream
        .read(&mut buf)
        .map_err(|err| format!("Failed to read shutdown HTTP response: {err}"))?;
    let response_head = String::from_utf8_lossy(&buf[..n]);
    let status = response_head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| format!("Malformed shutdown HTTP response: {response_head}"))?;

    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    #[test]
    fn sidecar_ready_json_parsing_validates_fields() {
        let valid = r#"{"type":"sidecar_ready","url":"http://127.0.0.1:3456","port":3456,"pid":4242,"serverInstanceId":"srv_01ABC"}"#;
        let parsed = parse_sidecar_ready_line(valid).expect("valid ready beacon parses");
        assert_eq!(parsed.url, "http://127.0.0.1:3456");
        assert_eq!(parsed.port, 3456);
        assert_eq!(parsed.pid, 4242);
        assert_eq!(parsed.server_instance_id, "srv_01ABC");

        assert!(parse_sidecar_ready_line(r#"{"level":30,"msg":"hello"}"#).is_none());
        assert!(parse_sidecar_ready_line(
            r#"{"type":"sidecar_ready","url":"http://0.0.0.0:3456","port":3456,"pid":1,"serverInstanceId":"srv_1"}"#
        ).is_none());
        for bad in [
            r#"{"type":"sidecar_ready","url":"http://127.0.0.1:3456","port":3457,"pid":1,"serverInstanceId":"srv_1"}"#,
            r#"{"type":"sidecar_ready","url":"http://127.0.0.1:3456.evil","port":3456,"pid":1,"serverInstanceId":"srv_1"}"#,
            r#"{"type":"sidecar_ready","url":"http://127.0.0.1:3456/path","port":3456,"pid":1,"serverInstanceId":"srv_1"}"#,
            r#"{"type":"sidecar_ready","url":"http://127.0.0.1:3456?x=1","port":3456,"pid":1,"serverInstanceId":"srv_1"}"#,
            r#"{"type":"sidecar_ready","url":"http://127.0.0.1:0","port":3456,"pid":1,"serverInstanceId":"srv_1"}"#,
            r#"{"type":"sidecar_ready","url":"https://127.0.0.1:3456","port":3456,"pid":1,"serverInstanceId":"srv_1"}"#,
            r#"{"type":"sidecar_ready","url":"http://localhost:3456","port":3456,"pid":1,"serverInstanceId":"srv_1"}"#,
        ] {
            assert!(parse_sidecar_ready_line(bad).is_none(), "expected rejection: {bad}");
        }
        assert!(parse_sidecar_ready_line("not json").is_none());
    }

    #[test]
    fn send_internal_shutdown_request_sends_secret_header() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock shutdown listener");
        let port = listener.local_addr().unwrap().port();
        let expected_secret = "a".repeat(64);

        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut lines = Vec::new();
            loop {
                let mut line = String::new();
                let n = reader.read_line(&mut line).unwrap();
                if n == 0 || line == "\r\n" || line == "\n" {
                    break;
                }
                lines.push(line.trim_end().to_string());
            }
            stream
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\n\r\n{\"ok\":true}",
                )
                .unwrap();
            lines
        });

        let status = send_internal_shutdown_request(port, &expected_secret)
            .expect("shutdown HTTP request succeeds");
        assert_eq!(status, 200);

        let req_lines = handle.join().unwrap();
        assert_eq!(
            req_lines.first().map(String::as_str),
            Some("POST /internal/shutdown HTTP/1.1")
        );
        assert!(req_lines.iter().any(
            |l| l.eq_ignore_ascii_case(&format!("X-Inkade-Sidecar-Secret: {expected_secret}"))
        ));
    }
}
