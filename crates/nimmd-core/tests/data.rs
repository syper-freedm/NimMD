mod support;

use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

use nimmd_core::profile::Profile;
use nimmd_core::text::{LineEnding, MAX_BYTES, normalize_newlines};
use nimmd_core::{
    AssetMode, CSV_COLOR_LIMIT, FileKind, HIGHLIGHT_LIMIT, MARKDOWN_HIGHLIGHT_LIMIT, RenderOptions,
    Rendered, render,
};
use support::Rng;

const MIB: usize = 1024 * 1024;
const DATA_CSS: &str = include_str!("../../../packages/theme/data.css");
const LIMIT_BANNER: &str = "<div class=\"banner\">Подсветка отключена после 64 КБ</div>";
const CSV_BANNER: &str = "<div class=\"banner\">Подсветка отключена после 2 МБ</div>";

fn of(kind: FileKind) -> RenderOptions {
    RenderOptions {
        kind,
        ..RenderOptions::default()
    }
}

fn data(src: &str, kind: FileKind) -> Rendered {
    render(src, &of(kind))
}

/// Содержимое `<pre class="data">`.
fn pre(body: &str) -> &str {
    let inner = body
        .split_once("<pre class=\"data\">")
        .and_then(|(_, rest)| rest.split_once("</pre>"));
    assert!(inner.is_some(), "нет <pre class=\"data\">: {body}");
    inner.map_or("", |(pre, _)| pre)
}

/// Видимый текст HTML: без тегов, сущности раскрыты.
fn visible(html: &str) -> String {
    let mut text = String::new();
    let mut rest = html;
    while let Some((before, after)) = rest.split_once('<') {
        text.push_str(before);
        assert!(after.contains('>'), "незакрытый тег: {html}");
        rest = after.split_once('>').map_or("", |(_, tail)| tail);
    }
    text.push_str(rest);
    text.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&amp;", "&")
}

/// Значения `class="…"` во фрагменте.
fn classes(html: &str) -> BTreeSet<&str> {
    html.match_indices("class=\"")
        .filter_map(|(at, m)| html.get(at + m.len()..)?.split('"').next())
        .collect()
}

#[test]
fn file_kind_from_extension() {
    let cases = [
        ("YML", Some(FileKind::Yaml)),
        ("markdown", Some(FileKind::Markdown)),
        ("Json", Some(FileKind::Json)),
        ("txt", Some(FileKind::Text)),
        ("exe", None),
        ("", None),
        (".md", None),
    ];
    for (ext, kind) in cases {
        assert_eq!(FileKind::from_extension(ext), kind, "{ext:?}");
    }
    for (ext, kind) in [
        ("md", FileKind::Markdown),
        ("MD", FileKind::Markdown),
        ("mdown", FileKind::Markdown),
        ("mkd", FileKind::Markdown),
        ("toml", FileKind::Toml),
        ("TOML", FileKind::Toml),
        ("yaml", FileKind::Yaml),
        ("yml", FileKind::Yaml),
        ("jsonc", FileKind::Json),
        ("JSONL", FileKind::Json),
        ("ndjson", FileKind::Json),
        ("GeoJson", FileKind::Json),
        ("CSV", FileKind::Csv),
        ("mk", FileKind::Makefile),
        ("MAK", FileKind::Makefile),
        ("make", FileKind::Makefile),
        ("gmk", FileKind::Makefile),
        ("Makefile", FileKind::Makefile),
        ("just", FileKind::Justfile),
        ("JUSTFILE", FileKind::Justfile),
    ] {
        assert_eq!(FileKind::from_extension(ext), Some(kind), "{ext:?}");
    }
    for (name, expected) in [
        ("Makefile", Some(FileKind::Makefile)),
        ("makefile", Some(FileKind::Makefile)),
        ("GNUmakefile", Some(FileKind::Makefile)),
        ("BSDmakefile", Some(FileKind::Makefile)),
        ("rules.mk", Some(FileKind::Makefile)),
        ("rules.mak", Some(FileKind::Makefile)),
        ("rules.make", Some(FileKind::Makefile)),
        ("foo.makefile", Some(FileKind::Makefile)),
        ("Justfile", Some(FileKind::Justfile)),
        ("justfile", Some(FileKind::Justfile)),
        (".justfile", Some(FileKind::Justfile)),
        ("tasks.just", Some(FileKind::Justfile)),
        ("ci.justfile", Some(FileKind::Justfile)),
        ("Makefile.md", Some(FileKind::Markdown)),
        (".mk", None),
        ("README", None),
    ] {
        assert_eq!(FileKind::from_file_name(name), expected, "{name:?}");
    }
    for ext in ["md ", "json.bak", "tsv", "yam", "текст"] {
        assert_eq!(FileKind::from_extension(ext), None, "{ext:?}");
    }
    assert_eq!(FileKind::default(), FileKind::Markdown);
    assert_eq!(RenderOptions::default().kind, FileKind::Markdown);
}

