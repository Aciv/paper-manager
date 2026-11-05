# 原文目录与分段阅读

原生 PDF 目录保留导航条目、序号及跳转位置。阅读时按需利用同一解析版本的 Markdown
和 Blocks 修复范围，并提供独立的 Markdown 标题索引。不会重写原始文件、数据库目录，
也不会要求旧文档重新进行完整解析。

## 目录边界

- 正文节结束于下一个同级或更高级标题；子节不能超出父节。
- 下一节存在但无法定位，不等于文件结束。不能确定的范围用 -1 表示，不返回伪完整全文。
- References、Bibliography、参考文献和 Appendix/附录标题独立形成边界。
  普通段落中出现相同单词不会触发截断。
- 参考文献默认不属于正文阅读任务；附录可按任务补读，源内容不会被删除。
- 原生目录只包含论文标题时，仍保留该条目，用补充的 Markdown 索引选择具体章节。

`papers_manager_document_structure` / 原有 structure HTTP 接口增加两个可选字段：

- `readingOutline`：从 Markdown 推导的章节及范围，序号属于独立命名空间。
- `readingIndexVersion`：当前推导算法版本。

`outline` 的原生条目及序号不重排，仅修复读取范围；不能混用两个索引的 ordinal。
Base 批量目录仍是持久化导航快照，旧范围不能作为精确阅读依据；实际 section 读取和
单篇 structure 会按需修复。派生缓存最多保存 128 份索引，不保存全文，绑定文档、解析
代次、原结构 fingerprint 和索引算法版本；重新解析或进程重启后按需重建，无启动全库扫描。

## MCP 分段读取

按章节读取推荐使用新增的显式模式：

```json
{
  "document_id": "<uuid>",
  "ordinal": 2,
  "index": "reading",
  "mode": "markdown_chunk",
  "max_bytes": 12288,
  "expected_generation": 7
}
```

工具为 `papers_manager_document_read_section`。`index=source`（缺省）选择原生/既有
outline 序号；`index=reading` 选择 readingOutline 序号。分页参数 `page/page_size`、
`include_ids` 属于 blocks/range 模式，不能和 Markdown chunk 混用。

目录不可用时使用 `papers_manager_document_read_markdown`：

```json
{"document_id":"<uuid>","mode":"chunk","max_bytes":12288}
```

后续调用保留原范围/index，传回 `next_cursor`，直到 `has_more=false`。游标由服务端
生成，不自行构造；它绑定文档、解析代次、范围、索引版本，不能跨论文、跨节复用。
版本变化返回 CONFLICT，应重新定位。`expected_generation` 可额外约束初次读取。

默认正文上限 12 KiB，允许 4–49152 字节；优先按段落切分，超长段落在 UTF-8 字符
边界切分。字节数不是 token 数，也不包含响应元数据。拼接同一范围的片段可以还原原文。
顺序读取保留全文，包括参考文献；它不静默过滤文本。按目录选择正文、附录可减少读取。

返回字段包括：

- `markdown/size_bytes/byte_start/byte_end`：当前正文片段及在完整 Markdown 中的字节范围。
- `has_more/next_cursor`：当前选定范围是否需要续读。
- `range_known`：选定范围是否可确定；未知节返回空片段和诊断，改用补充索引或顺序读取。
- `fragment_complete`：本片段是否正常生成。
- `section_complete`：本次是否已经到达所选章节终点，仅章节读取使用。
- `document_complete`：本次是否已经到达全文终点，仅顺序读取使用。
- `sources`：重叠 Block 的页码、ID、全局 Unicode codepoint 范围及可直接复用的 evidence href。
- `sources_complete/diagnostics`：定位是否完整；最多返回 32 条提示，超过或位置缺失会明确标记。

定位通过批量范围查询生成，不回传重复的 Block 正文。未知页码不猜测；可用矩形由后端
归一化，Agent 无需自行计算。链接表示可定位来源，不保证任何笔记论点正确。

## 兼容及后续工作

已有 read_section 缺省/`mode=markdown` 仍返回完整章节（4 MiB 上限）；blocks/range
模式保留，查询采用修复后的原生章节范围。完整 Markdown 缺省/`mode=full` 仍可显式
读取（16 MiB MCP 上限）。旧调用不会被悄悄截断成首个片段。

不新增数据库迁移、protobuf 字段或环境变量。本阶段没有增加单独的 HTTP 分段路由，
共享 service 已提供分段能力，MCP 为新增调用入口。未知范围依然可能存在，需要按诊断降级。

笔记提交时校验 evidence 及技能全面调整属于后续 Phase 3–4；当前独立 validate 工具
仍然保留，不能宣称写 notes 已自动完成链接检查。
