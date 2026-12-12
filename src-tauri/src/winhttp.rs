//! The caller selects a fixed provider and an application-built route.
//! Redirects are disabled before a request can carry an authorization header.

use crate::api_providers::Provider;
use crate::error::{CmdError, CmdResult};
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Default)]
pub(crate) struct Cancel(AtomicBool);

impl Cancel {
    pub(crate) fn stop(&self) {
        self.0.store(true, Ordering::Release);
    }

    pub(crate) fn check(&self) -> CmdResult<()> {
        if self.0.load(Ordering::Acquire) {
            Err(CmdError::new("aborted", "요청을 취소했습니다."))
        } else {
            Ok(())
        }
    }
}

#[cfg_attr(not(windows), allow(dead_code))] // Encoded here on every target, sent by WinHTTP on Windows.
pub(crate) struct Request {
    pub provider: Provider,
    pub path: String,
    pub content_type: String,
    pub body: Vec<u8>,
    /// Compile-time header line only (no user input can reach it).
    pub extra_header: Option<&'static str>,
    /// Whole-request deadline; also the wait for the first response byte.
    pub timeout_secs: u64,
}

/// Text, analysis and key checks.
pub(crate) const DEFAULT_TIMEOUT_SECS: u64 = 240;
/// Image requests: Google asks for at least 300 s for Nano Banana 3 at high
/// thinking or 4K output, which can stay silent until the image is done.
pub(crate) const IMAGE_TIMEOUT_SECS: u64 = 360;

#[cfg(not(windows))]
pub(crate) fn execute(_: Request, _: &str, _: &Cancel) -> CmdResult<(u32, Vec<u8>)> {
    Err(CmdError::new(
        "unsupported",
        "직접 API 연결은 Windows에서 지원합니다.",
    ))
}

#[cfg(windows)]
pub(crate) use windows::execute;

