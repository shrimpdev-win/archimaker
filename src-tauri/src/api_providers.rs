//! Direct, user-selected API billing paths. Credentials stay in request
//! headers on the native side and provider diagnostics never reach the UI.

use crate::api_guard::{ApiGuardState, AttemptOutcome};
use crate::error::{CmdError, CmdResult};
use crate::input_store::{InputImage as Image, InputStore};
use crate::limits::{decode_image, permit, validate_images, MAX_IMAGES, MAX_TOTAL_BYTES};
use crate::winhttp::{self, Cancel, Request, DEFAULT_TIMEOUT_SECS, IMAGE_TIMEOUT_SECS};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, State};

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum Provider {
    OpenAi,
    Gemini,
}

impl Provider {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::OpenAi => "openai",
            Self::Gemini => "gemini",
        }
    }
    fn parse(name: &str) -> CmdResult<Self> {
        match name {
            "openai" => Ok(Self::OpenAi),
            "gemini" => Ok(Self::Gemini),
            _ => Err(invalid()),
        }
    }
}

fn invalid() -> CmdError {
    CmdError::new("bad_request", "API 요청의 입력과 모델 설정을 확인하세요.")
}
fn malformed() -> CmdError {
    CmdError::new("api_response", "공급자의 응답 형식을 확인할 수 없습니다.")
}

type RunId = (Provider, String);
#[derive(Default)]
struct Registry {
    active: HashMap<RunId, Arc<Cancel>>,
    early: VecDeque<RunId>,
    finished: VecDeque<RunId>,
}

fn remember(list: &mut VecDeque<RunId>, id: RunId) {
    if !list.contains(&id) {
        if list.len() >= 256 {
            list.pop_front();
        }
        list.push_back(id);
    }
}
#[derive(Default)]
pub struct ApiState(Arc<Mutex<Registry>>);

