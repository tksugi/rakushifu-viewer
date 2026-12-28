mod auth;
mod request;
mod requested;
mod sample;
use chrono::{Datelike, NaiveDate};
use rust_decimal::{Decimal, RoundingStrategy};
use serde_json::{Value as V, json};
use std::collections::BTreeMap;
use wasm_bindgen::prelude::*;

fn num(x: &V) -> Option<i64> {
    x.as_i64().or_else(|| x.as_str()?.parse().ok())
}
fn minutes(h: &V, m: &V) -> Option<i64> {
    let (h, m) = (num(h)?, num(m)?);
    ((0..48).contains(&h) && (0..60).contains(&m)).then(|| h * 60 + m)
}
fn time(v: &V) -> Option<i64> {
    minutes(&v["hour"], &v["min"])
}
fn clock(t: i64) -> String {
    format!("{}:{:02}", t / 60, t % 60)
}
fn until(a: i64, b: i64) -> i64 {
    if b < a { b + 1440 } else { b }
}
struct Shift {
    day: NaiveDate,
    id: i64,
    start: i64,
    end: Option<i64>,
    rests: Vec<(i64, i64)>,
}
impl Shift {
    fn finish(&self) -> i64 {
        until(self.start, self.end.unwrap_or(self.start)).max(self.start)
    }
    fn label(&self) -> String {
        format!(
            "{} - {}",
            clock(self.start),
            self.end.map(clock).unwrap_or("None".into())
        )
    }
    fn breaks(&self) -> Vec<String> {
        self.rests
            .iter()
            .map(|&(a, b)| format!("{} - {}", clock(a), clock(b)))
            .collect()
    }
    // Choose the midnight representation with most overlap, then count only uncovered work.
    fn totals(&self) -> (i64, i64, i64) {
        let (start, end) = (self.start, self.finish());
        let mut intervals: Vec<_> = self
            .rests
            .iter()
            .filter_map(|&(a, b)| {
                [-1440, 0, 1440]
                    .into_iter()
                    .map(|d| ((a + d).max(start), (until(a, b) + d).min(end)))
                    .filter(|(x, y)| x < y)
                    .max_by_key(|(x, y)| (y - x, -x))
            })
            .collect();
        intervals.sort();
        let (mut cursor, mut work, mut night) = (start, 0, 0);
        for (a, b) in intervals.into_iter().chain([(end, end)]) {
            if a > cursor {
                work += a - cursor;
                for d in 0..=2 {
                    night += (a.min(d * 1440 + 300) - cursor.max(d * 1440 - 120)).max(0)
                }
            }
            cursor = cursor.max(b);
        }
        (end - start, work, night)
    }
}
#[derive(Default)]
struct Month {
    staff: BTreeMap<i64, V>,
    shifts: Vec<Shift>,
}
fn parse(data: &V, store: i64, date: NaiveDate) -> Option<Month> {
    let mut result = Month::default();
    for u in data["users"].as_array()? {
        u["name"].as_str()?;
        result.staff.insert(num(&u["id"])?, u.clone());
    }
    for s in data["shared"].as_array()? {
        let day = s["date"].as_str()?.parse::<NaiveDate>().ok()?;
        let id = num(&s["user_id"])?;
        if num(&s["attending_store_id"])? != store
            || day.with_day(1)? != date
            || s["start_time"].is_null()
        {
            continue;
        }
        let start = time(&s["start_time"])?;
        let end = if s["end_time"].is_null() {
            None
        } else {
            Some(time(&s["end_time"])?)
        };
        let mut rests = vec![];
        if !s["rest_times"].is_null() {
            for r in s["rest_times"].as_array()? {
                rests.push((
                    minutes(&r["start_hour"], &r["start_minute"])?,
                    minutes(&r["end_hour"], &r["end_minute"])?,
                ))
            }
        }
        result.shifts.push(Shift {
            day,
            id,
            start,
            end,
            rests,
        });
    }
    Some(result)
}
fn money(v: &V, max: i64) -> Option<Decimal> {
    let val = v
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| v.to_string());
    let x = val
        .parse::<Decimal>()
        .or_else(|_| Decimal::from_scientific(&val))
        .ok()?;
    (x >= Decimal::ZERO && x <= max.into()).then_some(x)
}
fn order(v: &V) -> (bool, bool, usize, String, String, i64) {
    let code = v["employee_code"].as_str().unwrap_or("").to_lowercase();
    let numeric = !code.is_empty() && code.bytes().all(|c| c.is_ascii_digit());
    let value = if numeric {
        code.trim_start_matches('0').to_string()
    } else {
        code.clone()
    };
    (
        code.is_empty(),
        !numeric,
        if numeric { value.len() } else { 0 },
        value,
        v["name"].as_str().unwrap_or("").to_lowercase(),
        v["user_id"].as_i64().unwrap_or_default(),
    )
}
impl Month {
    fn render(&self, q: &V, me: i64, store: i64) -> Option<V> {
        let shifts = &self.shifts;
        let scheduled = |id| shifts.iter().any(|s| s.id == id);
        let visible = |id, u: &V| num(&u["belonging_store_id"]) == Some(store) || scheduled(id);
        match q["op"].as_str()? {
            "validate" => Some(json!(true)),
            "calendar" => {
                let mut days = BTreeMap::new();
                for s in shifts {
                    let d = days.entry(s.day.to_string()).or_insert_with(
                        || json!({"has_me":false,"my_shift_time":null,"total_count":0}),
                    );
                    d["total_count"] = json!(num(&d["total_count"])? + 1);
                    if s.id == me {
                        d["has_me"] = json!(true);
                        if q["manual"][s.day.to_string()].is_object() {
                            d["manual"] = json!(true);
                        }
                        d["my_shift_time"] = json!(clock(s.start));
                        d["my_shift_end_time"] = json!(s.end.map(clock))
                    }
                }
                Some(json!(days))
            }
            "shifts" => {
                let day = q["date"].as_str()?.parse::<NaiveDate>().ok()?;
                let today = shifts.iter().filter(|s| s.day == day);
                let mine = today.clone().find(|s| s.id == me);
                let mut workers = vec![];
                for s in today {
                    let u = self.staff.get(&s.id).unwrap_or(&V::Null);
                    let overlap = s.id != me
                        && mine.is_some_and(|m| s.start < m.finish() && m.start < s.finish());
                    let same =
                        s.id != me && s.end.is_some() && mine.is_some_and(|m| m.end == s.end);
                    workers.push(((s.id!=me,!overlap,s.start),json!({"user_id":s.id,"name":u["name"].as_str().unwrap_or("不明"),"age":u["age"],"rank":u["rank_name"],"time":if s.end.is_some(){s.label()}else{"未定".into()},"rest_times":s.breaks(),"is_me":s.id==me,"is_overlapping":overlap,"is_same_end":same})));
                }
                if let Some(version) = q["manual"][day.to_string()]["version"].as_str() {
                    for (_, worker) in &mut workers {
                        if worker["is_me"] == true {
                            worker["manual_version"] = json!(version);
                        }
                    }
                }
                workers.sort_by_key(|w| w.0);
                Some(
                    json!({"date":q["date"],"count":workers.len(),"workers":workers.into_iter().map(|w|w.1).collect::<Vec<_>>(),"has_my_shift":mine.is_some()}),
                )
            }
            "staff" => {
                let needle = q["q"].as_str().unwrap_or_default().trim().to_lowercase();
                let mut list = vec![];
                for (&id, u) in &self.staff {
                    if id != me
                        && visible(id, u)
                        && ["name", "employee_code"].iter().any(|k| {
                            u[k].as_str()
                                .unwrap_or_default()
                                .to_lowercase()
                                .contains(&needle)
                        })
                    {
                        list.push(json!({"user_id":id,"name":u["name"],"rank":u["rank_name"],"employee_code":u["employee_code"],"has_shift":scheduled(id)}))
                    }
                }
                list.sort_by_cached_key(order);
                list.truncate(100);
                Some(json!(list))
            }
            "detail" => {
                let id = num(&q["id"])?;
                let Some(u) = self.staff.get(&id).filter(|u| id == me || visible(id, u)) else {
                    return Some(json!({"error":"ユーザーが見つかりません"}));
                };
                let mut schedules = vec![];
                let mut total = 0;
                for s in shifts.iter().filter(|s| s.id == id) {
                    let (duration, work, _) = s.totals();
                    total += work;
                    schedules.push(json!({"date":s.day.to_string(),"date_display":format!("{}月{}日",s.day.month(),s.day.day()),"day_of_week":(["月","火","水","木","金","土","日"][s.day.weekday().num_days_from_monday() as usize]),"time":s.label(),"duration_minutes":work,"rest_minutes":duration-work,"rest_times":s.breaks()}))
                }
                schedules.sort_by(|a, b| a["date"].as_str().cmp(&b["date"].as_str()));
                Some(
                    json!({"user_id":id,"name":u["name"],"age":u["age"],"birthday":u["birthday"],"employee_code":u["employee_code"],"rank":u["rank_name"],"schedules":schedules,"total_work_minutes":total}),
                )
            }
            "pay" => {
                let mut totals = payroll(shifts, q, me)?;
                totals["user_id"] = json!(me);
                totals["rate"] = q["rate"].clone();
                Some(totals)
            }
            _ => None,
        }
    }
}
fn payroll(shifts: &[Shift], q: &V, me: i64) -> Option<V> {
    let (mut duration, mut work, mut night, mut count) = (0, 0, 0, 0);
    let wage = money(&q["hourly_wage"], 100000)?;
    let bonus = money(&q["night_bonus_percent"], 500)?;
    let holiday = &q["rate"]["holiday"];
    let extra = if holiday.is_null() {
        Decimal::ZERO
    } else {
        money(&holiday["amount"], 100000)?
    };
    let mut dates = std::collections::BTreeSet::new();
    let mut holiday_work = 0;
    let mut total = Decimal::ZERO;
    for s in shifts.iter().filter(|s| s.id == me) {
        count += 1;
        dates.insert(s.day);
        let (d, w, n) = s.totals();
        duration += d;
        work += w;
        night += n;
        // Both tests refer to the shift date, including after midnight.
        let is_holiday = holiday["days"]
            .as_array()
            .is_some_and(|days| days.contains(&json!(s.day.weekday().num_days_from_monday())))
            || q["holidays"]
                .as_array()
                .is_some_and(|days| days.contains(&json!(s.day.day())));
        let hourly = if is_holiday {
            holiday_work += w;
            wage + extra
        } else {
            wage
        };
        total += hourly * (Decimal::from(w * 100) + bonus * Decimal::from(n));
    }
    let yen = (total / Decimal::from(6000))
        .round_dp_with_strategy(0, RoundingStrategy::MidpointAwayFromZero);
    let mut totals = json!({ "shift_count":count, "scheduled_minutes":duration,
        "break_minutes":duration-work, "worked_minutes":work, "night_minutes":night,
        "holiday_minutes":holiday_work, "estimated_yen":i64::try_from(yen).ok()?
    });
    if q["include_requested"] == true || q["annual"] == true {
        totals["work_days"] = json!(dates.len());
    }
    Some(totals)
}

