//! 标签文本里的**广告词**：识别 + 清洗（Rust 侧实现）。
//!
//! 规则和前端共用一份「金样本」：[\`fixtures/ad-text-cases.json\`]。两边各有一份实现
//! （前端 TS 在 \`packages/core/src/text.ts\`，这里是不能 import TS 的后端），但**用例同一份**——
//! 规则一旦漂移，两边的测试会同时红。
//!
//! 为什么不用 \`regex\` crate：为几条固定规则引一个依赖不值（AGENTS.md：加依赖先问）。
//! 这里全是线性的字符串扫描，几十行、可读、无回溯风险。
//!
//! 三条原则（与前端一致）：
//! 1. **保守**：只剥「明显是站点 / 公众号 / 群号」的片段，\`Mr.Children\` / \`AC/DC\` 必须原样返回；
//! 2. **不产出空值**：洗完为空就返回原文（清空字段是 \`TagValue::Clear\` 的语义）；
//! 3. **可解释**：返回「改没改」，调用方写日志。

/// 「明显是推广」的固定片段（不含 URL / 群号这类要向后扫描的）。
const AD_WORDS: &[&str] = &[
    "公众号",
    "加微信",
    "QQ群",
    "更多资源下载",
    "资源下载",
    "无损音乐下载",
    "无损下载",
    "音乐下载",
];

/// 常见的站点后缀（小写比较）。
const TLDS: &[&str] = &[".com", ".cn", ".net", ".top", ".xyz", ".cc", ".org", ".info"];

fn is_ascii_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

fn is_cjk(c: char) -> bool {
    matches!(c, '\u{4e00}'..='\u{9fff}')
}

/// URL 片段：\`www.example.com\` / \`example.com/x\` / \`http://x.cn\`。
/// 返回字节区间。
fn url_ranges(text: &str) -> Vec<(usize, usize)> {
    let lower = text.to_ascii_lowercase();
    let mut out = Vec::new();
    for tld in TLDS {
        let mut from = 0;
        while let Some(pos) = lower[from..].find(tld) {
            let tld_start = from + pos;
            // 往左吃域名主体
            let mut start = tld_start;
            while start > 0 {
                let prev = text[..start].chars().next_back();
                match prev {
                    Some(c) if c.is_ascii_alphanumeric() || c == '-' || c == '.' => {
                        start -= c.len_utf8();
                    }
                    _ => break,
                }
            }
            // 往右吃路径（到空白 / 中文标点为止）
            let mut end = tld_start + tld.len();
            let rest: String = text[end..].to_string();
            for c in rest.chars() {
                // 中文不是 URL 的一部分 —— 不在这里停，「wusunk.com整理」会把「整理」一起吃掉。
                if c.is_whitespace() || is_cjk(c) || matches!(c, '，' | '。' | '；' | '！' | '】' | '）' | ']' | ')' | '"' | '\'') {
                    break;
                }
                end += c.len_utf8();
            }
            if end > start {
                out.push((start, end));
            }
            from = tld_start + tld.len();
            if from >= lower.len() {
                break;
            }
        }
    }
    out
}

/// 固定词后面可能还跟着「：阿乐资源库」这种尾巴 —— 一并吃掉。
fn word_ranges(text: &str) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    for word in AD_WORDS {
        let mut from = 0;
        while let Some(pos) = text[from..].find(word) {
            let start = from + pos;
            let mut end = start + word.len();
            // 「公众号 / 加微信 / QQ群」后面跟的是**账号名**：「公众号：阿乐资源库」。
            // 只对这三类做「向后吃账号」，其它固定词（如「音乐下载」）后面往往是正文，不能吃。
            if matches!(*word, "公众号" | "加微信" | "QQ群") {
                if text[end..].starts_with(':') {
                    end += 1;
                } else if text[end..].starts_with('：') {
                    end += '：'.len_utf8();
                }
                let after = &text[end..];
                let mut taken = 0;
                for c in after.chars() {
                    if taken >= 20 || (!is_ascii_word(c) && !is_cjk(c)) {
                        break;
                    }
                    end += c.len_utf8();
                    taken += 1;
                }
            }
            out.push((start, end));
            from = end;
            if from >= text.len() {
                break;
            }
        }
    }
    // yym1234 这类搬运号
    let mut from = 0;
    while let Some(pos) = text[from..].find("yym") {
        let start = from + pos;
        let mut end = start + 3;
        for c in text[end..].chars() {
            if !c.is_ascii_digit() {
                break;
            }
            end += c.len_utf8();
        }
        if end > start + 3 {
            out.push((start, end));
        }
        from = end;
        if from >= text.len() {
            break;
        }
    }
    out
}

fn ad_ranges(text: &str) -> Vec<(usize, usize)> {
    let mut all = word_ranges(text);
    all.extend(url_ranges(text));
    all.sort_unstable();
    all
}

/// 这段文本里有没有广告片段。
pub fn is_ad_text(value: &str) -> bool {
    !ad_ranges(value).is_empty()
}

