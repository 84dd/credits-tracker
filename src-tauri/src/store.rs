use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use tauri::Manager;

/// 本应用自己的数据目录（不是客户端目录）：
///   macOS  ~/Library/Application Support/com.max.creditstracker/
///   Windows %APPDATA%/com.max.creditstracker/
pub fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法定位数据目录：{e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("数据目录创建失败：{e}"))?;
    Ok(dir)
}

fn state_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("state.json"))
}

#[tauri::command]
pub fn load_state(app: tauri::AppHandle) -> Result<Value, String> {
    let path = state_path(&app)?;
    if !path.exists() {
        return Ok(Value::Null);
    }
    let text = fs::read_to_string(&path).map_err(|e| format!("读取状态失败：{e}"))?;
    serde_json::from_str(&text).map_err(|_| "状态文件损坏，已保留原文件".to_string())
}

/// 整文档原子写入：先写临时文件再 rename，避免中途崩溃留下半个 JSON。
#[tauri::command]
pub fn save_state(app: tauri::AppHandle, state: Value) -> Result<(), String> {
    let path = state_path(&app)?;
    if path.exists() {
        let _ = fs::copy(&path, data_dir(&app)?.join("state.backup.json"));
    }
    let tmp = data_dir(&app)?.join("state.json.tmp");
    let text = serde_json::to_string_pretty(&state).map_err(|e| e.to_string())?;
    fs::write(&tmp, text).map_err(|e| format!("写入失败：{e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("保存失败：{e}"))?;
    Ok(())
}

#[tauri::command]
pub fn data_location(app: tauri::AppHandle) -> Result<String, String> {
    Ok(state_path(&app)?.display().to_string())
}

/// 导出 CSV 到用户下载目录，返回完整路径
#[tauri::command]
pub fn export_csv(app: tauri::AppHandle, filename: String, content: String) -> Result<String, String> {
    let dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().home_dir())
        .map_err(|e| format!("无法定位下载目录：{e}"))?;
    let safe: String = filename
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '-' })
        .collect();
    let path = dir.join(safe);
    fs::write(&path, content).map_err(|e| format!("写入 CSV 失败：{e}"))?;
    Ok(path.display().to_string())
}