#[test]
fn file_kind_serde_lowercase() {
    assert_eq!(serde_json::to_string(&FileKind::Json).unwrap(), "\"json\"");
    assert_eq!(
        serde_json::from_str::<FileKind>("\"json\"").unwrap(),
        FileKind::Json
    );
    for (kind, name) in [
        (FileKind::Markdown, "markdown"),
        (FileKind::Toml, "toml"),
        (FileKind::Yaml, "yaml"),
        (FileKind::Csv, "csv"),
        (FileKind::Makefile, "makefile"),
        (FileKind::Justfile, "justfile"),
        (FileKind::Text, "text"),
    ] {
        let json = format!("\"{name}\"");
        assert_eq!(serde_json::to_string(&kind).unwrap(), json);
        assert_eq!(serde_json::from_str::<FileKind>(&json).unwrap(), kind);
    }
    assert!(serde_json::from_str::<FileKind>("\"Json\"").is_err());
}

#[test]
fn toml_yaml_json_highlighted_in_data_wrapper() {
    let cases = [
        ("[server]\nport = 8080\n", FileKind::Toml, "toml", "toml"),
        ("a: &x 1\nb: *x\n", FileKind::Yaml, "yaml", "yaml"),
        ("{\"a\": [1, true, null]}\n", FileKind::Json, "json", "json"),
        (
            "build: main.c\n\t$(CC) -o app main.c\n",
            FileKind::Makefile,
            "makefile",
            "makefile",
        ),
        (
            "set shell := [\"bash\", \"-cu\"]\nbuild name=\"app\":\n\techo {{name}}\n",
            FileKind::Justfile,
            "justfile",
            "just",
        ),
    ];
    for (src, kind, name, scope) in cases {
        let out = data(src, kind);
        let main = format!("<main class=\"nimmd nimmd-data\" data-kind=\"{name}\">");
        assert!(out.body.starts_with(&main), "{}", out.body);
        assert!(out.body.ends_with("</pre></main>"), "{}", out.body);
        assert!(out.html.contains(&out.body), "{name}");
        let pre = pre(&out.body);
        assert!(pre.contains("<span class=\""), "{pre}");
        assert!(
            classes(pre).iter().any(|c| c.contains(scope)),
            "{name}: {pre}"
        );
        assert_eq!(visible(pre), src, "{name}");
        assert_eq!(out.html.matches("<style").count(), 1, "{name}");
        let style = out
            .html
            .split_once("<style>")
            .unwrap()
            .1
            .split_once("</style>")
            .unwrap()
            .0;
        assert!(style.contains(".c0 {"), "{name}");
        assert!(style.contains(DATA_CSS), "{name}");
        assert!(!out.highlight_limited);
        assert!(!out.body.contains("class=\"banner"), "{}", out.body);
    }
    let toml = data("[server]\nport = 8080\n", FileKind::Toml);
    assert!(
        pre(&toml.body).contains("<span class=\"source toml"),
        "{}",
        toml.body
    );

    let just = data(
        "label := \"a # b\"\nbuild: lint # комментарий\n\techo \"${#arr[@]}\"\n\t#! /usr/bin/env bash\ntest:\n\techo ok\n",
        FileKind::Justfile,
    );
    let just_pre = pre(&just.body);
    assert!(
        just_pre.contains("<span class=\"string quoted double just\">")
            && just_pre.contains(
                "a # b<span class=\"punctuation definition string end just\">&quot;</span></span>"
            ),
        "строка с # не должна обрываться комментарием: {just_pre}"
    );
    assert!(
        just_pre.contains("entity name function recipe just\">test</span>"),
        "комментарий в зависимостях не должен ломать следующий рецепт: {just_pre}"
    );
    assert!(
        just_pre.contains("variable other shell just\">${#arr[@]}</span>"),
        "# внутри shell-тела не должен начинать комментарий: {just_pre}"
    );
}

