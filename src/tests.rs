use super::*;

fn shift(start: i64, end: Option<i64>, rests: Vec<(i64, i64)>) -> Shift {
    Shift {
        day: NaiveDate::from_ymd_opt(2024, 2, 29).unwrap(),
        id: 1,
        start,
        end,
        rests,
    }
}
#[test]
fn overnight_breaks_are_clipped_merged_and_counted_once() {
    let s = shift(
        21 * 60,
        Some(120),
        vec![(1200, 1275), (1380, 30), (1440, 1500), (1560, 1600)],
    );
    assert_eq!(s.totals(), (300, 165, 120));
    assert_eq!(s.breaks()[1], "23:00 - 0:30");
    assert_eq!(s.breaks()[2], "24:00 - 25:00");
}
#[test]
fn overnight_and_next_day_notation_agree() {
    for end in [60, 1500] {
        let s = shift(1260, Some(end), vec![(1275, 1305), (1350, 1380)]);
        assert_eq!(s.totals(), (240, 180, 150));
    }
}
#[test]
fn night_boundaries_and_missing_end() {
    assert_eq!(shift(0, Some(301), vec![]).totals(), (301, 301, 300));
    assert_eq!(shift(300, Some(1320), vec![]).totals(), (1020, 1020, 0));
    assert_eq!(shift(1320, None, vec![]).totals(), (0, 0, 0));
}
#[test]
fn pay_rounds_once_after_adding_the_month() {
    let month = Month {
        shifts: vec![
            shift(600, Some(601), vec![]),
            shift(600, Some(601), vec![]),
            shift(0, None, vec![]),
        ],
        ..Default::default()
    };
    let result = month
        .render(
            &json!({"op":"pay","hourly_wage":"1005.0","night_bonus_percent":25}),
            1,
            7,
        )
        .unwrap();
    assert_eq!(result["estimated_yen"], 34);
    assert_eq!(result["shift_count"], 3);
    assert_eq!(result["scheduled_minutes"], 2);
}
#[test]
fn only_authenticated_store_and_requested_month_are_visible() {
    let date = NaiveDate::from_ymd_opt(2024, 2, 1).unwrap();
    let data = json!({"users":[{"id":1,"name":"本人"},{"id":2,"name":"応援"},{"id":3,"name":"対象外"}],"shared":[
 {"user_id":2,"attending_store_id":"7","date":"2024-02-29","start_time":{"hour":23,"min":0},"end_time":{"hour":25,"min":0},"rest_times":[{"start_hour":0,"start_minute":0,"end_hour":0,"end_minute":30}]},
 {"user_id":3,"attending_store_id":9,"date":"2024-02-28","start_time":{"hour":6,"min":0}},
 {"user_id":3,"attending_store_id":7,"date":"2024-03-01","start_time":{"hour":6,"min":0}}]});
    let month = parse(&data, 7, date).unwrap();
    assert_eq!(month.shifts.len(), 1);
    let detail = |id| month.render(&json!({"op":"detail","id":id}), 1, 7).unwrap();
    assert_eq!(detail(2)["schedules"][0]["duration_minutes"], 90);
    assert_eq!(detail(2)["total_work_minutes"], 90);
    assert!(detail(3)["error"].is_string());
    assert_eq!(detail(1)["name"], "本人");
    let mut invalid = data;
    invalid["shared"][0]["start_time"]["hour"] = json!(48);
    assert!(parse(&invalid, 7, date).is_none());
}
#[test]
fn staff_sort_precedes_limit() {
    let mut m = Month::default();
    for id in 1..=110 {
        m.staff.insert(
            id,
            json!({"name":"架空","employee_code":(111-id).to_string(),"belonging_store_id":7}),
        );
    }
    let list = m.render(&json!({"op":"staff"}), 0, 7).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 100);
    assert_eq!(list[0]["employee_code"], "1");
    assert_eq!(list[99]["employee_code"], "100");
}
#[test]
fn sample_is_stable_for_leap_year_and_non_leap_months() {
    for (year, month) in [(2024, 2), (2025, 2), (2026, 10)] {
        let date = NaiveDate::from_ymd_opt(year, month, 1).unwrap();
        let m = sample::generate(date);
        assert_eq!(m.staff.len(), 60);
        assert!(m.shifts.len() > 800);
        for id in m.staff.keys() {
            let shifts: Vec<_> = m.shifts.iter().filter(|s| s.id == *id).collect();
            assert!(shifts.len() >= 10);
            assert!(
                shifts
                    .iter()
                    .all(|s| s.start >= 360 && s.finish() <= 1440 && s.totals().1 > 0)
            );
        }
        let days = |m: Month| m.render(&json!({"op":"calendar"}), 9999990001, 999999);
        assert_eq!(days(m), days(sample::generate(date)));
    }
}
#[test]
fn jwt_is_scoped_revocable_and_bounded() {
    let id = "a".repeat(43);
    let token = auth::issue("fixture", "access", &id, 100, 10000, "test").unwrap();
    assert_eq!(auth::subject(&token), Some(id.clone()));
    for (k, kind, t, d, expected) in [
        ("fixture", "access", 100, 10000, true),
        ("fixture", "access", 99, 10000, false),
        ("fixture", "access", 3700, 10000, false),
        ("fixture", "access", 100, 3699, false),
        ("changed", "access", 100, 10000, false),
        ("fixture", "refresh", 100, 10000, false),
    ] {
        assert_eq!(auth::verify(&token, k, kind, t, d), expected);
    }
    assert!(auth::issue("fixture", "access", &id, 100, 100, "test").is_none());
    let short = auth::issue("fixture", "access", &id, 100, 101, "test").unwrap();
    assert!(!auth::verify(&short, "fixture", "access", 101, 101));
}

