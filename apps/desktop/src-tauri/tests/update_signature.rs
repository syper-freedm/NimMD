//! Подпись архива обновления проверяется так же, как в tauri-plugin-updater 2.14.1:
//! `minisign-verify` с base64-ключом и подписью из файлов `tauri signer`.
//! Ключ только временный: закрытый ключ выпуска и сеть тесту не нужны.

// Вспомогательные функции вне #[test]: паника в них — просто падение теста.
#![allow(clippy::unwrap_used)]

use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use minisign_verify::{PublicKey, Signature};
use semver::Version;

fn current_version() -> Version {
    let config: serde_json::Value = serde_json::from_slice(
        &fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("tauri.conf.json")).unwrap(),
    )
    .unwrap();
    Version::parse(config["version"].as_str().unwrap()).unwrap()
}

fn next_version(current: &Version) -> String {
    format!("{}.{}.0", current.major, current.minor + 1)
}

fn desktop_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..")
}

fn repo_dir() -> PathBuf {
    desktop_dir().join("../..")
}

fn run(command: &mut Command) -> Vec<u8> {
    let output = command.stdin(Stdio::null()).output().unwrap();
    assert!(
        output.status.success(),
        "команда завершилась с ошибкой: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    output.stdout
}

fn signer(args: &[&str]) {
    run(Command::new("pnpm")
        .arg("-C")
        .arg(desktop_dir())
        .args(["tauri", "signer"])
        .args(args));
}

/// Так плагин превращает содержимое `.pub` и `.sig` в текст minisign.
fn minisign_text(base64: &str) -> Option<String> {
    String::from_utf8(STANDARD.decode(base64.trim()).ok()?).ok()
}

fn verify(data: &[u8], signature_file: &str, public_file: &str) -> bool {
    let Some(Ok(key)) = minisign_text(public_file).map(|text| PublicKey::decode(&text)) else {
        return false;
    };
    let Some(Ok(signature)) = minisign_text(signature_file).map(|text| Signature::decode(&text))
    else {
        return false;
    };
    key.verify(data, &signature, true).is_ok()
}

struct Signed {
    _dir: tempfile::TempDir,
    data: Vec<u8>,
    signature_path: PathBuf,
    signature: String,
    public: String,
}

fn sign_sample(version: &str) -> Signed {
    let dir = tempfile::tempdir().unwrap();
    let key = dir.path().join("updater.key");
    signer(&[
        "generate",
        "--ci",
        "--password",
        "",
        "--write-keys",
        key.to_str().unwrap(),
    ]);
    let data = "NimMD.app.tar.gz для проверки подписи".as_bytes().to_vec();
    let archive = dir.path().join("NimMD.app.tar.gz");
    fs::write(&archive, &data).unwrap();
    signer(&[
        "sign",
        "--private-key-path",
        key.to_str().unwrap(),
        "--password",
        "",
        "--app-version",
        version,
        archive.to_str().unwrap(),
    ]);
    let signature_path = dir.path().join("NimMD.app.tar.gz.sig");
    Signed {
        signature: fs::read_to_string(&signature_path).unwrap(),
        public: fs::read_to_string(key.with_extension("key.pub")).unwrap(),
        signature_path,
        data,
        _dir: dir,
    }
}

/// Меняет один символ base64 так, чтобы текст остался корректным base64.
fn flip(base64: &str) -> String {
    let mut text = minisign_text(base64).unwrap().into_bytes();
    // Вторая строка minisign — сама подпись в base64.
    let start = text.iter().position(|&byte| byte == b'\n').unwrap() + 1;
    text[start + 10] = if text[start + 10] == b'A' { b'B' } else { b'A' };
    STANDARD.encode(text)
}

#[test]
fn valid_signature_is_accepted_and_tampering_is_rejected() {
    let next = next_version(&current_version());
    let signed = sign_sample(&next);
    assert!(verify(&signed.data, &signed.signature, &signed.public));

    let mut changed = signed.data.clone();
    changed[0] ^= 1;
    assert!(!verify(&changed, &signed.signature, &signed.public));

    assert!(!verify(
        &signed.data,
        &flip(&signed.signature),
        &signed.public
    ));
    assert!(!verify(&signed.data, "", &signed.public));
    assert!(!verify(&signed.data, "не base64", &signed.public));
}

#[test]
fn signature_of_another_key_is_rejected() {
    let next = next_version(&current_version());
    let first = sign_sample(&next);
    let second = sign_sample(&next);
    assert!(!verify(&first.data, &first.signature, &second.public));
}

#[test]
fn local_manifest_announces_a_newer_version_than_the_app_and_matches_the_signature() {
    let current = current_version();
    let next = next_version(&current);
    let signed = sign_sample(&next);

    let manifest: serde_json::Value = serde_json::from_slice(&run(Command::new("node")
        .arg(repo_dir().join("scripts/latest-json.mjs"))
        .arg(format!("v{next}"))
        .arg("aarch64-apple-darwin")
        .arg(&signed.signature_path)))
    .unwrap();

    // Плагин считает обновлением версию строго больше текущей по semver.
    let announced = Version::parse(manifest["version"].as_str().unwrap()).unwrap();
    assert!(
        announced > current,
        "{announced} должна быть новее {current}"
    );
    assert!(announced > Version::parse("0.1.0").unwrap());

    let platform = &manifest["platforms"]["darwin-aarch64"];
    assert_eq!(platform["signature"], signed.signature);
    assert!(verify(
        &signed.data,
        platform["signature"].as_str().unwrap(),
        &signed.public
    ));
}

/// Ключ и адрес из `tauri.conf.json` принимает сам плагин; небезопасный транспорт не включён.
#[cfg(target_os = "macos")]
#[test]
fn committed_updater_config_is_valid_and_not_weakened() {
    let config: serde_json::Value = serde_json::from_slice(
        &fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("tauri.conf.json")).unwrap(),
    )
    .unwrap();
    let updater = config["plugins"]["updater"].clone();
    assert!(updater.get("dangerousInsecureTransportProtocol").is_none());
    let parsed: tauri_plugin_updater::Config = serde_json::from_value(updater).unwrap();
    assert!(PublicKey::decode(&minisign_text(&parsed.pubkey).unwrap()).is_ok());
    assert!(!parsed.pubkey.contains(char::is_whitespace));
    // Манифест не должен подменять версию: подпись привязана к ней через --app-version.
    assert!(parsed.require_signed_version);
    assert_eq!(
        parsed
            .endpoints
            .iter()
            .map(tauri::Url::as_str)
            .collect::<Vec<_>>(),
        ["https://github.com/syper-freedm/NimMD/releases/latest/download/latest.json"]
    );
}
