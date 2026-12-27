use super::*;
pub fn generate(first: NaiveDate) -> Month {
    let mut result = Month::default();
    for i in 0..60i64 {
        let id = 9999990001 + i;
        let surname = [
            "青空", "若葉", "星野", "花園", "海原", "春風", "秋月", "雪原", "朝日", "虹川",
        ][i as usize % 10];
        let given = ["ひかり", "そら", "あおい", "はる", "みのり", "ゆう"][i as usize / 10];
        let birth = (1975 + i % 30, i % 12 + 1, i % 28 + 1);
        let age = (first.year() as i64
            - birth.0
            - i64::from((first.month() as i64, 1) < (birth.1, birth.2)))
        .max(0);
        result.staff.insert(id,json!({"name":format!("{surname} {given}（架空）"),"employee_code":id.to_string(),"age":age,"birthday":format!("{}-{:02}-{:02}",birth.0,birth.1,birth.2),"belonging_store_id":999999}));
        for day in first.iter_days().take_while(|d| d.month() == first.month()) {
            let week = day.iso_week().week() as i64;
            if (day.weekday().num_days_from_monday() as i64 + i * 3 + week * 2) % 7 >= 3 + i % 4 {
                continue;
            }
            let seed = day.num_days_from_ce() as i64 + i * 53;
            let start = 360 + (seed * 23).rem_euclid(57) * 15;
            let end = (start + 240 + (seed * 7).rem_euclid(17) * 15).min(1440);
            let rests = match end - start {
                420.. if seed % 3 == 0 => {
                    vec![(start + 120, start + 150), (start + 300, start + 330)]
                }
                360.. => vec![(start + 120, start + 165)],
                _ => vec![],
            };
            result.shifts.push(Shift {
                day,
                id,
                start,
                end: Some(end),
                rests,
            });
        }
    }
    result
}

pub fn requested(first: NaiveDate) -> V {
    let mut days = json!({});
    for day in first.iter_days().take_while(|d| d.month() == first.month()) {
        days[day.to_string()] = match day.day() {
            26.. => json!({"status":"unsubmitted","shifts":[]}),
            4 | 12 => {
                json!({"status":"work","shifts":[{"start":"09:00","end":"12:00"},{"start":"16:00","end":"20:00"}]})
            }
            _ if day.weekday().number_from_monday() > 5 => json!({"status":"off","shifts":[]}),
            _ => json!({"status":"work","shifts":[{"start":"18:30","end":"24:00"}]}),
        };
    }
    days
}
