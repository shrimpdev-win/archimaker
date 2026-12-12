//! A non-inheritable, kill-on-close Job owns each provider and its helpers.
//! Windows closes the handle even when the application exits without dropping Rust state.
#[cfg(windows)]
mod imp {
    use std::io;
    use std::mem::size_of;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use tokio::process::{Child, Command};
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{
        OpenThread, ResumeThread, CREATE_NO_WINDOW, CREATE_SUSPENDED, THREAD_SUSPEND_RESUME,
    };

    pub struct ProcessTree(pub(super) OwnedHandle);

    impl ProcessTree {
        fn new() -> io::Result<Self> {
            // A null security attribute makes the job handle private to this process.
            let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if raw.is_null() {
                return Err(io::Error::last_os_error());
            }
            let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let success = unsafe {
                SetInformationJobObject(
                    raw,
                    JobObjectExtendedLimitInformation,
                    (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            };
            if success == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(Self(handle))
        }

        pub fn terminate(&self) {
            // Closing the handle also enforces termination on all return paths.
            unsafe {
                TerminateJobObject(self.0.as_raw_handle(), 1);
            }
        }
    }

    fn resume_primary_thread(pid: u32) -> io::Result<()> {
        // Tokio exposes the process handle but drops the initial thread handle. A newly
        // created suspended process has not executed user code or started any helpers.
        let raw = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
        if raw == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let snapshot = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut entry = THREADENTRY32 {
            dwSize: size_of::<THREADENTRY32>() as u32,
            ..Default::default()
        };
        let mut ok = unsafe { Thread32First(snapshot.as_raw_handle(), &mut entry) };
        while ok != 0 {
            if entry.th32OwnerProcessID == pid {
                let thread = unsafe { OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID) };
                if thread.is_null() {
                    return Err(io::Error::last_os_error());
                }
                let thread = unsafe { OwnedHandle::from_raw_handle(thread) };
                if unsafe { ResumeThread(thread.as_raw_handle()) } == u32::MAX {
                    return Err(io::Error::last_os_error());
                }
                return Ok(());
            }
            entry.dwSize = size_of::<THREADENTRY32>() as u32;
            ok = unsafe { Thread32Next(snapshot.as_raw_handle(), &mut entry) };
        }
        Err(io::Error::other("provider primary thread unavailable"))
    }

    pub fn spawn(cmd: &mut Command) -> io::Result<(Child, ProcessTree)> {
        let tree = ProcessTree::new()?;
        let mut child = cmd
            .creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED)
            .kill_on_drop(true)
            .spawn()?;
        let attach = || {
            let handle = child
                .raw_handle()
                .ok_or_else(|| io::Error::other("missing process handle"))?;
            if unsafe { AssignProcessToJobObject(tree.0.as_raw_handle(), handle) } == 0 {
                return Err(io::Error::last_os_error());
            }
            resume_primary_thread(
                child
                    .id()
                    .ok_or_else(|| io::Error::other("provider already exited"))?,
            )
        };
        if let Err(e) = attach() {
            let _ = child.start_kill();
            return Err(e);
        }
        Ok((child, tree))
    }
}

#[cfg(not(windows))]
mod imp {
    pub struct ProcessTree;
    impl ProcessTree {
        pub fn terminate(&self) {}
    }
    pub fn spawn(
        cmd: &mut tokio::process::Command,
    ) -> std::io::Result<(tokio::process::Child, ProcessTree)> {
        Ok((cmd.kill_on_drop(true).spawn()?, ProcessTree))
    }
}

pub use imp::{spawn, ProcessTree};

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::os::windows::io::AsRawHandle;
    use std::time::Duration;
    use windows_sys::Win32::System::JobObjects::IsProcessInJob;

    fn sleeper() -> (tokio::process::Child, ProcessTree) {
        spawn(
            tokio::process::Command::new("ping")
                .args(["-n", "30", "127.0.0.1"])
                .stdout(std::process::Stdio::null()),
        )
        .unwrap()
    }

    #[tokio::test]
    async fn provider_belongs_to_the_job_before_running() {
        let (mut child, tree) = sleeper();
        let mut member = 0;
        assert_ne!(
            unsafe {
                IsProcessInJob(
                    child.raw_handle().unwrap(),
                    tree.0.as_raw_handle(),
                    &mut member,
                )
            },
            0
        );
        assert_ne!(member, 0);
        tree.terminate();
        assert!(tokio::time::timeout(Duration::from_secs(5), child.wait())
            .await
            .unwrap()
            .is_ok());
    }

    #[tokio::test]
    async fn closing_the_handle_ends_the_provider() {
        let (mut child, tree) = sleeper();
        drop(tree);
        assert!(tokio::time::timeout(Duration::from_secs(5), child.wait())
            .await
            .unwrap()
            .is_ok());
    }
}
