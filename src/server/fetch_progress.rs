//! 「搜索下载」的**进度**（内存里的一张表，按请求 id 索引）。
//!
//! 为什么要有：点完「搜索下载」只有一个「搜索中…」的按钮，用户完全不知道后面在
//! 干什么 —— 是插件没响应、还是在下 9MB 的 mp3、还是卡在刮削？实测一次 B 站下载
//! 要 30~60 秒，这段时间没有任何反馈非常难受。
//!
//! 取舍：
//! * **不落库**。它描述的是「此刻这个进程里正在干什么」，进程重启后旧进度就该忘掉；
//!   落库反而要写清理逻辑。
//! * **不持久、可丢**：读不到就是「没在跑」。
//! * 每个请求只保留**最近一次**尝试，新的覆盖旧的。
use std::collections::HashMap;
use std::sync::RwLock;

use serde_json::json;

use crate::db::now_unix_ms;

/// 一次「搜索下载」走到哪一步了。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FetchStage {
    /// 刚接到请求，还没开始
    Queued,
    /// 调 provider 插件（它内部做搜索 + 下载，这一步最久）
    Downloading,
    /// 文件已到 staging，正在问刮削插件
    Scraping,
    /// 正在把标签写进候选文件
    WritingTags,
    /// 成功：等人工确认
    Review,
    /// 失败
    Failed,
}

impl FetchStage {
    pub fn as_str(self) -> &'static str {
        match self {
            FetchStage::Queued => "queued",
            FetchStage::Downloading => "downloading",
            FetchStage::Scraping => "scraping",
            FetchStage::WritingTags => "writing_tags",
            FetchStage::Review => "review",
            FetchStage::Failed => "failed",
        }
    }

    /// 给人看的一句话（前端直接显示这个，不在前端拼文案）。
    pub fn label(self) -> &'static str {
        match self {
            FetchStage::Queued => "排队中",
            FetchStage::Downloading => "正在搜索并下载",
            FetchStage::Scraping => "正在刮削",
            FetchStage::WritingTags => "正在写入标签",
            FetchStage::Review => "下载完成，等你确认",
            FetchStage::Failed => "获取失败",
        }
    }

    pub fn is_done(self) -> bool {
        matches!(self, FetchStage::Review | FetchStage::Failed)
    }
}

/// 一条进度记录。
#[derive(Debug, Clone)]
pub struct FetchProgress {
    pub stage: FetchStage,
    /// 补充信息（插件名 / 失败原因）
    pub detail: Option<String>,
    pub started_at: i64,
    pub updated_at: i64,
}

impl FetchProgress {
    pub fn to_json(&self) -> serde_json::Value {
        // 已结束的用 updated_at 收尾；还在跑的用**现在** —— 否则「正在下载」会一直显示 0s。
        let end = if self.stage.is_done() {
            self.updated_at
        } else {
            now_unix_ms()
        };
        json!({
            "stage": self.stage.as_str(),
            "label": self.stage.label(),
            "detail": self.detail,
            "done": self.stage.is_done(),
            "started_at": self.started_at,
            "updated_at": self.updated_at,
            "elapsed_ms": end - self.started_at,
        })
    }
}

/// 全局进度表。
#[derive(Debug, Default)]
pub struct FetchTracker {
    inner: RwLock<HashMap<i64, FetchProgress>>,
}

impl FetchTracker {
    pub fn new() -> FetchTracker {
        FetchTracker::default()
    }

    /// 尝试开一次新的尝试：已经在跑就返回 false（**检查和登记在同一把锁里**）。
    ///
    /// 单独用 is_running + begin 会漏并发：连点两下时两个请求都能通过检查。
    pub fn claim(&self, request_id: i64) -> bool {
        let now = now_unix_ms();
        let mut map = match self.inner.write() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if let Some(p) = map.get(&request_id) {
            if !p.stage.is_done() {
                return false;
            }
        }
        map.insert(
            request_id,
            FetchProgress {
                stage: FetchStage::Queued,
                detail: None,
                started_at: now,
                updated_at: now,
            },
        );
        true
    }

    /// 开一次新的尝试（覆盖同一请求上一次的记录）。
    pub fn begin(&self, request_id: i64) {
        let now = now_unix_ms();
        let mut map = match self.inner.write() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        map.insert(
            request_id,
            FetchProgress {
                stage: FetchStage::Queued,
                detail: None,
                started_at: now,
                updated_at: now,
            },
        );
    }

    /// 推进到下一步。
    pub fn set(&self, request_id: i64, stage: FetchStage, detail: Option<String>) {
        let now = now_unix_ms();
        let mut map = match self.inner.write() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let started_at = map.get(&request_id).map(|p| p.started_at).unwrap_or(now);
        map.insert(
            request_id,
            FetchProgress { stage, detail, started_at, updated_at: now },
        );
    }

    /// 这条请求是不是已经有一个下载在跑（任务未结束且不算太久）。
    pub fn is_running(&self, request_id: i64) -> bool {
        match self.get(request_id) {
            Some(p) => !p.stage.is_done(),
            None => false,
        }
    }

    /// 清掉一条（改请求信息后「这次尝试已经作废」用它，而不是写一个假的 Failed）。
    pub fn clear(&self, request_id: i64) {
        let mut map = match self.inner.write() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        map.remove(&request_id);
    }

    /// 读一条（没有 = 没在跑）。
    pub fn get(&self, request_id: i64) -> Option<FetchProgress> {
        let now = now_unix_ms();
        // 读的时候顺手清：已结束超过 10 分钟的记录没人要了（否则这张表只增不减）
        let mut map = match self.inner.write() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if let Some(p) = map.get(&request_id) {
            if p.stage.is_done() && now - p.updated_at > 10 * 60 * 1000 {
                map.remove(&request_id);
                return None;
            }
            return Some(p.clone());
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn begin_then_advance_keeps_started_at() {
        let t = FetchTracker::new();
        assert!(t.get(1).is_none(), "没开始过就是没有");
        t.begin(1);
        let first = t.get(1).expect("有记录");
        assert_eq!(first.stage, FetchStage::Queued);
        assert!(!first.stage.is_done());

        t.set(1, FetchStage::Downloading, Some("yt-dlp".into()));
        let second = t.get(1).expect("还有记录");
        assert_eq!(second.stage, FetchStage::Downloading);
        assert_eq!(second.detail.as_deref(), Some("yt-dlp"));
        assert_eq!(second.started_at, first.started_at, "开始时间不能被重置");
    }

    #[test]
    fn stages_have_chinese_labels() {
        for s in [
            FetchStage::Queued,
            FetchStage::Downloading,
            FetchStage::Scraping,
            FetchStage::WritingTags,
            FetchStage::Review,
            FetchStage::Failed,
        ] {
            assert!(s.label().chars().any(|c| ('一'..='鿿').contains(&c)), "{}", s.label());
        }
    }
}
