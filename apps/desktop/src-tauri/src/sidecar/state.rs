use std::process::{Child, ChildStdin};
use std::sync::Mutex;

use super::types::SidecarStatus;

#[cfg(windows)]
pub(super) struct Win32JobHandle(pub(super) windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
unsafe impl Send for Win32JobHandle {}

#[cfg(windows)]
impl Drop for Win32JobHandle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(self.0);
            }
        }
    }
}

#[derive(Default)]
pub struct SidecarManager {
    pub running: bool,
    pub url: Option<String>,
    pub port: Option<u16>,
    pub pid: Option<u32>,
    pub secret: Option<String>,
    pub data_dir: Option<String>,
    pub server_instance_id: Option<String>,
    pub cloud_sync_warning: Option<String>,
    pub(super) child: Option<Child>,
    pub(super) stdin: Option<ChildStdin>,
    #[cfg(windows)]
    pub(super) job_handle: Option<Win32JobHandle>,
}

impl SidecarManager {
    pub fn snapshot(&self) -> SidecarStatus {
        SidecarStatus {
            running: self.running,
            url: self.url.clone(),
            port: self.port,
            pid: self.pid,
            secret: self.secret.clone(),
            data_dir: self.data_dir.clone(),
            server_instance_id: self.server_instance_id.clone(),
            cloud_sync_warning: self.cloud_sync_warning.clone(),
        }
    }

    pub(super) fn clear_process_state(&mut self) {
        self.running = false;
        self.url = None;
        self.port = None;
        self.pid = None;
        self.secret = None;
        self.server_instance_id = None;
        self.child = None;
        self.stdin = None;
        #[cfg(windows)]
        {
            self.job_handle = None;
        }
    }

    pub(super) fn refresh_liveness(&mut self) {
        if let Some(child) = self.child.as_mut() {
            match child.try_wait() {
                Ok(Some(_)) | Err(_) => {
                    self.clear_process_state();
                }
                Ok(None) => {}
            }
        } else if self.running {
            self.clear_process_state();
        }
    }
}

pub struct SidecarState(pub Mutex<SidecarManager>);

impl Default for SidecarState {
    fn default() -> Self {
        Self(Mutex::new(SidecarManager::default()))
    }
}

/// Generates a 256-bit cryptographically random secret encoded as 64 lowercase hex characters.
pub fn generate_sidecar_secret() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|err| format!("Failed to generate sidecar secret entropy: {err}"))?;
    let mut hex = String::with_capacity(64);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    Ok(hex)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_generation_has_256_bit_hex_entropy() {
        let s1 = generate_sidecar_secret().expect("secret generation succeeds");
        let s2 = generate_sidecar_secret().expect("secret generation succeeds");
        assert_eq!(s1.len(), 64);
        assert_eq!(s2.len(), 64);
        assert!(s1
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        assert_ne!(s1, s2);
    }
}
