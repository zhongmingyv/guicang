# 归仓 开发说明

## 隐私规则

- 不要读取用户的 Obsidian 笔记库（`state/settings.json` 里 `Vault` 指向的目录，例如 `E:\ObsidianNote\...`）。里面是用户的个人笔记，排查问题时只看程序目录下的 `state\clawbot\chat.log`、`state\worker.log` 等日志，需要确认笔记内容时请用户自己查看并告知。
