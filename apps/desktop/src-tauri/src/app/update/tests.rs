use std::{
    fs, io,
    path::PathBuf,
    time::{Duration, SystemTime},
};

use tauri_plugin_updater::Error;

use super::{
    Banner, FIRST_DELAY, Failure, INTERVAL, MAX_SLEEP_STEP, Schedule, classify, failure_banner,
    failure_message, read_auto, release_url, sleep_step, staging_endpoint, truncate_notes,
    write_auto,
};

#[test]
fn first_shown_document_plans_check_in_five_seconds_then_daily() {
    assert_eq!(FIRST_DELAY, Duration::from_secs(5));
    assert_eq!(INTERVAL, Duration::from_secs(24 * 60 * 60));
    let mut schedule = Schedule::new(true);
    assert_eq!(schedule.document_shown(), Some(FIRST_DELAY));
}

#[test]
fn repeated_document_signal_does_not_move_the_deadline() {
    let mut schedule = Schedule::new(true);
    assert!(schedule.document_shown().is_some());
    assert_eq!(schedule.document_shown(), None);
    assert_eq!(schedule.set_auto(true), None);
}

#[test]
fn disabled_auto_check_plans_nothing_until_enabled() {
    let mut schedule = Schedule::new(false);
    assert_eq!(schedule.document_shown(), None);
    assert!(!schedule.may_check(false));
    assert_eq!(schedule.set_auto(true), Some(FIRST_DELAY));
    assert!(schedule.may_check(false));
    assert_eq!(schedule.set_auto(false), None);
    assert!(!schedule.may_check(false));
}

#[test]
fn enabling_before_any_document_waits_for_the_first_signal() {
    let mut schedule = Schedule::new(false);
    assert_eq!(schedule.set_auto(true), None);
    assert_eq!(schedule.document_shown(), Some(FIRST_DELAY));
}

#[test]
fn manual_check_is_always_allowed() {
    let mut schedule = Schedule::new(false);
    assert!(schedule.may_check(true));
    schedule.later();
    assert!(schedule.may_check(true));
}

#[test]
fn later_silences_automatic_checks_for_the_rest_of_the_process() {
    let mut schedule = Schedule::new(true);
    assert!(schedule.may_check(false));
    schedule.later();
    assert!(!schedule.may_check(false));
    schedule.set_auto(false);
    schedule.set_auto(true);
    assert!(!schedule.may_check(false));
}

#[test]
fn auto_setting_defaults_to_enabled() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("auto-update");
    assert!(read_auto(&path), "нет файла");
    for (content, expected) in [
        (&b"true"[..], true),
        (b"true\n", true),
        (b"false", false),
        (b" false\n", false),
        (b"", true),
        (b"maybe", true),
        (b"\xff\xfe\x00false", true),
    ] {
        fs::write(&path, content).unwrap();
        assert_eq!(read_auto(&path), expected, "{content:?}");
    }
}

#[test]
fn auto_setting_is_written_and_read_back_creating_the_directory() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config").join("auto-update");
    write_auto(&path, false).unwrap();
    assert!(!read_auto(&path));
    write_auto(&path, true).unwrap();
    assert!(read_auto(&path));
}

#[test]
fn directory_instead_of_file_does_not_panic() {
    let dir = tempfile::tempdir().unwrap();
    assert!(read_auto(dir.path()));
}

#[test]
fn invalid_signature_errors_are_rejected_as_signature() {
    let minisign = minisign_verify::PublicKey::decode("мусор").unwrap_err();
    for error in [
        Error::Minisign(minisign),
        Error::SignatureUtf8("x".into()),
        Error::SignedVersionMismatch {
            signed: "0.2.0".into(),
            announced: "0.3.0".into(),
        },
        Error::MissingSignedVersion,
    ] {
        assert_eq!(classify(&error), Failure::InvalidSignature, "{error}");
    }
}

#[test]
fn only_permission_io_errors_mean_no_write_access() {
    let wrapped = io::Error::other(io::Error::from_raw_os_error(libc::EPERM));
    for error in [
        io::Error::from(io::ErrorKind::PermissionDenied),
        io::Error::from_raw_os_error(libc::EACCES),
        io::Error::from_raw_os_error(libc::EPERM),
        io::Error::from_raw_os_error(libc::EROFS),
        wrapped,
        io::Error::other("Read-only file system"),
        io::Error::other("Operation not permitted"),
    ] {
        let label = error.to_string();
        assert_eq!(
            classify(&Error::Io(error)),
            Failure::NoWriteAccess,
            "{label}"
        );
    }
}

#[test]
fn ordinary_io_and_other_errors_are_not_no_write_access() {
    for error in [
        io::Error::from(io::ErrorKind::NotFound),
        io::Error::from(io::ErrorKind::UnexpectedEof),
        io::Error::other("диск отвалился"),
        io::Error::from_raw_os_error(libc::ENOSPC),
    ] {
        let label = error.to_string();
        assert_eq!(classify(&Error::Io(error)), Failure::Other, "{label}");
    }
    assert_eq!(classify(&Error::ReleaseNotFound), Failure::Other);
    assert_eq!(classify(&Error::EmptyEndpoints), Failure::Other);
    assert_eq!(classify(&Error::TempDirNotOnSameMountPoint), Failure::Other);
}

#[test]
fn staging_endpoint_accepts_only_local_http_latest_json_in_debug() {
    for url in [
        "http://127.0.0.1:8123/latest.json",
        "http://localhost:8123/latest.json",
        "http://localhost/staging/latest.json",
    ] {
        assert_eq!(
            staging_endpoint(Some(url), true).map(String::from),
            Some(url.to_owned()),
            "{url}"
        );
    }
}