pub(crate) struct ActiveRun {
    registry: Arc<Mutex<Registry>>,
    id: RunId,
    pub(crate) cancel: Arc<Cancel>,
}
impl Drop for ActiveRun {
    fn drop(&mut self) {
        let mut registry = self.registry.lock().unwrap();
        registry.active.remove(&self.id);
        remember(&mut registry.finished, self.id.clone());
    }
}
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}
impl ApiState {
    pub(crate) fn start(&self, provider: Provider, request_id: &str) -> CmdResult<ActiveRun> {
        if !valid_id(request_id) {
            return Err(invalid());
        }
        let id = (provider, request_id.to_string());
        let mut registry = self.0.lock().unwrap();
        if registry.active.contains_key(&id) {
            return Err(CmdError::new(
                "duplicate_request",
                "같은 요청이 이미 진행 중입니다.",
            ));
        }
        if let Some(index) = registry.early.iter().position(|x| x == &id) {
            registry.early.remove(index);
            remember(&mut registry.finished, id);
            return Err(CmdError::new("aborted", "요청을 취소했습니다."));
        }
        registry.finished.retain(|x| x != &id);
        let cancel = Arc::new(Cancel::default());
        registry.active.insert(id.clone(), cancel.clone());
        Ok(ActiveRun {
            registry: self.0.clone(),
            id,
            cancel,
        })
    }
    fn cancel(&self, provider: Provider, id: String) {
        if !valid_id(&id) {
            return;
        }
        let id = (provider, id);
        let mut registry = self.0.lock().unwrap();
        if let Some(token) = registry.active.get(&id) {
            token.stop();
        } else if !registry.finished.contains(&id) {
            remember(&mut registry.early, id);
        }
    }
    pub fn cancel_all(&self) {
        let registry = self.0.lock().unwrap();
        for token in registry.active.values() {
            token.stop();
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OutputImage {
    mime_type: String,
    data: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiRunRequest {
    #[serde(default)]
    expected_key_revision: Option<String>,
    request_id: String,
    prompt: String,
    system: Option<String>,
    #[serde(default)]
    images: Vec<Image>,
    #[serde(default)]
    input_handle: Option<String>,
    model: String,
    aspect_ratio: Option<String>,
    quality: Option<String>,
    output_schema: Option<Value>,
    #[serde(default)]
    want_image: bool,
    /// Inpaint pixel mask for the first image, already in the provider's
    /// format (OpenAI: transparent = edit; Gemini: white = edit).
    mask: Option<Image>,
    /// Nano Banana 3: upscale (image only) or decompose (image and layer plan).
    task: Option<String>,
    background: Option<String>,
    /// Optional local guard metadata (sanitized enum / UUID; never sent upstream).
    job_id: Option<String>,
    batch_size: Option<u32>,
    task_label: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunResult {
    images: Vec<OutputImage>,
    text: String,
    revised_prompts: Vec<String>,
    model: String,
}

fn safe_model(provider: Provider, name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 200
        && name.bytes().all(|c| {
            c.is_ascii_alphanumeric()
                || matches!(c, b'_' | b'-' | b'.')
                || (provider == Provider::OpenAi && c == b':')
        })
}
fn size(aspect: Option<&str>) -> CmdResult<Option<&'static str>> {
    let Some(aspect) = aspect.filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let (w, h) = aspect.split_once(':').ok_or_else(invalid)?;
    let positive = |n: &str| n.parse::<u16>().ok().filter(|n| *n > 0).ok_or_else(invalid);
    Ok(Some(match positive(w)?.cmp(&positive(h)?) {
        std::cmp::Ordering::Equal => "1024x1024",
        std::cmp::Ordering::Less => "1024x1536",
        std::cmp::Ordering::Greater => "1536x1024",
    }))
}
fn quality(input: Option<&str>) -> CmdResult<&'static str> {
    match input {
        None | Some("standard") => Ok("medium"),
        Some("high") => Ok("high"),
        Some("draft") => Ok("low"),
        _ => Err(invalid()),
    }
}
fn json_request(provider: Provider, path: String, body: Value) -> CmdResult<Request> {
    Ok(Request {
        provider,
        path,
        content_type: "application/json".into(),
        body: serde_json::to_vec(&body).map_err(|_| invalid())?,
        extra_header: None,
        timeout_secs: DEFAULT_TIMEOUT_SECS,
    })
}

/// Nano Banana 3 features (pixel masks, thinking levels, upscaling) are
/// documented for the Gemini API on the Interactions endpoint.
fn nano_banana_3(model: &str) -> bool {
    model == "gemini-nano-banana-3" || model.starts_with("gemini-nano-banana-3-")
}
fn takes_mask(provider: Provider, model: &str) -> bool {
    match provider {
        Provider::OpenAi => model.starts_with("gpt-image-"),
        Provider::Gemini => nano_banana_3(model),
    }
}
const INTERACTIONS_REVISION: &str = "Api-Revision: 2026-05-20";

type DecodedMask = (Vec<u8>, &'static str);
fn gemini_interaction(req: ApiRunRequest, decoded_mask: Option<DecodedMask>) -> CmdResult<Request> {
    let ApiRunRequest {
        prompt,
        images,
        model,
        aspect_ratio,
        quality,
        mask,
        task,
        background,
        ..
    } = req;
    let upscale = task.as_deref() == Some("upscale");
    let decompose = task.as_deref() == Some("decompose");
    let masked = mask.is_some();
    let part = |data: &str, mime: &str, role: Option<&str>| -> Value {
        let mut part = json!({"type":"image","mime_type":mime,"data":data});
        if let Some(role) = role {
            part["annotations"] = json!([{"type":"image_metadata","reference_type":role}]);
        }
        part
    };
    let mut input = Vec::with_capacity(images.len() + 2);
    let mut mask = mask;
    for (i, image) in images.into_iter().enumerate() {
        // Tagging the edit target explicitly keeps any extra reference images
        // from being read as the base image.
        let (_, mime) = decode_image(&image.data)?;
        input.push(part(
            &image.data,
            mime,
            (i == 0 && masked).then_some("base_image"),
        ));
        if let Some(mask) = mask.take() {
            let (_, mime) = decoded_mask.as_ref().ok_or_else(invalid)?;
            input.push(part(&mask.data, mime, Some("mask")));
        }
    }
    let mut format = json!({"type":"image","mime_type":"image/png"});
    let mut config = serde_json::Map::new();
    if upscale {
        // Upscaling rejects text input and aspect ratios. JPEG keeps a 4K
        // result well inside the app's per-image budget.
        format["mime_type"] = json!("image/jpeg");
        format["image_size"] = json!("4K");
        config.insert("image_config".into(), json!({"task":"upscale"}));
    } else {
        input.push(json!({"type":"text","text":prompt}));
        // Decomposition uses a prompt, not image_config.task. A global
        // transparent background would also affect the opaque bottom plate.
        if let Some(bg) = background.filter(|_| !decompose) {
            format["background"] = json!(bg);
        }
        match quality.as_deref() {
            None | Some("standard" | "draft" | "high") if decompose => {
                config.insert("thinking_level".into(), json!("high"));
            }
            None | Some("standard") => {}
            Some("draft") => {
                config.insert("thinking_level".into(), json!("minimal"));
            }
            Some("high") => {
                config.insert("thinking_level".into(), json!("high"));
                // A masked edit always comes back at the base image's size.
                if !masked {
                    format["image_size"] = json!("2K");
                }
            }
            _ => return Err(invalid()),
        }
        if let Some(ratio) = aspect_ratio.filter(|v| !v.is_empty()) {
            size(Some(&ratio))?;
            if !masked {
                format["aspect_ratio"] = json!(ratio);
            }
        }
    }
    let mut body = json!({
        "model": model,
        "input": input,
        "response_modalities": ["text", "image"],
        "response_format": format,
        // Architecture clients' images: no server-side retention.
        "store": false,
    });
    if !config.is_empty() {
        body["generation_config"] = Value::Object(config);
    }
    Ok(Request {
        extra_header: Some(INTERACTIONS_REVISION),
        timeout_secs: IMAGE_TIMEOUT_SECS,
        ..json_request(Provider::Gemini, "/v1beta/interactions".into(), body)?
    })
}

fn openai_image(req: ApiRunRequest, decoded_mask: Option<DecodedMask>) -> CmdResult<Request> {
    let size = size(req.aspect_ratio.as_deref())?;
    let quality = quality(req.quality.as_deref())?;
    let background = req
        .background
        .as_deref()
        .filter(|_| req.model.starts_with("gpt-image-"));
    if req.images.is_empty() {
        let mut body = json!({"model":req.model,"prompt":req.prompt,"size":size.unwrap_or("auto"),"quality":quality,"output_format":"png"});
        if let Some(bg) = background {
            body["background"] = json!(bg);
        }
        return Ok(Request {
            timeout_secs: IMAGE_TIMEOUT_SECS,
            ..json_request(Provider::OpenAi, "/v1/images/generations".into(), body)?
        });
    }
    let boundary = format!("archimaker-{}", uuid::Uuid::new_v4().simple());
    let mut body = Vec::new();
    for (name, value) in [
        ("model", Some(req.model.as_str())),
        ("prompt", Some(req.prompt.as_str())),
        ("size", size),
        ("quality", Some(quality)),
        ("background", background),
        ("output_format", background.map(|_| "png")),
    ] {
        if let Some(value) = value {
            body.extend_from_slice(
                format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n")
                    .as_bytes(),
            );
            body.extend_from_slice(value.as_bytes());
            body.extend_from_slice(b"\r\n");
        }
    }
    for (i, image) in req.images.into_iter().enumerate() {
        let (bytes, mime) = decode_image(&image.data)?;
        let ext = match mime {
            "image/jpeg" => "jpg",
            "image/webp" => "webp",
            _ => "png",
        };
        body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"image[]\"; filename=\"input-{i}.{ext}\"\r\nContent-Type: {mime}\r\n\r\n").as_bytes());
        body.extend_from_slice(&bytes);
        body.extend_from_slice(b"\r\n");
    }
    if let Some((bytes, _)) = decoded_mask {
        // Applies to the first image; build() has already required a PNG.
        body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"mask\"; filename=\"mask.png\"\r\nContent-Type: image/png\r\n\r\n").as_bytes());
        body.extend_from_slice(&bytes);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    Ok(Request {
        provider: Provider::OpenAi,
        path: "/v1/images/edits".into(),
        content_type: format!("multipart/form-data; boundary={boundary}"),
        body,
        extra_header: None,
        timeout_secs: IMAGE_TIMEOUT_SECS,
    })
}
fn build(provider: Provider, req: ApiRunRequest) -> CmdResult<Request> {
    const MAX_TEXT: usize = 1024 * 1024;
    if !matches!(
        req.background.as_deref(),
        None | Some("transparent" | "opaque" | "auto")
    ) || !matches!(req.task.as_deref(), None | Some("upscale" | "decompose"))
    {
        return Err(invalid());
    }
    let upscale = req.task.as_deref() == Some("upscale");
    if req.task.is_some()
        && (provider != Provider::Gemini
            || !nano_banana_3(&req.model)
            || !req.want_image
            || req.images.len() != 1
            || req.mask.is_some())
    {
        return Err(invalid());
    }
    validate_images(req.images.iter().chain(&req.mask).map(|i| i.data.as_ref()))?;
    let decoded_mask = req
        .mask
        .as_ref()
        .map(|mask| decode_image(&mask.data))
        .transpose()?;
    if let Some((_, mime)) = &decoded_mask {
        if *mime != "image/png"
            || !req.want_image
            || req.images.is_empty()
            || !takes_mask(provider, &req.model)
        {
            return Err(invalid());
        }
    }
    if !safe_model(provider, &req.model)
        || (!upscale && req.prompt.trim().is_empty())
        || req.prompt.len() > MAX_TEXT
        || req.system.as_ref().is_some_and(|s| s.len() > MAX_TEXT)
        || req
            .output_schema
            .as_ref()
            .is_some_and(|v| !v.is_object() || v.to_string().len() > MAX_TEXT)
    {
        return Err(invalid());
    }
    if provider == Provider::OpenAi && req.want_image {
        return openai_image(req, decoded_mask);
    }
    if route(provider, req.want_image, &req.model) == Route::Interaction {
        return gemini_interaction(req, decoded_mask);
    }
    let mut parts = vec![match provider {
        Provider::OpenAi => json!({"type":"text","text":req.prompt}),
        Provider::Gemini => json!({"text":req.prompt}),
    }];
    for image in req.images {
        let (_, mime) = decode_image(&image.data)?;
        parts.push(match provider {
            Provider::OpenAi => json!({"type":"image_url","image_url":{"url":format!("data:{mime};base64,{}",image.data)}}),
            Provider::Gemini => json!({"inlineData":{"mimeType":mime,"data":image.data.as_ref()}}),
        });
    }
    match provider {
        Provider::OpenAi => {
            let mut messages = Vec::new();
            if let Some(system) = req.system {
                messages.push(json!({"role":"system","content":system}));
            }
            messages.push(json!({"role":"user","content":parts}));
            let mut body = json!({"model":req.model,"messages":messages});
            if let Some(schema) = req.output_schema {
                body["response_format"] = json!({"type":"json_schema","json_schema":{"name":"archimaker_output","strict":true,"schema":schema}});
            }
            json_request(provider, "/v1/chat/completions".into(), body)
        }
        Provider::Gemini => {
            let mut body = json!({"contents":[{"role":"user","parts":parts}]});
            if req.want_image {
                body["generationConfig"] = json!({"responseModalities":["TEXT","IMAGE"]});
                let mut image_config = serde_json::Map::new();
                if let Some(ratio) = req.aspect_ratio.filter(|v| !v.is_empty()) {
                    size(Some(&ratio))?;
                    image_config.insert("aspectRatio".into(), json!(ratio));
                }
                if req.quality.as_deref() == Some("high") && !req.model.starts_with("gemini-2.") {
                    image_config.insert("imageSize".into(), json!("2K"));
                }
                if let Some(bg) = req.background {
                    image_config.insert("background".into(), json!(bg.to_ascii_uppercase()));
                    if bg == "transparent" {
                        image_config
                            .insert("imageOutputOptions".into(), json!({"mimeType":"image/png"}));
                    }
                }
                if !image_config.is_empty() {
                    body["generationConfig"]["imageConfig"] = Value::Object(image_config);
                }
            } else {
                if let Some(system) = req.system {
                    body["systemInstruction"] = json!({"parts":[{"text":system}]});
                }
                if let Some(schema) = req.output_schema {
                    body["generationConfig"] =
                        json!({"responseMimeType":"application/json","responseJsonSchema":schema});
                }
            }
            let request = json_request(
                provider,
                format!("/v1beta/models/{}:generateContent", req.model),
                body,
            )?;
            Ok(Request {
                timeout_secs: if req.want_image {
                    IMAGE_TIMEOUT_SECS
                } else {
                    DEFAULT_TIMEOUT_SECS
                },
                ..request
            })
        }
    }
}

fn api_error(status: u32, value: &Value) -> CmdError {
    let error = &value["error"];
    let invalid_key = error["status"] == "API_KEY_INVALID"
        || error["code"] == "API_KEY_INVALID"
        || error["details"]
            .as_array()
            .is_some_and(|details| details.iter().any(|d| d["reason"] == "API_KEY_INVALID"));
    // Gemini reports every 429 as RESOURCE_EXHAUSTED; a daily or free-tier
    // quota (Nano Banana 3 has no free tier) won't clear by retrying soon.
    let gemini_quota = error["status"] == "RESOURCE_EXHAUSTED"
        && error["details"].as_array().is_some_and(|details| {
            details.iter().any(|d| {
                d["violations"].as_array().is_some_and(|violations| {
                    violations.iter().any(|v| {
                        ["quotaId", "quotaMetric"].iter().any(|field| {
                            v[*field].as_str().is_some_and(|id| {
                                id.contains("PerDay")
                                    || id.contains("FreeTier")
                                    || id.contains("free_tier")
                            })
                        })
                    })
                })
            })
        });
    let quota = gemini_quota
        || error["code"] == "insufficient_quota"
        || error["type"] == "insufficient_quota"
        || error["status"] == "insufficient_quota";
    let (code, msg) = match status {
        _ if invalid_key || status == 401 => ("auth_invalid", "API 키가 유효하지 않습니다."),
        403 => (
            "model_access_denied",
            "현재 API 키에 이 모델을 사용할 권한이 없습니다.",
        ),
        404 => ("model_not_found", "선택한 API 모델을 찾을 수 없습니다."),
        429 if quota => (
            "usage_limit",
            "API 계정의 사용 한도나 결제 등급을 확인하세요.",
        ),
        429 => (
            "rate_limited",
            "요청이 너무 많습니다. 잠시 후 다시 시도하세요.",
        ),
        500 | 502 | 503 | 504 | 529 => (
            "provider_unavailable",
            "공급자 서버를 일시적으로 사용할 수 없습니다.",
        ),
        400 | 422 => (
            "bad_request",
            "공급자가 요청을 거절했습니다. 모델과 입력 형식을 확인하세요.",
        ),
        _ => ("api_failed", "API 요청을 완료할 수 없습니다."),
    };
    CmdError::new(code, msg)
}

fn send(request: Request, key: &str, cancel: &Cancel) -> CmdResult<Value> {
    let (status, bytes) = winhttp::execute(request, key, cancel)?;
    cancel.check()?;
    if !(200..300).contains(&status) {
        let error = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        return Err(api_error(status, &error));
    }
    serde_json::from_slice(&bytes).map_err(|_| malformed())
}

impl RunResult {
    fn push_image(&mut self, field: &mut Value, total: &mut usize) -> CmdResult<()> {
        let Value::String(data) = field.take() else {
            return Err(malformed());
        };
        if self.images.len() >= MAX_IMAGES {
            return Err(malformed());
        }
        let (bytes, mime) = decode_image(&data).map_err(|_| malformed())?;
        *total += bytes.len();
        if *total > MAX_TOTAL_BYTES {
            return Err(malformed());
        }
        self.images.push(OutputImage {
            mime_type: mime.into(),
            data,
        });
        Ok(())
    }
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum Route {
    Standard(Provider),
    Interaction,
}
// One decision for both the request builder and the response parser.
fn route(provider: Provider, want_image: bool, model: &str) -> Route {
    if provider == Provider::Gemini && want_image && nano_banana_3(model) {
        Route::Interaction
    } else {
        Route::Standard(provider)
    }
}

fn parse(route: Route, mut value: Value, want_image: bool, model: String) -> CmdResult<RunResult> {
    let mut out = RunResult {
        images: vec![],
        text: String::new(),
        revised_prompts: vec![],
        model,
    };
    let mut total = 0;
    let provider = match route {
        Route::Standard(provider) => provider,
        Route::Interaction => {
            if value["status"].as_str().is_some_and(|s| s != "completed") {
                return Err(CmdError::new(
                    "api_failed",
                    "API가 이미지 작업을 완료하지 않았습니다.",
                ));
            }
            let mut collect = |content: &mut [Value]| -> CmdResult<()> {
                for block in content {
                    match block["type"].as_str() {
                        Some("image") => out
                            .push_image(block.get_mut("data").ok_or_else(malformed)?, &mut total)?,
                        Some("text") => out.text.push_str(block["text"].as_str().unwrap_or("")),
                        _ => {}
                    }
                }
                Ok(())
            };
            if let Some(steps) = value.get_mut("steps").and_then(Value::as_array_mut) {
                for step in steps
                    .iter_mut()
                    .filter(|s| s["type"] == "model_output" || s["role"] == "model")
                {
                    if let Some(content) = step.get_mut("content").and_then(Value::as_array_mut) {
                        collect(content)?;
                    }
                }
            } else {
                collect(
                    value
                        .get_mut("outputs")
                        .and_then(Value::as_array_mut)
                        .ok_or_else(malformed)?,
                )?;
            }
            return finish(out, want_image);
        }
    };
    match provider {
        Provider::OpenAi if want_image => {
            for image in value
                .get_mut("data")
                .and_then(Value::as_array_mut)
                .ok_or_else(malformed)?
            {
                out.push_image(image.get_mut("b64_json").ok_or_else(malformed)?, &mut total)?;
                if let Some(prompt) = image["revised_prompt"].as_str() {
                    out.revised_prompts.push(prompt.to_string());
                }
            }
        }
        Provider::OpenAi => {
            out.text = value
                .pointer("/choices/0/message/content")
                .and_then(Value::as_str)
                .ok_or_else(malformed)?
                .to_string();
        }
        Provider::Gemini => {
            let parts = value
                .pointer_mut("/candidates/0/content/parts")
                .and_then(Value::as_array_mut)
                .ok_or_else(malformed)?;
            for part in parts {
                if part["thought"].as_bool() == Some(true) {
                    continue;
                }
                if let Some(text) = part["text"].as_str() {
                    out.text.push_str(text);
                }
                if let Some(image) = part.pointer_mut("/inlineData/data") {
                    out.push_image(image, &mut total)?;
                }
            }
        }
    }
    finish(out, want_image)
}

fn finish(out: RunResult, want_image: bool) -> CmdResult<RunResult> {
    if want_image && out.images.is_empty() {
        return Err(CmdError::new(
            "no_image",
            "API가 이미지를 반환하지 않았습니다.",
        ));
    }
    if !want_image && out.text.trim().is_empty() {
        return Err(malformed());
    }
    Ok(out)
}

async fn run(
    app: AppHandle,
    state: &ApiState,
    guard: &ApiGuardState,
    provider: Provider,
    req: ApiRunRequest,
) -> CmdResult<RunResult> {
    guard.check_emergency_stopped(Some(&app))?;
    if let Some(jid) = &req.job_id {
        if !valid_id(jid) {
            return Err(invalid());
        }
    }
    let active = state.start(provider, &req.request_id)?;
    let slot = permit()?;
    let mut req = req;
    app.state::<InputStore>()
        .resolve(req.input_handle.as_deref(), &mut req.images)?;
    let key = crate::keys::load_api_key(&app, provider.name(), req.expected_key_revision.take())
        .await?
        .ok_or_else(|| CmdError::new("api_key_missing", "설정에서 API 키를 등록하세요."))?;
    let guard = guard.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _slot = slot;
        active.cancel.check()?;
        let want_image = req.want_image;
        let model = req.model.clone();
        let job_id = req.job_id.clone();
        let batch_size = req.batch_size;
        let task_label = req.task_label.clone().or_else(|| {
            if req.task.as_deref() == Some("upscale") {
                Some("upscale".to_string())
            } else if req.task.as_deref() == Some("decompose") {
                Some("layers".to_string())
            } else if want_image {
                Some("image".to_string())
            } else {
                Some("text".to_string())
            }
        });
        let route = route(provider, want_image, &model);
        let request = build(provider, req)?;
        active.cancel.check()?;
        let log_id = guard.reserve_attempt(
            Some(&app),
            provider,
            &model,
            task_label.as_deref(),
            job_id.as_deref(),
            batch_size,
        )?;
        let outcome = send(request, &key, &active.cancel)
            .and_then(|response| parse(route, response, want_image, model))
            .and_then(|result| {
                active.cancel.check()?;
                Ok(result)
            });
        match &outcome {
            Ok(_) => guard.finish_attempt(Some(&app), &log_id, AttemptOutcome::Completed),
            Err(err) if err.code() == "aborted" || active.cancel.check().is_err() => {
                guard.finish_attempt(Some(&app), &log_id, AttemptOutcome::Cancelled)
            }
            Err(_) => guard.finish_attempt(Some(&app), &log_id, AttemptOutcome::Failed),
        }
        outcome
    })
    .await
    .map_err(|_| CmdError::new("api_failed", "API 작업을 완료할 수 없습니다."))?
}

