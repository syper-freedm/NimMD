//! Сборка встроенного дампа синтаксисов `assets/syntaxes.packdump` (цель `make syntaxes`):
//! стандартный набор syntect и грамматики из `assets/syntaxes/`.

use std::error::Error;
use std::path::Path;

use syntect::dumps::dump_to_uncompressed_file;
use syntect::parsing::SyntaxSet;

fn main() -> Result<(), Box<dyn Error>> {
    let assets = Path::new(env!("CARGO_MANIFEST_DIR")).join("assets");
    let mut builder = SyntaxSet::load_defaults_newlines().into_builder();
    builder.add_from_folder(assets.join("syntaxes"), true)?;
    let set = builder.build();
    for token in ["toml", "makefile", "just", "justfile"] {
        let found = set.find_syntax_by_token(token);
        if found.is_none_or(|syntax| syntax.name == "Plain Text") {
            return Err(format!("в наборе нет грамматики {token}").into());
        }
    }
    // Без сжатия: ленивые синтаксисы в дампе уже сжаты
    dump_to_uncompressed_file(&set, assets.join("syntaxes.packdump"))?;
    println!("TOML, Makefile, Just: ok");
    Ok(())
}
