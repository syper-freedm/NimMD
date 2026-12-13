use std::sync::Mutex;

use tauri::{Manager, WebviewWindow};

use crate::platform;

use super::{Mode, windows::Registry};

#[tauri::command]
pub(super) async fn set_document_edited(window: WebviewWindow, edited: bool) -> Result<(), String> {
    {
        let state = window.state::<Mutex<Registry>>();
        if Registry::lock(state.inner())
            .file_for(window.label(), Mode::Edit)
            .is_none()
        {
            return Err("У этого окна нет редактируемого файла.".to_owned());
        }
    }

    let native_window = window.clone();
    let (result, mut completed) = tauri::async_runtime::channel(1);
    window
        .run_on_main_thread(move || {
            let _ = result.try_send(platform::document_window::set_document_edited(
                &native_window,
                edited,
            ));
        })
        .map_err(|error| error.to_string())?;
    completed
        .recv()
        .await
        .ok_or_else(|| "Окно закрылось до обновления заголовка.".to_owned())?
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(super) async fn confirm_editor_close(
    window: WebviewWindow,
) -> Result<platform::document_window::CloseChoice, String> {
    let title = {
        let state = window.state::<Mutex<Registry>>();
        let registry = Registry::lock(state.inner());
        if registry.file_for(window.label(), Mode::Edit).is_none() {
            return Err("У этого окна нет редактируемого файла.".to_owned());
        }
        registry
            .launch(window.label())
            .map(|launch| launch.window_title())
            .unwrap_or_default()
    };

    let native_window = window.clone();
    let (result, mut completed) = tauri::async_runtime::channel(1);
    window
        .run_on_main_thread(move || {
            let answer = result.clone();
            if let Err(error) = platform::document_window::confirm_close_sheet(
                &native_window,
                &title,
                move |choice| {
                    let _ = answer.try_send(Ok(choice));
                },
            ) {
                let _ = result.try_send(Err(error.to_string()));
            }
        })
        .map_err(|error| error.to_string())?;
    completed
        .recv()
        .await
        .ok_or_else(|| "Окно закрылось до ответа пользователя.".to_owned())?
}
