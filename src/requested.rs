use super::*;

fn date(value: &V) -> Option<NaiveDate> {
    let text = value.as_str()?;
    let day = text.parse::<NaiveDate>().ok()?;
    (day.year() > 0 && day.to_string() == text).then_some(day)
}

// Keep only the authenticated staff member's current store and validated ranges.
#[wasm_bindgen]
pub fn submit_terms(payload: &str, viewer: &str) -> Option<String> {
    let viewer: V = serde_json::from_str(viewer).ok()?;
    let data: V = serde_json::from_str(payload).ok()?;
    let mut terms = BTreeMap::new();
    for term in data["results"].as_array()? {
        if term["user_id"].as_i64()? != viewer["staff_id"].as_i64()?
            || term["store_id"].as_i64()? != viewer["store_id"].as_i64()?
        {
            continue;
        }
        let start = date(&term["start_date"])?;
        let end = date(&term["end_date"])?;
        let submitted = term["submitted"].as_bool()?;
        if end < start
            || terms
                .insert((start, end), submitted)
                .is_some_and(|old| old != submitted)
        {
            return None;
        }
    }
    let mut result = vec![];
    let mut previous = None;
    for ((start, end), submitted) in terms {
        if previous.is_some_and(|last| start <= last) {
            return None;
        }
        previous = Some(end);
        result.push(json!({"start_date":start.to_string(),"end_date":end.to_string(),"submitted":submitted}));
    }
    Some(json!(result).to_string())
}

fn interval(row: &V) -> Option<V> {
    let read = |h: &V, m: &V| {
        h.as_i64()?;
        m.as_i64()?;
        minutes(h, m)
    };
    let start = read(&row["start_hour"], &row["start_minute"])?;
    let end = until(start, read(&row["end_hour"], &row["end_minute"])?);
    let label = |t: i64| format!("{:02}:{:02}", t / 60, t % 60);
    (end > start).then(|| json!({"start":label(start),"end":label(end)}))
}

pub fn render(first: NaiveDate, payload: &str, me: i64, store: i64) -> Option<V> {
    let terms: V = serde_json::from_str(payload).ok()?;
    let mut days = BTreeMap::new();
    for day in first.iter_days().take_while(|d| d.month() == first.month()) {
        days.insert(day.to_string(), json!({"status":"unavailable","shifts":[]}));
    }
    for term in terms.as_array()? {
        let start = term["start_date"].as_str()?;
        let end = term["end_date"].as_str()?;
        let rows = term["results"].as_array();
        let status = match (term["submitted"].as_bool()?, rows) {
            (false, _) => "unsubmitted",
            (true, None) => "error",
            (true, Some(_)) => "missing",
        };
        for (_, day) in days.range_mut(start.to_owned()..=end.to_owned()) {
            day["status"] = json!(status);
        }
        if status != "missing" {
            continue;
        }
        for row in rows? {
            if row["user_id"].as_i64() != Some(me)
                || row
                    .get("belonging_store_id")
                    .is_some_and(|id| id.as_i64() != Some(store))
            {
                continue;
            }
            let Some(key) = row["date"].as_str().filter(|k| start <= *k && *k <= end) else {
                continue;
            };
            let Some(day) = days.get_mut(key) else {
                continue;
            };
            match row["off"].as_bool() {
                Some(true) if day["status"] == "missing" => day["status"] = json!("off"),
                Some(false) => {
                    if let Some(shift) = interval(row) {
                        day["status"] = json!("work");
                        day["shifts"].as_array_mut()?.push(shift);
                    }
                }
                _ => {}
            }
        }
    }
    for day in days.values_mut() {
        day["shifts"]
            .as_array_mut()?
            .sort_by(|a, b| a["start"].as_str().cmp(&b["start"].as_str()));
    }
    Some(json!(days))
}
