# 收藏大师

运行 **收藏大师.exe**，从下拉框选择已在 Obsidian 打开的笔记库，再点 **打开 Edge**。Edge 会打开小红书、抖音和哔哩哔哩的归档页。登录平台后点击 **同步收藏**，或从 Edge 的扩展菜单点击对应扩展。各平台可以分别开启每 10 分钟检查。

小红书沿用原归档目录。抖音、哔哩哔哩和接入的第三方扩展在笔记库的「收藏大师」下按来源保存。每个来源下有「收藏」和「附件」目录。

B 站扩展读取网页个人空间收藏夹。可保存的视频会作为本地附件，分离的音频和视频使用 FFmpeg 合并为 MP4。程序优先使用 state/media-tools/ffmpeg.exe，也可使用系统 PATH 中的 ffmpeg.exe。视频不可用时仍保留笔记、封面和原文链接。多分 P 视频目前保存默认分 P。

## 归档记录

程序目录下的 state/archive.sqlite 保存每个笔记库、来源和原文编号的成功归档历史。启用时会读取旧笔记的来源属性，包括旧版小红书的 xiaohongshu_id。之后按 SQLite 记录去重。改名、移动或删除 Markdown 文件，历史都会继续保留。

在同一笔记库内移动后，下一次同步遇到原路径失效时会定位新路径。请求归档历史接口也会重新查找已标记为缺失的笔记。保留笔记开头的 source_key 和 source_id，旧版笔记则保留原来的来源属性。归档状态和本地文件状态可分别查询。

## 接入其他 Edge 扩展

在收藏大师点 **接入扩展**，填写 Edge 扩展管理页显示的 32 位 ID 和一个来源名称。接入结果即时生效。扩展从自身扩展页或服务工作线程调用本机接口，并在 manifest.json 中声明主机权限 http://127.0.0.1/*。

扩展只传笔记内容和附件。归档目录由用户在收藏大师里选择。接口使用扩展请求的 Origin 识别来源，同一个编号在不同来源下各自去重。

| 方法和路径 | 请求与结果 |
| --- | --- |
| POST /check | 返回当前笔记库 vault |
| POST /archive/catalog | 返回当前来源曾成功保存的 ids，包括本地后来被移除的笔记 |
| POST /archive/history | 返回当前来源最近 100 条归档、笔记相对路径和附件状态 |
| POST /archive/start | JSON 字段见下文。返回 token 或 duplicate |
| PUT /archive/{token}/media | 每个附件提交一次，正文为文件字节，Content-Type 填真实 MIME 类型 |
| POST /archive/{token}/finish | 保存笔记和已收到的附件，返回 saved、images、video |
| DELETE /archive/{token}/finish | 放弃本次尚未完成的归档 |

服务地址为 http://127.0.0.1:17483 。先对 /archive/start 提交以下 JSON，再使用返回的 token 上传附件并提交。id 使用 1 至 80 个 ASCII 字母、数字、下划线或短横线，以字母或数字开头。相同内容每次使用同一 id。vault 可选，用于确认当前选择仍是开始同步时的笔记库。

    {
      "id": "entry-123",
      "title": "示例标题",
      "text": "笔记正文",
      "author": "作者",
      "source": "https://example.com/item/123",
      "tags": ["示例"],
      "expectedImages": 1,
      "video": false
    }

附件支持 JPEG、PNG、WebP、GIF、AVIF、MP4、WebM、MP3、OGG、WAV 和 PDF。图片上限 25 MiB，视频 160 MiB，音频及 PDF 80 MiB。每条归档最多接收 30 个附件。无法取得本地附件时，扩展可以提交已读取的正文和原文链接。
