//! Short-lived batch inputs. Only the request-local scratch files are mutable.
use crate::{
    error::{CmdError, CmdResult},
    limits,
};
use serde::{Deserialize, Deserializer};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::State;

const TTL: Duration = Duration::from_secs(15 * 60);
const MAX_HANDLES: usize = 16;
const MAX_BYTES: usize = 256 * 1024 * 1024;

fn shared_data<'de, D: Deserializer<'de>>(d: D) -> Result<Arc<str>, D::Error> {
    String::deserialize(d).map(Into::into)
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InputImage {
    pub mime_type: String,
    #[serde(deserialize_with = "shared_data")]
    pub data: Arc<str>,
}

struct Entry {
    images: Vec<InputImage>,
    bytes: usize,
    expires: Instant,
}

#[derive(Default, Clone)]
pub struct InputStore(Arc<Mutex<HashMap<String, Entry>>>);

fn invalid() -> CmdError {
    CmdError::new("bad_request", "이미지 데이터의 길이가 올바르지 않습니다.")
}

impl InputStore {
    fn register(&self, images: Vec<InputImage>, now: Instant) -> CmdResult<String> {
        if images.is_empty() {
            return Err(invalid());
        }
        limits::validate_images(images.iter().map(|img| img.data.as_ref()))?;
        let mut bytes = 0;
        for image in &images {
            let (_, mime) = limits::decode_image(&image.data)?;
            if image.mime_type != mime {
                return Err(invalid());
            }
            bytes += image.data.len() + image.mime_type.len();
        }
        let mut entries = self.0.lock().unwrap();
        entries.retain(|_, e| e.expires > now);
        if entries.len() >= MAX_HANDLES
            || entries.values().map(|e| e.bytes).sum::<usize>() + bytes > MAX_BYTES
        {
            return Err(CmdError::new(
                "busy",
                "다른 작업이 완료된 후 다시 시도하세요.",
            ));
        }
        let handle = uuid::Uuid::new_v4().to_string();
        entries.insert(
            handle.clone(),
            Entry {
                images,
                bytes,
                expires: now + TTL,
            },
        );
        Ok(handle)
    }

    pub fn resolve(&self, handle: Option<&str>, images: &mut Vec<InputImage>) -> CmdResult<()> {
        let Some(handle) = handle else { return Ok(()) };
        if !images.is_empty() {
            return Err(invalid());
        }
        let mut entries = self.0.lock().unwrap();
        let now = Instant::now();
        entries.retain(|_, e| e.expires > now);
        *images = entries.get(handle).ok_or_else(invalid)?.images.clone();
        Ok(())
    }

    fn release(&self, handle: &str) {
        self.0.lock().unwrap().remove(handle);
    }
}

#[tauri::command]
pub async fn register_input_images(
    store: State<'_, InputStore>,
    images: Vec<InputImage>,
) -> CmdResult<String> {
    let store = store.inner().clone();
    let expires = Arc::downgrade(&store.0);
    let handle =
        tauri::async_runtime::spawn_blocking(move || store.register(images, Instant::now()))
            .await
            .map_err(|_| invalid())??;
    let id = handle.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(TTL).await;
        if let Some(entries) = expires.upgrade() {
            entries.lock().unwrap().remove(&id);
        }
    });
    Ok(handle)
}

#[tauri::command]
pub fn release_input_images(store: State<'_, InputStore>, handle: String) -> CmdResult<()> {
    store.release(&handle);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn images() -> Vec<InputImage> {
        vec![InputImage {
            mime_type: "image/png".into(),
            data: "iVBORw0KGgo=".into(),
        }]
    }
    #[test]
    fn handles_share_payload_until_release() {
        let store = InputStore::default();
        let originals = images();
        let id = store.register(originals.clone(), Instant::now()).unwrap();
        let mut loaded = vec![];
        store.resolve(Some(&id), &mut loaded).unwrap();
        assert!(Arc::ptr_eq(&loaded[0].data, &originals[0].data));
        assert!(store.resolve(Some(&id), &mut loaded).is_err());
        store.release(&id);
        assert!(store.resolve(Some(&id), &mut vec![]).is_err());
        assert!(store.resolve(Some("unknown"), &mut vec![]).is_err());
        store.resolve(None, &mut loaded).unwrap();
        assert_eq!(&*loaded[0].data, "iVBORw0KGgo=");
    }
    #[test]
    fn expiry_and_invalid_images() {
        let store = InputStore::default();
        let id = store.register(images(), Instant::now()).unwrap();
        store.0.lock().unwrap().get_mut(&id).unwrap().expires = Instant::now();
        assert!(store.resolve(Some(&id), &mut vec![]).is_err());
        let mut bad = images();
        bad[0].mime_type = "image/jpeg".into();
        assert!(store.register(bad, Instant::now()).is_err());
        assert!(store.register(vec![], Instant::now()).is_err());
    }
    #[test]
    fn limits_count_and_retained_bytes() {
        let store = InputStore::default();
        let now = Instant::now();
        let id = store.register(images(), now).unwrap();
        store.0.lock().unwrap().get_mut(&id).unwrap().bytes = MAX_BYTES;
        assert!(store.register(images(), now).is_err());
        store.release(&id);
        for _ in 0..MAX_HANDLES {
            store.register(images(), now).unwrap();
        }
        assert!(store.register(images(), now).is_err());
        store.register(images(), now + TTL).unwrap();
    }
}
