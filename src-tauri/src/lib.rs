pub mod auth;
pub mod billing;
pub mod enterprise;
pub mod store;

use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{Emitter, Manager, WindowEvent};

/// 扫描本机官方客户端凭证，返回账号身份（不含 token）
#[tauri::command]
fn list_local_accounts() -> Result<Vec<auth::LocalAccount>, String> {
    auth::list_accounts()
}

/// 通过 WorkBuddy 本机 IPC 读取额度快照
#[tauri::command]
async fn fetch_quota() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(billing::fetch_quota)
        .await
        .map_err(|e| e.to_string())?
}

/// 直读企业额度：解密客户端会话后调 meter 接口（无需切换登录）
#[tauri::command]
async fn fetch_enterprise_quota() -> Result<enterprise::EnterpriseQuota, String> {
    tauri::async_runtime::spawn_blocking(enterprise::fetch_enterprise_quota)
        .await
        .map_err(|e| e.to_string())?
}


/// 直读周期内全部请求明细（自动翻页），用于按模型/客户端/用途统计
#[tauri::command]
async fn fetch_request_usage(
    start: String,
    end: String,
) -> Result<Vec<enterprise::RequestUsage>, String> {
    tauri::async_runtime::spawn_blocking(move || enterprise::fetch_request_usage(&start, &end))
        .await
        .map_err(|e| e.to_string())?
}

/// 直读每日用量（用于日历自动填充，无需任何快照）
#[tauri::command]
async fn fetch_daily_usage(
    start: String,
    end: String,
) -> Result<Vec<enterprise::DailyUsage>, String> {
    tauri::async_runtime::spawn_blocking(move || enterprise::fetch_daily_usage(&start, &end))
        .await
        .map_err(|e| e.to_string())?
}


/// 当前登录账号的资料（用于核对额度归属与展示账号名）
#[tauri::command]
async fn fetch_account_profile() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(billing::fetch_account_profile)
        .await
        .map_err(|e| e.to_string())?
}

fn notify(app: &tauri::AppHandle, title: &str, body: &str) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn notify_test(app: tauri::AppHandle) -> Result<(), String> {
    notify(&app, "积分追踪", "提醒通道正常，每天 17:30 会提醒你记录积分")
}


/// Windows 下创建子进程时隐藏控制台窗口（否则 powershell/curl 每 2 秒闪一个黑框）
#[cfg(target_os = "windows")]
pub(crate) fn spawn_cmd(program: &str) -> std::process::Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut c = Command::new(program);
    c.creation_flags(CREATE_NO_WINDOW);
    c
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn spawn_cmd(program: &str) -> std::process::Command {
    std::process::Command::new(program)
}

/// 读系统剪贴板文本。用于「从客户端面板复制数字后自动记账」。
/// 只读文本、不写、不联网。
fn read_clipboard_text() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        // 不加 -Prefer txt 时 pbpaste 会按系统编码输出，中文会变成?
        let out = std::process::Command::new("pbpaste")
            .args(["-Prefer", "txt"])
            .env("LANG", "en_US.UTF-8")
            .output()
            .map_err(|e| format!("读取剪贴板失败：{e}"))?;
        return Ok(String::from_utf8_lossy(&out.stdout).to_string());
    }
    #[cfg(target_os = "windows")]
    {
        let out = spawn_cmd("powershell")
            .args(["-NoProfile", "-Command", "Get-Clipboard -Raw"])
            .output()
            .map_err(|e| format!("读取剪贴板失败：{e}"))?;
        return Ok(String::from_utf8_lossy(&out.stdout).trim_end().to_string());
    }
    #[allow(unreachable_code)]
    Ok(String::new())
}

#[tauri::command]
fn read_clipboard() -> Result<String, String> {
    read_clipboard_text()
}

/// 后台定时刷新企业额度（每 30 分钟），推给界面

