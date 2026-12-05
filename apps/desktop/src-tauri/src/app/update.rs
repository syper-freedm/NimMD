//! Автообновление (спек 5.6): сеть, проверка подписи и установка идут только отсюда,
//! через плагин updater. Окна получают состояние баннера и вызывают наши команды.

use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, PoisonError},
    thread,
    time::{Duration, SystemTime},
};

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager, State, Url, WebviewWindow, Wry,
    menu::{CheckMenuItem, MenuItem, Submenu},
};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

use super::{Mode, windows::Registry};

const CHECK_MENU_ID: &str = "nimmd-update-check";
const AUTO_MENU_ID: &str = "nimmd-update-auto";
const EVENT: &str = "nimmd-update";
const SETTINGS_FILE: &str = "auto-update";
const STAGING_ENV: &str = "NIMMD_UPDATER_ENDPOINT";
const RELEASE_PAGE: &str = "https://github.com/syper-freedm/NimMD/releases/tag/v";
const NOTES_LIMIT: usize = 4000;

const FIRST_DELAY: Duration = Duration::from_secs(5);
const INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
/// Монотонные часы macOS стоят во сне, поэтому сутки отсчитываются по `SystemTime` короткими шагами.
const MAX_SLEEP_STEP: Duration = Duration::from_secs(10 * 60);

/// Когда запускать автопроверку и когда её молчаливо пропускать.
#[allow(clippy::struct_excessive_bools)] // Четыре независимых признака; автомат вышел бы длиннее.
struct Schedule {
    auto: bool,
    shown: bool,
    started: bool,
    later: bool,
}

impl Schedule {
    fn new(auto: bool) -> Self {
        Self {
            auto,
            shown: false,
            started: false,
            later: false,
        }
    }

    /// Первая проверка планируется один раз: автопроверка включена и документ уже показан.
    fn plan(&mut self) -> Option<Duration> {
        if self.auto && self.shown && !self.started {
            self.started = true;
            Some(FIRST_DELAY)
        } else {
            None
        }
    }

    /// `Some` — запустить таймер: через заданное время первая проверка, затем раз в сутки.
    fn document_shown(&mut self) -> Option<Duration> {
        self.shown = true;
        self.plan()
    }

    fn set_auto(&mut self, auto: bool) -> Option<Duration> {
        self.auto = auto;
        self.plan()
    }

    /// «Позже»: до следующего запуска автопроверка баннер не показывает.
    fn later(&mut self) {
        self.later = true;
    }

    fn may_check(&self, manual: bool) -> bool {
        manual || (self.auto && !self.later)
    }
}

#[derive(Clone, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum Banner {
    Hidden,
    Available {
        version: String,
        notes: Option<String>,
    },
    Installing {
        version: String,
    },
    Installed {
        version: String,
    },
    Notice {
        message: String,
    },
    Failed {
        message: String,
        release_url: Option<String>,
    },
}

enum Phase {
    Idle,
    Busy,
    Installed(String),
}

struct Inner {
    schedule: Schedule,
    phase: Phase,
    banner: Banner,
    update: Option<Update>,
    auto_item: Option<CheckMenuItem<Wry>>,
}

pub(super) struct UpdateState(Mutex<Inner>);

impl Default for UpdateState {
    fn default() -> Self {
        Self(Mutex::new(Inner {
            schedule: Schedule::new(true),
            phase: Phase::Idle,
            banner: Banner::Hidden,
            update: None,
            auto_item: None,
        }))
    }
}

impl UpdateState {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Нет файла и мусор в файле — автопроверка включена.
fn read_auto(path: &Path) -> bool {
    fs::read_to_string(path).map_or(true, |text| text.trim() != "false")
}

fn write_auto(path: &Path, auto: bool) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    fs::write(path, if auto { "true" } else { "false" })
}

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_config_dir().ok()?.join(SETTINGS_FILE))
}

#[derive(Debug, PartialEq, Eq)]
enum Failure {
    InvalidSignature,
    NoWriteAccess,
    /// Приложения по исходному пути уже нет, прежняя копия лежит по этому пути.
    PreviousAppKept(PathBuf),
    Other,
}

fn classify(error: &Error) -> Failure {
    match error {
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion => Failure::InvalidSignature,
        Error::PreviousAppNotRestored(path) => Failure::PreviousAppKept(path.clone()),
        Error::Io(error) if denies_write(error) => Failure::NoWriteAccess,
        _ => Failure::Other,
    }
}

