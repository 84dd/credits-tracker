use base64::engine::general_purpose::STANDARD;
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};

/// 通过 WorkBuddy 本机 IPC 读取额度。
///
/// 桌面端在本机开了一个受 ticket 保护的 socket，相对路径的 billing 请求
/// 由守护进程自行附加登录凭证 —— 所以这里既不解密 token，也拿不到 token。
#[cfg(unix)]
pub fn fetch_quota() -> Result<serde_json::Value, String> {
    unix::request("POST", "/billing/meter/get-user-resource-summary", "{}")
}

/// 当前登录账号的资料（含 uid、nickname），用于核对额度归属
#[cfg(unix)]
pub fn fetch_account_profile() -> Result<serde_json::Value, String> {
    unix::request("GET", "/v2/plugin/account", "")
}

#[cfg(not(unix))]
pub fn fetch_quota() -> Result<serde_json::Value, String> {
    Err("当前平台暂未实现本机 IPC 通道".to_string())
}

#[cfg(not(unix))]
pub fn fetch_account_profile() -> Result<serde_json::Value, String> {
    Err("当前平台暂未实现本机 IPC 通道".to_string())
}

#[cfg(unix)]
mod unix {
    use super::*;
    use base64::Engine as _;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use serde_json::{Value, json};
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::net::UnixStream;
    use std::time::Duration;