/// 千分位数字：comma(8739.04, 2) = "8,739.04"
fn comma(v: f64, dec: usize) -> String {
    let s = format!("{v:.dec$}");
    let (int_part, frac) = match s.split_once('.') {
        Some((a, b)) => (a.to_string(), Some(b)),
        None => (s.clone(), None),
    };
    let neg = int_part.starts_with('-');
    let digits = int_part.trim_start_matches('-');
    let mut out = String::new();
    for (idx, ch) in digits.chars().enumerate() {
        if idx > 0 && (digits.len() - idx) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    if neg {
        out.insert(0, '-');
    }
    if let Some(f) = frac {
        out.push('.');
        out.push_str(f);
    }
    out
}

/// [start, end] 闭区间内的周一至周五天数
fn count_workdays(s: chrono::NaiveDate, e: chrono::NaiveDate) -> usize {
    use chrono::Datelike;
    let mut n = 0;
    let mut d = s;
    while d <= e {
        if d.weekday().number_from_monday() <= 5 {
            n += 1;
        }
        d += chrono::Duration::days(1);
    }
    n
}

/// 用最新数据重建托盘菜单：额度 / 今日进度 / 落后 / 周期 / 模型分布
fn update_tray_stats(app: &tauri::AppHandle, quota: &enterprise::EnterpriseQuota) {
    let now = chrono::Local::now();
    let today = now.date_naive();
    let Ok(cs) = chrono::NaiveDate::parse_from_str(&quota.cycle_start, "%Y-%m-%d") else {
        return;
    };
    let Ok(rd) = chrono::NaiveDate::parse_from_str(&quota.reset_date, "%Y-%m-%d") else {
        return;
    };

    let total_wd = if rd > cs { count_workdays(cs, rd - chrono::Duration::days(1)) } else { 0 };
    let eff_end = today.min(rd - chrono::Duration::days(1));
    let elapsed = if today >= cs { count_workdays(cs, eff_end) } else { 0 };
    let remaining_wd = total_wd.saturating_sub(elapsed);

    let baseline = if total_wd > 0 { quota.total / total_wd as f64 } else { 0.0 };
    let should = baseline * elapsed as f64;
    let behind = should - quota.used;
    let behind_days = if baseline > 0.0 { behind / baseline } else { 0.0 };
    let catch_up = if remaining_wd > 0 { behind.max(0.0) / remaining_wd as f64 } else { 0.0 };
    let daily_target = baseline + catch_up;

    let mut today_used = 0.0;
    let today_str = today.format("%Y-%m-%d").to_string();
    if let Ok(rows) = enterprise::fetch_daily_usage(&today_str, &today_str) {
        today_used = rows.iter().map(|r| r.credit).sum();
    }

    let pct = if quota.total > 0.0 { quota.remaining / quota.total * 100.0 } else { 0.0 };
    let ahead = behind < 0.0;
    let cs_short = &quota.cycle_start[5..];
    let rd_short = &quota.reset_date[5..];

    let menu_result = (|| -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
        let l1 = MenuItemBuilder::with_id(
            "st-quota",
            format!("剩余 {} / {} 分（{:.0}%）", comma(quota.remaining, 2), comma(quota.total, 0), pct),
        )
        .build(app)?;
        let l2 = MenuItemBuilder::with_id(
            "st-today",
            format!("今日 {} / 目标 {} 分", comma(today_used, 2), comma(daily_target, 2)),
        )
        .build(app)?;
        let l3 = MenuItemBuilder::with_id(
            "st-base",
            format!("基准 {} + 追平 {}", comma(baseline, 2), comma(catch_up, 2)),
        )
        .build(app)?;
        let l4 = MenuItemBuilder::with_id(
            "st-behind",
            if ahead {
                format!("超前 {:.2} 天（{} 分）", -behind_days, comma(-behind, 2))
            } else {
                format!("落后 {:.2} 天（{} 分）", behind_days, comma(behind, 2))
            },
        )
        .build(app)?;
        let l5 = MenuItemBuilder::with_id(
            "st-cycle",
            format!("周期 {cs_short} ~ {rd_short}（{elapsed}/{total_wd} 天）"),
        )
        .build(app)?;
        let l6 = MenuItemBuilder::with_id(
            "st-time",
            format!("更新 {}", now.format("%H:%M")),
        )
        .build(app)?;
        let sep1 = PredefinedMenuItem::separator(app)?;
        let sep2 = PredefinedMenuItem::separator(app)?;
        let show = MenuItemBuilder::with_id("show", "显示界面").build(app)?;
        let sync = MenuItemBuilder::with_id("sync", "立即同步额度").build(app)?;
        let quit = MenuItemBuilder::with_id("quit", "退出").build(app)?;

        MenuBuilder::new(app)
            .item(&show)
            .item(&sep1)
            .item(&l1)
            .item(&l2)
            .item(&l3)
            .item(&l4)
            .item(&l5)
            .item(&l6)
            .item(&sep2)
            .item(&sync)
            .item(&quit)
            .build()
    })();
    let Ok(menu) = menu_result else {
        return;
    };
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_menu(Some(menu));
    }
}