/// Плагин на macOS сводит отказ в правах (в том числе отказ в запросе администратора)
/// к `Io` с `PermissionDenied`; остальные `Io` — не про права.
fn denies_write(error: &io::Error) -> bool {
    let mut current: Option<&(dyn std::error::Error + 'static)> = Some(error);
    while let Some(link) = current {
        if let Some(io) = link.downcast_ref::<io::Error>()
            && (matches!(
                io.kind(),
                io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem
            ) || matches!(
                io.raw_os_error(),
                Some(libc::EACCES | libc::EPERM | libc::EROFS)
            ))
        {
            return true;
        }
        let text = link.to_string().to_lowercase();
        if text.contains("read-only") || text.contains("operation not permitted") {
            return true;
        }
        current = link.source();
    }
    false
}

/// Тестовый манифест подменяет боевой только в debug-сборке и только на локальный.
fn staging_endpoint(value: Option<&str>, debug: bool) -> Option<Url> {
    if !debug {
        return None;
    }
    let url = Url::parse(value?).ok()?;
    (url.scheme() == "http"
        && matches!(url.host_str(), Some("127.0.0.1" | "localhost"))
        && url.username().is_empty()
        && url.password().is_none()
        && url.path().ends_with("/latest.json")
        && url.query().is_none()
        && url.fragment().is_none())
    .then_some(url)
}

/// Страница выпуска строится только из трёх чисел: версия из манифеста не попадает в URL иначе.
fn release_url(version: &str) -> Option<String> {
    let mut parts = version.split('.');
    let numbers = [parts.next()?, parts.next()?, parts.next()?];
    let digits = |part: &&str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
    (parts.next().is_none() && numbers.iter().all(digits))
        .then(|| format!("{RELEASE_PAGE}{version}"))
}

/// Заметки не подписаны: показываем только начало и только как текст.
fn truncate_notes(notes: &str) -> String {
    let mut chars = notes.chars();
    let head: String = chars.by_ref().take(NOTES_LIMIT).collect();
    if chars.next().is_some() {
        head + "…"
    } else {
        head
    }
}

fn publish(app: &AppHandle, banner: Banner) {
    app.state::<UpdateState>().lock().banner = banner.clone();
    if let Err(error) = app.emit(EVENT, banner) {
        eprintln!("Не удалось сообщить окнам об обновлении: {error}");
    }
}

/// Сколько спать до срока: не дольше `MAX_SLEEP_STEP`, а наступивший срок — не спать.
fn sleep_step(deadline: SystemTime, now: SystemTime) -> Duration {
    deadline
        .duration_since(now)
        .unwrap_or(Duration::ZERO)
        .min(MAX_SLEEP_STEP)
}

fn start_timer(app: &AppHandle, delay: Duration) {
    let app = app.clone();
    let spawned = thread::Builder::new()
        .name("nimmd-update-timer".into())
        .spawn(move || {
            thread::sleep(delay);
            loop {
                check(&app, false);
                let deadline = SystemTime::now()
                    .checked_add(INTERVAL)
                    .unwrap_or_else(SystemTime::now);
                loop {
                    let step = sleep_step(deadline, SystemTime::now());
                    if step.is_zero() {
                        break;
                    }
                    thread::sleep(step);
                }
            }
        });
    if let Err(error) = spawned {
        eprintln!("Не удалось запустить автопроверку обновлений: {error}");
    }
}

async fn find_update(app: &AppHandle) -> tauri_plugin_updater::Result<Option<Update>> {
    let mut builder = app.updater_builder();
    let staging = std::env::var(STAGING_ENV).ok();
    if let Some(url) = staging_endpoint(staging.as_deref(), cfg!(debug_assertions)) {
        builder = builder.endpoints(vec![url])?;
    }
    builder.build()?.check().await
}

/// Запускает проверку в фоне. Ручная проверка игнорирует настройку и «Позже».
pub(super) fn check(app: &AppHandle, manual: bool) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { run_check(&app, manual).await });
}

async fn run_check(app: &AppHandle, manual: bool) {
    let state = app.state::<UpdateState>();
    {
        let mut inner = state.lock();
        if !inner.schedule.may_check(manual) {
            return;
        }
        match &inner.phase {
            Phase::Idle => inner.phase = Phase::Busy,
            Phase::Busy => return,
            Phase::Installed(version) => {
                let banner = Banner::Installed {
                    version: version.clone(),
                };
                drop(inner);
                if manual {
                    publish(app, banner);
                }
                return;
            }
        }
    }
    let result = find_update(app).await;
    let banner = {
        let mut inner = state.lock();
        inner.phase = Phase::Idle;
        match result {
            // «Позже» могли нажать, пока шла автопроверка.
            Ok(Some(_)) if !inner.schedule.may_check(manual) => None,
            Ok(Some(update)) => {
                let banner = Banner::Available {
                    version: update.version.clone(),
                    notes: update.body.as_deref().map(truncate_notes),
                };
                inner.update = Some(update);
                Some(banner)
            }
            Ok(None) => {
                inner.update = None;
                manual.then(|| Banner::Notice {
                    message: "Установлена последняя версия NimMD.".into(),
                })
            }
            Err(error) => {
                eprintln!("Не удалось проверить обновления: {error}");
                manual.then(|| Banner::Notice {
                    message: "Не удалось проверить обновления. Проверьте подключение к интернету."
                        .into(),
                })
            }
        }
    };
    if let Some(banner) = banner {
        publish(app, banner);
    }
}