#[test]
fn staging_endpoint_rejects_everything_else() {
    for url in [
        "",
        "   ",
        "file:///tmp/latest.json",
        "https://127.0.0.1/latest.json",
        "http://example.com/latest.json",
        "http://127.0.0.1.example.com/latest.json",
        "http://user@127.0.0.1/latest.json",
        "http://127.0.0.1:8123/",
        "http://127.0.0.1:8123/other.json",
        "http://[::1]:8123/latest.json",
        "http://0.0.0.0:8123/latest.json",
        "не url",
    ] {
        assert_eq!(staging_endpoint(Some(url), true), None, "{url:?}");
    }
    assert_eq!(staging_endpoint(None, true), None);
}

#[test]
fn staging_endpoint_is_ignored_in_release_builds() {
    assert_eq!(
        staging_endpoint(Some("http://127.0.0.1:8123/latest.json"), false),
        None
    );
}

#[test]
fn release_page_url_is_built_only_from_three_numbers() {
    assert_eq!(
        release_url("1.22.3").as_deref(),
        Some("https://github.com/syper-freedm/NimMD/releases/tag/v1.22.3")
    );
    for version in [
        "",
        "1.2",
        "1.2.3.4",
        "1.2.x",
        "v1.2.3",
        "1.2.3-rc1",
        "1.2.3+build",
        "1.2.3/../../x",
        "1.2.3?x=1",
        "1..3",
        "+1.2.3",
        "١.٢.٣",
    ] {
        assert_eq!(release_url(version), None, "{version:?}");
    }
}

#[test]
fn notes_are_cut_by_characters_without_breaking_utf8() {
    assert_eq!(truncate_notes("коротко"), "коротко");
    let long = "я".repeat(5000);
    let cut = truncate_notes(&long);
    assert_eq!(cut.chars().count(), 4001);
    assert!(cut.starts_with(&"я".repeat(4000)));
    assert!(cut.ends_with('…'));
    assert_eq!(truncate_notes(&"я".repeat(4000)), "я".repeat(4000));
}

#[test]
fn previous_app_kept_is_its_own_failure_with_the_path_in_the_message() {
    let path = PathBuf::from("/Users/me/Applications/NimMD (previous version).app");
    let failure = classify(&Error::PreviousAppNotRestored(path.clone()));
    assert_eq!(failure, Failure::PreviousAppKept(path.clone()));
    assert_ne!(failure, Failure::NoWriteAccess);
    assert_ne!(failure, Failure::InvalidSignature);
    let message = failure_message(&failure);
    assert!(message.contains(&path.display().to_string()), "{message}");
    assert!(
        message.contains("прежняя копия NimMD сохранена"),
        "{message}"
    );
    assert!(!message.contains("Попробуйте позже"), "{message}");
}

#[test]
fn failure_messages_come_from_one_place() {
    assert_eq!(
        failure_message(&Failure::InvalidSignature),
        "Обновление отклонено: подпись недействительна."
    );
    assert_eq!(
        failure_message(&Failure::NoWriteAccess),
        "Нет прав на запись в папку приложения. Переустановите NimMD вручную."
    );
    assert!(failure_message(&Failure::Other).contains("Попробуйте позже"));
}

#[test]
fn failure_banner_includes_release_url_only_for_manual_reinstall_failures() {
    let expected_url = Some("https://github.com/syper-freedm/NimMD/releases/tag/v0.2.0".to_owned());
    let kept = PathBuf::from("/Users/me/Applications/NimMD (previous version).app");

    for error in [
        Error::Io(io::Error::from(io::ErrorKind::PermissionDenied)),
        Error::PreviousAppNotRestored(kept),
    ] {
        let Banner::Failed { release_url, .. } = failure_banner(&error, "0.2.0") else {
            panic!("ожидался Banner::Failed для {error}");
        };
        assert_eq!(release_url, expected_url, "{error}");
    }

    for error in [Error::MissingSignedVersion, Error::ReleaseNotFound] {
        let Banner::Failed { release_url, .. } = failure_banner(&error, "0.2.0") else {
            panic!("ожидался Banner::Failed для {error}");
        };
        assert_eq!(release_url, None, "{error}");
    }
}

#[test]
fn sleep_step_does_not_sleep_when_the_deadline_has_passed() {
    let now = SystemTime::now();
    assert_eq!(sleep_step(now, now), Duration::ZERO);
    assert_eq!(
        sleep_step(now - Duration::from_secs(3600), now),
        Duration::ZERO
    );
}

#[test]
fn sleep_step_is_capped_at_ten_minutes() {
    assert_eq!(MAX_SLEEP_STEP, Duration::from_secs(10 * 60));
    let now = SystemTime::now();
    assert_eq!(sleep_step(now + INTERVAL, now), MAX_SLEEP_STEP);
    assert_eq!(
        sleep_step(now + MAX_SLEEP_STEP + Duration::from_secs(1), now),
        MAX_SLEEP_STEP
    );
}

#[test]
fn sleep_step_waits_exactly_the_remainder_when_it_is_shorter() {
    let now = SystemTime::now();
    for remainder in [
        Duration::from_secs(1),
        Duration::from_secs(599),
        MAX_SLEEP_STEP,
    ] {
        assert_eq!(sleep_step(now + remainder, now), remainder);
    }
}
