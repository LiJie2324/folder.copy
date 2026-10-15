//! 可取消任务机制 —— 移植自 main.js v1.0.17 的 currentTaskCancel 设计。
//!
//! 渲染层在"切换 tab"时调用 `task_cancel`，把当前任务标记为已取消；
//! 长任务（扫描/比对/拷贝/删除）在检查点调用 `check_cancelled`，
//! 命中则返回错误（错误消息必须包含"任务已取消"，
//! 因为 renderer.js 用 `err.message.indexOf('任务已取消') >= 0` 判定）。

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// 单个任务的取消标记（对应 JS 的 `{ cancelled: false, id: n }`）。
#[derive(Debug)]
pub struct TaskFlag {
    pub id: u64,
    cancelled: AtomicBool,
}

impl TaskFlag {
    pub fn id(&self) -> u64 {
        self.id
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }
}

/// 全局任务状态（通过 `app.manage(Arc<TaskState>)` 注册）。
pub struct TaskState {
    is_busy: AtomicBool,
    task_seq: AtomicU64,
    current: Mutex<Option<Arc<TaskFlag>>>,
}

impl TaskState {
    pub fn new() -> Self {
        Self {
            is_busy: AtomicBool::new(false),
            task_seq: AtomicU64::new(0),
            current: Mutex::new(None),
        }
    }

    /// 开始一个可取消任务：原子地占用 is_busy 并登记为"当前任务"。
    /// 已有任务在跑时返回 Err（对应 JS 的 `if (isBusy) throw`，
    /// 用 compare_exchange 避免并发 invoke 的 check-then-act 竞态）。
    /// 调用方必须保证任务结束时调用 [`end_task`]（等价于 JS 的 finally）。
    pub fn begin_task(&self) -> Result<Arc<TaskFlag>, String> {
        if self
            .is_busy
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err("任务进行中，请稍候".to_string());
        }
        let id = self.task_seq.fetch_add(1, Ordering::SeqCst) + 1;
        let flag = Arc::new(TaskFlag {
            id,
            cancelled: AtomicBool::new(false),
        });
        *self.current.lock().unwrap() = Some(Arc::clone(&flag));
        Ok(flag)
    }

    /// 任务结束（正常或异常）：释放 is_busy 并清空"当前任务"。
    pub fn end_task(&self) {
        *self.current.lock().unwrap() = None;
        self.is_busy.store(false, Ordering::SeqCst);
    }

    /// 取消当前任务（对应 IPC `task:cancel`）。
    /// 返回是否真的有任务被标记取消。
    pub fn cancel_current(&self) -> bool {
        let guard = self.current.lock().unwrap();
        match guard.as_ref() {
            Some(flag) => {
                flag.cancel();
                true
            }
            None => false,
        }
    }
}
