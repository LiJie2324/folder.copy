//! 文件哈希 —— 对应 main.js 的 hashFile（流式 SHA-256，避免大文件爆内存）。
//!
//! 相比 Electron 版的增强：每个读取块都检查取消标记，
//! 超大文件的哈希也能被"切换 tab"及时打断（JS 版只能在整个文件哈希完后才响应）。

use std::fs::File;
use std::io::Read;
use std::path::Path;

use sha2::{Digest, Sha256};

use super::tasks::TaskFlag;

const READ_BUF_SIZE: usize = 64 * 1024;

/// 计算文件 SHA-256（十六进制小写，与 JS 版 `digest('hex')` 输出一致）。
/// `cancel` 为 Some 时在每个读取块检查取消。
pub fn hash_file(path: &Path, cancel: Option<&TaskFlag>) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("{}: {}", path.display(), e))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; READ_BUF_SIZE];
    loop {
        if let Some(flag) = cancel {
            if flag.is_cancelled() {
                return Err("任务已取消".to_string());
            }
        }
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}
