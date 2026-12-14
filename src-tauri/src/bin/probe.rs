//! 调试用探针：不走界面，直接验证 Rust 侧的账号扫描与额度同步。
//!
//!   cargo run --bin probe -- accounts
//!   cargo run --bin probe -- quota

fn main() {
    let mode = std::env::args().nth(1).unwrap_or_else(|| "accounts".to_string());

    match mode.as_str() {
        "accounts" => match credits_tracker_lib::auth::list_accounts() {
            Ok(list) => {
                println!("共 {} 个账号", list.len());
                for a in list {
                    println!(
                        "  {}  {:<10} 企业={:<5} 过期={:<5} 名称={:<10} 企业名={}",
                        &a.uid[..8.min(a.uid.len())],
                        a.account_type,
                        if a.enterprise { "是" } else { "否" },
                        if a.expired { "是" } else { "否" },
                        a.display_name.unwrap_or_else(|| "-".into()),
                        a.enterprise_name.unwrap_or_else(|| "-".into())
                    );
                }
            }
            Err(e) => {
                eprintln!("失败：{e}");
                std::process::exit(1);
            }
        },
        "enterprise" => match credits_tracker_lib::enterprise::fetch_enterprise_quota() {
            Ok(q) => {
                println!("账号     {} ({})", q.display_name, q.enterprise_id);
                println!("月度限额 {}", q.total);
                println!("已消耗   {}", q.used);
                println!("剩余     {}", q.remaining);
                println!("周期     {} → {}", q.cycle_start, q.cycle_end);
                println!("重置日   {}", q.reset_date);
            }
            Err(e) => {
                eprintln!("失败：{e}");
                std::process::exit(1);
            }
        },
        "requests" => {
            let start = std::env::args().nth(2).unwrap_or_else(|| "2026-11-19".into());
            let end = std::env::args().nth(3).unwrap_or_else(|| "2026-11-27".into());
            match credits_tracker_lib::enterprise::fetch_request_usage(&start, &end) {
                Ok(rows) => {
                    let mut by_model = std::collections::BTreeMap::<String, (usize, f64)>::new();
                    let mut by_client = std::collections::BTreeMap::<String, (usize, f64)>::new();
                    let mut sum = 0.0;
                    for r in &rows {
                        sum += r.credit;
                        by_model.entry(r.model.clone()).or_default().0 += 1;
                        by_model.entry(r.model.clone()).or_default().1 += r.credit;
                        by_client.entry(r.client.clone()).or_default().0 += 1;
                        by_client.entry(r.client.clone()).or_default().1 += r.credit;
                    }
                    for (m, (n, c)) in &by_model {
                        println!("模型 {:<26} {:>4} 次 {:>9.2} 分", m, n, c);
                    }
                    for (c, (n, v)) in &by_client {
                        println!("客户端 {:<24} {:>4} 次 {:>9.2} 分", c, n, v);
                    }
                    println!("合计 {} 条 {:.2} 分", rows.len(), sum);
                }
                Err(e) => {
                    eprintln!("失败：{e}");
                    std::process::exit(1);
                }
            }
        }
        "daily" => {
            let start = std::env::args().nth(2).unwrap_or_else(|| "2026-11-19".into());
            let end = std::env::args().nth(3).unwrap_or_else(|| "2026-11-27".into());
            match credits_tracker_lib::enterprise::fetch_daily_usage(&start, &end) {
                Ok(rows) => {
                    let mut sum = 0.0;
                    for r in &rows {
                        sum += r.credit;
                        println!("{}  {:>8.2}", r.date, r.credit);
                    }
                    println!("合计 {:.2} 分 / {} 天", sum, rows.len());
                }
                Err(e) => {
                    eprintln!("失败：{e}");
                    std::process::exit(1);
                }
            }
        }
        "account" => match credits_tracker_lib::billing::fetch_account_profile() {
            Ok(value) => {
                let d = &value["data"];
                println!(
                    "uid      {}",
                    d["uid"].as_str().unwrap_or("—")
                );
                println!("昵称     {}", d["nickname"].as_str().unwrap_or("—"));
                println!("uin      {}", d["uin"].as_str().unwrap_or("—"));
                println!("类型     {}", d["type"].as_str().unwrap_or("—"));
                println!("企业 ID  {}", d["enterpriseId"].as_str().unwrap_or("—"));
                println!("企业名   {}", d["enterpriseName"].as_str().unwrap_or("—"));
            }
            Err(e) => {
                eprintln!("失败：{e}");
                std::process::exit(1);
            }
        },
        "quota" => match credits_tracker_lib::billing::fetch_quota() {
            Ok(value) => {
                let data = &value["data"];
                println!("总额度   {}", data["TotalCredits"].as_str().unwrap_or("—"));
                println!("套餐     {}", data["SubscriptionPackageName"].as_str().unwrap_or("—"));
                if let Some(groups) = data["CreditGroups"].as_array() {
                    for g in groups {
                        println!(
                            "  {:<10} 总 {:<8} 余 {:<14} 用 {}",
                            g["Name"].as_str().unwrap_or("?"),
                            g["CycleTotalCapacity"].as_str().unwrap_or("0"),
                            g["CycleRemainCapacity"].as_str().unwrap_or("0"),
                            g["CycleUsedCapacity"].as_str().unwrap_or("0")
                        );
                    }
                }
            }
            Err(e) => {
                eprintln!("失败：{e}");
                std::process::exit(1);
            }
        },
        other => {
            eprintln!("未知模式：{other}（可用 accounts / quota）");
            std::process::exit(2);
        }
    }
}
