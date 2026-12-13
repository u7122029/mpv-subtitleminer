//! Brings Anki to the front after the page opens a card in Anki's browser.
//!
//! AnkiConnect's guiBrowse calls Qt's activateWindow(), which most systems ignore when Anki
//! isn't already the active app (Windows only flashes the taskbar button). The page can't
//! raise another app's windows itself, so it asks the server, which runs on the same machine.
//! Best effort: returns whether a window was raised (or the raise command ran).

/// Raises Anki's windows, with the card browser on top.
pub fn bring_anki_to_front() -> bool {
    imp::bring_anki_to_front()
}

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::{BOOL, CloseHandle, HWND, LPARAM, TRUE};
    use windows_sys::Win32::System::Threading::{
        AttachThreadInput, GetCurrentThreadId, OpenProcess, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, EnumWindows, GW_OWNER, GetForegroundWindow, GetWindow, GetWindowTextW,
        GetWindowThreadProcessId, HWND_NOTOPMOST, HWND_TOPMOST, IsIconic, IsWindowVisible,
        SW_RESTORE, SWP_NOMOVE, SWP_NOSIZE, SetForegroundWindow, SetWindowPos, ShowWindow,
    };

    struct AnkiWindow {
        hwnd: HWND,
        title: String,
    }

    fn process_file_name(pid: u32) -> Option<String> {
        // SAFETY: plain Win32 calls; the handle is closed before returning and the buffer
        // length is passed in and updated by the call.
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return None;
            }
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok =
                QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len);
            CloseHandle(handle);
            if ok == 0 {
                return None;
            }
            let path = String::from_utf16_lossy(&buf[..len as usize]);
            path.rsplit(['\\', '/']).next().map(str::to_owned)
        }
    }

    unsafe extern "system" fn collect(hwnd: HWND, lparam: LPARAM) -> BOOL {
        // SAFETY: lparam is the &mut Vec passed to EnumWindows below, alive for the call.
        let found = unsafe { &mut *(lparam as *mut Vec<AnkiWindow>) };
        // Visible top-level windows only (not tool windows owned by another window).
        if unsafe { IsWindowVisible(hwnd) } == 0 || !unsafe { GetWindow(hwnd, GW_OWNER) }.is_null()
        {
            return TRUE;
        }
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        if !process_file_name(pid).is_some_and(|name| name.eq_ignore_ascii_case("anki.exe")) {
            return TRUE;
        }
        let mut buf = [0u16; 512];
        let len = unsafe { GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
        let title = String::from_utf16_lossy(&buf[..len.max(0) as usize]);
        found.push(AnkiWindow { hwnd, title });
        TRUE
    }

    fn raise(hwnd: HWND) {
        // SAFETY: hwnd came from EnumWindows; these calls tolerate a window that has since
        // closed (they just fail).
        unsafe {
            if IsIconic(hwnd) != 0 {
                ShowWindow(hwnd, SW_RESTORE);
            }
            // Windows only lets the app that has the user's input take the foreground, so
            // borrow the current foreground thread's input state while raising.
            let foreground = GetForegroundWindow();
            let fg_thread = GetWindowThreadProcessId(foreground, std::ptr::null_mut());
            let this_thread = GetCurrentThreadId();
            let attached = fg_thread != 0
                && fg_thread != this_thread
                && AttachThreadInput(this_thread, fg_thread, TRUE) != 0;
            BringWindowToTop(hwnd);
            let focused = SetForegroundWindow(hwnd) != 0;
            if attached {
                AttachThreadInput(this_thread, fg_thread, 0);
            }
            if !focused {
                // Couldn't take focus: at least put it above other windows.
                let flags = SWP_NOMOVE | SWP_NOSIZE;
                SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, flags);
                SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, flags);
            }
        }
    }

    /// Anki's visible top-level windows, with the card browser last.
    fn find_windows() -> Vec<AnkiWindow> {
        let mut windows: Vec<AnkiWindow> = Vec::new();
        // SAFETY: the callback only uses lparam as the Vec above, which outlives the call.
        unsafe {
            EnumWindows(
                Some(collect),
                &mut windows as *mut Vec<AnkiWindow> as *mut c_void as LPARAM,
            )
        };
        // Raise the card browser last so it ends up on top of the main window.
        windows.sort_by_key(|w| w.title.starts_with("Browse"));
        windows
    }

    pub fn bring_anki_to_front() -> bool {
        let windows = find_windows();
        if windows.is_empty() {
            log::debug!("[anki] No Anki window found to raise");
            return false;
        }
        for w in &windows {
            raise(w.hwnd);
        }
        log::debug!("[anki] Raised {} Anki window(s)", windows.len());
        true
    }

    /// Lists the windows that would be raised, without raising them. Needs Anki running:
    /// `cargo test anki_windows -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn anki_windows() {
        let windows = find_windows();
        for w in &windows {
            println!("Anki window: {:?}", w.title);
        }
        assert!(
            !windows.is_empty(),
            "no Anki window found (is Anki running?)"
        );
    }
}

#[cfg(target_os = "macos")]
mod imp {
    pub fn bring_anki_to_front() -> bool {
        // Activating the app brings its frontmost window (the browser, just opened) forward.
        std::process::Command::new("osascript")
            .args(["-e", "tell application \"Anki\" to activate"])
            .status()
            .is_ok_and(|s| s.success())
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
mod imp {
    pub fn bring_anki_to_front() -> bool {
        // X11 only, and only if wmctrl is installed; Wayland doesn't let apps raise others.
        // Browser first, then fall back to any Anki window.
        let run = |args: &[&str]| {
            std::process::Command::new("wmctrl")
                .args(args)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .is_ok_and(|s| s.success())
        };
        run(&["-a", "Browse ("]) || run(&["-x", "-a", "anki"])
    }
}