    pub fn request(method: &str, path: &str, body: &str) -> Result<Value, String> {
        let home = std::env::var("HOME").map_err(|_| "无法读取 HOME".to_string())?;
        let discovery_path = std::path::Path::new(&home)
            .join(".workbuddy")
            .join("wbipc")
            .join("endpoint.json");

        let text = std::fs::read_to_string(&discovery_path).map_err(|_| {
            "WorkBuddy 未运行或未登录（找不到本机连接信息）".to_string()
        })?;
        let discovery: Value = serde_json::from_str(&text)
            .map_err(|_| "本机连接信息格式异常".to_string())?;

        let endpoint = discovery["endpoint"]
            .as_str()
            .ok_or_else(|| "本机连接信息缺少 endpoint".to_string())?
            .to_string();
        let ticket = discovery["ticket"]
            .as_str()
            .ok_or_else(|| "本机连接信息缺少 ticket".to_string())?
            .to_string();

        if ticket.len() != 43 {
            return Err("ticket 形态异常".to_string());
        }

        let stream = UnixStream::connect(&endpoint).map_err(|_| "无法连接本地代理".to_string())?;
        stream
            .set_read_timeout(Some(Duration::from_secs(15)))
            .map_err(|e| e.to_string())?;
        stream
            .set_write_timeout(Some(Duration::from_secs(15)))
            .map_err(|e| e.to_string())?;

        let mut writer = stream.try_clone().map_err(|e| e.to_string())?;
        let mut reader = BufReader::new(stream);

        let mut nonce_bytes = [0u8; 16];
        getrandom::getrandom(&mut nonce_bytes).map_err(|e| e.to_string())?;
        let client_nonce = URL_SAFE_NO_PAD.encode(nonce_bytes);

        let digest = Sha256::digest(ticket.as_bytes());
        let ticket_id: String = digest.iter().take(8).fold(String::new(), |mut acc, b| {
            acc.push_str(&format!("{b:02x}"));
            acc
        });

        write_frame(
            &mut writer,
            &json!({
                "type": "session_hello",
                "protocol_min": 1,
                "protocol_max": 1,
                "client_nonce": client_nonce,
                "ticket_id": ticket_id,
                "client": { "kind": "credits-tracker", "id": "desktop", "version": "0.1.0" }
            }),
        )?;

        let challenge = read_frame(&mut reader)?;
        if challenge["type"].as_str() != Some("session_challenge") {
            return Err("本地代理未响应握手".to_string());
        }
        let server_nonce = challenge["server_nonce"]
            .as_str()
            .ok_or_else(|| "握手缺少 server_nonce".to_string())?
            .to_string();
        let expected = proof(&ticket, "wbipc-s", &endpoint, &client_nonce, &server_nonce);
        if challenge["server_proof"].as_str().unwrap_or_default() != expected {
            return Err("握手校验失败（ticket 不匹配）".to_string());
        }

        write_frame(
            &mut writer,
            &json!({
                "type": "session_prove",
                "client_proof": proof(&ticket, "wbipc-c", &endpoint, &client_nonce, &server_nonce)
            }),
        )?;

        let ack = read_frame(&mut reader)?;
        if ack["type"].as_str() != Some("session_hello_ack") {
            return Err("握手未通过".to_string());
        }
        let has_pipe = ack["pipes"]
            .as_array()
            .map(|pipes| pipes.iter().any(|p| p.as_str() == Some("wb.request")))
            .unwrap_or(false);
        if !has_pipe {
            return Err("本地代理未开放 wb.request 通道".to_string());
        }

        write_frame(
            &mut writer,
            &json!({ "jsonrpc": "2.0", "id": 1, "method": "broker/GetPipe", "params": { "pipe": "wb.request" } }),
        )?;
        let pipe = wait_result(&mut reader, 1)?;
        let channel = pipe["channel"]
            .as_str()
            .ok_or_else(|| "未获取到 wb.request 通道".to_string())?
            .to_string();

        let mut params = json!({
            "method": method,
            "path": path,
            "headers": { "content-type": "application/json", "accept": "application/json" }
        });
        if method != "GET" {
            params["body_b64"] = json!(STANDARD.encode(body.as_bytes()));
        }
        write_frame(
            &mut writer,
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": format!("{channel}/http.fetch"),
                "mode": "call",
                "params": params
            }),
        )?;

        let result = wait_result(&mut reader, 2)?;
        let status = result["status"].as_i64().unwrap_or(0);
        if status == 401 || status == 403 {
            return Err("AUTH_EXPIRED".to_string());
        }
        if status != 200 {
            return Err(format!("额度接口返回 {status}"));
        }
        let body_b64 = result["body_b64"]
            .as_str()
            .ok_or_else(|| "额度接口未返回内容".to_string())?;
        let raw = STANDARD
            .decode(body_b64)
            .map_err(|_| "额度接口返回内容无法解码".to_string())?;
        serde_json::from_slice(&raw).map_err(|_| "额度接口返回内容不是合法 JSON".to_string())
    }

    fn proof(ticket: &str, role: &str, endpoint: &str, client_nonce: &str, server_nonce: &str) -> String {
        let mut mac =
            Hmac::<Sha256>::new_from_slice(ticket.as_bytes()).expect("HMAC 接受任意长度密钥");
        for field in [role, "1", endpoint, client_nonce, server_nonce] {
            let bytes = field.as_bytes();
            mac.update(&(bytes.len() as u32).to_be_bytes());
            mac.update(bytes);
        }
        URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
    }

    fn write_frame(writer: &mut UnixStream, value: &Value) -> Result<(), String> {
        let mut line = serde_json::to_string(value).map_err(|e| e.to_string())?;
        line.push('\n');
        writer
            .write_all(line.as_bytes())
            .map_err(|_| "本地代理写入失败".to_string())
    }

    fn read_frame(reader: &mut BufReader<UnixStream>) -> Result<Value, String> {
        let mut line = String::new();
        let read = reader
            .read_line(&mut line)
            .map_err(|_| "本地代理读取超时".to_string())?;
        if read == 0 {
            return Err("本地代理已关闭连接".to_string());
        }
        serde_json::from_str(&line).map_err(|_| "本地代理返回了无法解析的帧".to_string())
    }

    fn wait_result(reader: &mut BufReader<UnixStream>, id: u64) -> Result<Value, String> {
        for _ in 0..8 {
            let frame = read_frame(reader)?;
            if frame["id"].as_u64() == Some(id) {
                if !frame["error"].is_null() {
                    return Err("本地代理拒绝请求".to_string());
                }
                return Ok(frame["result"].clone());
            }
        }
        Err("本地代理未返回预期结果".to_string())
    }
}