#[test]
fn holiday_uses_shift_day_once_and_includes_allowance_in_night_rate() {
    // Thursday Feb 29 is selected by both rules. Friday is not a holiday.
    let month = Month {
        shifts: vec![shift(1320, Some(120), vec![(1380, 1410)])],
        ..Default::default()
    };
    let mut q = json!({"op":"pay","hourly_wage":1200,"night_bonus_percent":25,
        "rate":{"holiday":{"amount":100,"days":[3]}},"holidays":[29]});
    let pay = month.render(&q, 1, 7).unwrap();
    assert_eq!(pay["holiday_minutes"], 210);
    assert_eq!(pay["estimated_yen"], 5688);
    q["holidays"] = json!([]);
    assert_eq!(month.render(&q, 1, 7).unwrap()["estimated_yen"], 5688);
    q["rate"]["holiday"]["days"] = json!([4]);
    assert_eq!(month.render(&q, 1, 7).unwrap()["estimated_yen"], 5250);
}

#[test]
fn requested_leap_day_keeps_one_interval_and_filters_private_rows() {
    let first = NaiveDate::from_ymd_opt(2028, 2, 1).unwrap();
    let rows = json!([
        {"user_id":1,"date":"2028-02-29","off":false,"start_hour":23,"start_minute":0,"end_hour":1,"end_minute":15},
        {"user_id":1,"date":"2028-02-29","off":false,"start_hour":0,"start_minute":0,"end_hour":7,"end_minute":0},
        {"user_id":2,"date":"2028-02-29","off":true},
        {"user_id":1,"date":"2028-02-28","off":false,"start_hour":null,"start_minute":0,"end_hour":24,"end_minute":0},
        {"user_id":1,"date":"2028-02-28","off":false,"start_hour":16,"start_minute":60,"end_hour":24,"end_minute":0},
        {"user_id":1,"date":"2028-02-27","off":true,"start_hour":null,"off_type":0},
        {"user_id":2,"date":"2028-02-26","off":true},
        {"date":"2028-02-26","off":true},
        {"user_id":1,"belonging_store_id":8,"date":"2028-02-26","off":true},
        {"user_id":1,"date":"2028-02-25","off":true},
        {"user_id":1,"date":"2028-03-01","off":true}
    ]);
    let terms = json!([{"start_date":"2028-02-26","end_date":"2028-03-02","submitted":true,"results":rows}]);
    let days = requested::render(first, &terms.to_string(), 1, 7).unwrap();
    assert_eq!(days.as_object().unwrap().len(), 29);
    assert_eq!(days["2028-02-25"]["status"], "unavailable");
    assert_eq!(days["2028-02-26"]["status"], "missing");
    assert_eq!(days["2028-02-27"]["status"], "off");
    assert_eq!(days["2028-02-28"]["status"], "missing");
    assert_eq!(
        days["2028-02-29"],
        json!({"status":"work","shifts":[
            {"start":"23:00","end":"25:15"}
        ]})
    );
}