pub async fn test_key(provider: &str, key: String) -> CmdResult<usize> {
    let provider = Provider::parse(provider)?;
    let slot = permit()?;
    tauri::async_runtime::spawn_blocking(move || {
        let _slot = slot;
        let (path, field) = match provider {
            Provider::OpenAi => ("/v1/models", "data"),
            Provider::Gemini => ("/v1beta/models", "models"),
        };
        let request = Request {
            provider,
            path: path.into(),
            content_type: String::new(),
            body: Vec::new(),
            extra_header: None,
            timeout_secs: DEFAULT_TIMEOUT_SECS,
        };
        let value = send(request, &key, &Cancel::default())?;
        value[field].as_array().map(Vec::len).ok_or_else(malformed)
    })
    .await
    .map_err(|_| CmdError::new("api_failed", "키 확인을 완료할 수 없습니다."))?
}

#[tauri::command]
pub async fn openai_api_run(
    app: AppHandle,
    state: State<'_, ApiState>,
    guard: State<'_, ApiGuardState>,
    req: ApiRunRequest,
) -> CmdResult<RunResult> {
    run(app, &state, &guard, Provider::OpenAi, req).await
}
#[tauri::command]
pub async fn gemini_api_run(
    app: AppHandle,
    state: State<'_, ApiState>,
    guard: State<'_, ApiGuardState>,
    req: ApiRunRequest,
) -> CmdResult<RunResult> {
    run(app, &state, &guard, Provider::Gemini, req).await
}
#[tauri::command]
pub fn openai_api_cancel(state: State<'_, ApiState>, request_id: String) {
    state.cancel(Provider::OpenAi, request_id);
}
#[tauri::command]
pub fn gemini_api_cancel(state: State<'_, ApiState>, request_id: String) {
    state.cancel(Provider::Gemini, request_id);
}

