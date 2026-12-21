use super::*;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use hmac::{Hmac, Mac};
use sha2::Sha256;
const ISS: &str = "rakushifu-viewer";
fn mac(key: &str, kind: &str) -> Hmac<Sha256> {
    let mut m = Hmac::<Sha256>::new_from_slice(key.as_bytes()).unwrap();
    m.update(format!("jwt:{kind}").as_bytes());
    Hmac::new_from_slice(&m.finalize().into_bytes()).unwrap()
}
fn encode(v: V) -> String {
    B64.encode(v.to_string())
}
fn decode(x: &str) -> Option<V> {
    serde_json::from_slice(&B64.decode(x).ok()?).ok()
}
fn lifetime(kind: &str) -> i64 {
    if kind == "access" { 3600 } else { 2592000 }
}
#[wasm_bindgen]
pub fn issue(
    key: &str,
    kind: &str,
    sub: &str,
    now: u32,
    deadline: u32,
    jti: &str,
) -> Option<String> {
    let exp = deadline.min(now + lifetime(kind) as u32);
    if exp <= now || key.is_empty() {
        return None;
    }
    let head = encode(json!({"alg":"HS256","typ":format!("{kind}+jwt")}));
    let body = encode(
        json!({"iss":ISS,"aud":format!("{ISS}:{kind}"),"sub":sub,"iat":now,"exp":exp,"jti":jti,"token_use":kind}),
    );
    let data = format!("{head}.{body}");
    let mut m = mac(key, kind);
    m.update(data.as_bytes());
    Some(format!("{data}.{}", B64.encode(m.finalize().into_bytes())))
}
#[wasm_bindgen]
pub fn subject(token: &str) -> Option<String> {
    if token.len() > 4096 {
        return None;
    }
    let body = decode(token.split('.').nth(1)?)?;
    let sub = body["sub"].as_str()?;
    (sub.len() == 43
        && sub
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
    .then(|| sub.into())
}
#[wasm_bindgen]
pub fn verify(token: &str, key: &str, kind: &str, now: u32, deadline: u32) -> bool {
    check(token, key, kind, now.into(), deadline.into()).unwrap_or(false)
}
fn check(token: &str, key: &str, kind: &str, now: i64, deadline: i64) -> Option<bool> {
    subject(token)?;
    let (data, sig) = token.rsplit_once('.')?;
    let mut m = mac(key, kind);
    m.update(data.as_bytes());
    m.verify_slice(&B64.decode(sig).ok()?).ok()?;
    let (h, b) = data.split_once('.')?;
    let (h, b) = (decode(h)?, decode(b)?);
    let (i, e) = (b["iat"].as_i64()?, b["exp"].as_i64()?);
    Some(
        !key.is_empty()
            && h["alg"] == "HS256"
            && h["typ"] == format!("{kind}+jwt")
            && b["iss"] == ISS
            && b["aud"] == format!("{ISS}:{kind}")
            && b["token_use"] == kind
            && b["jti"].is_string()
            && i >= 0
            && i <= now
            && e > now
            && e <= deadline
            && e - i <= lifetime(kind),
    )
}