#[test]
fn markdown_has_no_data_css() {
    let out = render("# x\n", &RenderOptions::default());
    assert!(
        out.body.starts_with("<main class=\"nimmd\">"),
        "{}",
        out.body
    );
    assert!(!out.html.contains("nimmd-data"), "{}", out.html);
    assert!(!out.html.contains("--csv-0"), "{}", out.html);
    assert!(!out.highlight_limited);
}

#[test]
fn json_file_classes_match_markdown_block() {
    let src = "{\"a\": [1, true, null]}\n";
    let file = data(src, FileKind::Json);
    let md = render(
        &format!(
            "```json\n{src}```\n\n```toml\na = 1\n```\n\n```makefile\nall:\n\techo ok\n```\n\n```just\nbuild:\n\techo ok\n```\n\n```justfile\ntest:\n\techo ok\n```\n"
        ),
        &RenderOptions::default(),
    );
    let blocks: Vec<&str> = md
        .body
        .split("<pre class=\"syntax-highlighting\">")
        .skip(1)
        .map(|b| {
            let code = b.split_once("</code>").unwrap().0;
            code.split_once('>').unwrap().1
        })
        .collect();
    assert_eq!(blocks.len(), 5, "{}", md.body);
    assert_eq!(classes(pre(&file.body)), classes(blocks[0]), "{}", md.body);
    assert_eq!(visible(blocks[0]), src);
    assert!(
        blocks[1].contains("<span class=\"source toml"),
        "{}",
        md.body
    );
    assert!(
        blocks[2].contains("<span class=\"source makefile"),
        "{}",
        md.body
    );
    assert!(
        blocks[3].contains("<span class=\"source just"),
        "{}",
        md.body
    );
    assert!(
        blocks[4].contains("<span class=\"source just"),
        "{}",
        md.body
    );
}

#[test]
fn text_escaped_without_highlight() {
    let long = "ш".repeat(250);
    let src = format!("<b>не тег</b>\tтаб\n{long}\n");
    let out = data(&src, FileKind::Text);
    assert!(
        out.body
            .starts_with("<main class=\"nimmd nimmd-data\" data-kind=\"text\">"),
        "{}",
        out.body
    );
    assert!(
        out.body.contains("&lt;b&gt;не тег&lt;/b&gt;\tтаб"),
        "{}",
        out.body
    );
    assert!(!out.body.contains("<b>"), "{}", out.body);
    assert!(!out.body.contains("<span"), "{}", out.body);
    assert_eq!(visible(pre(&out.body)), src);
    assert!(!out.highlight_limited);
    let rule = DATA_CSS
        .split_once("[data-kind=\"text\"]")
        .unwrap_or_else(|| panic!("{DATA_CSS}"))
        .1
        .split_once('}')
        .unwrap()
        .0;
    assert!(rule.contains("white-space: pre-wrap"), "{rule}");
}

