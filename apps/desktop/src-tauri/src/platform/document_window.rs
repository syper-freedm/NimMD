use std::{cell::RefCell, io, path::Path, ptr::NonNull, rc::Rc};

use block2::RcBlock;
use objc2::{MainThreadMarker, rc::Retained};
use objc2_app_kit::{
    NSAlert, NSAlertFirstButtonReturn, NSAlertSecondButtonReturn, NSAlertStyle, NSModalResponse,
    NSWindow,
};
use objc2_foundation::{NSString, NSURL};
use tauri::WebviewWindow;

/// Выбор пользователя в диалоге закрытия изменённого документа.
#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum CloseChoice {
    Save,
    Discard,
    Cancel,
}

fn close_message(title: &str) -> String {
    if title.is_empty() {
        "Сохранить изменения перед закрытием?".to_owned()
    } else {
        format!("Сохранить изменения в файле «{title}» перед закрытием?")
    }
}

fn choice_from_modal_response(response: NSModalResponse) -> CloseChoice {
    if response == NSAlertFirstButtonReturn {
        CloseChoice::Save
    } else if response == NSAlertSecondButtonReturn {
        CloseChoice::Discard
    } else {
        CloseChoice::Cancel
    }
}

pub(crate) fn set_document_edited(window: &WebviewWindow, edited: bool) -> tauri::Result<()> {
    with_window(window, |native, _| native.setDocumentEdited(edited))
}

pub(crate) fn set_represented_file(window: &WebviewWindow, path: &Path) -> tauri::Result<()> {
    let url = represented_url(path)?;
    with_window(window, |native, _| native.setRepresentedURL(Some(&url)))
}

pub(crate) fn confirm_close_sheet(
    window: &WebviewWindow,
    title: &str,
    on_complete: impl FnOnce(CloseChoice) + 'static,
) -> tauri::Result<()> {
    with_window(window, |sheet_window, main_thread| {
        if sheet_window.attachedSheet().is_some() {
            on_complete(CloseChoice::Cancel);
            return;
        }
        let alert = NSAlert::new(main_thread);
        alert.setAlertStyle(NSAlertStyle::Warning);
        alert.setMessageText(&NSString::from_str(&close_message(title)));
        alert.setInformativeText(&NSString::from_str(
            "Если закрыть без сохранения, внесённые правки будут потеряны.",
        ));
        alert.addButtonWithTitle(&NSString::from_str("Сохранить"));
        let discard = alert.addButtonWithTitle(&NSString::from_str("Закрыть без сохранения"));
        discard.setHasDestructiveAction(true);
        let cancel = alert.addButtonWithTitle(&NSString::from_str("Отменить"));
        cancel.setKeyEquivalent(&NSString::from_str("\u{1b}"));

        let callback = Rc::new(RefCell::new(Some((Retained::clone(&alert), on_complete))));
        let handler = RcBlock::new(move |response: NSModalResponse| {
            if let Some((_alert, complete)) = callback.borrow_mut().take() {
                complete(choice_from_modal_response(response));
            }
        });
        alert.beginSheetModalForWindow_completionHandler(sheet_window, Some(&handler));
    })
}

fn with_window(
    window: &WebviewWindow,
    update: impl FnOnce(&NSWindow, MainThreadMarker),
) -> tauri::Result<()> {
    let main_thread = MainThreadMarker::new().ok_or_else(|| {
        io::Error::other("Заголовок окна можно обновлять только в главном потоке.")
    })?;
    let native = NonNull::new(window.ns_window()?.cast::<NSWindow>())
        .ok_or(tauri::Error::InvalidWindowHandle)?;
    // SAFETY: Tauri возвращает указатель на NSWindow, действительный в главном потоке
    // в пределах этого вызова. Ссылку не сохраняем и не передаём в другой поток.
    update(unsafe { native.as_ref() }, main_thread);
    Ok(())
}

fn represented_url(path: &Path) -> io::Result<Retained<NSURL>> {
    let path = path
        .to_str()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Путь к файлу не в UTF-8."))?;
    Ok(NSURL::fileURLWithPath_isDirectory(
        &NSString::from_str(path),
        false,
    ))
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use objc2_app_kit::{
        NSAlertFirstButtonReturn, NSAlertSecondButtonReturn, NSAlertThirdButtonReturn,
    };

    use super::{CloseChoice, choice_from_modal_response, close_message};

    #[test]
    fn represents_local_path_with_spaces_and_percent_sign() {
        let path = "/tmp/Заметка 100%.md";
        let url = super::represented_url(Path::new(path)).unwrap();
        assert!(url.isFileURL());
        assert_eq!(url.path().unwrap().to_string(), path);
        assert!(
            url.absoluteString()
                .unwrap()
                .to_string()
                .ends_with("%20100%25.md")
        );
    }

    #[test]
    fn formats_close_message_with_and_without_title() {
        assert_eq!(close_message(""), "Сохранить изменения перед закрытием?");
        assert_eq!(
            close_message("заметка.md"),
            "Сохранить изменения в файле «заметка.md» перед закрытием?"
        );
    }

    #[test]
    fn maps_modal_responses_to_close_choices() {
        assert_eq!(
            choice_from_modal_response(NSAlertFirstButtonReturn),
            CloseChoice::Save
        );
        assert_eq!(
            choice_from_modal_response(NSAlertSecondButtonReturn),
            CloseChoice::Discard
        );
        assert_eq!(
            choice_from_modal_response(NSAlertThirdButtonReturn),
            CloseChoice::Cancel
        );
        assert_eq!(choice_from_modal_response(-1000), CloseChoice::Cancel);
    }
}
