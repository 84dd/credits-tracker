//! 直接读取企业额度：解密 CodeBuddy 客户端会话 → 调 meter 接口。
//!
//! 依赖链：钥匙串主密钥 → 解 SecretStorage 里的 accessToken → 带 x-enterprise-id 请求
//! `/billing/meter/get-enterprise-user-usage`。全程只读，令牌不落盘。

use crate::spawn_cmd;

use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use aes::Aes128;
use serde_json::Value;
use std::process::Command;

type Aes128CbcDec = cbc::Decryptor<Aes128>;

/// 企业额度快照
#[derive(serde::Serialize, Clone)]
pub struct EnterpriseQuota {
    /// 月度限额
    pub total: f64,
    /// 已消耗
    pub used: f64,
    /// 剩余（total - used）
    pub remaining: f64,
    /// 计费周期开始（YYYY-MM-DD）
    pub cycle_start: String,
    /// 计费周期结束（YYYY-MM-DD）
    pub cycle_end: String,
    /// 重置日（YYYY-MM-DD）
    pub reset_date: String,
    pub enterprise_id: String,
    pub display_name: String,
}

/// 单日用量
#[derive(serde::Serialize, Clone)]
pub struct DailyUsage {
    pub date: String,
    pub credit: f64,
}

const KEYCHAIN_SERVICE: &str = "CodeBuddy CN Safe Storage";
const USAGE_URL: &str = "https://www.codebuddy.cn/billing/meter/get-enterprise-user-usage";
const DAILY_URL: &str = "https://www.codebuddy.cn/billing/meter/get-user-daily-usage";
const REQUEST_URL: &str = "https://www.codebuddy.cn/billing/meter/get-user-request-usage";


pub fn fetch_enterprise_quota() -> Result<EnterpriseQuota, String> {
    let session = read_session()?;
    let body = request_usage(&session.token, &session.enterprise_id)?;

    let credit = body["credit"].as_f64().ok_or("响应缺少 credit")?;
    let limit = body["limitNum"].as_f64().ok_or("响应缺少 limitNum")?;
    let cycle_start = date_part(&body, "cycleStartTime");
    let cycle_end = date_part(&body, "cycleEndTime");
    let reset_date = date_part(&body, "cycleResetTime");

    Ok(EnterpriseQuota {
        total: limit,
        used: credit,
        remaining: (limit - credit).max(0.0),
        cycle_start,
        cycle_end,
        reset_date,
        enterprise_id: session.enterprise_id,
        display_name: session.display_name,
    })
}

/// 单次请求明细（一次对话一条）
#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RequestUsage {
    pub request_id: String,
    pub credit: f64,
    pub model: String,
    pub client: String,
    pub agent_purpose: String,
    pub app_type: String,
    pub request_time: String,
}

/// 拉全周期内的请求明细，自动翻页
pub fn fetch_request_usage(start: &str, end: &str) -> Result<Vec<RequestUsage>, String> {
    let session = read_session()?;
    let mut out: Vec<RequestUsage> = Vec::new();
    let mut token = String::new();
    for _ in 0..30 {
        let body = format!(
            r#"{{"startTime":"{start} 00:00:00","endTime":"{end} 23:59:59","timezone":"Asia/Shanghai","pageSize":100,"version":2,"pageToken":"{token}"}}"#
        );
        let json = post_json(REQUEST_URL, &session.token, &session.enterprise_id, &body)?;
        let rows = json["data"]["data"]
            .as_array()
            .ok_or("请求明细响应异常".to_string())?;
        for r in rows {
            out.push(RequestUsage {
                request_id: r["requestId"].as_str().unwrap_or("").to_string(),
                credit: r["credit"].as_f64().unwrap_or(0.0),
                model: r["model"].as_str().unwrap_or("").to_string(),
                client: r["client"].as_str().unwrap_or("").to_string(),
                agent_purpose: r["agentPurpose"].as_str().unwrap_or("").to_string(),
                app_type: r["appType"].as_str().unwrap_or("").to_string(),
                request_time: r["requestTime"].as_str().unwrap_or("").to_string(),
            });
        }
        token = json["data"]["nextPageToken"]
            .as_str()
            .unwrap_or("")
            .to_string();
        if token.is_empty() {
            break;
        }
    }
    Ok(out)
}