#[test]
fn data_has_no_profile_frontmatter_or_scripts() {
    let src = "---\nmarkdown: obsidian\nmath: $$x$$\n";
    let assets = [
        AssetMode::Link {
            base_url: "assets".to_owned(),
        },
        AssetMode::Inline {
            katex_css: "K_CSS".to_owned(),
            katex_js: "K_JS".to_owned(),
            mermaid_js: "M_JS".to_owned(),
        },
    ];
    let srcs = [
        (src, FileKind::Yaml),
        (
            "# Заголовок\n$$x$$\n```mermaid\ngraph TD\n```\n",
            FileKind::Text,
        ),
        ("a = \"$$x$$\"\n", FileKind::Toml),
        ("\"# t\", $x$\n", FileKind::Csv),
    ];
    for assets in assets {
        for (src, kind) in srcs {
            let opts = RenderOptions {
                assets: assets.clone(),
                profile: None,
                ..of(kind)
            };
            let out = render(src, &opts);
            assert_eq!(out.profile, Profile::default(), "{kind:?}");
            assert_eq!(out.frontmatter, None, "{kind:?}");
            assert_eq!(out.title, None, "{kind:?}");
            assert!(!out.html.contains("<script"), "{}", out.html);
            assert!(!out.html.contains("<link"), "{}", out.html);
            assert!(!out.html.contains("<title"), "{}", out.html);
            assert!(!out.html.contains("K_JS"), "{}", out.html);
            assert!(!out.body.contains("frontmatter"), "{}", out.body);
            assert_eq!(visible(pre(&out.body)), src, "{kind:?}");
        }
    }
}

#[test]
fn highlight_limit_splits_head_and_tail() {
    let line = "{\"k\": 1}\n";
    let src = line.repeat(HIGHLIGHT_LIMIT / line.len() + 1000);
    let out = data(&src, FileKind::Json);
    assert!(out.highlight_limited);
    assert!(out.body.contains(LIMIT_BANNER));
    assert!(
        out.body.contains(&format!("</pre>{LIMIT_BANNER}</main>")),
        "баннер сразу после </pre>"
    );
    assert!(out.body.contains("\n{&quot;k&quot;: 1}\n</pre>"));
    let shown = pre(&out.body);
    assert_eq!(visible(shown), src);
    // Хвост после последнего тега — экранированный текст без подсветки
    let tail = shown.rsplit_once('>').unwrap().1;
    assert!(tail.len() >= 1000 * 15, "хвост: {} байт", tail.len());
    // Голова кончается на `\n` в пределах лимита: хвост начинается с целой строки
    let head_len = src.len() - visible(tail).len();
    assert!(head_len <= HIGHLIGHT_LIMIT, "{head_len}");
    assert_eq!(head_len % line.len(), 0, "{head_len}");
    assert!(head_len > HIGHLIGHT_LIMIT - line.len(), "{head_len}");

    let csv_line = "a,b\n";
    let csv = csv_line.repeat(CSV_COLOR_LIMIT / csv_line.len() + 1000);
    let out = data(&csv, FileKind::Csv);
    assert!(out.highlight_limited);
    assert!(out.body.contains(CSV_BANNER));
    assert!(out.body.contains("\na,b\n</pre>"));
    assert!(out.body.contains("<span class=\"c1\">b</span>"));
    assert_eq!(visible(pre(&out.body)), csv);

    let text = data(&src, FileKind::Text);
    assert!(!text.highlight_limited);
    assert!(!text.body.contains("Подсветка отключена"));
    assert_eq!(visible(pre(&text.body)), src);

    let small = data("{}\n", FileKind::Json);
    assert!(!small.highlight_limited);
    assert!(
        !small.body.contains("Подсветка отключена"),
        "{}",
        small.body
    );
}

#[test]
fn highlight_limit_exact_boundary() {
    // Ровно лимит — подсвечен целиком; на байт больше — уже с хвостом
    let exact = format!("{}\n", "1".repeat(HIGHLIGHT_LIMIT - 1));
    assert_eq!(exact.len(), HIGHLIGHT_LIMIT);
    assert!(!data(&exact, FileKind::Json).highlight_limited);
    let over = format!("{exact}2");
    let out = data(&over, FileKind::Json);
    assert!(out.highlight_limited);
    assert!(
        out.body.contains("</span>2</pre>"),
        "хвост — один символ без подсветки"
    );
    assert_eq!(visible(pre(&out.body)), over);
}

