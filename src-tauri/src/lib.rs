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

/// 千分位数字：comma(8739.04, 2) = "8,739.04"
fn comma(v: f64, dec: usize) -> String {
    // 避免 -0.0 被格式化成 "-0.00"
    let v = if v == 0.0 { 0.0 } else { v };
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

/// 托盘菜单统计：由界面按与窗口一致的口径算好后推过来，
/// 避免托盘自己另算一套导致与界面数据不一致或滞后。
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayStats {
    pub remaining: f64,
    pub total: f64,
    pub today_used: f64,
    pub daily_target: f64,
    pub baseline: f64,
    pub catch_up: f64,
    /// 正数=落后，负数=超前
    pub behind_days: f64,
    pub behind_credits: f64,
    pub elapsed: usize,
    pub total_workdays: usize,
    pub cycle_start: String,
    pub reset_date: String,
    /// 最近一次数据同步时间（HH:MM）；未同步时为空
    pub updated_at: String,
}

fn short_md(date: &str) -> &str {
    date.get(5..).unwrap_or(date)
}

/// 托盘菜单的六行文案（纯函数，便于单测）
fn tray_lines(s: &TrayStats) -> [String; 6] {
    let pct = if s.total > 0.0 { s.remaining / s.total * 100.0 } else { 0.0 };
    let ahead = s.behind_credits < 0.0;
    let cs_short = short_md(&s.cycle_start);
    let rd_short = short_md(&s.reset_date);
    let updated = if s.updated_at.is_empty() { "—" } else { s.updated_at.as_str() };
    [
        format!("剩余 {} / {} 分（{:.0}%）", comma(s.remaining, 2), comma(s.total, 0), pct),
        format!("今日 {} / 目标 {} 分", comma(s.today_used, 2), comma(s.daily_target, 2)),
        format!("基准 {} + 追平 {}", comma(s.baseline, 2), comma(s.catch_up, 2)),
        if ahead {
            format!("超前 {:.2} 天（{} 分）", -s.behind_days, comma(-s.behind_credits, 2))
        } else {
            format!("落后 {:.2} 天（{} 分）", s.behind_days, comma(s.behind_credits, 2))
        },
        format!("周期 {cs_short} ~ {rd_short}（{}/{} 天）", s.elapsed, s.total_workdays),
        format!("更新 {updated}"),
    ]
}

/// 用给定统计重建托盘菜单：额度 / 今日进度 / 落后 / 周期 / 更新时间
fn render_tray_menu(
    app: &tauri::AppHandle,
    s: &TrayStats,
) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let lines = tray_lines(s);
    let l1 = MenuItemBuilder::with_id("st-quota", &lines[0]).build(app)?;
    let l2 = MenuItemBuilder::with_id("st-today", &lines[1]).build(app)?;
    let l3 = MenuItemBuilder::with_id("st-base", &lines[2]).build(app)?;
    let l4 = MenuItemBuilder::with_id("st-behind", &lines[3]).build(app)?;
    let l5 = MenuItemBuilder::with_id("st-cycle", &lines[4]).build(app)?;
    let l6 = MenuItemBuilder::with_id("st-time", &lines[5]).build(app)?;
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
}

/// 界面每次同步或统计变化后调用：重建托盘菜单，保证托盘与窗口数据一致
#[tauri::command]
fn tray_update(app: tauri::AppHandle, stats: TrayStats) -> Result<(), String> {
    let menu = render_tray_menu(&app, &stats).map_err(|e| e.to_string())?;
    if let Some(tray) = app.tray_by_id("main") {
        tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 自动同步窗口：工作日（周一至周五）的 09:00–18:00，每 2 小时一次。
/// 非工作时段只静默等待，不调用任何接口，避免全天高频轮询。
fn in_work_window() -> bool {
    use chrono::{Datelike, Timelike};
    let now = chrono::Local::now();
    if now.weekday().number_from_monday() > 5 {
        return false;
    }
    let h = now.hour();
    h >= 9 && h < 18
}

fn spawn_quota_refresher(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(5));
        // 启动时先刷一次，保证托盘数据新鲜（仅此一次，不占周期额度）
        if let Ok(quota) = enterprise::fetch_enterprise_quota() {
            let _ = app.emit("quota://updated", &quota);
        }
        let mut last = std::time::Instant::now();
        // 每 10 分钟醒一次看时间；在窗口内且距上次同步 ≥ 2 小时才真正拉接口
        loop {
            std::thread::sleep(std::time::Duration::from_secs(600));
            if !in_work_window() {
                continue;
            }
            if last.elapsed() < std::time::Duration::from_secs(7200) {
                continue;
            }
            if let Ok(quota) = enterprise::fetch_enterprise_quota() {
                let _ = app.emit("quota://updated", &quota);
            }
            last = std::time::Instant::now();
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
            tray_update,
            store::load_state,
            store::save_state,
            store::data_location,
            store::export_csv
        ])
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> TrayStats {
        TrayStats {
            remaining: 12000.0,
            total: 12000.0,
            today_used: 0.0,
            daily_target: 600.0,
            baseline: 571.43,
            catch_up: 28.57,
            behind_days: 1.0,
            behind_credits: 571.43,
            elapsed: 1,
            total_workdays: 21,
            cycle_start: "2026-12-19".to_string(),
            reset_date: "2027-01-19".to_string(),
            updated_at: "09:09".to_string(),
        }
    }

    #[test]
    fn tray_lines_formats_all_rows() {
        let lines = tray_lines(&sample());
        assert_eq!(lines[0], "剩余 12,000.00 / 12,000 分（100%）");
        assert_eq!(lines[1], "今日 0.00 / 目标 600.00 分");
        assert_eq!(lines[2], "基准 571.43 + 追平 28.57");
        assert_eq!(lines[3], "落后 1.00 天（571.43 分）");
        assert_eq!(lines[4], "周期 12-19 ~ 01-19（1/21 天）");
        assert_eq!(lines[5], "更新 09:09");
    }

    #[test]
    fn tray_stats_deserializes_frontend_payload() {
        // 与前端 pushTrayStats 的字段形状一致（camelCase）
        let json = r#"{
            "remaining": 11920.14,
            "total": 12000,
            "todayUsed": 79.86,
            "dailyTarget": 571.75,
            "baseline": 571.43,
            "catchUp": 0.32,
            "behindDays": 0.01,
            "behindCredits": 0.32,
            "elapsed": 1,
            "totalWorkdays": 21,
            "cycleStart": "2026-12-19",
            "resetDate": "2027-01-19",
            "updatedAt": "10:35"
        }"#;
        let s: TrayStats = serde_json::from_str(json).unwrap();
        assert_eq!(s.remaining, 11920.14);
        assert_eq!(s.today_used, 79.86);
        assert_eq!(s.total_workdays, 21);
        assert_eq!(s.updated_at, "10:35");
        let lines = tray_lines(&s);
        assert_eq!(lines[1], "今日 79.86 / 目标 571.75 分");
        assert_eq!(lines[3], "落后 0.01 天（0.32 分）");
    }

    #[test]
    fn tray_lines_ahead_and_negative_zero() {
        let mut s = sample();
        s.behind_days = -0.5;
        s.behind_credits = -285.7;
        s.today_used = -0.0;
        s.remaining = 0.0;
        let lines = tray_lines(&s);
        assert_eq!(lines[1], "今日 0.00 / 目标 600.00 分");
        assert_eq!(lines[3], "超前 0.50 天（285.70 分）");
        assert!(lines[0].contains("0.00 / 12,000 分（0%）"));
    }
}
