# UI 截图

## iOS 模拟器（iPhone 16 Pro，iOS 18.3，1206×2622）

- `ios/01-login.png`：连接页，默认地址来自 `.env.local`
- `ios/02-home.png`：登录后的首页，真实封面（本地临时库 3 首）
- `ios/03-player.png`：全屏播放页

这轮为了在锁屏的 Mac 上验证，临时加过 `__DEV__` 自动登录 / 自动播放钩子；
**截图后已删除**，仓库里没有硬编码凭据。播放页截图是暂停态；验证过程中实际观察到
进度 0:08 / 3:36、暂停按钮和音频会话启动。

## Expo Web 预览（390×844 @2x）

web/ 下是同一套 JS 在 Web 上的截图，用于快速看版式，**不是**原生截图：

- 01-home / 02-library / 03-album / 05-queue / 06-search / 07-me / 08-playlists
- 本地临时库 3 首（root/password123），部分 fixtures 无内嵌封面时显示渐变占位