#[test]
fn long_line_without_newline_cut_at_char_boundary() {
    // `"` + `ж`…: предел попадает в середину двухбайтового символа
    let src = format!("\"{}\"", "ж".repeat(HIGHLIGHT_LIMIT / 2 + 100));
    assert!(!src.is_char_boundary(HIGHLIGHT_LIMIT));
    let out = data(&src, FileKind::Json);
    assert!(out.highlight_limited);
    assert!(out.body.contains(LIMIT_BANNER));
    assert_eq!(visible(pre(&out.body)), src);
    let src = format!("\"{}\"", "ж".repeat(CSV_COLOR_LIMIT / 2 + 100));
    assert!(!src.is_char_boundary(CSV_COLOR_LIMIT));
    let csv = data(&src, FileKind::Csv);
    assert!(csv.highlight_limited);
    assert_eq!(visible(pre(&csv.body)), src);
}

#[test]
fn not_utf8_bom_crlf_and_truncation() {
    let opts = RenderOptions {
        not_utf8: true,
        ..of(FileKind::Toml)
    };
    let out = render("a = \"\u{FFFD}\"\n", &opts);
    assert!(
        out.body.starts_with(
            "<main class=\"nimmd nimmd-data\" data-kind=\"toml\"><div class=\"banner not-utf8\">"
        ),
        "{}",
        out.body
    );
    assert!(out.body.find("not-utf8").unwrap() < out.body.find("<pre").unwrap());

    let out = data("\u{FEFF}a = 1\r\nb = 2\r\n", FileKind::Toml);
    assert!(out.had_bom);
    assert_eq!(out.line_ending, LineEnding::CrLf);
    assert!(!out.html.contains('\r'), "{}", out.body);
    assert!(!out.body.contains('\u{FEFF}'), "{}", out.body);
    assert_eq!(visible(pre(&out.body)), "a = 1\nb = 2\n");

    let line = "key = \"значение\"\n";
    let src = line.repeat(3 * MIB / line.len());
    let opts = RenderOptions {
        max_bytes: MIB,
        ..of(FileKind::Toml)
    };
    let out = render(&src, &opts);
    assert!(out.truncated);
    assert!(out.highlight_limited);
    assert!(
        out.body.ends_with(&format!(
            "</pre>{LIMIT_BANNER}<div class=\"banner truncated\">Файл обрезан: показаны первые 1 МБ</div></main>"
        )),
        "{}",
        out.body.get(out.body.len() - 200..).unwrap_or_default()
    );
    let shown = visible(pre(&out.body));
    assert!(
        shown.len() <= MIB && shown.len() > MIB - 4,
        "{}",
        shown.len()
    );
    assert!(src.starts_with(&shown));
}

#[test]
fn csv_colored_by_column() {
    let out = data("a,b,c,d,e,f,g,h,i\n", FileKind::Csv);
    assert!(
        out.body
            .starts_with("<main class=\"nimmd nimmd-data\" data-kind=\"csv\">"),
        "{}",
        out.body
    );
    let pre = pre(&out.body);
    for frag in [
        "<span class=\"c0\">a</span>",
        "<span class=\"c7\">h</span>",
        "<span class=\"c0\">i</span>",
        "<span class=\"d\">,</span>",
    ] {
        assert!(pre.contains(frag), "{frag}: {pre}");
    }
    assert_eq!(
        pre,
        "<span class=\"c0\">a</span><span class=\"d\">,</span><span class=\"c1\">b</span>\
         <span class=\"d\">,</span><span class=\"c2\">c</span><span class=\"d\">,</span>\
         <span class=\"c3\">d</span><span class=\"d\">,</span><span class=\"c4\">e</span>\
         <span class=\"d\">,</span><span class=\"c5\">f</span><span class=\"d\">,</span>\
         <span class=\"c6\">g</span><span class=\"d\">,</span><span class=\"c7\">h</span>\
         <span class=\"d\">,</span><span class=\"c0\">i</span>\n"
    );
}