// Each month has already been rounded to whole yen using its own rate.
#[wasm_bindgen]
pub fn annual_pay(months: &str) -> Option<String> {
    let months: Vec<V> = serde_json::from_str(months).ok()?;
    if months.len() != 12 {
        return None;
    }
    let total = months.iter().try_fold(0_i64, |sum, row| {
        sum.checked_add(row["estimated_yen"].as_i64()?)
    });
    Some(json!({"estimated_yen":total, "months":months}).to_string())
}

fn first(q: &V) -> Option<NaiveDate> {
    let y = i32::try_from(num(&q["year"])?).ok()?;
    if !(1..=9999).contains(&y) {
        return None;
    }
    NaiveDate::from_ymd_opt(y, num(&q["month"])?.try_into().ok()?, 1)
}
#[wasm_bindgen]
pub fn execute(query: &str, payload: &str, viewer: &str) -> Option<String> {
    let q: V = serde_json::from_str(query).ok()?;
    let date = first(&q)?;
    let v: V = serde_json::from_str(viewer).ok()?;
    let store = num(&v["store_id"])?;
    let me = num(&v["staff_id"])?;
    if q["op"] == "requested-pay" {
        let days = serde_json::from_str(payload).ok()?;
        return Some(requested::estimate(&q, &days, me)?.to_string());
    }
    if q["op"] == "requested-shifts" {
        let days = if payload.is_empty() {
            sample::requested(date)
        } else {
            requested::render(date, payload, me, store)?
        };
        return Some(days.to_string());
    }
    let mut month = if payload.is_empty() {
        sample::generate(date)
    } else {
        parse(&serde_json::from_str(payload).ok()?, store, date)?
    };
    // The Worker injects only this authenticated viewer's overrides after query validation.
    if let Some(rows) = q["manual"].as_object() {
        month
            .shifts
            .retain(|s| s.id != me || !rows.contains_key(&s.day.to_string()));
        for (key, row) in rows {
            let day = key.parse::<NaiveDate>().ok()?;
            if day.with_day(1)? != date {
                return None;
            }
            month.shifts.push(Shift {
                id: me,
                day,
                start: num(&row["start"])?,
                end: Some(num(&row["end"])?),
                rests: serde_json::from_value(row["rests"].clone()).ok()?,
            });
        }
    }
    Some(month.render(&q, me, store)?.to_string())
}

#[cfg(test)]
mod tests;
