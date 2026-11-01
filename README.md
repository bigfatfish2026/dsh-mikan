# dsh-mikan

蜜柑计划（mikanani.me）的 DSH 插件：登录、看列表、看番剧详情、订阅与取消订阅。

## 工具

| 工具 | 干什么 |
|---|---|
| `mikan_login` | 用 `~/mikan.txt` 的账号密码登录，cookie 落盘 |
| `mikan_me` | 当前登录的是谁、名下几部订阅 |
| `mikan_lists` | 周表 / 今日更新 / 最新资源 / OVA / 我的订阅 |
| `mikan_search` | 搜番剧和资源 |
| `mikan_bangumi` | 番剧详情：简介、字幕组列表、各组最近集 |
| `mikan_episodes` | 摊开某番某字幕组的集数 |
| `mikan_episode` | 单集详情，拿磁力和种子直链 |
| `mikan_subscribe` | 订阅（可精确到字幕组） |
| `mikan_unsubscribe` | 取消订阅 |
| `mikan_logout` | 退出并清 cookie |

## 账号

`~/mikan.txt`，两行：

```
用户名
密码
```

也可以用 `KEY=VALUE` 形式（`username=` / `password=`）。文件不会进 git。

## 版权

`lib/mikan.js` 搬运自 [mikan_flutter](https://github.com/iota9star/mikan_flutter)（Apache-2.0），
改动与出处见 `NOTICE`，许可证全文见 `LICENSE`。
