use crate::models::error::HttpEngineError;
use crate::models::request::KeyValuePair;
use crate::models::response::{CookieData, ResponseData};
use futures_util::StreamExt;

/// Maximum response body size we'll load into memory: 10MB.
const MAX_BODY_SIZE: u64 = 10 * 1024 * 1024;

/// Truncation threshold: bodies above this are truncated in the UI.
const TRUNCATE_THRESHOLD: usize = 1024 * 1024; // 1MB

/// Parse a reqwest::Response into our ResponseData struct.
pub async fn parse_response(
    response: reqwest::Response,
    elapsed_ms: u64,
) -> Result<ResponseData, HttpEngineError> {
    let status = response.status().as_u16();
    let status_text = response
        .status()
        .canonical_reason()
        .unwrap_or("Unknown")
        .to_string();

    // Collect headers
    let headers: Vec<KeyValuePair> = response
        .headers()
        .iter()
        .map(|(name, value)| {
            KeyValuePair::new(
                name.to_string(),
                value.to_str().unwrap_or("<binary>").to_string(),
                true,
            )
        })
        .collect();

    // Collect cookies from response.cookies() (parsed Set-Cookie headers)
    let mut cookies: Vec<CookieData> = response
        .cookies()
        .map(|c| CookieData {
            name: c.name().to_string(),
            value: c.value().to_string(),
            domain: c.domain().map(|d| d.to_string()),
            path: c.path().map(|p| p.to_string()),
            expires: None,
            http_only: c.http_only(),
            secure: c.secure(),
        })
        .collect();

    // Also parse Set-Cookie headers directly as a fallback
    // (reqwest's .cookies() may miss cookies from redirect responses)
    if cookies.is_empty() {
        for value in response.headers().get_all("set-cookie").iter() {
            if let Ok(val) = value.to_str() {
                if let Some(cookie) = parse_set_cookie_header(val, response.url()) {
                    if !cookies.iter().any(|c| c.name == cookie.name) {
                        cookies.push(cookie);
                    }
                }
            }
        }
    }

    let content_length = response.content_length();

    // Known oversized body: keep status/headers, skip loading body into memory
    if let Some(len) = content_length {
        if len > MAX_BODY_SIZE {
            return Ok(omitted_response(
                status,
                status_text,
                headers,
                cookies,
                elapsed_ms,
                len,
            ));
        }
    }

    // Stream body with a hard memory cap so unknown Content-Length can't OOM us
    let mut collected: Vec<u8> = Vec::new();
    if let Some(len) = content_length {
        let reserve = usize::try_from(len).unwrap_or(TRUNCATE_THRESHOLD);
        collected.reserve(reserve.min(MAX_BODY_SIZE as usize));
    }

    let mut stream = response.bytes_stream();
    let mut total: u64 = 0;

    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| HttpEngineError::BodyDecodeError(e.to_string()))?;
        total = total.saturating_add(chunk.len() as u64);

        if total > MAX_BODY_SIZE {
            let size = content_length.unwrap_or(total);
            return Ok(omitted_response(
                status,
                status_text,
                headers,
                cookies,
                elapsed_ms,
                size,
            ));
        }

        collected.extend_from_slice(&chunk);
    }

    let size_bytes = collected.len() as u64;
    let bytes = collected;

    // Check if we need to truncate for UI display
    if bytes.len() > TRUNCATE_THRESHOLD {
        // Save full body to temp file
        let temp_path =
            std::env::temp_dir().join(format!("apiark-response-{}", uuid::Uuid::new_v4()));

        if let Err(e) = std::fs::write(&temp_path, &bytes) {
            tracing::warn!("Failed to write response temp file: {e}");
            // Fall through to return truncated body without temp path
        }

        let truncated_bytes = &bytes[..TRUNCATE_THRESHOLD];
        let body = String::from_utf8(truncated_bytes.to_vec())
            .unwrap_or_else(|_| format!("<binary data: {} bytes>", size_bytes));

        let temp_path_str = if temp_path.exists() {
            Some(temp_path.to_string_lossy().to_string())
        } else {
            None
        };

        return Ok(ResponseData {
            status,
            status_text,
            headers,
            cookies,
            body,
            time_ms: elapsed_ms,
            size_bytes,
            truncated: Some(true),
            body_omitted: None,
            full_size: Some(size_bytes),
            temp_path: temp_path_str,
        });
    }

    let body = String::from_utf8(bytes).unwrap_or_else(|_| {
        // For binary responses, show a placeholder
        format!("<binary data: {} bytes>", size_bytes)
    });

    Ok(ResponseData {
        status,
        status_text,
        headers,
        cookies,
        body,
        time_ms: elapsed_ms,
        size_bytes,
        truncated: None,
        body_omitted: None,
        full_size: None,
        temp_path: None,
    })
}

fn omitted_response(
    status: u16,
    status_text: String,
    headers: Vec<KeyValuePair>,
    cookies: Vec<CookieData>,
    elapsed_ms: u64,
    size_bytes: u64,
) -> ResponseData {
    ResponseData {
        status,
        status_text,
        headers,
        cookies,
        body: String::new(),
        time_ms: elapsed_ms,
        size_bytes,
        truncated: Some(true),
        body_omitted: Some(true),
        full_size: Some(size_bytes),
        temp_path: None,
    }
}

/// Parse a raw Set-Cookie header string into a CookieData.
pub fn parse_set_cookie_header(header: &str, url: &url::Url) -> Option<CookieData> {
    let parts: Vec<&str> = header.splitn(2, ';').collect();
    let name_value = parts.first()?;
    let (name, value) = name_value.split_once('=')?;
    let name = name.trim().to_string();
    if name.is_empty() {
        return None;
    }
    let value = value.trim().to_string();

    let attrs = parts.get(1).unwrap_or(&"").to_lowercase();
    let domain =
        extract_cookie_attr(&attrs, "domain").or_else(|| url.host_str().map(|h| h.to_string()));
    let path = extract_cookie_attr(&attrs, "path").or_else(|| Some("/".to_string()));
    let http_only = attrs.contains("httponly");
    let secure = attrs.contains("secure");

    Some(CookieData {
        name,
        value,
        domain,
        path,
        expires: extract_cookie_attr(&attrs, "expires"),
        http_only,
        secure,
    })
}

fn extract_cookie_attr(attrs: &str, key: &str) -> Option<String> {
    for part in attrs.split(';') {
        let part = part.trim();
        if let Some((k, v)) = part.split_once('=') {
            if k.trim() == key {
                return Some(v.trim().to_string());
            }
        }
    }
    None
}