#[cfg(test)]
mod tests {
    use super::*;
    const PNG: &str = "iVBORw0KGgo=";

    fn req(image: bool) -> ApiRunRequest {
        serde_json::from_value(
            json!({"requestId":"local-1","model":"demo-1","prompt":"test","wantImage":image}),
        )
        .unwrap()
    }
    fn body(request: &Request) -> Value {
        serde_json::from_slice(&request.body).unwrap()
    }
    fn code(error: CmdError) -> String {
        serde_json::to_value(error).unwrap()["code"]
            .as_str()
            .unwrap()
            .to_string()
    }

    #[test]
    fn maps_both_providers_errors_without_forwarding_diagnostics() {
        for (status, payload, expected) in [
            (401, json!({}), "auth_invalid"),
            (
                403,
                json!({"error":{"details":[{"reason":"API_KEY_INVALID"}]}}),
                "auth_invalid",
            ),
            (403, json!({}), "model_access_denied"),
            (404, json!({}), "model_not_found"),
            (
                429,
                json!({"error":{"code":"insufficient_quota"}}),
                "usage_limit",
            ),
            (429, json!({}), "rate_limited"),
            (
                429,
                json!({"error":{"status":"RESOURCE_EXHAUSTED","details":[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]}]}}),
                "usage_limit",
            ),
            (
                429,
                json!({"error":{"status":"RESOURCE_EXHAUSTED","details":[{"violations":[{"quotaId":"GenerateRequestsPerMinutePerProjectPerModel"}]}]}}),
                "rate_limited",
            ),
            (503, json!({}), "provider_unavailable"),
            (529, json!({}), "provider_unavailable"),
        ] {
            assert_eq!(code(api_error(status, &payload)), expected);
        }
        let err = api_error(400, &json!({"error":{"message":"private-user-input"}}));
        assert!(!serde_json::to_string(&err)
            .unwrap()
            .contains("private-user-input"));
    }
    #[test]
    fn tracks_early_active_duplicate_and_post_completion_cancel_atomically() {
        let state = ApiState::default();
        state.cancel(Provider::Gemini, "r".into());
        assert!(state.start(Provider::Gemini, "r").is_err());
        let active = state.start(Provider::OpenAi, "r").unwrap();
        assert!(state.start(Provider::OpenAi, "r").is_err());
        state.cancel(Provider::Gemini, "r".into());
        assert!(active.cancel.check().is_ok());
        state.cancel(Provider::OpenAi, "r".into());
        assert!(active.cancel.check().is_err());
        drop(active);
        state.cancel(Provider::OpenAi, "r".into());
        assert!(state.start(Provider::OpenAi, "r").is_ok());
    }
    #[test]
    fn openai_generation_and_edit_have_the_expected_size_quality_and_image_field() {
        let mut r = req(true);
        r.quality = Some("high".into());
        r.aspect_ratio = Some("9:16".into());
        let generation = build(Provider::OpenAi, r).unwrap();
        assert_eq!(generation.path, "/v1/images/generations");
        assert_eq!(body(&generation)["size"], "1024x1536");
        assert_eq!(body(&generation)["quality"], "high");
        let mut edit = req(true);
        edit.images.push(Image {
            mime_type: "text/plain".into(),
            data: PNG.into(),
        });
        let request = build(Provider::OpenAi, edit).unwrap();
        assert_eq!(request.path, "/v1/images/edits");
        let body = String::from_utf8_lossy(&request.body);
        assert!(body.contains("name=\"image[]\"; filename=\"input-0.png\""));
        assert!(body.contains("Content-Type: image/png\r\n"));
    }
    #[test]
    fn gemini_uses_the_supplied_ratio_only_and_validates_the_model_in_its_path() {
        let plain = build(Provider::Gemini, req(true)).unwrap();
        assert!(body(&plain)["generationConfig"]
            .get("imageConfig")
            .is_none());
        let mut r = req(true);
        r.aspect_ratio = Some("16:9".into());
        let config = body(&build(Provider::Gemini, r).unwrap());
        assert_eq!(
            config["generationConfig"]["imageConfig"]["aspectRatio"],
            "16:9"
        );
        assert!(config["generationConfig"]["imageConfig"]
            .get("imageSize")
            .is_none());
        let mut high = req(true);
        high.model = "gemini-nano-banana-2.1".into();
        high.quality = Some("high".into());
        high.aspect_ratio = Some("16:9".into());
        let high_cfg = body(&build(Provider::Gemini, high).unwrap());
        assert_eq!(
            high_cfg["generationConfig"]["imageConfig"]["imageSize"],
            "2K"
        );
        let mut legacy = req(true);
        legacy.model = "gemini-2.5-flash-image".into();
        legacy.quality = Some("high".into());
        let legacy_cfg = body(&build(Provider::Gemini, legacy).unwrap());
        assert!(legacy_cfg["generationConfig"].get("imageConfig").is_none());
        let mut r = req(true);
        r.model = "bad/name".into();
        assert!(build(Provider::Gemini, r).is_err());
    }
    #[test]
    fn text_routes_preserve_system_schema_and_verified_image_mime() {
        for provider in [Provider::OpenAi, Provider::Gemini] {
            let mut r = req(false);
            r.images.push(Image {
                mime_type: "image/jpeg".into(),
                data: PNG.into(),
            });
            r.system = Some("system".into());
            r.output_schema = Some(json!({"type":"object"}));
            let b = body(&build(provider, r).unwrap());
            if provider == Provider::OpenAi {
                assert_eq!(b["messages"][0]["role"], "system");
                assert_eq!(
                    b["messages"][1]["content"][1]["image_url"]["url"],
                    format!("data:image/png;base64,{PNG}")
                );
                assert_eq!(b["response_format"]["json_schema"]["strict"], true);
            } else {
                assert_eq!(
                    b["contents"][0]["parts"][1]["inlineData"]["mimeType"],
                    "image/png"
                );
                assert_eq!(b["systemInstruction"]["parts"][0]["text"], "system");
                assert_eq!(
                    b["generationConfig"]["responseJsonSchema"]["type"],
                    "object"
                );
            }
        }
    }
    #[test]
    fn responses_validate_generated_images_and_collect_final_text_and_revised_prompt() {
        let result = parse(
            Route::Standard(Provider::OpenAi),
            json!({"data":[{"b64_json":PNG,"revised_prompt":"revised"}]}),
            true,
            "m".into(),
        )
        .unwrap();
        assert_eq!(result.images[0].mime_type, "image/png");
        assert_eq!(result.revised_prompts, ["revised"]);
        let result=parse(Route::Standard(Provider::Gemini),json!({"candidates":[{"content":{"parts":[{"thought":true,"text":"internal"},{"text":"answer"},{"inlineData":{"data":PNG}}]}}]}),true,"m".into()).unwrap();
        assert_eq!(result.images.len(), 1);
        assert_eq!(result.text, "answer");
        assert!(parse(
            Route::Standard(Provider::OpenAi),
            json!({"data":[12]}),
            true,
            "m".into()
        )
        .is_err());
        assert!(parse(
            Route::Standard(Provider::OpenAi),
            json!(12),
            true,
            "m".into()
        )
        .is_err());
        assert!(parse(
            Route::Standard(Provider::OpenAi),
            json!({"data":[{"b64_json":"AAAA"}]}),
            true,
            "m".into()
        )
        .is_err());
    }

    const JPEG: &str = "/9j/";
    const NB3: &str = "gemini-nano-banana-3";
    fn image(data: &str) -> Image {
        Image {
            mime_type: "image/png".into(),
            data: data.into(),
        }
    }

    #[test]
    fn decomposition_keeps_the_plan_and_does_not_force_the_plate_transparent() {
        let mut r = req(true);
        r.task = Some("decompose".into());
        r.model = NB3.into();
        r.images = vec![image(JPEG)];
        r.background = Some("transparent".into());
        r.quality = Some("draft".into());
        r.aspect_ratio = Some("16:9".into());
        let request = build(Provider::Gemini, r).unwrap();
        assert_eq!(request.path, "/v1beta/interactions");
        let b = body(&request);
        assert_eq!(b["input"][0]["data"], JPEG);
        assert_eq!(b["input"][1]["text"], "test");
        assert_eq!(b["generation_config"], json!({"thinking_level":"high"}));
        assert_eq!(b["response_modalities"], json!(["text", "image"]));
        assert_eq!(
            b["response_format"],
            json!({
                "type":"image","mime_type":"image/png","aspect_ratio":"16:9"
            })
        );
        assert_eq!(b["store"], false);
    }

    #[test]
    fn image_background_uses_each_routes_casing_and_png_format() {
        for bg in ["transparent", "opaque", "auto"] {
            let with_background = |model: &str| {
                let mut r = req(true);
                r.model = model.into();
                r.background = Some(bg.into());
                r
            };
            let mut nb3 = with_background(NB3);
            nb3.images.push(image(PNG));
            let b = body(&build(Provider::Gemini, nb3).unwrap());
            assert_eq!(b["response_format"]["background"], bg);
            assert_eq!(b["response_format"]["mime_type"], "image/png");

            let legacy = with_background("gemini-2.5-flash-image");
            let b = body(&build(Provider::Gemini, legacy).unwrap());
            let config = &b["generationConfig"]["imageConfig"];
            assert_eq!(config["background"], bg.to_ascii_uppercase());
            if bg == "transparent" {
                assert_eq!(config["imageOutputOptions"]["mimeType"], "image/png");
            } else {
                assert!(config.get("imageOutputOptions").is_none());
            }

            let generation = with_background("gpt-image-2.6-sunburst");
            let b = body(&build(Provider::OpenAi, generation).unwrap());
            assert_eq!(b["background"], bg);
            assert_eq!(b["output_format"], "png");
            let mut edit = with_background("gpt-image-2.6-sunburst");
            edit.images.push(image(PNG));
            let request = build(Provider::OpenAi, edit).unwrap();
            let text = String::from_utf8_lossy(&request.body);
            assert!(text.contains(&format!("name=\"background\"\r\n\r\n{bg}\r\n")));
            assert!(text.contains("name=\"output_format\"\r\n\r\npng\r\n"));
        }
    }

    #[test]
    fn invalid_background_and_task_or_decomposition_shape_are_rejected() {
        for provider in [Provider::Gemini, Provider::OpenAi] {
            for bad in ["", "TRANSPARENT", "unknown", "auto\r\n"] {
                let mut r = req(true);
                r.background = Some(bad.into());
                assert!(build(provider, r).is_err());
            }
        }
        for (model, task, count, prompt) in [
            (NB3, "unsupported", 1, "test"),
            (NB3, "decompose", 0, "test"),
            (NB3, "decompose", 2, "test"),
            (NB3, "decompose", 1, "  "),
            ("gemini-2.5-flash-image", "decompose", 1, "test"),
        ] {
            let mut r = req(true);
            r.model = model.into();
            r.task = Some(task.into());
            r.images = vec![image(PNG); count];
            r.prompt = prompt.into();
            assert!(build(Provider::Gemini, r).is_err());
        }
    }

    #[test]
    fn interactions_keep_all_layers_in_step_or_flat_output_order() {
        let blocks = json!([
            {"type":"image","data":JPEG},
            {"type":"text","text":"layers"},
            {"type":"image","data":PNG},
            {"type":"image","data":PNG}
        ]);
        let stepped = json!({
            "steps":[
                {"type":"user_input","content":[{"type":"image","data":"ignored"}]},
                {"type":"model_output","content":[blocks[0],blocks[1]]},
                {"role":"model","content":[blocks[2],blocks[3]]}
            ],
            "outputs":blocks
        });
        for value in [stepped, json!({"outputs":blocks})] {
            let out = parse(Route::Interaction, value, true, NB3.into()).unwrap();
            assert_eq!(out.text, "layers");
            assert_eq!(
                out.images
                    .iter()
                    .map(|i| i.data.as_str())
                    .collect::<Vec<_>>(),
                [JPEG, PNG, PNG]
            );
        }
        let layers = |count| json!({"outputs":vec![json!({"type":"image","data":PNG}); count]});
        assert_eq!(
            parse(Route::Interaction, layers(12), true, NB3.into())
                .unwrap()
                .images
                .len(),
            12
        );
        assert!(parse(Route::Interaction, layers(13), true, NB3.into()).is_err());
        assert!(parse(
            Route::Interaction,
            json!({"outputs":[{"type":"image"}]}),
            true,
            NB3.into()
        )
        .is_err());
    }

    #[test]
    fn nano_banana_3_masked_edit_tags_base_and_mask_and_drops_size_controls() {
        let mut r = req(true);
        r.model = NB3.into();
        r.quality = Some("high".into());
        r.aspect_ratio = Some("16:9".into());
        r.images = vec![image(JPEG), image(PNG)];
        r.mask = Some(image(PNG));
        let request = build(Provider::Gemini, r).unwrap();
        assert_eq!(request.path, "/v1beta/interactions");
        assert_eq!(request.extra_header, Some(INTERACTIONS_REVISION));
        assert_eq!(request.timeout_secs, IMAGE_TIMEOUT_SECS);
        let b = body(&request);
        let input = b["input"].as_array().unwrap();
        // Base, mask, the remaining reference, then the instruction.
        assert_eq!(input.len(), 4);
        assert_eq!(input[0]["mime_type"], "image/jpeg");
        assert_eq!(input[0]["annotations"][0]["reference_type"], "base_image");
        assert_eq!(input[1]["annotations"][0]["reference_type"], "mask");
        assert!(input[2].get("annotations").is_none());
        assert_eq!(input[3], json!({"type":"text","text":"test"}));
        assert_eq!(b["generation_config"]["thinking_level"], "high");
        // The output always matches the base image: no size or ratio.
        assert!(b["response_format"].get("image_size").is_none());
        assert!(b["response_format"].get("aspect_ratio").is_none());
        assert_eq!(b["store"], false);
    }

    #[test]
    fn nano_banana_3_generation_maps_quality_to_thinking_and_size() {
        let mut draft = req(true);
        draft.model = NB3.into();
        draft.quality = Some("draft".into());
        draft.aspect_ratio = Some("21:9".into());
        let b = body(&build(Provider::Gemini, draft).unwrap());
        assert_eq!(b["generation_config"]["thinking_level"], "minimal");
        assert_eq!(b["response_format"]["aspect_ratio"], "21:9");
        assert!(b["response_format"].get("image_size").is_none());
        let mut standard = req(true);
        standard.model = NB3.into();
        let b = body(&build(Provider::Gemini, standard).unwrap());
        assert!(b.get("generation_config").is_none());
        let mut high = req(true);
        high.model = NB3.into();
        high.quality = Some("high".into());
        let b = body(&build(Provider::Gemini, high).unwrap());
        assert_eq!(b["response_format"]["image_size"], "2K");
        let mut bad = req(true);
        bad.model = NB3.into();
        bad.quality = Some("ultra".into());
        assert!(build(Provider::Gemini, bad).is_err());
    }

    #[test]
    fn upscale_sends_only_the_image_and_rejects_other_shapes() {
        let mut r = req(true);
        r.model = NB3.into();
        r.prompt = String::new();
        r.task = Some("upscale".into());
        r.images = vec![image(PNG)];
        let b = body(&build(Provider::Gemini, r).unwrap());
        assert_eq!(b["input"].as_array().unwrap().len(), 1);
        assert_eq!(b["generation_config"]["image_config"]["task"], "upscale");
        assert_eq!(b["response_format"]["image_size"], "4K");
        assert_eq!(b["response_format"]["mime_type"], "image/jpeg");
        for (model, images, task) in [
            ("gemini-nano-banana-2.1", 1, "upscale"),
            (NB3, 2, "upscale"),
            (NB3, 1, "outpaint"),
        ] {
            let mut r = req(true);
            r.model = model.into();
            r.task = Some(task.into());
            r.images = vec![image(PNG); images];
            assert!(
                build(Provider::Gemini, r).is_err(),
                "{model} {images} {task}"
            );
        }
        let mut masked = req(true);
        masked.model = NB3.into();
        masked.task = Some("upscale".into());
        masked.images = vec![image(PNG)];
        masked.mask = Some(image(PNG));
        assert!(build(Provider::Gemini, masked).is_err());
        let mut openai = req(true);
        openai.model = "gpt-image-2.6-sunburst".into();
        openai.task = Some("upscale".into());
        openai.images = vec![image(PNG)];
        assert!(build(Provider::OpenAi, openai).is_err());
    }

    #[test]
    fn masks_need_png_an_edit_and_a_model_that_takes_them() {
        let mut openai = req(true);
        openai.model = "gpt-image-2.6-sunburst".into();
        openai.images = vec![image(JPEG), image(PNG)];
        openai.mask = Some(image(PNG));
        let request = build(Provider::OpenAi, openai).unwrap();
        assert_eq!(request.path, "/v1/images/edits");
        let text = String::from_utf8_lossy(&request.body);
        assert!(text.contains("name=\"mask\"; filename=\"mask.png\"\r\nContent-Type: image/png"));
        assert_eq!(text.matches("name=\"image[]\"").count(), 2);
        let cases = [
            (Provider::OpenAi, "gpt-image-2.6-sunburst", JPEG, true),
            (Provider::OpenAi, "gpt-image-2.6-sunburst", PNG, false),
            (Provider::Gemini, "gemini-nano-banana-2.1", PNG, true),
            (Provider::Gemini, "gemini-nano-banana-30", PNG, true),
        ];
        for (provider, model, mask, with_image) in cases {
            let mut r = req(true);
            r.model = model.into();
            if with_image {
                r.images = vec![image(JPEG)];
            }
            r.mask = Some(image(mask));
            assert!(build(provider, r).is_err(), "{model} {mask} {with_image}");
        }
        let mut text = req(false);
        text.model = NB3.into();
        text.images = vec![image(JPEG)];
        text.mask = Some(image(PNG));
        assert!(build(Provider::Gemini, text).is_err());
    }

    #[test]
    fn interaction_responses_return_model_output_images_and_reject_unfinished_runs() {
        let done = json!({"status":"completed","steps":[
            {"type":"user_input","content":[{"type":"image","data":"not-checked"}]},
            {"type":"model_output","content":[{"type":"text","text":"done"},{"type":"image","mime_type":"image/png","data":PNG}]}
        ]});
        let result = parse(Route::Interaction, done, true, NB3.into()).unwrap();
        assert_eq!(result.images.len(), 1);
        assert_eq!(result.images[0].mime_type, "image/png");
        assert_eq!(result.text, "done");
        let pending = json!({"status":"in_progress","steps":[]});
        assert!(parse(Route::Interaction, pending, true, NB3.into()).is_err());
        let failed = json!({"status":"failed","steps":[{"type":"model_output","content":[{"type":"image","data":PNG}]}]});
        assert!(parse(Route::Interaction, failed, true, NB3.into()).is_err());
        let thought = json!({"status":"completed","steps":[
            {"type":"thought","content":[{"type":"image","data":"AAAA"}]},
            {"type":"model_output","content":[{"type":"image","data":PNG}]}
        ]});
        assert_eq!(
            parse(Route::Interaction, thought, true, NB3.into())
                .unwrap()
                .images
                .len(),
            1
        );
        assert!(route(Provider::Gemini, true, NB3) == Route::Interaction);
        assert!(route(Provider::Gemini, false, NB3) == Route::Standard(Provider::Gemini));
        assert!(route(Provider::OpenAi, true, NB3) == Route::Standard(Provider::OpenAi));
        let empty = json!({"status":"completed","steps":[{"type":"model_output","content":[]}]});
        assert!(parse(Route::Interaction, empty, true, NB3.into()).is_err());
        assert!(parse(Route::Interaction, json!({}), true, NB3.into()).is_err());
    }
}
