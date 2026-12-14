use serde::Serialize;
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::time::UNIX_EPOCH;

/// 本机登录态里可公开的账号身份。token 一律不读、不传、不落库。
#[derive(Debug, Clone, Serialize)]
pub struct LocalAccount {
    pub uid: String,
    #[serde(rename = "accountType")]
    pub account_type: String,
    #[serde(rename = "uniqueUserId")]
    pub unique_user_id: Option<String>,
    /// 企业账号标记（enterpriseId 非空。注意 isCurrentOneIdEnterprise 在企业号上也可能为 false）
    pub enterprise: bool,
    /// 展示名：displayName / enterpriseUserName（企业号明文）
    #[serde(rename = "displayName")]
    pub display_name: Option<String>,
    /// 企业名称
    #[serde(rename = "enterpriseName")]
    pub enterprise_name: Option<String>,
    #[serde(rename = "enterpriseId")]
    pub enterprise_id: Option<String>,
    /// 个人号昵称（企业号可能是邮箱），加密时为空
    pub nickname: Option<String>,
    /// QQ/微信 uin，个人号明文，企业号可能为空
    pub uin: Option<String>,
    /// SSO 域，企业账号通常有值
    pub sso: Option<String>,
    /// API 域，如 www.workbuddy.cn
    pub domain: Option<String>,
    /// access token 到期时间（毫秒时间戳），仅用于提示是否过期
    #[serde(rename = "expiresAt")]
    pub expires_at: Option<i64>,
    #[serde(rename = "expired")]
    pub expired: bool,
    pub file: String,
    #[serde(rename = "modifiedAt")]
    pub modified_at: i64,
}

#[cfg(target_os = "macos")]
fn auth_dir() -> Option<PathBuf> {
    let home = std::env::var("HOME").ok()?;
    Some(
        PathBuf::from(home)
            .join("Library/Application Support/CodeBuddyExtension/Data/Public/auth"),
    )
}

#[cfg(target_os = "windows")]
fn auth_dir() -> Option<PathBuf> {
    let local = std::env::var("LOCALAPPDATA").ok()?;
    Some(PathBuf::from(local).join("CodeBuddyExtension/Data/Public/auth"))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn auth_dir() -> Option<PathBuf> {
    let home = std::env::var("HOME").ok()?;
    Some(PathBuf::from(home).join(".config/CodeBuddyExtension/Data/Public/auth"))
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn str_at(value: &serde_json::Value, path: &[&str]) -> Option<String> {
    let mut cur = value;
    for key in path {
        cur = cur.get(key)?;
    }
    cur.as_str().map(|s| s.to_string()).filter(|s| !s.is_empty())
}

fn bool_at(value: &serde_json::Value, path: &[&str]) -> bool {
    let mut cur = value;
    for key in path {
        match cur.get(key) {
            Some(next) => cur = next,
            None => return false,
        }
    }
    cur.as_bool().unwrap_or(false)
}

fn i64_at(value: &serde_json::Value, path: &[&str]) -> Option<i64> {
    let mut cur = value;
    for key in path {
        cur = cur.get(key)?;
    }
    cur.as_i64()
}

/// 扫描官方客户端凭证目录，按 uid 去重取最新文件。
pub fn list_accounts() -> Result<Vec<LocalAccount>, String> {
    let dir = auth_dir().ok_or_else(|| "无法定位凭证目录".to_string())?;
    let entries = fs::read_dir(&dir)
        .map_err(|e| format!("凭证目录不可读（{}）：{e}", dir.display()))?;

    let mut map: BTreeMap<String, LocalAccount> = BTreeMap::new();

    for entry in entries.flatten() {
        let path = entry.path();
        let name = match path.file_name().and_then(|n| n.to_str()) {
            Some(n) => n.to_string(),
            None => continue,
        };
        if !name.ends_with(".info") || name.contains(".observation.") {
            continue;
        }

        let text = match fs::read_to_string(&path) {
            Ok(t) => t,
            Err(_) => continue,
        };
        let value: serde_json::Value = match serde_json::from_str(&text) {
            Ok(v) => v,
            Err(_) => continue,
        };

        let uid = match str_at(&value, &["account", "uid"]) {
            Some(uid) => uid,
            None => continue,
        };

        let modified_at = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);

        let expires_at = i64_at(&value, &["auth", "expiresAt"]);
        let enterprise = bool_at(&value, &["account", "isCurrentOneIdEnterprise"])
            || str_at(&value, &["account", "enterpriseId"]).is_some();

        let account = LocalAccount {
            uid: uid.clone(),
            account_type: str_at(&value, &["account", "type"]).unwrap_or_else(|| "unknown".into()),
            unique_user_id: str_at(&value, &["account", "uniqueUserId"]),
            enterprise,
            display_name: str_at(&value, &["account", "displayName"]),
            enterprise_name: str_at(&value, &["account", "enterpriseName"]),
            enterprise_id: str_at(&value, &["account", "enterpriseId"]),
            nickname: str_at(&value, &["account", "nickname"]),
            uin: str_at(&value, &["account", "uin"]),
            sso: str_at(&value, &["account", "sso", "domain"]),
            domain: str_at(&value, &["auth", "domain"]),
            expires_at,
            expired: expires_at.map(|t| t < now_ms()).unwrap_or(false),
            file: name,
            modified_at,
        };

        match map.get(&uid) {
            Some(existing) if existing.modified_at >= modified_at => {}
            _ => {
                map.insert(uid, account);
            }
        }
    }

    let mut list: Vec<LocalAccount> = map.into_values().collect();
    list.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
    Ok(list)
}