#[test]
fn csv_cases_keep_text() {
    let cases: [(&str, &[&str], &[&str]); 7] = [
        ("a,b,c,d,e,f,g,h,i\n", &["<span class=\"c8"], &[]),
        (
            "a,\"x\ny\",c\n",
            &[],
            &[
                "<span class=\"c1\">&quot;x\ny&quot;</span>",
                "<span class=\"c2\">c</span>",
            ],
        ),
        (
            "a,\"q\"\"q\",b\n",
            &[],
            &["<span class=\"c1\">&quot;q&quot;&quot;q&quot;</span>"],
        ),
        (
            "a,b\n1,2,3,4,5\nx\n",
            &[],
            &[
                "<span class=\"c4\">5</span>",
                "\n<span class=\"c0\">x</span>\n",
            ],
        ),
        (
            "a,\"b\nc,d\n",
            &[],
            &["<span class=\"c1\">&quot;b\nc,d\n</span>"],
        ),
        (
            "a,,b\n",
            &["class=\"c1\""],
            &["<span class=\"d\">,</span><span class=\"d\">,</span><span class=\"c2\">b</span>"],
        ),
        ("<x>,&\n", &["<x>"], &["&lt;x&gt;", "&amp;"]),
    ];
    for (src, absent, present) in cases {
        let out = data(src, FileKind::Csv);
        let pre = pre(&out.body);
        for frag in present {
            assert!(pre.contains(frag), "{src:?}: {frag} в {pre}");
        }
        for frag in absent {
            assert!(!pre.contains(frag), "{src:?}: {frag} в {pre}");
        }
        assert_eq!(visible(pre), src, "{src:?}");
        assert!(!out.highlight_limited);
    }
}

#[test]
fn csv_edge_inputs_keep_text() {
    for src in [
        "",
        "\n",
        "\n\n",
        ",",
        ",,\n",
        "\"",
        "\"\"",
        "\"\"\"",
        "a\"b,c\n",
        "\"a\"b,c\n",
        "a,b",
        "ж;ё;\u{1F600}\n1;2;3\n",
        "a|b\n1|2\n",
        "a\tb\n",
    ] {
        let out = data(src, FileKind::Csv);
        assert_eq!(visible(pre(&out.body)), src, "{src:?}");
    }
    let out = data("a,b\r\n1,2\r\n", FileKind::Csv);
    assert_eq!(out.line_ending, LineEnding::CrLf);
    assert_eq!(visible(pre(&out.body)), "a,b\n1,2\n");
}

#[test]
fn csv_fixtures_keep_text() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/data");
    let mut seen = 0;
    for entry in fs::read_dir(&dir).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().and_then(|e| e.to_str()) != Some("csv") {
            continue;
        }
        let src = fs::read_to_string(&path).unwrap();
        let out = data(&src, FileKind::Csv);
        let pre = pre(&out.body);
        assert_eq!(visible(pre), normalize_newlines(&src), "{}", path.display());
        assert!(pre.contains("<span class=\"c1\">"), "{}", path.display());
        let name = path.file_name().unwrap().to_str().unwrap();
        match name {
            "semicolon.csv" => {
                assert!(pre.contains("<span class=\"d\">;</span>"), "{pre}");
                assert!(!pre.contains("<span class=\"d\">,</span>"), "{pre}");
                assert!(pre.contains("<span class=\"c1\">1,5</span>"), "{pre}");
            }
            "tabs.csv" => assert!(pre.contains("<span class=\"d\">\t</span>"), "{pre}"),
            "quoted.csv" => assert!(
                pre.contains("<span class=\"c1\">&quot;Smith, John&quot;</span>"),
                "{pre}"
            ),
            _ => {}
        }
        seen += 1;
    }
    assert!(seen >= 4, "фикстур: {seen}");
}

impl Rng {
    fn text(&mut self, alphabet: &[&str], len: usize) -> String {
        (0..len)
            .map(|_| {
                let i = usize::try_from(self.next() % alphabet.len() as u64).unwrap_or_default();
                alphabet[i]
            })
            .collect()
    }
}