fn spawn_quota_refresher(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(5));
        loop {
            if let Ok(quota) = enterprise::fetch_enterprise_quota() {
                let _ = app.emit("quota://updated", &quota);
                update_tray_stats(&app, &quota);
            }
            std::thread::sleep(std::time::Duration::from_secs(1800));
        }
    });
}

/// 后台监听剪贴板。放在 Rust 线程里，避免窗口在后台时 WebView 定时器被节流。
fn spawn_clipboard_watcher(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(3));
        let mut last = read_clipboard_text().unwrap_or_default();
        loop {
            std::thread::sleep(std::time::Duration::from_secs(2));
            let text = match read_clipboard_text() {
                Ok(t) => t,
                Err(_) => continue,
            };
            if text.trim().is_empty() || text == last {
                continue;
            }
            last = text.clone();
            // 只把短文本送去解析，避免整段剪贴板内容进入 webview
            if text.chars().count() > 400 {
                continue;
            }
            let _ = app.emit("clipboard://text", text);
        }
    });
}

/// 每天 17:30 提醒一次（本地时间），跨天自动重置。
fn spawn_reminder(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let mut last_fired = String::new();
        loop {
            let now = chrono::Local::now();
            if now.format("%H:%M").to_string() == "17:30" {
                let day = now.format("%Y-%m-%d").to_string();
                if last_fired != day {
                    last_fired = day;
                    let _ = notify(&app, "该记录今天的积分了", "打开积分追踪填写今日剩余积分");
                }
            }
            std::thread::sleep(std::time::Duration::from_secs(30));
        }
    });
}

fn setup_tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    let show = MenuItemBuilder::with_id("show", "显示界面").build(app)?;
    let sync = MenuItemBuilder::with_id("sync", "立即同步额度").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "退出").build(app)?;
    let menu = MenuBuilder::new(app).items(&[&show, &sync, &quit]).build()?;

    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("积分追踪")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            "sync" => {
                let _ = app.emit("tray://sync", ());
            }
            "quit" => app.exit(0),
            _ => {}
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            setup_tray(app.handle())?;
            spawn_reminder(app.handle().clone());
            spawn_clipboard_watcher(app.handle().clone());
            spawn_quota_refresher(app.handle().clone());
            Ok(())
        })
        // 关闭窗口时隐藏到托盘，而不是退出
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();
            }
        })
        .invoke_handler(tauri::generate_handler![
            list_local_accounts,
            fetch_quota,
            fetch_enterprise_quota,
            fetch_daily_usage,
            fetch_request_usage,
            fetch_account_profile,
            notify_test,
            read_clipboard,
            store::load_state,
            store::save_state,
            store::data_location,
            store::export_csv
        ])
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}
