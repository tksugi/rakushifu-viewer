// Only forward fields needed by the selected endpoint. In particular, store and
// genre always come from the authenticated session, never from request data.
use super::*;

#[wasm_bindgen]
pub fn query(endpoint: &str, input: &str) -> String {
    let params = serde_json::from_str(input).unwrap_or(V::Null);
    normalize(endpoint, &params)
        .unwrap_or_else(|message| json!({"error":message}))
        .to_string()
}

fn normalize(endpoint: &str, p: &V) -> Result<V, &'static str> {
    if endpoint == "shifts" {
        let value = p["date"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or("date parameter is required")?;
        let date = value
            .parse::<NaiveDate>()
            .ok()
            .filter(|d| d.year() > 0 && d.year() <= 9999 && d.to_string() == value)
            .ok_or("date format must be YYYY-MM-DD")?;
        return Ok(json!({"op":"shifts","date":value,"year":date.year(),"month":date.month()}));
    }
    let pay = endpoint == "pay/estimate";
    let invalid_pay = "給与設定を確認してください";
    let date = first(p).ok_or(if pay {
        invalid_pay
    } else {
        "year and month parameters are required"
    })?;
    let mut q = json!({"year":date.year(),"month":date.month(),"op":endpoint});
    if pay && p["saved"] == true {
        // The Worker fills in rates from the authenticated account after validation.
        q["op"] = json!("pay");
    } else if pay {
        money(&p["hourly_wage"], 100000).ok_or(invalid_pay)?;
        money(&p["night_bonus_percent"], 500).ok_or(invalid_pay)?;
        q["op"] = json!("pay");
        q["hourly_wage"] = p["hourly_wage"].clone();
        q["night_bonus_percent"] = p["night_bonus_percent"].clone();
    } else if endpoint == "staff" {
        let needle = p["q"].as_str().unwrap_or("");
        if needle.chars().count() > 100 {
            return Err("検索語が長すぎます");
        }
        q["q"] = json!(needle);
    } else if let Some(id) = endpoint.strip_prefix("staff/") {
        q["op"] = json!("detail");
        q["id"] = json!(id);
    }
    if pay && p["include_requested"] == true {
        q["include_requested"] = json!(true);
    }
    Ok(q)
}

#[wasm_bindgen]
pub fn profile(code: &str, payload: &str) -> Option<String> {
    let payload: V = serde_json::from_str(payload).ok()?;
    let user = &payload["current_user"];
    let id = |key: &str| num(&user[key]).filter(|v| (0..=9_007_199_254_740_991).contains(v));
    Some(
        json!({
        "account_id":code,
        "staff_id":id("id")?,
        "store_id":id("current_belong_store_id")?,
        "genre_id":id("current_belong_genre_id")?
        })
        .to_string(),
    )
}

#[wasm_bindgen]
pub fn japan_month(unix: u32) -> String {
    let date = chrono::DateTime::from_timestamp(i64::from(unix) + 9 * 3600, 0).unwrap();
    json!({"year":date.year(),"month":date.month()}).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn midnight_jst() {
        assert_eq!(japan_month(1_735_657_199), r#"{"month":12,"year":2024}"#);
        assert_eq!(japan_month(1_735_657_200), r#"{"month":1,"year":2025}"#);
    }
    #[test]
    fn malformed_profile_is_rejected() {
        for input in [
            "null",
            "{}",
            r#"{"current_user":{"id":1,"current_belong_store_id":null,"current_belong_genre_id":2}}"#,
        ] {
            assert!(profile("fake", input).is_none());
        }
    }
    #[test]
    fn only_validated_request_fields_survive() {
        let input = json!({"year":"2024","month":"02","store_id":123,"genre_id":7});
        assert_eq!(
            normalize("calendar", &input).unwrap(),
            json!({"year":2024,"month":2,"op":"calendar"})
        );
        for date in ["2024-2-29", "0000-01-01", "2023-02-29", "2024-02-29 "] {
            assert!(normalize("shifts", &json!({"date":date})).is_err())
        }
        assert!(normalize("shifts", &json!({"date":"2024-02-29"})).is_ok());
        for value in [
            json!(-1),
            json!(100001),
            json!("NaN"),
            json!("Inf"),
            V::Null,
            json!(true),
        ] {
            assert!(
                normalize(
                    "pay/estimate",
                    &json!({"year":2024,"month":2,"hourly_wage":value,"night_bonus_percent":25})
                )
                .is_err()
            );
        }
    }
}