#[test]
fn requested_cross_year_term_and_empty_month() {
    let first = NaiveDate::from_ymd_opt(2027, 1, 1).unwrap();
    let terms = json!([{"start_date":"2026-12-28","end_date":"2027-01-02","submitted":false}]);
    let days = requested::render(first, &terms.to_string(), 1, 7).unwrap();
    assert_eq!(days["2027-01-02"]["status"], "unsubmitted");
    assert_eq!(days["2027-01-03"]["status"], "unavailable");
    let empty = requested::render(first, "[]", 1, 7).unwrap();
    assert_eq!(empty.as_object().unwrap().len(), 31);
    assert!(
        empty
            .as_object()
            .unwrap()
            .values()
            .all(|d| d["status"] == "unavailable")
    );
}

#[test]
fn estimated_break_thresholds_and_night_overlap() {
    let q = json!({"include_requested":true,"hourly_wage":1200,"night_bonus_percent":25});
    for (start, end, rest, night) in [
        ("00:00", "06:00", 0, 300),
        ("09:00", "15:01", 45, 0),
        ("16:00", "23:59", 45, 119),
        ("16:00", "24:00", 60, 120),
        ("18:30", "24:00", 0, 120),
        ("19:00", "27:00", 60, 300),
        ("21:30", "29:30", 60, 360),
        ("22:00", "26:00", 0, 240),
    ] {
        let days = json!({"2027-12-31":{"status":"work","shifts":[{"start":start,"end":end}]}});
        let result = requested::estimate(&q, &days, 1).unwrap();
        assert_eq!(result["break_minutes"], rest);
        assert_eq!(result["night_minutes"], night);
    }
}

#[test]
fn requested_pay_matches_confirmed_with_same_break_and_holiday() {
    let q = json!({"op":"pay","include_requested":true,"hourly_wage":1200,"night_bonus_percent":25,
        "rate":{"holiday":{"days":[3],"amount":100}}});
    let days = json!({"2024-02-29":{"status":"work","shifts":[{"start":"19:00","end":"27:00"}]}});
    let result = requested::estimate(&q, &days, 1).unwrap();
    let confirmed = payroll(&[shift(1140, Some(180), vec![(1260, 1320)])], &q, 1).unwrap();
    for (key, value) in confirmed.as_object().unwrap() {
        assert_eq!(&result[key], value);
    }
    assert_eq!(result["estimated_yen"], 10725);
    assert_eq!(result["holiday_minutes"], 420);
    let duplicate = payroll(
        &[shift(600, Some(660), vec![]), shift(720, Some(780), vec![])],
        &q,
        1,
    )
    .unwrap();
    assert_eq!(duplicate["shift_count"], 2);
    assert_eq!(duplicate["work_days"], 1);
}

#[test]
fn requested_zero_is_distinct_from_unknown_and_rounding_is_monthly() {
    let q = json!({"include_requested":true,"hourly_wage":1005,"night_bonus_percent":25});
    for status in ["unavailable", "unsubmitted", "error", "missing"] {
        let days = json!({"2027-01-01":{"status":status}});
        assert_eq!(
            requested::estimate(&q, &days, 1).unwrap(),
            json!({"status":status,"estimated_yen":null})
        );
    }
    let mut days = json!({"2027-01-01":{"status":"off"}});
    let zero = requested::estimate(&q, &days, 1).unwrap();
    assert_eq!(zero["status"], "available");
    assert_eq!(zero["estimated_yen"], 0);
    for date in ["2027-01-02", "2027-01-03"] {
        days[date] = json!({"status":"work","shifts":[{"start":"09:00","end":"09:01"}]});
    }
    assert_eq!(
        requested::estimate(&q, &days, 1).unwrap()["estimated_yen"],
        34
    );
}

#[test]
fn annual_total_uses_rounded_months_and_requires_complete_data() {
    let mut months = vec![json!({"estimated_yen":34}); 12];
    let total = |rows: &[V]| -> V {
        serde_json::from_str(&annual_pay(&json!(rows).to_string()).unwrap()).unwrap()
    };
    months[0]["estimated_yen"] = json!(0);
    assert_eq!(total(&months)["estimated_yen"], 374);
    months[0]["estimated_yen"] = V::Null;
    assert!(total(&months)["estimated_yen"].is_null());
    assert_eq!(total(&months)["months"][1]["estimated_yen"], 34);
    assert!(annual_pay("[]").is_none());
}
