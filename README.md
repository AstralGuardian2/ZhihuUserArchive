**将知乎用户的内容保存到本地。**

已实现：回答、文章、想法、划线、动态

todo：提问、专栏、关注、粉丝、收藏、关注订阅等等想得到的可以收集的数据。

**欢迎提issue，没人催没动力更**w

## 主要功能

- **批量存档**：
- **单篇保存**：
- **Markdown 归档**：每条内容生成带 YAML frontmatter 的 `.md`，包含标题、作者、原链接、发布时间和赞同、评论等统计。
- **目录笔记**：为每个用户生成 `_index.md`，按分类链接全部存档，可直接在 Obsidian 中浏览。
- **操作面板**：在知乎页面右下角显示连接状态、进度、统计和日志。

![|300](https://private-user-images.githubusercontent.com/76616448/738427188-c1b7d196-4bf5-45ea-8db6-1a64185633a4.png?jwt=eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJnaXRodWIuY29tIiwiYXVkIjoicmF3LmdpdGh1YnVzZXJjb250ZW50LmNvbSIsImtleSI6ImtleTUiLCJleHAiOjE3OTY5ODUxMTksIm5iZiI6MTc5Njk4NDgxOSwicGF0aCI6Ii83NjYxNjQ0OC83Mzg0MjcxODgtYzFiN2QxOTYtNGJmNS00NWVhLThkYjYtMWE2NDE4NTYzM2E0LnBuZz9YLUFtei1BbGdvcml0aG09QVdTNC1ITUFDLVNIQTI1NiZYLUFtei1DcmVkZW50aWFsPUFLSUFWQ09EWUxTQTUzUFFLNFpBJTJGMjAyNjEyMTElMkZ1cy1lYXN0LTElMkZzMyUyRmF3czRfcmVxdWVzdCZYLUFtei1EYXRlPTIwMjYxMjExVDEwMjY1OVomWC1BbXotRXhwaXJlcz0zMDAmWC1BbXotU2lnbmF0dXJlPWM5OGU0NzNhMTkxNGYwNGEzNDcxNjIwMmM1Y2U0OWQ3NjVkM2MwMjBiYWM4MmZlZmIzNzJmOWEyMDE5Yjk4ZTImWC1BbXotU2lnbmVkSGVhZGVycz1ob3N0JnJlc3BvbnNlLWNvbnRlbnQtdHlwZT1pbWFnZSUyRnBuZyJ9.G8qghWTtExZOjyJrCnNZFfM9ar6pu4-0UmcQY1eIGws)


## 使用前准备

- Python 3.10 或更高版本。服务只使用 Python 标准库，不需要安装第三方包。
- 浏览器和 Tampermonkey。

## 安装与启动

### 1. 安装

Code → Download ZIP 或者 `git clone https://github.com/AstralGuardian2/ZhihuUserArchive.git` 或者 下载release两个文件。


最小可运行结构：
```
<项目根目录>/
└─ zhihu_archive/
```

### 2. 启动python

在项目根目录打开终端，运行： `python -m zhihu_archive` 

默认监听 `http://127.0.0.1:8765`

### 3. 安装js脚本

1. 在浏览器扩展中安装 Tampermonkey。
2. 将 `dist/ZhihuArchive.user.js` 拖进去。

### 3. 刷新知乎用户页面

打开知乎用户页面，例如 `https://www.zhihu.com/people/<用户ID>/*`，页面**右下角**会出现「知乎存档」面板。


## 使用方法

如图，自己点点就会了。

勾选想要存档的内容，点击扫描，然后点击存档。


## 目录结构

保存目录：
默认BASE_DIR是根目录的上一级


```
<BASE_DIR>/
└─ <author>/
   ├─ _index.md                
   ├─ answers/
   │  ├── <标题>/
   │  │   ├── assets/
   │  │   │   └── images/
   │  │   ├── raw.html
   │  │   ├── meta.json
   │  │   └── <标题>.md
   │  └── ...
   ├─ articles/
   ├─ pins/
   ├─ lineComments/lineComments.html
   ├─ profile/profile.html
```