#[cfg(windows)]
mod windows {
    use super::*;
    use crate::limits::MAX_TOTAL_BYTES;
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};
    use std::sync::mpsc;
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Networking::WinHttp::*;

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(Some(0)).collect()
    }

    fn network_error() -> CmdError {
        CmdError::new(
            "network",
            "API 서버와 통신할 수 없습니다. 네트워크와 프록시 설정을 확인하세요.",
        )
    }

    fn ok(result: i32) -> CmdResult<()> {
        if result == 0 {
            Err(network_error())
        } else {
            Ok(())
        }
    }

    struct Handle(*mut c_void);
    impl Handle {
        fn new(raw: *mut c_void) -> CmdResult<Self> {
            if raw.is_null() {
                Err(network_error())
            } else {
                Ok(Self(raw))
            }
        }
    }
    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe { WinHttpCloseHandle(self.0) };
        }
    }

    fn option<T>(handle: &Handle, name: u32, value: &T) -> CmdResult<()> {
        ok(unsafe {
            WinHttpSetOption(
                handle.0,
                name,
                std::ptr::from_ref(value).cast(),
                std::mem::size_of::<T>() as u32,
            )
        })
    }

    type Event = (u32, u32);
    unsafe extern "system" fn callback(
        _: *mut c_void,
        context: usize,
        status: u32,
        _: *mut c_void,
        bytes: u32,
    ) {
        if context != 0 {
            // The request owns the sender through HANDLE_CLOSING, its last callback.
            // Take a local reference before signaling the thread that can drop it.
            let sender = unsafe { (&*(context as *const mpsc::Sender<Event>)).clone() };
            let _ = sender.send((status, bytes));
        }
    }

    struct Events {
        handle: Option<Handle>,
        sender: Box<mpsc::Sender<Event>>,
        rx: mpsc::Receiver<Event>,
    }

    impl Events {
        fn install(handle: Handle) -> CmdResult<Self> {
            let (tx, rx) = mpsc::channel();
            let sender = Box::new(tx);
            let context = std::ptr::from_ref(sender.as_ref()) as usize;
            option(&handle, WINHTTP_OPTION_CONTEXT_VALUE, &context)?;
            let flags = WINHTTP_CALLBACK_STATUS_HANDLE_CREATED
                | WINHTTP_CALLBACK_STATUS_HANDLE_CLOSING
                | WINHTTP_CALLBACK_FLAG_REQUEST_ERROR
                | WINHTTP_CALLBACK_FLAG_SENDREQUEST_COMPLETE
                | WINHTTP_CALLBACK_FLAG_HEADERS_AVAILABLE
                | WINHTTP_CALLBACK_FLAG_READ_COMPLETE;
            let previous = unsafe { WinHttpSetStatusCallback(handle.0, Some(callback), flags, 0) };
            if previous.is_some_and(|p| p as usize == usize::MAX) {
                return Err(network_error());
            }
            Ok(Self {
                handle: Some(handle),
                sender,
                rx,
            })
        }

        fn wait(&self, expected: u32, cancel: &Cancel, deadline: Instant) -> CmdResult<u32> {
            loop {
                cancel.check()?;
                if Instant::now() >= deadline {
                    return Err(CmdError::new("timeout", "API 응답 대기 시간이 지났습니다."));
                }
                let event = self.rx.recv_timeout(Duration::from_millis(100));
                cancel.check()?;
                match event {
                    Ok((event, size)) if event == expected => return Ok(size),
                    Err(mpsc::RecvTimeoutError::Timeout) => (),
                    _ => return Err(network_error()),
                }
            }
        }
    }
    impl Drop for Events {
        fn drop(&mut self) {
            // Cancel only after the asynchronous initiating WinHTTP call has
            // returned. The worker owns all handles. Wait for final release
            // before its read buffer, upload body and callback context go away.
            drop(self.handle.take());
            while let Ok((event, _)) = self.rx.recv() {
                if event == WINHTTP_CALLBACK_STATUS_HANDLE_CLOSING {
                    break;
                }
            }
        }
    }

    pub(crate) fn execute(
        request: Request,
        key: &str,
        cancel: &Cancel,
    ) -> CmdResult<(u32, Vec<u8>)> {
        cancel.check()?;
        if key.is_empty() || key.len() > 4096 || !key.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(CmdError::new("auth_invalid", "API 키의 형식을 확인하세요."));
        }
        let (host, auth) = match request.provider {
            Provider::OpenAi => ("api.openai.com", format!("Authorization: Bearer {key}")),
            Provider::Gemini => (
                "generativelanguage.googleapis.com",
                format!("x-goog-api-key: {key}"),
            ),
        };
        let mut headers = if request.content_type.is_empty() {
            auth
        } else {
            format!("{auth}\r\nContent-Type: {}", request.content_type)
        };
        if let Some(extra) = request.extra_header {
            headers.push_str("\r\n");
            headers.push_str(extra);
        }
        let headers = wide(&headers);
        let method = if request.body.is_empty() {
            "GET"
        } else {
            "POST"
        };
        let agent = wide("ArchiMaker/0.2");
        // These handles are confined to the blocking worker. Send/receive/read
        // are asynchronous so a cancellation can close an outstanding request.
        let session = Handle::new(unsafe {
            WinHttpOpen(
                agent.as_ptr(),
                WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                null(),
                null(),
                WINHTTP_FLAG_ASYNC,
            )
        })?;
        let tls12 = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2;
        let preferred = tls12 | WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3;
        if option(&session, WINHTTP_OPTION_SECURE_PROTOCOLS, &preferred).is_err() {
            // Older Windows 10 builds can reject the TLS 1.3 flag.
            option(&session, WINHTTP_OPTION_SECURE_PROTOCOLS, &tls12)?;
        }
        let timeout = Duration::from_secs(request.timeout_secs.max(1));
        let receive_ms = i32::try_from(timeout.as_millis()).unwrap_or(i32::MAX);
        ok(unsafe { WinHttpSetTimeouts(session.0, 30_000, 30_000, 30_000, receive_ms) })?;
        let connection =
            Handle::new(unsafe { WinHttpConnect(session.0, wide(host).as_ptr(), 443, 0) })?;
        let handle = Handle::new(unsafe {
            WinHttpOpenRequest(
                connection.0,
                wide(method).as_ptr(),
                wide(&request.path).as_ptr(),
                null(),
                null(),
                null(),
                WINHTTP_FLAG_SECURE,
            )
        })?;
        transfer(handle, &headers, &request.body, timeout, cancel)
    }

    fn transfer(
        handle: Handle,
        headers: &[u16],
        body: &[u8],
        timeout: Duration,
        cancel: &Cancel,
    ) -> CmdResult<(u32, Vec<u8>)> {
        let mut buffer = vec![0u8; 32 * 1024];
        option(
            &handle,
            WINHTTP_OPTION_DISABLE_FEATURE,
            &(WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES),
        )?;
        let raw = handle.0;
        let events = Events::install(handle)?;
        let deadline = Instant::now() + timeout;
        let body_size = u32::try_from(body.len())
            .map_err(|_| CmdError::new("bad_request", "요청 크기가 너무 큽니다."))?;
        cancel.check()?;
        ok(unsafe {
            WinHttpSendRequest(
                raw,
                headers.as_ptr(),
                (headers.len() - 1) as u32,
                if body_size == 0 {
                    null()
                } else {
                    body.as_ptr().cast()
                },
                body_size,
                body_size,
                std::ptr::from_ref(events.sender.as_ref()) as usize,
            )
        })?;
        events.wait(
            WINHTTP_CALLBACK_STATUS_SENDREQUEST_COMPLETE,
            cancel,
            deadline,
        )?;
        ok(unsafe { WinHttpReceiveResponse(raw, null_mut()) })?;
        events.wait(WINHTTP_CALLBACK_STATUS_HEADERS_AVAILABLE, cancel, deadline)?;
        let mut status = 0u32;
        let mut size = std::mem::size_of_val(&status) as u32;
        ok(unsafe {
            WinHttpQueryHeaders(
                raw,
                WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                null(),
                std::ptr::from_mut(&mut status).cast(),
                &mut size,
                null_mut(),
            )
        })?;
        let mut output = Vec::new();
        loop {
            cancel.check()?;
            ok(unsafe {
                WinHttpReadData(
                    raw,
                    buffer.as_mut_ptr().cast(),
                    buffer.len() as u32,
                    null_mut(),
                )
            })?;
            let n = events.wait(WINHTTP_CALLBACK_STATUS_READ_COMPLETE, cancel, deadline)? as usize;
            if n == 0 {
                break;
            }
            if n > buffer.len() || output.len() + n > MAX_TOTAL_BYTES {
                return Err(CmdError::new(
                    "response_too_large",
                    "API 응답 크기가 128MB를 초과했습니다.",
                ));
            }
            output.extend_from_slice(&buffer[..n]);
        }
        Ok((status, output))
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::sync::Arc;
        use std::thread;

        // The production entry point always supplies port 443 and SECURE.
        // Exercise the actual async callback lifetime on an offline loopback
        // HTTP server without storing credentials or requiring a test CA.
        fn loopback(port: u16, cancel: &Cancel) -> CmdResult<(u32, Vec<u8>)> {
            let session = Handle::new(unsafe {
                WinHttpOpen(
                    wide("local-test").as_ptr(),
                    WINHTTP_ACCESS_TYPE_NO_PROXY,
                    null(),
                    null(),
                    WINHTTP_FLAG_ASYNC,
                )
            })?;
            ok(unsafe { WinHttpSetTimeouts(session.0, 5000, 5000, 5000, 5000) })?;
            let conn = Handle::new(unsafe {
                WinHttpConnect(session.0, wide("127.0.0.1").as_ptr(), port, 0)
            })?;
            let req = Handle::new(unsafe {
                WinHttpOpenRequest(
                    conn.0,
                    wide("GET").as_ptr(),
                    wide("/").as_ptr(),
                    null(),
                    null(),
                    null(),
                    0,
                )
            })?;
            transfer(
                req,
                &wide("Accept: application/json"),
                &[],
                Duration::from_secs(5),
                cancel,
            )
        }
        #[test]
        fn a_cancel_between_open_and_send_releases_the_callback_context() {
            let (tx, rx) = mpsc::channel();
            let worker = thread::spawn(move || {
                let cancel = Cancel::default();
                cancel.stop();
                let result = loopback(443, &cancel);
                tx.send(result).unwrap();
            });
            let error = rx
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .unwrap_err();
            assert_eq!(serde_json::to_value(error).unwrap()["code"], "aborted");
            worker.join().unwrap();
        }
        #[test]
        fn winhttp_preserves_redirect_status_and_reads_the_response_body() {
            let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let port = listener.local_addr().unwrap().port();
            let server = thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                let mut bytes = [0; 1024];
                assert!(socket.read(&mut bytes).unwrap() > 0);
                socket.write_all(b"HTTP/1.1 302 Found\r\nLocation: /elsewhere\r\nContent-Length: 4\r\nConnection: close\r\n\r\nbody").unwrap();
            });
            let (status, body) = loopback(port, &Cancel::default()).unwrap();
            assert_eq!(status, 302);
            assert_eq!(body, b"body");
            server.join().unwrap();
        }
        #[test]
        fn winhttp_cancels_an_outstanding_receive_before_the_server_replies() {
            let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let port = listener.local_addr().unwrap().port();
            let cancel = Arc::new(Cancel::default());
            let server_cancel = cancel.clone();
            let server = thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut bytes = [0; 1024];
                assert!(socket.read(&mut bytes).unwrap() > 0);
                server_cancel.stop();
                // Hold the response open until the client cancels or times out.
                let _ = socket.read(&mut bytes);
            });
            let error = loopback(port, &cancel).unwrap_err();
            assert_eq!(serde_json::to_value(error).unwrap()["code"], "aborted");
            server.join().unwrap();
        }
    }
}