/// Единственное место с текстами ошибок установки. Путь — только текстом.
fn failure_message(failure: &Failure) -> String {
    match failure {
        Failure::InvalidSignature => "Обновление отклонено: подпись недействительна.".into(),
        Failure::NoWriteAccess => {
            "Нет прав на запись в папку приложения. Переустановите NimMD вручную.".into()
        }
        Failure::PreviousAppKept(path) => format!(
            "Не удалось завершить обновление: прежняя копия NimMD сохранена в «{}». \
             Переустановите NimMD вручную.",
            path.display()
        ),
        Failure::Other => "Не удалось установить обновление. Попробуйте позже.".into(),
    }
}

fn failure_banner(error: &Error, version: &str) -> Banner {
    eprintln!("Не удалось установить обновление: {error}");
    let failure = classify(error);
    Banner::Failed {
        message: failure_message(&failure),
        release_url: matches!(
            failure,
            Failure::NoWriteAccess | Failure::PreviousAppKept(_)
        )
        .then(|| release_url(version))
        .flatten(),
    }
}

pub(super) fn add_menu_items(
    app: &AppHandle,
    menu: &Submenu<Wry>,
    position: usize,
) -> tauri::Result<()> {
    let auto = settings_path(app).as_deref().is_none_or(read_auto);
    let check = MenuItem::with_id(
        app,
        CHECK_MENU_ID,
        "Проверить обновления…",
        true,
        None::<&str>,
    )?;
    let item = CheckMenuItem::with_id(
        app,
        AUTO_MENU_ID,
        "Проверять обновления автоматически",
        true,
        auto,
        None::<&str>,
    )?;
    menu.insert(&check, position)?;
    menu.insert(&item, position + 1)?;
    let state = app.state::<UpdateState>();
    let mut inner = state.lock();
    inner.schedule.set_auto(auto);
    inner.auto_item = Some(item);
    Ok(())
}

pub(super) fn handle_menu(app: &AppHandle, id: &str) {
    match id {
        CHECK_MENU_ID => check(app, true),
        AUTO_MENU_ID => toggle_auto(app),
        _ => {}
    }
}

fn toggle_auto(app: &AppHandle) {
    let (auto, item, delay) = {
        let state = app.state::<UpdateState>();
        let mut inner = state.lock();
        let auto = !inner.schedule.auto;
        (auto, inner.auto_item.clone(), inner.schedule.set_auto(auto))
    };
    if let Some(item) = item
        && let Err(error) = item.set_checked(auto)
    {
        eprintln!("Не удалось обновить пункт меню: {error}");
    }
    if let Some(path) = settings_path(app)
        && let Err(error) = write_auto(&path, auto)
    {
        eprintln!("Не удалось сохранить настройку автопроверки: {error}");
    }
    if let Some(delay) = delay {
        start_timer(app, delay);
    }
}

/// Окно сообщает, что документ показан: таймер стартует только для окна с файлом.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)] // Tauri извлекает окно и State для команды по значению.
pub(super) fn document_shown(
    window: WebviewWindow,
    registry: State<'_, Mutex<Registry>>,
    state: State<'_, UpdateState>,
) {
    let has_file = {
        let registry = Registry::lock(registry.inner());
        [Mode::View, Mode::Edit]
            .into_iter()
            .any(|mode| registry.file_for(window.label(), mode).is_some())
    };
    if !has_file {
        return;
    }
    let delay = state.lock().schedule.document_shown();
    if let Some(delay) = delay {
        start_timer(window.app_handle(), delay);
    }
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)] // Tauri извлекает State для команды по значению.
pub(super) fn get_update_banner(state: State<'_, UpdateState>) -> Banner {
    state.lock().banner.clone()
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)] // Tauri извлекает State для команды по значению.
pub(super) fn update_dismiss(app: AppHandle, state: State<'_, UpdateState>, later: bool) {
    if later {
        state.lock().schedule.later();
    }
    publish(&app, Banner::Hidden);
}

/// Скачивает, проверяет подпись и устанавливает; одновременно идёт одна операция.
#[tauri::command]
pub(super) async fn update_install(app: AppHandle) {
    let state = app.state::<UpdateState>();
    let update = {
        let mut inner = state.lock();
        match (&inner.phase, inner.update.clone()) {
            (Phase::Idle, Some(update)) => {
                inner.phase = Phase::Busy;
                update
            }
            _ => return,
        }
    };
    publish(
        &app,
        Banner::Installing {
            version: update.version.clone(),
        },
    );
    let result = update.download_and_install(|_, _| {}, || {}).await;
    let banner = {
        let mut inner = state.lock();
        match &result {
            Ok(()) => {
                inner.phase = Phase::Installed(update.version.clone());
                Banner::Installed {
                    version: update.version.clone(),
                }
            }
            Err(error) => {
                inner.phase = Phase::Idle;
                inner.update = None;
                failure_banner(error, &update.version)
            }
        }
    };
    publish(&app, banner);
}

/// Перезапуск идёт обычным путём закрытия: сначала сохраняются открытые документы.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)] // Tauri извлекает State для команды по значению.
pub(super) fn update_restart(app: AppHandle, state: State<'_, UpdateState>) {
    if matches!(state.lock().phase, Phase::Installed(_)) {
        super::request_editor_restart(&app);
    }
}

#[cfg(test)]
mod tests;
