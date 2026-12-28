# paper-manager

[English](README.en.md) · [快速开始](#快速开始) · [MCP 接入](#mcp-接入) · [文档](docs/README.md)

可自托管的论文管理工具，集成 PDF 阅读器、Markdown 笔记和引用管理。通过 MCP，Codex 和 Claude Code 可以直接检索论文库、阅读原文并更新笔记。

## Codex + MCP 演示

![Codex 导入 Attention Is All You Need，管理面板显示 PDF 解析、元数据匹配和参考文献，阅读器展示三级章节笔记与原文定位](docs/demo/attention.gif)

## 功能

- **论文库**　批量导入 PDF 或论文链接，按标题、作者和标签检索，按研究主题分组。
- **PDF 阅读**　通过大纲跳转章节，选中文本翻译，悬停引用编号查看候选文献。
- **Markdown 笔记**　按章节编辑、整篇导入导出，支持链接到 PDF 中的段落、图片和表格。
- **引用管理**　从 arXiv、Semantic Scholar、OpenAlex 和 Crossref 补全文献信息，关联库内论文，按集合导出 BibTeX。

## 快速开始

### 桌面包

完整解压对应平台的候选包，保留 `bundle/` 目录。Windows 双击 `paper_manager.exe`，Linux 或 macOS 在解压目录执行 `./paper_manager`。

首次运行在管理页点击「首次初始化 / 重试」，完成后点击「启动」。停止服务请使用「退出 Launcher」。桌面包尚未正式发布，详见[桌面版使用说明](packaging/desktop/USER.md)和[构建指南](packaging/desktop/BUILD.md)。

### Docker Compose

安装 Git、Docker 和 Docker Compose 后运行以下命令。

```bash
git clone https://github.com/Aciv/paper-manager.git
cd paper-manager
docker compose up --build -d
```

打开 <http://localhost:5173>。论文文件默认保存在 `data/uploads/`，数据库使用 Docker 卷。运行 `docker compose down` 停止服务并保留数据。

### 源码开发

在 Linux 或 WSL 下准备 [Go](go.mod)、Node.js 22+、Python 3.12+、Docker Compose 和 Make。在仓库根目录用 Bash 执行以下命令。

```bash
test -f .env || cp .env.example .env
python3 -m venv .venv
.venv/bin/python -m pip install -r pdf_parser/requirements.txt
npm --prefix web ci
make dev
```

Docker 运行 PostgreSQL 和 Redis，API、解析器和前端在本机运行。打开 <http://127.0.0.1:5173>。按 `Ctrl+C` 停止本机服务，执行 `make dev-stop` 停止数据库和 Redis。

## MCP 接入

在服务端启用 MCP 并设置访问令牌后，用以下命令连接 Codex CLI。桌面版请使用管理页显示的地址和令牌。

```bash
codex mcp add papers-manager \
  --url http://127.0.0.1:8090/mcp \
  --bearer-token-env-var PAPERS_MANAGER_MCP_TOKEN
```

启动 Codex 前，将环境变量 `PAPERS_MANAGER_MCP_TOKEN` 设为服务端的 `MCP_TOKEN`。客户端与网页共用同一个论文库。使用外部模型时，客户端可能将论文和笔记内容发送给模型服务商。

演示中的本地文件导入需要设置 `MCP_LOCAL_IMPORT_ROOT`。使用 Docker 时，还要把 PDF 所在目录只读挂载到 API 容器内的对应路径，例如 `/imports`。

[服务端与客户端配置](docs/mcp/agent-installation.md) · [MCP 工具](docs/mcp/papers-manager-tools.md) · [Agent Skills](agent-skills/README.md)

## 开发

[本地开发](docs/running.md) · [系统架构](docs/architecture.md) · [笔记与原文链接](docs/reading-note-agent-contract.md) · [提交问题](https://github.com/Aciv/paper-manager/issues)

## 许可

[MIT](LICENSE) · [第三方组件许可](packaging/desktop/THIRD_PARTY_NOTICES.md)
