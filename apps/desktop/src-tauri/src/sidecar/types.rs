use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SidecarStatus {
    pub running: bool,
    pub url: Option<String>,
    pub port: Option<u16>,
    pub pid: Option<u32>,
    pub secret: Option<String>,
    pub data_dir: Option<String>,
    pub server_instance_id: Option<String>,
    pub cloud_sync_warning: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncVerdict {
    pub is_cloud_synced: bool,
    pub provider: Option<String>,
    pub resolved_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SidecarReadyBeacon {
    #[serde(rename = "type")]
    pub kind: String,
    pub url: String,
    pub port: u16,
    pub pid: u32,
    pub server_instance_id: String,
}
