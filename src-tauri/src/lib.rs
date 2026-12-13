mod agy;
mod api_guard;
mod api_providers;
mod cli;
mod codex;
mod error;
mod files;
mod input_store;
mod job;
mod keys;
mod limits;
mod local_files;
mod scratch;
mod winhttp;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(input_store::InputStore::default())
        .manage(codex::CodexState::default())
        .manage(agy::AgyState::default())
        .manage(api_providers::ApiState::default())
        .manage(api_guard::ApiGuardState::default())
        .setup(|app| {
            cli::initialize(app.handle())?;
            app.state::<api_guard::ApiGuardState>()
                .initialize(app.handle());
            // Scratch dirs a previous run couldn't remove (see scratch.rs).
            scratch::sweep_on_startup(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            input_store::register_input_images,
            input_store::release_input_images,
            codex::codex_status,
            codex::codex_login,
            codex::codex_models,
            codex::codex_run,
            codex::codex_cancel,
            agy::agy_status,
            agy::agy_open_login,
            agy::agy_run,
            agy::agy_cancel,
            files::save_image,
            files::open_official_url,
            files::pick_cli_executable,
            keys::api_key_status,
            keys::api_key_set,
            keys::api_key_delete,
            keys::api_key_test,
            api_providers::openai_api_run,
            api_providers::openai_api_cancel,
            api_providers::gemini_api_run,
            api_providers::gemini_api_cancel,
            api_guard::api_guard_status,
            api_guard::api_guard_set_daily_limit,
            api_guard::api_guard_accept_consent,
            api_guard::api_guard_set_emergency_stop,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ArchiMaker");
}
