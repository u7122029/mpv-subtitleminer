//! Serves the web page over plain HTTP on the WebSocket port.
//!
//! Opening the page from `http://127.0.0.1:<port>/` instead of from disk means AnkiConnect
//! accepts its requests with its default settings (it allows `http://127.0.0.1:<any port>`
//! when `http://localhost` is in `webCorsOriginList`, which it is out of the box), so users
//! no longer have to edit AnkiConnect's CORS list.
//!
//! Each connection's request head is peeked, not read: WebSocket handshakes are left in the
//! socket untouched for tungstenite, and everything else gets a one-shot HTTP response.

use std::io;
use std::path::Path;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::{Duration, Instant, sleep, timeout_at};

const MAX_HEAD_BYTES: usize = 16 * 1024;
const HEAD_TIMEOUT: Duration = Duration::from_secs(10);

/// Waits for the full request head (up to the blank line) without consuming it.
/// Returns None if the client closed the connection or sent an oversized head.
pub async fn peek_request_head(stream: &TcpStream) -> io::Result<Option<String>> {
    let mut buf = vec![0u8; MAX_HEAD_BYTES];
    let deadline = Instant::now() + HEAD_TIMEOUT;
    let mut last_len = 0;
    loop {
        let n = timeout_at(deadline, stream.peek(&mut buf))
            .await
            .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "request head timed out"))??;
        if n == 0 {
            return Ok(None);
        }
        if let Some(end) = buf[..n].windows(4).position(|w| w == b"\r\n\r\n") {
            return Ok(Some(String::from_utf8_lossy(&buf[..end + 4]).into_owned()));
        }
        if n == buf.len() {
            return Ok(None);
        }
        // peek() returns straight away while the head is incomplete; back off until more
        // bytes arrive rather than spinning.
        if n == last_len {
            if Instant::now() >= deadline {
                return Err(io::Error::new(io::ErrorKind::TimedOut, "request head timed out"));
            }
            sleep(Duration::from_millis(10)).await;
        }
        last_len = n;
    }
}

/// True if the request asks to upgrade to a WebSocket.
pub fn is_websocket_upgrade(head: &str) -> bool {
    head.lines().skip(1).any(|line| {
        line.split_once(':').is_some_and(|(name, value)| {
            name.trim().eq_ignore_ascii_case("upgrade")
                && value.to_ascii_lowercase().contains("websocket")
        })
    })
}

/// Answers a plain HTTP request: the page at `/` (or `/index.html`), 404 for anything else.
pub async fn serve(mut stream: TcpStream, head: &str, page_path: &Path) -> io::Result<()> {
    // Consume the head we peeked at, so closing the socket doesn't reset the connection
    // before the client has read the response.
    let mut consumed = vec![0u8; head.len()];
    stream.read_exact(&mut consumed).await?;

    let mut parts = head.lines().next().unwrap_or("").split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");
    let path = target.split(['?', '#']).next().unwrap_or("");

    let (status, content_type, body): (&str, &str, Vec<u8>) = match (method, path) {
        ("GET" | "HEAD", "/" | "/index.html") => match tokio::fs::read(page_path).await {
            Ok(page) => ("200 OK", "text/html; charset=utf-8", page),
            Err(e) => {
                log::warn!("[http] Could not read page at {}: {}", page_path.display(), e);
                (
                    "404 Not Found",
                    "text/plain; charset=utf-8",
                    format!(
                        "mpv-subtitleminer: index.html not found at {}\n",
                        page_path.display()
                    )
                    .into_bytes(),
                )
            }
        },
        ("GET" | "HEAD", _) => (
            "404 Not Found",
            "text/plain; charset=utf-8",
            b"Not found\n".to_vec(),
        ),
        _ => (
            "405 Method Not Allowed",
            "text/plain; charset=utf-8",
            b"Method not allowed\n".to_vec(),
        ),
    };

    let response_head = format!(
        "HTTP/1.1 {status}\r\n\
         Content-Type: {content_type}\r\n\
         Content-Length: {}\r\n\
         Cache-Control: no-store\r\n\
         X-Content-Type-Options: nosniff\r\n\
         Referrer-Policy: no-referrer\r\n\
         Connection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(response_head.as_bytes()).await?;
    if method != "HEAD" {
        stream.write_all(&body).await?;
    }
    stream.shutdown().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_websocket_upgrade() {
        let ws = "GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n";
        assert!(is_websocket_upgrade(ws));
        let ws_case = "GET / HTTP/1.1\r\nupgrade: WebSocket\r\n\r\n";
        assert!(is_websocket_upgrade(ws_case));
        let plain = "GET / HTTP/1.1\r\nHost: x\r\nAccept: text/html\r\n\r\n";
        assert!(!is_websocket_upgrade(plain));
        // The request line itself never counts as a header.
        let tricky = "GET /upgrade:websocket HTTP/1.1\r\nHost: x\r\n\r\n";
        assert!(!is_websocket_upgrade(tricky));
    }
}
