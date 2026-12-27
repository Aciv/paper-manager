# paper-manager

[中文](README.md) · [Quick start](#quick-start) · [MCP setup](#mcp-setup) · [Documentation](docs/README.md)

paper-manager is a self-hosted library for research papers with a PDF reader, Markdown notes, and reference management. Connect Codex or Claude Code over MCP to search your library, read papers, and update notes.

## Codex + MCP demo

![Codex imports Attention Is All You Need. The dashboard shows PDF parsing, metadata matching, and references. The reader shows nested notes linked to the original figures and tables.](docs/demo/attention.en.gif)

## Features

- **Library** — Import PDFs or paper URLs in batches, search by title, author, or tag, and group papers into collections.
- **PDF reader** — Navigate the outline, translate selected text, and hover over citations to see matching references.
- **Markdown notes** — Edit individual sections, import or export a full set of notes, and link directly to passages, figures, and tables in the PDF.
- **References** — Retrieve metadata from arXiv, Semantic Scholar, OpenAlex, and Crossref. Link references to papers in your library and export collections as BibTeX.

## Quick start

### Desktop package

If you have a release candidate for your platform, extract the entire archive and keep the `bundle/` directory in place. On Windows, double-click `paper_manager.exe`. On Linux or macOS, run `./paper_manager` from the extracted directory.

On first launch, select **首次初始化 / 重试** (Initialize / Retry) on the management page, then **启动** (Start). Select **退出 Launcher** (Exit Launcher) to stop the services. The desktop package has no stable release yet. See the [desktop guide](packaging/desktop/USER.md) and [build instructions](packaging/desktop/BUILD.md).

### Docker Compose

Install Git, Docker, and Docker Compose, then run the following commands.

```bash
git clone https://github.com/Aciv/paper-manager.git
cd paper-manager
docker compose up --build -d
```

Open <http://localhost:5173>. Uploaded files live in `data/uploads/` by default, and the database uses a Docker volume. Run `docker compose down` to stop the services and keep your data.

### Run from source

On Linux or WSL, install [Go](go.mod), Node.js 22+, Python 3.12+, Docker Compose, and Make. Run these commands in Bash from the repository root.

```bash
test -f .env || cp .env.example .env
python3 -m venv .venv
.venv/bin/python -m pip install -r pdf_parser/requirements.txt
npm --prefix web ci
make dev
```

Docker runs PostgreSQL and Redis. The API, parser, and frontend run on the host. Open <http://127.0.0.1:5173>. Press `Ctrl+C` to stop the local processes, then run `make dev-stop` to stop PostgreSQL and Redis.

## MCP setup

Enable MCP on the server and set an access token, then register the server with Codex CLI. For the desktop package, use the address and token shown on the management page.

```bash
codex mcp add papers-manager \
  --url http://127.0.0.1:8090/mcp \
  --bearer-token-env-var PAPERS_MANAGER_MCP_TOKEN
```

Before starting Codex, set `PAPERS_MANAGER_MCP_TOKEN` to the server’s `MCP_TOKEN` value. The client and web app share the same library. If you use an external model, your client may send paper text, page images, and notes to the model provider.

To import local files as shown in the demo, set `MCP_LOCAL_IMPORT_ROOT`. With Docker, also mount the directory containing the PDFs as a read-only volume at that path in the API container, for example `/imports`.

[Server and client configuration](docs/mcp/agent-installation.md) · [MCP tools](docs/mcp/papers-manager-tools.md) · [Agent Skills](agent-skills/README.md)

## Development

[Local development](docs/running.md) · [Architecture](docs/architecture.md) · [Notes and PDF links](docs/reading-note-agent-contract.md) · [Report an issue](https://github.com/Aciv/paper-manager/issues)

## License

[MIT](LICENSE) · [Third-party notices](packaging/desktop/THIRD_PARTY_NOTICES.md)
