//! 忽略规则解析 —— 逐行移植自 main.js 的 parseIgnoreRules / globToRegex / isPathIgnored。
//!
//! 保持与 Electron 版**行为完全一致**（bug-for-bug），确保两种实现
//! 对同一份 .folderdiffignore 得到相同的比对结果。

use regex::Regex;

#[derive(Debug, Clone)]
pub struct IgnoreRule {
    pub regex: Regex,
    pub dir_only: bool,
}

/// 解析规则文本：去掉注释、空行、修剪空白（对应 parseIgnoreRules）
pub fn parse_ignore_rules(text: &str) -> Vec<IgnoreRule> {
    if text.is_empty() {
        return Vec::new();
    }
    text.split('\n')
        .flat_map(|line| line.split('\r'))
        .map(|line| line.trim())
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .map(|line| compile_rule(line))
        .collect()
}

/// 把 .gitignore 风格的 glob 编译成正则（对应 globToRegex）
fn compile_rule(pattern: &str) -> IgnoreRule {
    let mut chars: Vec<char> = pattern.chars().collect();
    let mut dir_only = false;
    let mut anchored = false;

    // 末尾 / 表示仅匹配目录
    if chars.last() == Some(&'/') {
        dir_only = true;
        chars.pop();
    }

    // 开头 / 表示锚定到根目录
    if chars.first() == Some(&'/') {
        anchored = true;
        chars.remove(0);
    }

    let mut out = String::new();
    let mut i = 0usize;
    let n = chars.len();
    while i < n {
        let c = chars[i];
        if c == '*' {
            if i + 1 < n && chars[i + 1] == '*' {
                // ** 匹配任意字符（含 /）；** 后跟 / 时把 / 一并吃掉
                if i + 2 < n && chars[i + 2] == '/' {
                    i += 3;
                } else {
                    i += 2;
                }
                out.push_str(".*");
            } else {
                // * 匹配除 / 外的任意字符
                out.push_str("[^/]*");
                i += 1;
            }
        } else if c == '?' {
            out.push_str("[^/]");
            i += 1;
        } else if c == '[' {
            // 字符集：保留原始形式作为正则（与 JS 版一致，找不到 ] 则转义）
            let end = (i + 1..n).find(|&k| chars[k] == ']');
            match end {
                None => {
                    out.push_str("\\[");
                    i += 1;
                }
                Some(e) => {
                    for ch in &chars[i..=e] {
                        out.push(*ch);
                    }
                    i = e + 1;
                }
            }
        } else if ".+^$()|{}\\!".contains(c) {
            // 需要转义的特殊字符
            out.push('\\');
            out.push(c);
            i += 1;
        } else {
            out.push(c);
            i += 1;
        }
    }

    // 锚定处理
    let regex_str = if anchored {
        format!("^{}$", out)
    } else {
        // 非锚定规则：匹配任意层级中的同名路径
        format!("(^|/){}(/.*)?$", out)
    };

    // 编译失败时退化为"永不匹配"的正则，避免单个坏规则拖垮整个比对
    // （JS 版遇到非法正则会直接抛错；这里更宽容，且只在手写坏规则时才会发生）
    let regex = Regex::new(&regex_str).unwrap_or_else(|_| Regex::new(r"(?!x)x").unwrap());
    IgnoreRule { regex, dir_only }
}

/// 检查路径是否被忽略规则匹配（对应 isPathIgnored）
pub fn is_path_ignored(rel_path: &str, is_dir: bool, rules: &[IgnoreRule]) -> bool {
    if rules.is_empty() {
        return false;
    }
    // 统一使用 / 分隔（Windows 下 rel 路径由本 crate 生成，本身就是 /）
    for rule in rules {
        if rule.dir_only && !is_dir {
            continue;
        }
        if rule.regex.is_match(rel_path) {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn matches(pattern: &str, rel: &str, is_dir: bool) -> bool {
        let rules = parse_ignore_rules(pattern);
        is_path_ignored(rel, is_dir, &rules)
    }

    #[test]
    fn simple_name_matches_at_any_depth() {
        assert!(matches("node_modules/", "node_modules", true));
        assert!(matches("node_modules/", "a/b/node_modules", true));
        assert!(!matches("node_modules/", "a/node_modules/x", false));
        assert!(matches("node_modules", "node_modules", true));
        assert!(matches("node_modules", "x/node_modules/y.js", false));
    }

    #[test]
    fn star_does_not_cross_slash() {
        assert!(matches("*.log", "app.log", false));
        // 注意：非锚定规则带 `(^|/)` 前缀，`*` 匹配的是"最后一段路径"，
        // 所以 `*.log` 也会命中任意深度的同名后缀 —— 与 Electron 版正则完全一致
        assert!(matches("*.log", "logs/app.log", false));
        assert!(matches("*.log", "a/b/c.log", false));
    }

    #[test]
    fn double_star_crosses_slash() {
        assert!(matches("**/*.log", "a/b/c.log", false));
        assert!(matches("build/**", "build/x/y", false));
        assert!(matches("build/**", "build/x", false));
    }

    #[test]
    fn anchored_rule_only_matches_root() {
        assert!(matches("/dist", "dist", true));
        assert!(!matches("/dist", "a/dist", true));
    }

    #[test]
    fn comments_and_blank_lines_ignored() {
        assert!(parse_ignore_rules("# 注释\n\n  \n*.log\n").len() == 1);
    }

    #[test]
    fn question_mark() {
        assert!(matches("file?.txt", "file1.txt", false));
        assert!(!matches("file?.txt", "file10.txt", false));
    }
}
