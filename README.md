## 功能不完善，似乎也有点失效，等项目重构。急着用的建议不如让ai搓一份





**将知乎某个用户的内容保存到本地。**

已实现：动态、回答、文章、想法、划线

待实现：提问、专栏、关注、粉丝、收藏、关注订阅、ui优化

---

## 功能与使用

.js文件是tampermonkey辅助脚本，python提供本地存储服务。

### 环境要求

Python 服务仅使用标准库，因此**不需要安装第三方 Python 包**。

测试环境
- python3.14
- edge
- tampermonkey

### 安装 Tampermonkey

在浏览器安装 Tampermonkey，然后新建一个用户脚本。将 `ZhihuUserCollection.js` 中的完整内容复制进去并保存。

### 准备 Python 服务

运行 `python ZhihuUserCollection.py` 

启动后默认监听 `http://127.0.0.1:8765`

健康检查地址： `http://127.0.0.1:8765/api/health`

### 开始使用
打开知乎用户主页，例如： `https://www.zhihu.com/people/<user>` ，页面右下角会出现知乎采集器面板。一共四个按钮：

![alt text](images/image.png)


#### 扫描用户

从知乎用户主页扫描：

- 回答(answers)
- 文章(posts)
- 想法(Pins)

生成并维护用户的索引 `index.json`，后续正文采集根据索引建立任务队列。

#### 获取正文

程序根据 `index.json` 创建任务队列，然后自动打开**lineComments**划线页面，以及**回答**、**文章**和**想法**页面。Tampermonkey 等待知乎页面完成渲染后提取正文，再提交给 Python 保存。

每条回答、文章或想法会保存：
- `raw.html`：完整页面快照，不参与正文解析。
- `content.html`：提取后的正文 HTML。
- `content.md`：正文 Markdown。
- `meta.json`：内容基本信息及统计信息。
- `resources.json`：本条内容的资源下载记录和统计信息。

其中content文件含有：
- 标题
- 作者
- 发布时间
- 正文文本
- 图片等资源 URL
- 赞同反对评论收藏喜欢 的数量


#### 保存用户主页

程序会滚动并保存用户主页(也就是**动态**)快照。

保存在 `Activity` 文件夹下。


#### 停止所有进程

字面意思


## 目录结构

Python 服务的实际保存目录：

```python
BASE_DIR = Path(__file__).resolve().parent.parent
```
即python脚本根目录的上一级目录中创建命名知乎用户名的文件夹。

即../用户id/xxx


一个用户保存后的目录大致如下：
```
<BASE_DIR>/
└── <author>/
    ├── index.json
    ├── answers/
    │   ├── <标题>/
    │   │   ├── raw.html
    │   │   ├── content.html
    │   │   ├── content.md
    │   │   ├── meta.json
    │   │   ├── resources.json
    │   │   └── assets/
    │   │       └── images/
    │   └── ...
    ├── posts/
    ├── pins/
    ├── lineComments/
    └── Activity/
```



## 更多说明

### 统计信息
当前统计从知乎内容操作区 DOM 中读取。典型结构例如：

```html
<button aria-label="赞同 268">...</button>
<button aria-label="反对">...</button>
<button>64 条评论</button>
<button aria-label="收藏">73</button>
<button aria-label="喜欢">57</button>
```

对于知乎前端未提供数字的“反对”，按 `0` 处理。


### 图片处理

知乎 Answer 的一张图片经常同时包含多个资源地址，例如：
```
src
 data-actualsrc
 data-original
 srcset
 noscript img
```

这些 URL 可能分别对应：
- 缩略图
- WebP
- 720w
- 1440w
- 原图

当前优先使用 `data-original` 等原图信息，以减少重复下载。