/// 把区间挖掉（用空格占位，保留两侧边界，避免两个词粘一起）。
fn cut_ranges(text: &str, ranges: &[(usize, usize)]) -> String {
    if ranges.is_empty() {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut cursor = 0;
    for &(start, end) in ranges {
        if start > cursor {
            out.push_str(&text[cursor..start]);
        }
        out.push(' ');
        cursor = cursor.max(end);
    }
    if cursor < text.len() {
        out.push_str(&text[cursor..]);
    }
    out
}

/// 括号种类（成对）。括号里**整段**是推广就整段丢掉；只有部分是推广就保留干净的部分。
const BRACKETS: &[(char, char)] = &[
    ('[', ']'),
    ('【', '】'),
    ('(', ')'),
    ('（', '）'),
    ('「', '」'),
    ('《', '》'),
];

fn strip_ad_brackets(text: &str) -> String {
    let mut out = text.to_string();
    for &(open, close) in BRACKETS {
        let mut result = String::new();
        let chars: Vec<char> = out.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            if chars[i] != open {
                result.push(chars[i]);
                i += 1;
                continue;
            }
            match chars[i + 1..].iter().position(|&c| c == close) {
                None => {
                    result.extend(&chars[i..]);
                    break;
                }
                Some(rel) => {
                    let end = i + 1 + rel;
                    let inner: String = chars[i + 1..end].iter().collect();
                    if is_ad_text(&inner) {
                        let kept: String = {
                            let cut = cut_ranges(&inner, &ad_ranges(&inner));
                            trim_separators(&cut.replace_whitespace())
                        };
                        if kept.is_empty() {
                            result.push(' ');
                        } else {
                            result.push_str(&kept);
                        }
                    } else {
                        result.extend(&chars[i..=end]);
                    }
                    i = end + 1;
                }
            }
        }
        out = result;
    }
    out
}

trait ReplaceWhitespace {
    fn replace_whitespace(&self) -> String;
}

impl ReplaceWhitespace for String {
    fn replace_whitespace(&self) -> String {
        let mut out = String::with_capacity(self.len());
        let mut last_space = false;
        for c in self.chars() {
            if c.is_whitespace() {
                if !last_space {
                    out.push(' ');
                }
                last_space = true;
            } else {
                out.push(c);
                last_space = false;
            }
        }
        out
    }
}

fn is_separator(c: char) -> bool {
    matches!(
        c,
        '-' | '–' | '—' | '_' | '/' | '|' | '·' | ':' | '：' | ',' | '，' | '.' | '、' | ' '
    )
}

fn trim_separators(text: &str) -> String {
    text.trim_matches(is_separator).to_string()
}

/// 清洗一个标签值：没命中广告词就原样返回；洗完为空也返回原文。
pub fn clean_tag_text(value: &str) -> String {
    if !is_ad_text(value) {
        return value.to_string();
    }
    let without_brackets = strip_ad_brackets(value);
    let cut = cut_ranges(&without_brackets, &ad_ranges(&without_brackets));
    let cleaned = trim_separators(&cut.replace_whitespace());
    if cleaned.is_empty() {
        value.to_string()
    } else {
        cleaned
    }
}

/// 批量清洗：返回 (清洗后的值, 是否改动)。
pub fn clean_optional(value: Option<&str>) -> (Option<String>, bool) {
    match value {
        None => (None, false),
        Some(raw) => {
            let cleaned = clean_tag_text(raw);
            let changed = cleaned != raw;
            (Some(cleaned), changed)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_common_ads() {
        for s in [
            "公众号：阿乐资源库",
            "无损库资源 [wusunk.com]更多资源下载",
            "[wusunk.com整理]",
            "yym1234",
            "加微信 abc123",
            "QQ群：123456",
        ] {
            assert!(is_ad_text(s), "应识别为广告：{s}");
        }
    }

    #[test]
    fn keeps_real_names() {
        for s in ["Mr.Children", "AC/DC", "Earth, Wind & Fire", "周杰伦", "毛不易", "（Live）"] {
            assert!(!is_ad_text(s), "不该当成广告：{s}");
            assert_eq!(clean_tag_text(s), s, "不该被清洗：{s}");
        }
    }

    #[test]
    fn keeps_meaningful_part_of_a_bracket() {
        assert_eq!(clean_tag_text("[wusunk.com整理]"), "整理");
    }

    #[test]
    fn never_returns_empty_for_all_ad_text() {
        // 洗成空 → 退回原文：清空字段是 TagValue::Clear 的语义，不能靠清洗顺带触发
        assert_eq!(clean_tag_text("【公众号：阿乐资源库】"), "【公众号：阿乐资源库】");
    }

    #[test]
    fn cleans_loose_ads() {
        assert_eq!(clean_tag_text("毛不易 - 无损音乐下载"), "毛不易");
        assert_eq!(clean_tag_text("阿乐资源库 www.wusunk.com"), "阿乐资源库");
    }
}