pub fn fetch_daily_usage(start: &str, end: &str) -> Result<Vec<DailyUsage>, String> {
    let session = read_session()?;
    let body = format!(
        r#"{{"startTime":"{start} 00:00:00","endTime":"{end} 23:59:59","pageNum":1,"pageSize":100}}"#
    );
    let json = post_json(DAILY_URL, &session.token, &session.enterprise_id, &body)?;

    let rows = json["data"]["data"]
        .as_array()
        .ok_or("每日用量响应异常".to_string())?;
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let date = row["date"].as_str().unwrap_or("").to_string();
        let credit = row["credit"].as_f64().unwrap_or(0.0);
        if !date.is_empty() {
            out.push(DailyUsage { date, credit });
        }
    }
    Ok(out)
}


fn date_part(v: &Value, key: &str) -> String {
    v[key]
        .as_str()
        .and_then(|s| s.split(' ').next())
        .unwrap_or("")
        .to_string()
}

struct Session {
    token: String,
    enterprise_id: String,
    display_name: String,
}

fn read_session() -> Result<Session, String> {
    // macOS：钥匙串主密钥；Windows：DPAPI 无需密码
    let password = session_password()?;
    let secret = read_secret_blob()?;
    let plain = decrypt(&secret, &password)?;
    let json: Value = serde_json::from_slice(&plain).map_err(|e| format!("会话解析失败：{e}"))?;

    let token = json["auth"]["accessToken"]
        .as_str()
        .ok_or("会话里没有 accessToken")?
        .to_string();
    let enterprise_id = json["account"]["enterpriseId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("当前会话不是企业账号")?
        .to_string();
    let display_name = json["account"]["displayName"]
        .as_str()
        .unwrap_or("")
        .to_string();

    Ok(Session {
        token,
        enterprise_id,
        display_name,
    })
}

/// 各平台的解密口令：macOS 用钥匙串主密钥，Windows DPAPI 不需要
#[cfg(target_os = "macos")]
fn session_password() -> Result<String, String> {
    keychain_password()
}

#[cfg(not(target_os = "macos"))]
fn session_password() -> Result<String, String> {
    Ok(String::new())
}

/// 从系统钥匙串读取 safeStorage 主密钥（仅 macOS）
#[cfg(target_os = "macos")]
fn keychain_password() -> Result<String, String> {
    let out = Command::new("security")
        .args(["find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"])
        .output()
        .map_err(|e| format!("调用 security 失败：{e}"))?;
    if !out.status.success() {
        return Err("读取钥匙串失败（可能未授权）".to_string());
    }
    let pw = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if pw.is_empty() {
        return Err("钥匙串主密钥为空".to_string());
    }
    Ok(pw)
}

/// 从 VS Code 的 state.vscdb 取出加密的会话 blob
#[cfg(target_os = "macos")]
fn read_secret_blob() -> Result<Vec<u8>, String> {
    let db = dirs_state_db()?;
    let out = Command::new("sqlite3")
        .arg(&db)
        .arg("select value from ItemTable where key like '%accessTokencn%' limit 1;")
        .output()
        .map_err(|e| format!("调用 sqlite3 失败：{e}"))?;
    if !out.status.success() {
        return Err("读取客户端会话数据库失败".to_string());
    }
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if text.is_empty() {
        return Err("客户端里没有找到登录会话".to_string());
    }
    let json: Value = serde_json::from_str(&text).map_err(|e| format!("会话格式异常：{e}"))?;
    let data = json["data"].as_array().ok_or("会话数据格式异常")?;
    let mut bytes = Vec::with_capacity(data.len());
    for item in data {
        bytes.push(item.as_u64().ok_or("会话字节异常")? as u8);
    }
    Ok(bytes)
}

#[cfg(target_os = "windows")]
fn read_secret_blob() -> Result<Vec<u8>, String> {
    use rusqlite::Connection;
    let db = dirs_state_db()?;
    let conn = Connection::open(&db).map_err(|e| format!("打开会话数据库失败：{e}"))?;
    let val: String = conn
        .query_row(
            "select value from ItemTable where key like '%accessTokencn%' limit 1;",
            [],
            |r| r.get(0),
        )
        .map_err(|_| "客户端里没有找到登录会话".to_string())?;
    let json: Value = serde_json::from_str(&val).map_err(|e| format!("会话格式异常：{e}"))?;
    let data = json["data"].as_array().ok_or("会话数据格式异常")?;
    let mut bytes = Vec::with_capacity(data.len());
    for item in data {
        bytes.push(item.as_u64().ok_or("会话字节异常")? as u8);
    }
    Ok(bytes)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn read_secret_blob() -> Result<Vec<u8>, String> {
    Err("当前平台暂未实现会话读取".to_string())
}

#[cfg(target_os = "macos")]
fn dirs_state_db() -> Result<std::path::PathBuf, String> {
    let home = std::env::var("HOME").map_err(|_| "无法定位用户目录")?;
    let path = std::path::PathBuf::from(home)
        .join("Library/Application Support/CodeBuddy CN/User/globalStorage/state.vscdb");
    if !path.exists() {
        return Err("未找到 CodeBuddy 客户端数据目录".to_string());
    }
    Ok(path)
}

#[cfg(target_os = "windows")]
fn dirs_state_db() -> Result<std::path::PathBuf, String> {
    let appdata = std::env::var("APPDATA").map_err(|_| "无法定位用户目录")?;
    let path = std::path::PathBuf::from(appdata)
        .join("CodeBuddy CN/User/globalStorage/state.vscdb");
    if !path.exists() {
        return Err("未找到 CodeBuddy 客户端数据目录".to_string());
    }
    Ok(path)
}

/// Electron safeStorage：v10 + AES-128-CBC，密钥 PBKDF2-SHA1(pw, "saltysalt", 1003)
#[cfg(target_os = "macos")]
fn decrypt(raw: &[u8], password: &str) -> Result<Vec<u8>, String> {
    if raw.len() < 4 || &raw[..3] != b"v10" {
        return Err("会话加密格式不符".to_string());
    }
    let ciphertext = &raw[3..];
    let mut key = [0u8; 16];
    pbkdf2::pbkdf2_hmac::<sha1::Sha1>(password.as_bytes(), b"saltysalt", 1003, &mut key);
    let iv = [0x20u8; 16];

    let mut buf = ciphertext.to_vec();
    let plain = Aes128CbcDec::new(&key.into(), &iv.into())
        .decrypt_padded_mut::<Pkcs7>(&mut buf)
        .map_err(|_| "会话解密失败".to_string())?;
    Ok(plain.to_vec())
}

/// Windows：Electron safeStorage 用 DPAPI，密文可能带 v10 前缀
#[cfg(target_os = "windows")]
fn decrypt(raw: &[u8], _password: &str) -> Result<Vec<u8>, String> {
    use base64::Engine;
    let blob = if raw.len() >= 3 && &raw[..3] == b"v10" { &raw[3..] } else { raw };
    if blob.is_empty() {
        return Err("会话密文为空".to_string());
    }
    let b64 = base64::engine::general_purpose::STANDARD.encode(blob);
    let script = format!(
        r#"Add-Type -AssemblyName System.Security
$b = [Convert]::FromBase64String('{b64}')
$p = [System.Security.Cryptography.ProtectedData]::Unprotect($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[Convert]::ToBase64String($p)"#
    );
    let out = spawn_cmd("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .output()
        .map_err(|e| format!("调用 PowerShell 失败：{e}"))?;
    if !out.status.success() {
        return Err("DPAPI 解密失败（可能不是当前用户加密的数据）".to_string());
    }
    let b64out = String::from_utf8_lossy(&out.stdout).trim().to_string();
    base64::engine::general_purpose::STANDARD
        .decode(b64out)
        .map_err(|e| format!("DPAPI 输出解析失败：{e}"))
}

/// Linux 等其他平台：暂无实现
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn decrypt(_raw: &[u8], _password: &str) -> Result<Vec<u8>, String> {
    Err("当前平台暂未实现会话解密".to_string())
}

fn request_usage(token: &str, enterprise_id: &str) -> Result<Value, String> {
    let json = post_json(USAGE_URL, token, enterprise_id, "{}")?;
    json["data"]
        .as_object()
        .map(|_| json["data"].clone())
        .ok_or("额度响应缺少 data".to_string())
}

/// 统一的带鉴权 POST —— 只读接口，body 由调用方给
fn post_json(url: &str, token: &str, enterprise_id: &str, body: &str) -> Result<Value, String> {
    let auth = format!("Authorization: Bearer {token}");
    let eid = format!("x-enterprise-id {enterprise_id}");
    let out = spawn_cmd("curl")
        .args([
            "-sS",
            "-m",
            "20",
            "-X",
            "POST",
            url,
            "-H",
            &auth,
            "-H",
            &eid,
            "-H",
            "x-client-platform: web",
            "-H",
            "Content-Type: application/json",
            "-d",
            body,
        ])
        .output()
        .map_err(|e| format!("请求额度失败：{e}"))?;
    if !out.status.success() {
        return Err(format!(
            "请求额度失败：{}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let json: Value = serde_json::from_str(&text).map_err(|_| "额度响应不是 JSON".to_string())?;
    if json["code"].as_i64() != Some(0) {
        return Err(format!(
            "额度接口返回错误：{}",
            json["msg"].as_str().unwrap_or("未知")
        ));
    }
    Ok(json)
}
