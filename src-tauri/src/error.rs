use serde::Serialize;

/// Error shape returned to the webview. `code` drives UI behavior (e.g.
/// "aborted" is not shown as a failure); `message` is user-facing Korean.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CmdError {
    code: String,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    resets_at: Option<i64>,
}

impl CmdError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            resets_at: None,
        }
    }

    pub fn with_reset(mut self, resets_at: Option<i64>) -> Self {
        self.resets_at = resets_at;
        self
    }

    pub fn code(&self) -> &str {
        &self.code
    }
}

pub type CmdResult<T> = Result<T, CmdError>;