#[test]
fn random_data_keeps_text() {
    let alphabet = [
        "a",
        "1",
        ",",
        ";",
        "\t",
        "|",
        "\"",
        "\"\"",
        "\n",
        "\r\n",
        "\r",
        "<",
        ">",
        "&",
        "'",
        "ж",
        "\u{1F600}",
        " ",
        "{",
        "}",
        "[",
        "=",
        "#",
        ":",
    ];
    let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
    for _ in 0..300 {
        let len = usize::try_from(rng.next() % 60).unwrap();
        let src = rng.text(&alphabet, len);
        let expected = normalize_newlines(&src);
        for kind in [
            FileKind::Csv,
            FileKind::Text,
            FileKind::Json,
            FileKind::Toml,
            FileKind::Yaml,
            FileKind::Makefile,
            FileKind::Justfile,
        ] {
            let out = data(&src, kind);
            assert_eq!(visible(pre(&out.body)), expected, "{kind:?}: {src:?}");
            assert!(!out.html.contains("<script"), "{kind:?}: {src:?}");
            assert_eq!(out.profile, Profile::default());
        }
    }
}

#[test]
fn text_truncated_at_ten_mib_inside_char() {
    assert_eq!(RenderOptions::default().max_bytes, MAX_BYTES);
    let src = format!("a{}", "ё".repeat(MAX_BYTES / 2));
    assert_eq!(src.len(), MAX_BYTES + 1);
    assert!(!src.is_char_boundary(MAX_BYTES));
    let out = data(&src, FileKind::Text);
    assert!(out.truncated);
    assert!(
        out.body.ends_with(
            "</pre><div class=\"banner truncated\">Файл обрезан: показаны первые 10 МБ</div></main>"
        ),
        "{}",
        out.body.get(out.body.len() - 200..).unwrap_or_default()
    );
    // Без assert_eq: при провале не печатать 10 МБ
    let shown = visible(pre(&out.body));
    assert_eq!(shown.len(), MAX_BYTES - 1);
    assert!(src.starts_with(&shown));

    let exact = data(&"a".repeat(MAX_BYTES), FileKind::Text);
    assert!(!exact.truncated);
    assert!(!exact.body.contains("banner truncated"));
    assert_eq!(pre(&exact.body).len(), MAX_BYTES);
}

#[test]
fn data_limits_follow_kind() {
    assert_eq!(HIGHLIGHT_LIMIT, 65_536);
    assert_eq!(CSV_COLOR_LIMIT, 2_097_152);
    assert_eq!(MARKDOWN_HIGHLIGHT_LIMIT, 8_192);
    for (line, kind) in [
        ("{\"k\": 1}\n", FileKind::Json),
        ("k: 1\n", FileKind::Yaml),
        ("k = 1\n", FileKind::Toml),
        ("all:\n\techo ok\n", FileKind::Makefile),
        ("all:\n\techo ok\n", FileKind::Justfile),
    ] {
        let src = line.repeat(HIGHLIGHT_LIMIT / line.len() + 100);
        let out = data(&src, kind);
        assert!(out.highlight_limited, "{kind:?}");
        assert_eq!(out.body.matches(LIMIT_BANNER).count(), 1, "{kind:?}");
        assert!(!out.body.contains(CSV_BANNER), "{kind:?}");
        assert_eq!(visible(pre(&out.body)), src, "{kind:?}");
    }

    // CSV длиннее 64 КБ, но короче 2 МБ, раскрашен целиком
    let row = "a;b\n";
    let src = row.repeat(HIGHLIGHT_LIMIT / row.len() + 100);
    let out = data(&src, FileKind::Csv);
    assert!(!out.highlight_limited);
    assert!(
        !out.body.contains("Подсветка отключена"),
        "{}",
        &out.body[out.body.len() - 200..]
    );
    let last = "<span class=\"c0\">a</span><span class=\"d\">;</span><span class=\"c1\">b</span>\n";
    assert!(
        pre(&out.body).ends_with(last),
        "{}",
        &out.body[out.body.len() - 200..]
    );
    assert_eq!(visible(pre(&out.body)), src);

    let src = row.repeat(CSV_COLOR_LIMIT / row.len() + 100);
    let out = data(&src, FileKind::Csv);
    assert!(out.highlight_limited);
    assert!(
        out.body.ends_with(&format!("</pre>{CSV_BANNER}</main>")),
        "{}",
        &out.body[out.body.len() - 200..]
    );
    assert!(!out.body.contains(LIMIT_BANNER));
    assert_eq!(visible(pre(&out.body)), src);
}
