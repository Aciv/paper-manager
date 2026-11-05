import './browserPolyfills.ts';
import { product } from './product';
import { ChangeEvent, DragEvent as ReactDragEvent, FormEvent, lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ErrorBoundary } from './ErrorBoundary';
import { URLImportJobs } from './URLImportJobs';
import { ImportOptionsEditor } from './ImportOptionsEditor';
import { buildImportOptions, type ImportDrafts } from './importOptions';
import { useURLImportJobs } from './useURLImportJobs';
import { api, Document, DocumentBase, DocumentBatchItemResult, DocumentBatchResult, DocumentPage, DocumentProcessingView, DocumentSearch, DocumentStageStatus, DocumentURLImport, PaperCitation, PaperMetadata, PaperReference, ProcessingSpan, ProcessingSpanStatus } from './api';
import {
  CITATION_STATUS_LABELS,
  citationBadge,
  citationDownloadErrorMessage,
  citationDownloadInFlight,
  citationFilterCounts,
  citationLabel,
  citationMatchesFilter,
  citationMetaLine,
  type CitationFilter,
  type CitationGroup,
} from './citations';
import { ReferenceEditorDialog } from './ReferenceEditorDialog';
import { CitationExportDialog } from './CitationExportDialog';
import { BibliographyExportDialog } from './BibliographyExportDialog';
import type { DoiCitationTarget } from './doiCitation';
import './PaperInfo.css';
import '@fontsource-variable/manrope';
import '@fontsource-variable/noto-sans-sc';
import './styles.css';
import './UploadBasePicker.css';

// Route-level chunks: the console never needs PDF.js, and the citation scanner
// only loads when its dialog is opened.
const PaperLibraryPage = lazy(() => import('./PaperLibraryPage').then((module) => ({ default: module.PaperLibraryPage })));
const CitationProgressDialog = lazy(() => import('./CitationProgressDialog').then((module) => ({ default: module.CitationProgressDialog })));

const acceptedFiles = '.txt,.json,.md,.markdown,.csv,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx';
const maxBatchItems = 20;

// Left-column function menus of the import console.
const CONSOLE_FORM_MENUS = [
  ['upload', '上传'],
  ['url', 'URL 导入'],
  ['base', 'Base'],
] as const;
type ConsoleFormMenu = typeof CONSOLE_FORM_MENUS[number][0];

// Document detail menus; the 阅读 tab is added only for PDFs.
const DETAIL_MENUS = [
  ['overview', '概览'],
  ['edit', '编辑'],
  ['pipeline', '流程'],
  ['citations', '引用'],
] as const;

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function formatDate(value: string) {
  return new Date(value).toLocaleString();
}

const DOCUMENT_STATUS_LABELS: Record<string, string> = {
  available: '可用', uploaded: '已上传', queued: '排队中',
  processing: '处理中', ready: '就绪', failed: '失败', cancelled: '已取消',
  deleting: '删除中', merged: '已合并',
};

function statusLabel(value: string): string {
  return DOCUMENT_STATUS_LABELS[value] ?? value;
}

// The list's dot reflects PDF parsing, not just source availability: green only
// after the markdown stage succeeds. The selected document's live processing
// view is preferred so its row updates during polling.
function documentListStatus(
  item: Document,
  selectedID: string | undefined,
  selectedMarkdown: DocumentStageStatus | undefined,
): { className: string; label: string; title: string } {
  if (item.sourceState !== 'available') {
    return { className: `status-${item.sourceState}`, label: statusLabel(item.sourceState), title: '' };
  }
  const markdown = selectedID === item.id && selectedMarkdown ? selectedMarkdown : item.markdownStatus;
  switch (markdown) {
    case 'queued':
    case 'running':
      return { className: 'status-processing', label: '解析中', title: '正在解析 PDF' };
    case 'failed':
      return { className: 'status-failed', label: '解析失败', title: '解析失败，可在详情中重新解析' };
    case 'cancelled':
      return { className: 'status-cancelled', label: '已取消', title: '解析已取消' };
    case 'skipped':
      return { className: 'status-uploaded', label: '未解析', title: '解析已跳过，只有原始文件' };
    case 'succeeded':
      return { className: 'status-ready', label: '已解析', title: 'Markdown 已就绪，可阅读和写 notes；后台查询可能仍在运行' };
    case 'not_started':
      return { className: 'status-uploaded', label: '待解析', title: '等待解析' };
    default:
      return { className: `status-${item.sourceState}`, label: statusLabel(item.sourceState), title: '' };
  }
}

function referenceDownloadStatusLabel(reference: PaperReference): string {
  if (reference.citedDocumentId) return '已获取文档';
  if (reference.downloadErrorMessage) return `下载失败：${reference.downloadErrorMessage}`;
  if (reference.downloadRequestedAt) return '下载中';
  return '未请求下载';
}

function citationReferenceStatusLabel(value: DocumentStageStatus): string {
  return CITATION_STATUS_LABELS[value] ?? value;
}

function documentLabel(document: Document, paper?: PaperMetadata) {
  if (paper?.title) return paper.title;
  if (document.originalFilename) return document.originalFilename;
  return `未命名文档 · ${document.id.slice(0, 8)}`;
}

function parseTags(value: string) {
  return value.split(',').map((tag) => tag.trim()).filter(Boolean);
}

function batchItemLabel(item: DocumentBatchItemResult) {
  return item.filename || item.url || `第 ${item.index + 1} 项`;
}

function batchStatusLabel(status: DocumentBatchItemResult['status']) {
  const labels: Record<DocumentBatchItemResult['status'], string> = {
    accepted: '已受理', duplicate: '已存在', rejected: '已拒绝', failed: '失败',
  };
  return labels[status];
}

function processingStateLabel(state: ProcessingSpanStatus) {
  const labels: Record<ProcessingSpanStatus, string> = { queued: '排队中', running: '运行中', succeeded: '已完成', failed: '失败', cancelled: '已取消' };
  return labels[state];
}

function stageStateLabel(state: DocumentStageStatus) {
  const labels: Record<DocumentStageStatus, string> = { not_started: '未开始', queued: '排队中', running: '运行中', succeeded: '已完成', failed: '失败', cancelled: '已取消', skipped: '已跳过' };
  return labels[state];
}

type ProcessingStageState = DocumentProcessingView['stageStates'][number];

function stageOutcomeLabel(stage: ProcessingStageState, metadataSource?: PaperMetadata['metadataSource']) {
  if (stage.stage !== 'source_lookup' || stage.status !== 'succeeded') return stageStateLabel(stage.status);
  if (stage.errorCode === 'NO_MATCH') return '未匹配';
  if (metadataSource === 'catalog') return '已匹配';
  return '已完成';
}

function stageOutcomeDetail(stage: ProcessingStageState, metadataSource?: PaperMetadata['metadataSource']) {
  if (stage.stage === 'source_lookup' && stage.status === 'succeeded') {
    if (stage.errorCode === 'NO_MATCH') return `第 ${stage.generation} 代 · 未找到达到匹配阈值的目录记录`;
    if (metadataSource === 'catalog') return `第 ${stage.generation} 代 · 已采用目录元数据`;
  }
  return stage.errorMessage || `第 ${stage.generation} 代`;
}

function stageOutcomeClass(stage: ProcessingStageState) {
  return stage.stage === 'source_lookup' && stage.status === 'succeeded' && stage.errorCode === 'NO_MATCH'
    ? 'no-match'
    : stage.status;
}

function processingKindLabel(kind: string) {
  const labels: Record<string, string> = {
	markdown: '文档解析为 Markdown',
    pipeline: '处理流程',
    recognition: '文档识别',
    metadata_extraction: '元数据提取',
    source_lookup: '源信息查询',
    reference_lookup: '引用查询',
    catalog_source: '源论文查询',
    catalog_reference: '引用论文查询',
    catalog_provider: '论文库提供方查询',
    reference_download: '引用 PDF 获取',
    resolve_pdf_url: '解析 PDF 地址',
    download_pdf: '下载 PDF',
    deduplicate_document: '文档去重',
    enqueue_document_process: '提交文档处理',
  };
  return labels[kind] ?? kind;
}

function isActiveSpan(stage: ProcessingSpan) {
  return stage.status === 'queued' || stage.status === 'running';
}

function App() {
  const [filters, setFilters] = useState<DocumentSearch>({ page: 1 });
  // Right-hand top bar: one search box (title/author/id/doi), a state filter and
  // a Base filter, replacing the old left-column query forms.
  const [toolbarQuery, setToolbarQuery] = useState('');
  const [baseFilterID, setBaseFilterID] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [page, setPage] = useState<DocumentPage>({ items: [], page: 1, pageSize: 10, total: 0 });
  const [selected, setSelected] = useState<Document>();
  const [files, setFiles] = useState<File[]>([]);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [doi, setDoi] = useState('');
  const [title, setTitle] = useState('');
  const [tags, setTags] = useState('');
  const [remoteURL, setRemoteURL] = useState('');
  const [remoteDOI, setRemoteDOI] = useState('');
  const [remoteFilename, setRemoteFilename] = useState('');
  const [importDrafts, setImportDrafts] = useState<ImportDrafts>({});
  const [skipSourceLookup, setSkipSourceLookup] = useState(false);
  const uploadOptionItems = files.map((file) => ({
    key: `file:${file.name}:${file.size}:${file.lastModified}`, label: file.name,
  }));
  const [editOriginalFilename, setEditOriginalFilename] = useState('');
  const [editDoi, setEditDoi] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editTags, setEditTags] = useState('');
  const [paperMetadata, setPaperMetadata] = useState<PaperMetadata>();
  const [processing, setProcessing] = useState<DocumentProcessingView>();
  const [citations, setCitations] = useState<PaperCitation[]>([]);
  const [citedBy, setCitedBy] = useState<PaperCitation[]>([]);
  const [citationsLoading, setCitationsLoading] = useState(false);
  const [citationGroup, setCitationGroup] = useState<CitationGroup>('outgoing');
  const [citationFilter, setCitationFilter] = useState<CitationFilter>('all');
  const [citationActionBusy, setCitationActionBusy] = useState('');
  const [editingCitation, setEditingCitation] = useState<PaperCitation>();
  const [exportCitation, setExportCitation] = useState<DoiCitationTarget>();
  const [exportBibliographyBase, setExportBibliographyBase] = useState<DocumentBase>();
  // Titles/authors for the papers on the other side of a citation edge: the
  // cited document for outgoing rows, the citing document for incoming rows.
  const [citationContext, setCitationContext] = useState<Record<string, { document: Document; metadata?: PaperMetadata }>>({});
  const [citationSourceInfoOpen, setCitationSourceInfoOpen] = useState(false);
  const [citationSourceMetadata, setCitationSourceMetadata] = useState<PaperMetadata>();
  const [citationSourceReference, setCitationSourceReference] = useState<PaperReference>();
  const [citationSourceDocument, setCitationSourceDocument] = useState<Document>();
  const [citationSourceRawReference, setCitationSourceRawReference] = useState('');
  const [citationSourceRawVisible, setCitationSourceRawVisible] = useState(false);
  const [citationSourceLoading, setCitationSourceLoading] = useState(false);
  const [citationSourceError, setCitationSourceError] = useState('');
  const [paperSearchTitle, setPaperSearchTitle] = useState('');
  const [paperSearchAuthor, setPaperSearchAuthor] = useState('');
  const [paperSearchTags, setPaperSearchTags] = useState('');
  const [paperTagMode, setPaperTagMode] = useState<'all' | 'any'>('all');
  const [bases, setBases] = useState<DocumentBase[]>([]);
  const [baseName, setBaseName] = useState('');
  const [baseDescription, setBaseDescription] = useState('');
  const [selectedBaseID, setSelectedBaseID] = useState('');
  const [formBaseIDs, setFormBaseIDs] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [batchResults, setBatchResults] = useState<DocumentBatchItemResult[]>([]);
  const urlImportJobs = useURLImportJobs(() => { void load(filters, baseFilterID, true); });
  const [busy, setBusy] = useState(false);
  // Library-wide reference aggregation, opened from the workspace header.
  const [citationProgressOpen, setCitationProgressOpen] = useState(false);
  // Same collapse behaviour as the reading library: the sidebar folds away to a
  // slim edge handle, and its long import forms stay out of the way.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  // The sidebar's long form stack is grouped into function menus, like the
  // reading library's left column tabs.
  const [formMenu, setFormMenu] = useState<ConsoleFormMenu>('upload');
  // The detail panel is grouped into function menus, same as the left column.
  const [detailMenu, setDetailMenu] = useState<'overview' | 'edit' | 'pipeline' | 'citations'>('overview');
  const processingPollDelay = useRef(2500);
  const processingWatchUntil = useRef(0);
  const processingWatchDocumentID = useRef('');
  const [processingPollRevision, setProcessingPollRevision] = useState(0);
  const citationSourceRequest = useRef(0);
  const citationContextRequest = useRef(0);

  const pageCount = Math.max(1, Math.ceil(page.total / page.pageSize));
  const hasPreviousPage = page.page > 1;
  const hasNextPage = page.page < pageCount;
  const stageStates = processing?.stageStates ?? [];
  const stageState = (stage: string) => stageStates.find((item) => item.stage === stage);
  const pipelineActive = stageStates.some((stage) => stage.status === 'queued' || stage.status === 'running');
  const extractionActive = ['queued', 'running'].includes(stageState('metadata_extraction')?.status ?? 'not_started');
  const sourceCatalogActive = ['queued', 'running'].includes(stageState('source_lookup')?.status ?? 'not_started');
  const referenceCatalogActive = ['queued', 'running'].includes(stageState('reference_lookup')?.status ?? 'not_started');
  const markdownState = stageState('markdown');
	const documentStatus = processing?.sourceState === 'deleting' ? 'deleting' : processing?.sourceState === 'merged' ? 'merged' : markdownState?.status === 'succeeded' ? 'ready' : pipelineActive ? 'processing' : markdownState?.status === 'failed' ? 'failed' : markdownState?.status === 'cancelled' ? 'cancelled' : selected?.sourceState ?? 'available';
  // Refresh the visible page quietly while any row is still parsing, so its
  // dot changes without the user pressing 刷新. Non-selected rows are not
  // covered by the selected document's processing poll.
  const listMarkdownActive = page.items.some((item) => {
    const status = item.id === selected?.id && markdownState ? markdownState.status : item.markdownStatus;
    return status === 'queued' || status === 'running';
  });
  const remoteURLs = useMemo(() => remoteURL.split(/\r?\n/).map((value) => value.trim()).filter(Boolean), [remoteURL]);
  const citationCounts = useMemo(() => citationFilterCounts(citations), [citations]);
  const visibleCitations = useMemo(
    () => citations.filter((citation) => citationMatchesFilter(citation, citationFilter)),
    [citations, citationFilter],
  );

  function applyProcessingView(view: DocumentProcessingView) {
	setProcessing(view);
	setSelected((prev) => (prev ? { ...prev, sourceState: view.sourceState } : prev));
  }

  function openCitationSourceInfo(documentID: string | undefined, rawReference: string, reference?: PaperReference) {
    const requestID = citationSourceRequest.current + 1;
    citationSourceRequest.current = requestID;
    setCitationSourceInfoOpen(true);
    setCitationSourceMetadata(undefined);
    setCitationSourceReference(reference);
    setCitationSourceDocument(undefined);
    setCitationSourceError('');
    setCitationSourceRawReference(rawReference.trim());
    setCitationSourceRawVisible(false);
    if (!documentID) {
      setCitationSourceLoading(false);
      return;
    }
    setCitationSourceLoading(true);

    void Promise.allSettled([
      api.getPaperMetadata(documentID),
      api.searchDocuments({ id: documentID, page: 1 }),
    ]).then(([metadataResult, documentResult]) => {
      if (citationSourceRequest.current !== requestID) return;
      if (metadataResult.status === 'fulfilled') {
        setCitationSourceMetadata(metadataResult.value.paperMetadata);
      } else if (!reference) {
        setCitationSourceError(metadataResult.reason instanceof Error ? metadataResult.reason.message : '无法读取引用的提取信息。');
      }
      if (documentResult.status === 'fulfilled') {
        setCitationSourceDocument(documentResult.value.items[0]);
      }
    }).finally(() => {
      if (citationSourceRequest.current === requestID) setCitationSourceLoading(false);
    });
  }

  function watchQueuedProcessing(documentID: string) {
    processingPollDelay.current = 2500;
    processingWatchUntil.current = Date.now() + 30_000;
    processingWatchDocumentID.current = documentID;
    setProcessingPollRevision((value) => value + 1);
  }

  async function load(nextFilters = filters, baseID = baseFilterID, silent = false) {
    if (!silent) setBusy(true);
    try {
      // A selected Base scopes the list to its members (same API the reading
      // library uses); otherwise it is a plain document search.
      const result = baseID
        ? await api.listDocumentBaseDocuments(baseID, nextFilters.page ?? 1, nextFilters.sourceState === 'available')
        : await api.searchDocuments(nextFilters);
      setFilters({ ...nextFilters, page: result.page });
      setPage(result);
      setSelected((current) => result.items.find((item) => item.id === current?.id) ?? current);
      if (!silent) setMessage(`已加载第 ${result.page} 页，共 ${result.total} 个文档。`);
    } catch (error) {
      if (!silent) setMessage(error instanceof Error ? `查询失败：${error.message}` : '查询失败。');
    } finally {
      if (!silent) setBusy(false);
    }
  }

  async function loadBases() {
    try {
      const result = await api.listDocumentBases();
      setBases(result.items);
      setSelectedBaseID((current) => result.items.some((base) => base.id === current) ? current : (result.items[0]?.id ?? ''));
    } catch (error) {
      setMessage(error instanceof Error ? `加载文档 Base 失败：${error.message}` : '加载文档 Base 失败。');
    }
  }

  useEffect(() => { void load({ page: 1 }); void loadBases(); }, []);

  useEffect(() => {
    if (!listMarkdownActive || busy) return;
    const timer = window.setTimeout(() => {
      void load({ ...filters, page: page.page }, baseFilterID, true);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [listMarkdownActive, page.items, page.page, busy]);

  useEffect(() => {
    const contextRequestID = citationContextRequest.current + 1;
    citationContextRequest.current = contextRequestID;
    setEditOriginalFilename(selected?.originalFilename ?? '');
    setEditDoi(selected?.doi ?? '');
    setPaperMetadata(undefined);
    setProcessing(undefined);
    setCitations([]);
    setCitedBy([]);
    setCitationContext({});
    setCitationGroup('outgoing');
    setCitationFilter('all');
    setEditingCitation(undefined);
    setCitationsLoading(Boolean(selected));
    processingPollDelay.current = 2500;
    if (!selected) {
      setEditTitle('');
      setEditTags('');
      return;
    }
    void api.getPaperMetadata(selected.id).then(({ paperMetadata: metadata }) => {
      setPaperMetadata(metadata);
      setEditTitle(metadata.title ?? '');
      setEditTags(metadata.tags.join(', '));
    }).catch((error) => setMessage(error instanceof Error ? `加载论文信息失败：${error.message}` : '加载论文信息失败。'));
    void Promise.all([
      api.getDocumentProcessing(selected.id),
      api.listPaperCitations(selected.id),
      api.listPaperCitedBy(selected.id),
    ]).then(([{ processing: view }, { items: outgoing }, { items: incoming }]) => {
      if (citationContextRequest.current !== contextRequestID) return;
      applyProcessingView(view);
      setCitations(outgoing);
      setCitedBy(incoming);
      // Cards show the paper on the other side of each edge. One bounded batch
      // read replaces per-row metadata requests; failures fall back to the
      // citation row's own extracted fields.
      const peerIDs = Array.from(new Set([
        ...incoming.map((citation) => citation.citingDocumentId),
        ...outgoing.map((citation) => citation.citedDocumentId).filter((id): id is string => Boolean(id)),
      ]));
      if (peerIDs.length === 0) return;
      void api.getDocumentProjections(peerIDs, true, false).then((projections) => {
        if (citationContextRequest.current !== contextRequestID) return;
        setCitationContext(Object.fromEntries(
          projections.map((projection) => [projection.document.id, projection]),
        ));
      }).catch(() => {
        // Titles fall back to the citation row.
      });
    }).catch((error) => {
      if (citationContextRequest.current === contextRequestID) {
        setMessage(error instanceof Error ? `加载论文任务或引用失败：${error.message}` : '加载论文任务或引用失败。');
      }
    }).finally(() => {
      if (citationContextRequest.current === contextRequestID) setCitationsLoading(false);
    });
  }, [selected?.id]);

  // Reference PDF acquisition is asynchronous. Poll only while a request is
  // pending so the card updates to 库内 or exposes the terminal failure.
  useEffect(() => {
    if (!selected?.id) return;
    if (!citations.some((citation) => citationDownloadInFlight(citation))) return;
    let active = true;
    let timer = 0;
    const poll = () => {
      void api.listPaperCitations(selected.id)
        .then(({ items: refreshed }) => { if (active) setCitations(refreshed); })
        .catch(() => {
          // Keep the current list; finally schedules another attempt.
        })
        .finally(() => {
          if (active) timer = window.setTimeout(poll, 8000);
        });
    };
    timer = window.setTimeout(poll, 8000);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [citations, selected?.id]);

  useEffect(() => {
    const hasActive = processing?.stageStates.some((stage) => stage.status === 'queued' || stage.status === 'running');
    const watchingQueuedTask = selected?.id === processingWatchDocumentID.current && Date.now() < processingWatchUntil.current;
    if (!selected || (!hasActive && !watchingQueuedTask)) return;
    const visible = document.visibilityState === 'visible';
    const delay = visible ? processingPollDelay.current : Math.max(processingPollDelay.current, 8000);
    const timer = window.setTimeout(() => {
      void api.getDocumentProcessing(selected.id).then(({ processing: view }) => {
        processingPollDelay.current = Math.min(
          visible ? processingPollDelay.current * 1.5 : processingPollDelay.current * 2,
          visible ? 15000 : 60000,
        );
        applyProcessingView(view);
      }).catch(() => {
        processingPollDelay.current = Math.min(processingPollDelay.current * 2, visible ? 15000 : 60000);
        setProcessingPollRevision((value) => value + 1);
      });
    }, delay);
    return () => window.clearTimeout(timer);
  }, [selected?.id, processing?.stageStates, processingPollRevision]);

  // Poll document list while a source deletion is in progress. Per-stage
  // progress is refreshed from the selected document's processing projection.
  useEffect(() => {
	const hasActive = page.items.some((item) => item.sourceState === 'deleting');
    if (!hasActive) return;
    const timer = window.setTimeout(() => {
      api.searchDocuments(filters)
        .then((result) => {
          setPage(result);
          setSelected((current) => result.items.find((item) => item.id === current?.id) ?? current);
        })
        .catch(() => {});
    }, 10000);
    return () => window.clearTimeout(timer);
  }, [page.items, filters]);

  async function searchPaperMetadata(title: string) {
    setBusy(true);
    try {
      const result = await api.searchPaperMetadata({ title: title.trim(), author: paperSearchAuthor.trim(), tags: parseTags(paperSearchTags), tagMode: paperTagMode, page: 1 });
      const documents = (await Promise.all(result.items.map(async (item) => {
        const page = await api.searchDocuments({ id: item.documentId, page: 1 });
        return page.items[0];
      }))).filter((item): item is Document => Boolean(item));
      setPage({ items: documents, page: result.page, pageSize: result.pageSize, total: result.total });
      const first = documents[0];
      setSelected(first);
      setPaperMetadata(first ? result.items.find((item) => item.documentId === first.id) : undefined);
      setMessage(`论文检索完成：共 ${result.total} 条匹配。`);
    } catch (error) {
      setMessage(error instanceof Error ? `论文检索失败：${error.message}` : '论文检索失败。');
    } finally {
      setBusy(false);
    }
  }

  function discardImportDrafts(keys: string[]) {
    const removed = new Set(keys);
    setImportDrafts((current) => Object.fromEntries(
      Object.entries(current).filter(([key]) => !removed.has(key)),
    ));
  }

  // The toolbar search box routes to the exact lookup when the input is an ID or
  // a DOI, and to paper-metadata search otherwise.
  async function runToolbarSearch() {
    const query = toolbarQuery.trim();
    const sourceState = filters.sourceState;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(query)) {
      await load({ page: 1, id: query.toLowerCase(), sourceState }, baseFilterID);
      return;
    }
    if (/^10\.\d{4,9}\/\S+$/i.test(query)) {
      await load({ page: 1, doi: query, sourceState }, baseFilterID);
      return;
    }
    if (query || paperSearchAuthor.trim() || parseTags(paperSearchTags).length > 0) {
      await searchPaperMetadata(query);
      return;
    }
    await load({ page: 1, sourceState }, baseFilterID);
  }

  function resetToolbar() {
    setToolbarQuery('');
    setBaseFilterID('');
    setFilters({ page: 1 });
    void load({ page: 1 }, '');
  }

  async function submitUpload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (files.length === 0) {
      setMessage('请先选择文件。');
      return;
    }
    if (files.length > maxBatchItems) {
      setMessage(`一次最多上传 ${maxBatchItems} 个文件。`);
      return;
    }
    setBusy(true);
    setBatchResults([]);
    if (files.length > 1) {
      setMessage(`正在批量上传 ${files.length} 个文件…`);
      try {
        const options = buildImportOptions(uploadOptionItems.map((item) => item.key), importDrafts, skipSourceLookup);
        const result = await api.uploadBatch(files, options);
        const selectedUploadBases = bases.filter((base) => formBaseIDs.includes(base.id));
        const baseNote = await attachBatchDocumentsToBases(result, selectedUploadBases);
        await presentBatchResult(result, '文件批量上传', baseNote);
        discardImportDrafts(result.items.filter((item) =>
          ['accepted', 'duplicate'].includes(item.status) && item.importMetadata?.status !== 'failed',
        ).map((item) => uploadOptionItems[item.index].key));
        setFiles([]);
        setFormBaseIDs([]);
        const input = window.document.getElementById('document-file') as HTMLInputElement | null;
        if (input) input.value = '';
      } catch (error) {
        setMessage(error instanceof Error ? `批量上传失败：${error.message}` : '批量上传失败。');
      } finally {
        setBusy(false);
      }
      return;
    }
    const file = files[0];
    setMessage(`正在上传 ${file.name}…`);
    try {
      const [options] = buildImportOptions(uploadOptionItems.map((item) => item.key), importDrafts, skipSourceLookup);
      options.metadata = {
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(parseTags(tags).length ? { tags: parseTags(tags) } : {}),
        ...options.metadata,
      };
      const { document: uploadedDocument } = await api.upload(file, doi.trim(), options);
      watchQueuedProcessing(uploadedDocument.id);
      if (uploadedDocument.importMetadata?.status !== 'failed') discardImportDrafts(uploadOptionItems.map((item) => item.key));
      let uploadedPaper: PaperMetadata | undefined;
      if (uploadedDocument.importMetadata?.status === 'applied') {
        try { ({ paperMetadata: uploadedPaper } = await api.getPaperMetadata(uploadedDocument.id)); } catch { /* Refresh later. */ }
      }
      const selectedUploadBases = bases.filter((base) => formBaseIDs.includes(base.id));
      const baseAttachmentFailures = await attachDocumentToBases(uploadedDocument, selectedUploadBases);
      setSelected(uploadedDocument);
      setPaperMetadata(uploadedPaper);
      setFiles([]);
      setDoi('');
      setTitle('');
      setTags('');
      setFormBaseIDs([]);
      const input = window.document.getElementById('document-file') as HTMLInputElement | null;
      if (input) input.value = '';
      await load({ page: 1 });
      const baseSummary = baseAttachmentSummary(selectedUploadBases, baseAttachmentFailures);
      const metadataNote = uploadedDocument.importMetadata?.status === 'failed'
        ? ' 源信息写入失败，文件已保存；可在详情中补充。' : '';
      setMessage((baseSummary
        ? `上传成功：${documentLabel(uploadedDocument, uploadedPaper)}${baseSummary}。`
        : `上传成功：${documentLabel(uploadedDocument, uploadedPaper)}（${uploadedDocument.id}）。`) + metadataNote);
    } catch (error) {
      setMessage(error instanceof Error ? `上传失败：${error.message}` : '上传失败。');
    } finally {
      setBusy(false);
    }
  }

  async function submitRemoteImport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (remoteURLs.length === 0) {
      setMessage('请输入可下载的 PDF、arXiv 或 DOI URL。');
      return;
    }
    if (remoteURLs.length > maxBatchItems) {
      setMessage(`一次最多导入 ${maxBatchItems} 个 URL。`);
      return;
    }
    setBusy(true);
    setMessage('正在提交后台导入任务…');
    try {
      const options = buildImportOptions(remoteURLs.map((url) => `url:${url}`), importDrafts, skipSourceLookup);
      const commands: DocumentURLImport[] = remoteURLs.map((url, index) => ({
        ...options[index],
        url,
        doi: remoteURLs.length === 1 ? remoteDOI.trim() || undefined : undefined,
        filename: remoteURLs.length === 1 ? remoteFilename.trim() || undefined : undefined,
      }));
      const task = await urlImportJobs.enqueue(commands, formBaseIDs);
      if (task) {
        discardImportDrafts(remoteURLs.map((url) => `url:${url}`));
        setRemoteURL('');
        setRemoteDOI('');
        setRemoteFilename('');
        setFormBaseIDs([]);
        setMessage('已提交后台导入，可继续操作；下方任务显示下载、入库和 Base 归档结果。');
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '提交未确认，请查看下方任务。');
    } finally { setBusy(false); }
  }

  async function deleteSelected() {
    if (!selected || !window.confirm(`删除“${documentLabel(selected, paperMetadata)}”？此操作会删除原始文件和关联数据。`)) return;
    setBusy(true);
    try {
      await api.deleteDocument(selected.id);
      setMessage(`已删除：${documentLabel(selected, paperMetadata)}。`);
      setSelected(undefined);
      await load({ ...filters, page: page.items.length === 1 && page.page > 1 ? page.page - 1 : page.page });
    } catch (error) {
      setMessage(error instanceof Error ? `删除失败：${error.message}` : '删除失败。');
    } finally {
      setBusy(false);
    }
  }

  async function deleteAllDocuments() {
    setBusy(true);
    try {
      const firstPage = await api.searchDocuments({ page: 1 });
      if (firstPage.total === 0) {
        setMessage('当前没有可删除的论文。');
        return;
      }

      const confirmation = window.prompt(
        `即将永久删除全部 ${firstPage.total} 篇论文、原始文件及关联数据。文档 Base 会保留。\n请输入“删除全部论文”继续：`,
      );
      if (confirmation !== '删除全部论文') {
        setMessage('已取消删除全部论文。');
        return;
      }

      // Capture a stable ID snapshot before deleting. Fetching and deleting
      // page-by-page at the same time would shrink pagination and skip rows.
      const documents = [...firstPage.items];
      const pageCount = Math.ceil(firstPage.total / firstPage.pageSize);
      for (let pageNumber = 2; pageNumber <= pageCount; pageNumber += 1) {
        const nextPage = await api.searchDocuments({ page: pageNumber });
        documents.push(...nextPage.items);
      }

      const uniqueDocuments = Array.from(new Map(documents.map((document) => [document.id, document])).values());
      const failures: string[] = [];
      let deleted = 0;
      setSelected(undefined);
      setPaperMetadata(undefined);

      for (const document of uniqueDocuments) {
        setMessage(`正在删除全部论文：${deleted + failures.length + 1} / ${uniqueDocuments.length}…`);
        try {
          await api.deleteDocument(document.id);
          deleted += 1;
        } catch (error) {
          const reason = error instanceof Error ? error.message : '未知错误';
          failures.push(`${document.originalFilename}（${reason}）`);
        }
      }

      await load({ page: 1 });
      if (failures.length > 0) {
        const preview = failures.slice(0, 3).join('；');
        const remainder = failures.length > 3 ? `；另有 ${failures.length - 3} 篇` : '';
        setMessage(`删除全部论文完成：成功 ${deleted} 篇，失败 ${failures.length} 篇。${preview}${remainder}`);
      } else {
        setMessage(`已删除全部 ${deleted} 篇论文。`);
      }
    } catch (error) {
      setMessage(error instanceof Error ? `删除全部论文失败：${error.message}` : '删除全部论文失败。');
    } finally {
      setBusy(false);
    }
  }

  async function cancelSelected() {
    if (!selected || !window.confirm(`取消“${documentLabel(selected, paperMetadata)}”的解析任务？`)) return;
    setBusy(true);
    try {
      const { document: cancelled } = await api.cancelDocument(selected.id);
      setSelected(cancelled);
      setMessage(`已取消解析：${documentLabel(cancelled, paperMetadata)}。`);
      await load(filters);
    } catch (error) {
      setMessage(error instanceof Error ? `取消失败：${error.message}` : '取消失败。');
    } finally {
      setBusy(false);
    }
  }

  async function retrySelected() {
    if (!selected || !window.confirm(`重新开始“${documentLabel(selected, paperMetadata)}”的解析？`)) return;
    setBusy(true);
    watchQueuedProcessing(selected.id);
    try {
      const { document: queued } = await api.retryDocument(selected.id);
      setSelected(queued);
      setMessage(`已提交重新解析：${documentLabel(queued, paperMetadata)}。`);
      await load(filters);
    } catch (error) {
      setMessage(error instanceof Error ? `重新解析失败：${error.message}` : '重新解析失败。');
    } finally {
      setBusy(false);
    }
  }

  async function submitMetadataUpdate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    setBusy(true);
    try {
      const documentChanged = editOriginalFilename !== selected.originalFilename || editDoi !== (selected.doi ?? '');
      const paperChanged = editTitle !== (paperMetadata?.title ?? '') || editTags !== (paperMetadata?.tags.join(', ') ?? '');
      const { document: updated } = documentChanged
        ? await api.updateDocument(selected.id, { originalFilename: editOriginalFilename, doi: editDoi })
        : { document: selected };
      let updatedPaper = paperMetadata;
      if (paperChanged) {
        ({ paperMetadata: updatedPaper } = await api.updatePaperMetadata(selected.id, { title: editTitle, tags: parseTags(editTags) }));
      }
      setSelected(updated);
      setPaperMetadata(updatedPaper);
      setMessage(`文档信息已更新：${documentLabel(updated, updatedPaper)}。`);
      await load(filters);
    } catch (error) {
      setMessage(error instanceof Error ? `更新失败：${error.message}` : '更新失败。');
    } finally {
      setBusy(false);
    }
  }

  async function runPaperControl(
    operation: (documentID: string) => Promise<{ accepted: boolean }>,
    successMessage: string,
  ) {
    if (!selected) return;
    setBusy(true);
    watchQueuedProcessing(selected.id);
    try {
      await operation(selected.id);
      const { processing: view } = await api.getDocumentProcessing(selected.id);
      applyProcessingView(view);
      setMessage(successMessage);
    } catch (error) {
      setMessage(error instanceof Error ? `论文任务操作失败：${error.message}` : '论文任务操作失败。');
    } finally {
      setBusy(false);
    }
  }

  async function downloadReferencePDF(referenceID: string) {
    setCitationActionBusy(referenceID);
    try {
      await api.downloadReferencePDF(referenceID);
      setMessage('已提交该引用的 PDF 下载。');
      if (selected) {
        const { items } = await api.listPaperCitations(selected.id);
        setCitations(items);
      }
    } catch (error) {
      setMessage(citationDownloadErrorMessage(error));
    } finally {
      setCitationActionBusy('');
    }
  }

  async function rematchReference(referenceID: string) {
    setCitationActionBusy(referenceID);
    try {
      const { linked } = await api.rematchPaperReference(referenceID);
      setMessage(linked ? '已重新匹配到库内文档。' : '库内仍没有匹配的文档。');
      if (selected) {
        const { items } = await api.listPaperCitations(selected.id);
        setCitations(items);
      }
    } catch (error) {
      setMessage(error instanceof Error ? `重新匹配引用失败：${error.message}` : '重新匹配引用失败。');
    } finally {
      setCitationActionBusy('');
    }
  }

  async function deleteCitation(citation: PaperCitation) {
    const label = citation.title?.trim() || citationLabel(citation, 0);
    if (!window.confirm(`删除这条引用？\n\n${label}\n\n不会删除任何已关联的论文文件。`)) return;
    setCitationActionBusy(citation.referenceId);
    try {
      await api.deletePaperReference(citation.referenceId);
      setCitations((current) => current.filter((item) => item.referenceId !== citation.referenceId));
      setMessage('引用已删除。');
    } catch (error) {
      setMessage(error instanceof Error ? `删除引用失败：${error.message}` : '删除引用失败。');
    } finally {
      setCitationActionBusy('');
    }
  }

  async function openCitationDocument(documentID: string) {
    const inPage = page.items.find((item) => item.id === documentID);
    if (inPage) {
      setSelected(inPage);
      setDetailMenu('overview');
      return;
    }
    try {
      const found = await api.searchDocuments({ id: documentID, page: 1 });
      const documentItem = found.items.find((item) => item.id === documentID);
      if (documentItem) {
        setSelected(documentItem);
        setDetailMenu('overview');
      } else {
        setMessage('该论文不在当前论文库中。');
      }
    } catch (error) {
      setMessage(error instanceof Error ? `打开关联论文失败：${error.message}` : '打开关联论文失败。');
    }
  }

  async function cancelPaperInfo() {
    if (!selected || !window.confirm('取消当前引用论文查询任务？已解析文档、元数据提取和源论文查询不会被删除。')) return;
    setBusy(true);
    try {
      await api.cancelPaperInfo(selected.id);
      const { processing: view } = await api.getDocumentProcessing(selected.id);
      applyProcessingView(view);
      setMessage('已取消论文信息处理。');
    } catch (error) {
      setMessage(error instanceof Error ? `取消论文任务失败：${error.message}` : '取消论文任务失败。');
    } finally {
      setBusy(false);
    }
  }

  async function submitBaseCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!baseName.trim()) {
      setMessage('请输入文档 Base 名称。');
      return;
    }
    setBusy(true);
    try {
      const { documentBase } = await api.createDocumentBase({ name: baseName.trim(), description: baseDescription.trim() });
      setBaseName('');
      setBaseDescription('');
      setSelectedBaseID(documentBase.id);
      await loadBases();
      setMessage(`已创建文档 Base：${documentBase.name}。`);
    } catch (error) {
      setMessage(error instanceof Error ? `创建文档 Base 失败：${error.message}` : '创建文档 Base 失败。');
    } finally {
      setBusy(false);
    }
  }

  async function addSelectedToBase() {
    if (!selected || !selectedBaseID) {
      setMessage('请先选择文档和文档 Base。');
      return;
    }
    setBusy(true);
    try {
      await api.addDocumentToBase(selectedBaseID, selected.id);
      const base = bases.find((item) => item.id === selectedBaseID);
      setMessage(`已将“${documentLabel(selected, paperMetadata)}”加入 Base：${base?.name ?? selectedBaseID}。`);
    } catch (error) {
      setMessage(error instanceof Error ? `加入文档 Base 失败：${error.message}` : '加入文档 Base 失败。');
    } finally {
      setBusy(false);
    }
  }

  // Shared by the file picker and drag-and-drop; a multi-file batch can't carry
  // per-file metadata, so those fields reset. Base selection is batch-wide and
  // remains available for every accepted or already-existing document.
  function applySelectedFiles(selectedFiles: File[]) {
    setFiles(selectedFiles);
    if (selectedFiles.length > 1) {
      setDoi('');
      setTitle('');
      setTags('');
    }
  }

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    applySelectedFiles(Array.from(event.target.files ?? []));
  }

  function onFilesDropped(event: ReactDragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setDraggingFiles(false);
    if (busy) return;
    applySelectedFiles(Array.from(event.dataTransfer.files ?? []));
  }

  function onRemoteURLsChange(event: ChangeEvent<HTMLTextAreaElement>) {
    const value = event.target.value;
    setRemoteURL(value);
    if (value.split(/\r?\n/).filter((item) => item.trim()).length > 1) {
      setRemoteDOI('');
      setRemoteFilename('');
    }
  }

  async function attachDocumentToBases(document: Document, selectedBases: DocumentBase[]): Promise<string[]> {
    const failures: string[] = [];
    for (const base of selectedBases) {
      try {
        await api.addDocumentToBase(base.id, document.id);
      } catch (error) {
        const reason = error instanceof Error ? error.message : '未知错误';
        failures.push(`${base.name}（${reason}）`);
      }
    }
    return failures;
  }

  function baseAttachmentSummary(selectedBases: DocumentBase[], failures: string[]): string {
    if (failures.length > 0) {
      return `；已加入 ${selectedBases.length - failures.length}/${selectedBases.length} 个 Base，失败：${failures.join('；')}`;
    }
    if (selectedBases.length > 0) return `；已加入 ${selectedBases.length} 个 Base`;
    return '';
  }

  async function attachBatchDocumentsToBases(result: DocumentBatchResult, selectedBases: DocumentBase[]): Promise<string> {
    if (selectedBases.length === 0) return '';
    const documents = new Map<string, Document>();
    for (const item of result.items) {
      if (item.document && (item.status === 'accepted' || item.status === 'duplicate')) {
        documents.set(item.document.id, item.document);
      }
    }
    if (documents.size === 0) return '；没有可加入 Base 的文档';

    const assignments = [...documents.values()].flatMap(document => selectedBases.map(base => ({ document, base })));
    const failures: string[] = [];
    await Promise.all(assignments.map(async ({ document, base }) => {
      try {
        await api.addDocumentToBase(base.id, document.id);
      } catch (error) {
        const reason = error instanceof Error ? error.message : '未知错误';
        failures.push(`${document.originalFilename} → ${base.name}（${reason}）`);
      }
    }));
    const succeeded = assignments.length - failures.length;
    if (failures.length === 0) {
      return `；已将 ${documents.size} 个文档加入 ${selectedBases.length} 个 Base`;
    }
    return `；Base 归档成功 ${succeeded}/${assignments.length}，失败：${failures.join('；')}`;
  }

  async function presentBatchResult(result: DocumentBatchResult, operation: string, suffix = '') {
    setBatchResults(result.items);
    const accepted = result.items.filter((item) => item.status === 'accepted' && item.document);
    const firstAccepted = accepted[0];
    const firstDocument = firstAccepted?.document ?? result.items.find((item) => item.document)?.document;
    if (firstDocument) {
      setSelected(firstDocument);
      if (firstAccepted?.document && firstAccepted.processingQueued !== false) {
        watchQueuedProcessing(firstAccepted.document.id);
      }
    }
    await load({ page: 1 });
    const counts = result.items.reduce<Record<DocumentBatchItemResult['status'], number>>(
      (current, item) => ({ ...current, [item.status]: current[item.status] + 1 }),
      { accepted: 0, duplicate: 0, rejected: 0, failed: 0 },
    );
    const metadataFailures = result.items.filter((item) => item.importMetadata?.status === 'failed').length;
    const metadataNote = metadataFailures ? `；源信息写入失败 ${metadataFailures} 项（文件已保存）` : '';
    const stopped = result.stopped ? `；已安全停止：${result.error ?? '重复检测暂不可用'}` : '';
    setMessage(`${operation}完成：受理 ${counts.accepted}，已存在 ${counts.duplicate}，拒绝 ${counts.rejected}，失败 ${counts.failed}${metadataNote}${stopped}${suffix}。`);
  }

  function toggleFormBase(baseID: string) {
    setFormBaseIDs((current) => current.includes(baseID)
      ? current.filter((id) => id !== baseID)
      : [...current, baseID]);
  }

  function renderBasePicker() {
    return (
      <div className="base-picker">
        <span className="base-picker-label">加入 Document Base（可多选）</span>
        {bases.length === 0
          ? <p className="hint">暂无可选 Base；可先在 Base 菜单里创建。</p>
          : <div className="base-chips">
            {bases.map((base) => {
              const selected = formBaseIDs.includes(base.id);
              return <button className={`base-chip${selected ? ' active' : ''}`} type="button" key={base.id}
                aria-pressed={selected} disabled={busy} onClick={() => toggleFormBase(base.id)}>{base.name}</button>;
            })}
          </div>}
      </div>
    );
  }

  // Reading happens in the library page, not inline: open it in a new tab and
  // carry the selected paper (and the active Base filter) over in the hash.
  function openInLibrary() {
    if (!selected) return;
    const params = new URLSearchParams({ doc: selected.id });
    if (baseFilterID) params.set('base', baseFilterID);
    window.open(`${window.location.origin}${window.location.pathname}#/library?${params.toString()}`, '_blank', 'noopener');
  }

	const selectedDescription = useMemo(() => {
	if (!selected) return '选择左侧列表中的文档，可查看标题、DOI、状态及删除操作。';
	if (markdownState?.errorMessage) return markdownState.errorMessage;
	if (selected.contentType === 'application/pdf' && documentStatus === 'ready') return '点「阅读 ↗」可在论文阅读库中打开这篇论文。';
	if (selected.contentType === 'application/pdf') return 'PDF 解析完成后即可在论文阅读库中打开阅读。';
	return '该文件可管理和解析；仅 PDF 支持在阅读库中预览。';
	}, [selected, markdownState?.errorMessage, documentStatus]);

  return <main className={`document-console${sidebarCollapsed ? ' sidebar-collapsed' : ''}`}>
    <aside className={`document-sidebar${sidebarCollapsed ? ' collapsed' : ''}`}>
      {!sidebarCollapsed && <>
      <div className="console-sidebar-head">
        <div className="brand"><p className="eyebrow">{product.display_name} · {product.version}</p><h1>论文管理端</h1><a className="library-back-link" href="#/library" target="_blank" rel="noreferrer">打开论文阅读库</a></div>
        <button className="console-collapse" type="button" onClick={() => setSidebarCollapsed(true)} aria-expanded="true" aria-controls="console-sidebar" title="收起左栏">«</button>
      </div>

      <nav className="console-menu" role="tablist" aria-label="左栏功能菜单">
        {CONSOLE_FORM_MENUS.map(([key, label]) => (
          <button className={formMenu === key ? 'active' : ''} type="button" role="tab" aria-selected={formMenu === key} key={key} onClick={() => setFormMenu(key)}>{label}</button>
        ))}
      </nav>

      {formMenu === 'upload' && <form className="upload-form" onSubmit={submitUpload}>
        <label className={`upload-dropzone${draggingFiles ? ' dragging' : ''}`} htmlFor="document-file"
          onDragOver={(event) => { event.preventDefault(); if (!busy) setDraggingFiles(true); }}
          onDragLeave={() => setDraggingFiles(false)}
          onDrop={onFilesDropped}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 16V5.5m0 0L8 9.5m4-4 4 4" />
            <path d="M4.5 15.5v2A1.5 1.5 0 0 0 6 19h12a1.5 1.5 0 0 0 1.5-1.5v-2" />
          </svg>
          <strong>拖拽文件到这里，或点击选择</strong>
          <span>可多选 · PDF、Word、Excel、PowerPoint、Markdown、TXT 等</span>
          <input id="document-file" className="upload-file-input" type="file" accept={acceptedFiles} multiple onChange={onFileChange} disabled={busy} />
        </label>
        {files.length > 0 && <ul className="upload-file-list">
          {files.map((file, index) => <li key={`${file.name}-${file.size}-${index}`}>
            <span className="upload-file-name" title={file.name}>{file.name}</span>
            <span className="upload-file-size">{formatBytes(file.size)}</span>
            <button type="button" title="移除文件" aria-label={`移除 ${file.name}`}
              onClick={() => applySelectedFiles(files.filter((_, position) => position !== index))}>×</button>
          </li>)}
        </ul>}
        <label htmlFor="document-doi">DOI（可选）</label>
        <input id="document-doi" value={doi} maxLength={255} onChange={(event) => setDoi(event.target.value)} placeholder="10.1000/example" disabled={busy || files.length > 1} />
        <label htmlFor="document-title">论文正式标题（可选）</label>
        <input id="document-title" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="未填写时使用原始文件名" disabled={busy || files.length > 1} />
        <label htmlFor="document-tags">学科标签（可选）</label>
        <input id="document-tags" value={tags} onChange={(event) => setTags(event.target.value)} placeholder="computer science, graphics" disabled={busy || files.length > 1} />
        <ImportOptionsEditor items={uploadOptionItems} drafts={importDrafts} onChange={setImportDrafts}
          skip={skipSourceLookup} onSkip={setSkipSourceLookup} disabled={busy} />
        {renderBasePicker()}
        <button className="primary" type="submit" disabled={busy || files.length === 0}>{files.length > 1 ? `批量上传 ${files.length} 个文件` : '上传并创建记录'}</button>
        <p className="hint" title="支持 TXT、JSON、Markdown、CSV、PDF、Word、Excel 与 PowerPoint；单文件可设置 DOI、标题和标签，所选 Base 会应用到本次上传的全部文档。">支持 PDF / Office / Markdown / TXT 等；所选 Base 会应用到全部上传文件。</p>
      </form>}

      {formMenu === 'url' && <form className="upload-form" onSubmit={submitRemoteImport}>
        <h2>从 URL 导入 PDF</h2>
        <div className="field-row">
          <label htmlFor="remote-url">PDF、arXiv 或 DOI URL（每行一个）</label>
          <span className="field-meta">{remoteURLs.length} 个</span>
        </div>
        <textarea id="remote-url" className="code-input" value={remoteURL} onChange={onRemoteURLsChange} placeholder={'https://arxiv.org/abs/1706.03762\nhttps://example.org/paper.pdf'} disabled={busy} required />
        <label htmlFor="remote-doi">显式 DOI（可选）</label>
        <input id="remote-doi" value={remoteDOI} maxLength={255} onChange={(event) => setRemoteDOI(event.target.value)} placeholder="10.1000/example" disabled={busy || remoteURLs.length > 1} />
        <label htmlFor="remote-filename">保存文件名（可选）</label>
        <input id="remote-filename" value={remoteFilename} onChange={(event) => setRemoteFilename(event.target.value)} placeholder="paper.pdf" disabled={busy || remoteURLs.length > 1} />
        <ImportOptionsEditor items={remoteURLs.map((url) => ({ key: `url:${url}`, label: url }))}
          drafts={importDrafts} onChange={setImportDrafts} skip={skipSourceLookup}
          onSkip={setSkipSourceLookup} disabled={busy || urlImportJobs.submitting} />
        {renderBasePicker()}
        <button className="primary" type="submit" disabled={busy || urlImportJobs.submitting || remoteURLs.length === 0}>{remoteURLs.length > 1 ? `批量导入 ${remoteURLs.length} 个 URL` : '提交后台导入'}</button>
        <p className="hint" title="普通出版社落地页不会被猜测为 PDF；当前支持显式 PDF URL、arXiv 页面及对应 DOI URL。多行 URL 会逐项受理，单项 DOI 和文件名仅适用于单行导入；所选 Base 会应用到本次导入的全部文档。">支持显式 PDF URL、arXiv 页面与 DOI URL（每行一个）；所选 Base 会应用到全部导入文档。</p>
      </form>}

      <URLImportJobs jobs={urlImportJobs} onOpen={(document) => {
        setSelected(document);
        watchQueuedProcessing(document.id);
      }} />

      {batchResults.length > 0 && <section className="batch-results" aria-live="polite">
        <h2>批量导入结果</h2>
        <ul>{batchResults.map((item) => <li key={`${item.index}-${batchItemLabel(item)}`}>
          <span>{batchItemLabel(item)}</span>
          <strong className={`batch-status batch-status-${item.status}`}>{batchStatusLabel(item.status)}</strong>
          {item.error && <small>{item.error}</small>}
          {item.importMetadata && <small>源信息：{({ applied: '已应用', skipped: '保持原值', failed: '写入失败（文件已保存）' })[item.importMetadata.status]}</small>}
        </li>)}</ul>
      </section>}

      {formMenu === 'base' && <form className="search-form" onSubmit={submitBaseCreate}>
        <h2>文档 Base</h2>
        <label htmlFor="base-name">新 Base 名称</label>
        <input id="base-name" value={baseName} maxLength={120} onChange={(event) => setBaseName(event.target.value)} placeholder="例如：计算机图形学" disabled={busy} />
        <label htmlFor="base-description">说明（可选）</label>
        <input id="base-description" value={baseDescription} onChange={(event) => setBaseDescription(event.target.value)} disabled={busy} />
        <button className="primary" type="submit" disabled={busy || !baseName.trim()}>创建 Base</button>
        <label htmlFor="base-selector">目标 Base</label>
        <select id="base-selector" value={selectedBaseID} onChange={(event) => setSelectedBaseID(event.target.value)} disabled={busy || bases.length === 0}>
          {bases.length === 0 ? <option value="">尚未创建 Base</option> : bases.map((base) => <option value={base.id} key={base.id}>{base.name}</option>)}
        </select>
        <button type="button" onClick={() => void addSelectedToBase()} disabled={busy || !selected || !selectedBaseID}>将当前文档加入 Base</button>
        <button type="button" onClick={() => setExportBibliographyBase(bases.find((base) => base.id === selectedBaseID))}
          disabled={busy || !selectedBaseID}>生成参考文献</button>
      </form>}
      </>}
    </aside>
    {sidebarCollapsed && <button className="console-peek" type="button" onClick={() => setSidebarCollapsed(false)}
      title="展开左栏（导入与查询）" aria-label="展开左栏" aria-expanded="false">»</button>}

    <section className="document-workspace">
      <header className="workspace-header">
        <div><p className="eyebrow">Document API</p><h2>上传、查询、取消与删除</h2></div>
        <div className="detail-actions">
          <button type="button" onClick={() => setCitationProgressOpen(true)}>引用解析进度</button>
          <button type="button" onClick={() => void load()} disabled={busy}>刷新</button>
          <button className="danger-quiet" type="button" onClick={() => void deleteAllDocuments()} disabled={busy}>删除所有论文</button>
        </div>
      </header>
      <div className="workspace-toolbar" role="search">
        <div className="toolbar-search">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6" /><path d="m15.2 15.2 4 4" /></svg>
          <input value={toolbarQuery} onChange={(event) => setToolbarQuery(event.target.value)} placeholder="搜索标题 / 作者 / 文档 ID / DOI" aria-label="搜索标题、作者、文档 ID 或 DOI" disabled={busy}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void runToolbarSearch(); } }} />
        </div>
        <button className="primary" type="button" onClick={() => void runToolbarSearch()} disabled={busy}>查询</button>
        <button type="button" onClick={resetToolbar} disabled={busy}>重置</button>
        <button className={`toolbar-more${advancedOpen ? ' active' : ''}`} type="button" aria-expanded={advancedOpen} title="作者 / 标签筛选" onClick={() => setAdvancedOpen((open) => !open)}>高级</button>
      </div>
      {advancedOpen && <div className="workspace-toolbar workspace-toolbar-advanced">
        <input value={paperSearchAuthor} onChange={(event) => setPaperSearchAuthor(event.target.value)} placeholder="作者（模糊匹配）" aria-label="作者" disabled={busy} />
        <input value={paperSearchTags} onChange={(event) => setPaperSearchTags(event.target.value)} placeholder="学科标签：computer-science, graphics" aria-label="学科标签" disabled={busy} />
        <select value={paperTagMode} onChange={(event) => setPaperTagMode(event.target.value as 'all' | 'any')} aria-label="标签匹配方式" disabled={busy}>
          <option value="all">全部标签匹配</option>
          <option value="any">任一标签匹配</option>
        </select>
      </div>}
      <p className={`status-message ${message.includes('失败') ? 'error' : ''}`}>{message || '正在准备文档列表…'}</p>

      <div className="workspace-grid">
        <section className="document-list-panel">
          <div className="panel-heading panel-heading-filters">
          <h3>结果</h3>
          <div className="panel-filters">
            <select value={filters.sourceState ?? ''} aria-label="源状态筛选" disabled={busy}
              onChange={(event) => {
                // Filters apply on selection, not through the search button.
                const sourceState = event.target.value as DocumentSearch['sourceState'];
                setFilters({ ...filters, sourceState });
                void load({ page: 1, sourceState }, baseFilterID);
              }}>
              <option value="">全部源状态</option>
              <option value="available">available</option>
              <option value="deleting">deleting</option>
              <option value="merged">merged</option>
            </select>
            <select value={baseFilterID} aria-label="按 Base 筛选" disabled={busy}
              onChange={(event) => {
                setBaseFilterID(event.target.value);
                void load({ page: 1, sourceState: filters.sourceState }, event.target.value);
              }}>
              <option value="">全部 Base</option>
              {bases.map((base) => <option value={base.id} key={base.id}>{base.name}</option>)}
            </select>
            <span className="panel-count">{page.total} 个文档</span>
          </div>
        </div>
          <div className="document-list">
            {page.items.length === 0 ? <p className="empty-list">没有匹配的文档。</p> : page.items.map((item) => {
              const listStatus = documentListStatus(item, selected?.id, markdownState?.status);
              return <button type="button" key={item.id} className={selected?.id === item.id ? 'document-row active' : 'document-row'} onClick={() => setSelected(item)}>
			  <span className="filename">{documentLabel(item)}</span><span className={`status ${listStatus.className}`} title={listStatus.title || undefined}>{listStatus.label}</span><small>{formatBytes(item.sizeBytes)} · {item.doi || '无 DOI'}</small>
              </button>;
            })}
          </div>
          <div className="pagination"><button type="button" disabled={busy || !hasPreviousPage} onClick={() => void load({ ...filters, page: page.page - 1 })}>上一页</button><span>{page.page} / {pageCount}</span><button type="button" disabled={busy || !hasNextPage} onClick={() => void load({ ...filters, page: page.page + 1 })}>下一页</button></div>
        </section>

        <section className={`document-detail-panel${detailMenu === 'citations' ? ' detail-panel-fixed' : ''}`}>
          {!selected ? <div className="empty-detail"><h3>未选择文档</h3><p>{selectedDescription}</p></div> : <>
          <div className="panel-heading"><h3>文档详情</h3><div className="detail-actions">{['uploaded', 'queued', 'processing'].includes(documentStatus) && <button className="warning" type="button" onClick={() => void cancelSelected()} disabled={busy}>取消解析</button>}{['failed', 'cancelled'].includes(documentStatus) && <button type="button" onClick={() => void retrySelected()} disabled={busy || pipelineActive}>重新解析</button>}<button className="danger" type="button" onClick={() => void deleteSelected()} disabled={busy}>删除文档</button></div></div>
          <nav className="console-menu detail-menu" role="tablist" aria-label="文档详情菜单">
            {DETAIL_MENUS.map(([key, label]) => (
              <button className={detailMenu === key ? 'active' : ''} type="button" role="tab" aria-selected={detailMenu === key} key={key} onClick={() => setDetailMenu(key)}>{label}</button>
            ))}
            {selected.contentType === 'application/pdf' && (
              <button className="detail-jump" type="button" title="在论文阅读库中打开这篇论文" onClick={openInLibrary}>阅读 ↗</button>
            )}
          </nav>
          <div className={`detail-body${detailMenu === 'citations' ? ' detail-body-fixed' : ''}`}>
            {detailMenu === 'overview' && <>
            <dl className="document-details">
              <dt>正式标题</dt><dd>{paperMetadata?.title || '未设置（使用原始文件名展示）'}</dd>
              <dt>原始文件名</dt><dd>{selected.originalFilename}</dd>
              <dt>DOI</dt><dd>{selected.doi || '未设置'}</dd>
              <dt>学科标签</dt><dd>{paperMetadata?.tags.length ? paperMetadata.tags.join(' · ') : '未设置'}</dd>
			  <dt>论文信息来源</dt><dd>{paperMetadata?.metadataSource ?? '加载中'}</dd>
              <dt>类型</dt><dd>{selected.contentType}</dd>
              <dt>大小</dt><dd>{formatBytes(selected.sizeBytes)}</dd>
              <dt>状态</dt><dd><span className={`status status-${documentStatus}`}>{statusLabel(documentStatus)}</span></dd>
              <dt>创建时间</dt><dd>{formatDate(selected.createdAt)}</dd>
              <dt>更新时间</dt><dd>{formatDate(selected.updatedAt)}</dd>
            </dl>
            {selected.doi && <div className="detail-actions">
              <button type="button" onClick={() => setExportCitation({
                doi: selected.doi ?? '',
                title: paperMetadata?.title || selected.originalFilename,
              })}>引文格式</button>
            </div>}
            <p className={documentStatus === 'failed' ? 'detail-error' : 'hint'}>{selectedDescription}</p>
            </>}
            {detailMenu === 'edit' && <form className="metadata-form" onSubmit={submitMetadataUpdate}>
              <h4>修改文档信息</h4>
              <label htmlFor="edit-filename">原始文件名</label>
              <input id="edit-filename" value={editOriginalFilename} onChange={(event) => setEditOriginalFilename(event.target.value)} disabled={busy} required />
              <label htmlFor="edit-doi">DOI</label>
              <input id="edit-doi" value={editDoi} maxLength={255} onChange={(event) => setEditDoi(event.target.value)} placeholder="留空可清除 DOI" disabled={busy} />
              <label htmlFor="edit-title">论文正式标题</label>
              <input id="edit-title" value={editTitle} onChange={(event) => setEditTitle(event.target.value)} placeholder="留空时使用原始文件名展示" disabled={busy} />
              <label htmlFor="edit-tags">学科标签</label>
              <input id="edit-tags" value={editTags} onChange={(event) => setEditTags(event.target.value)} placeholder="computer science, graphics" disabled={busy} />
              <button type="submit" disabled={busy || (editOriginalFilename === selected.originalFilename && editDoi === (selected.doi ?? '') && editTitle === (paperMetadata?.title ?? '') && editTags === (paperMetadata?.tags.join(', ') ?? ''))}>保存修改</button>
            </form>}
            {detailMenu === 'pipeline' && <>
			<section className="paper-info-panel">
			  <div className="panel-heading"><h4>文档处理流程</h4><span>{processing?.readingReady ? '已解析，可阅读 / 写 notes' : '尚未解析完成'}</span></div>
              <p className="hint">{processing?.workflowStatus === 'processing' ? '后台任务仍在运行。' :
                processing?.workflowStatus === 'partial' ? '部分阶段失败，可分别重试。' :
                processing?.workflowStatus === 'failed' ? '处理失败，请查看下方原因。' :
                processing?.workflowStatus === 'waiting' ? '有阶段尚未开始；引用查询可能需要手动启动。' : '所有阶段已完成或已明确跳过。'}
                自动源信息查询：{processing?.sourceLookupMode === 'skip' ? '已关闭（仍可手动查询）' : '开启'}。</p>
			  <div className="paper-info-stages">
				{stageStates.length ? stageStates.map((stage) => <div key={stage.stage}><strong>{processingKindLabel(stage.stage)}</strong><span className={`paper-stage paper-stage-${stageOutcomeClass(stage)}`}>{stageOutcomeLabel(stage, paperMetadata?.metadataSource)}</span><small>{stageOutcomeDetail(stage, paperMetadata?.metadataSource)}</small></div>) : <p className="hint">尚未产生阶段状态。</p>}
			  </div>
			</section>
				<section className="paper-info-panel">
				  <div className="panel-heading"><h4>论文信息任务</h4><span>由四阶段状态控制</span></div>
				  <div className="paper-info-stages">
					<div><strong>元数据提取</strong><button type="button" onClick={() => void runPaperControl(api.retryPaperExtraction, '已提交元数据提取重试。')} disabled={busy || extractionActive || !processing?.readingReady}>重试</button></div>
					<div><strong>源论文查询</strong><button type="button" onClick={() => void runPaperControl(api.retryPaperCatalog, '已提交源论文查询重试。')} disabled={busy || sourceCatalogActive || (!selected.doi && !paperMetadata?.title)}>查询 / 重试</button></div>
					<div><strong>引用论文查询</strong><button type="button" onClick={() => void runPaperControl(api.retryPaperReferences, '已提交引用论文查询重试。')} disabled={busy || referenceCatalogActive}>重试</button></div>
					<div><strong>引用 PDF 获取</strong><span className="paper-stage">仅在引用条目中手动触发</span></div>
				  </div>
			  {processing?.referenceProgress && <p className="hint">引用目标源查询：排队 {processing.referenceProgress.queued} · 运行 {processing.referenceProgress.running} · 完成 {processing.referenceProgress.completed} · 失败 {processing.referenceProgress.failed} · 已取消 {processing.referenceProgress.cancelled}</p>}
			  {referenceCatalogActive && <button type="button" className="warning" onClick={() => void cancelPaperInfo()} disabled={busy}>取消引用论文查询</button>}
			  <p className="hint">四阶段状态来自文档记录；处理 span 提供执行详情，元数据来源来自已落库的论文信息。历史失败请查看 Asynq 死信记录。</p>
			</section>
            </>}
			{detailMenu === 'citations' && <section className="citation-panel">
			  <div className="panel-heading"><h4>引用关系</h4><span>{citations.length} 条参考 · 被引用 {citedBy.length} 次</span></div>
			  <div className="citation-switch" role="tablist" aria-label="引用方向">
				<button className={citationGroup === 'outgoing' ? 'active' : ''} type="button" role="tab"
				  aria-selected={citationGroup === 'outgoing'} onClick={() => setCitationGroup('outgoing')}>
				  本论文引用 <span className="citation-count">{citations.length}</span>
				</button>
				<button className={citationGroup === 'incoming' ? 'active' : ''} type="button" role="tab"
				  aria-selected={citationGroup === 'incoming'} onClick={() => setCitationGroup('incoming')}>
				  被引用 <span className="citation-count">{citedBy.length}</span>
				</button>
			  </div>
			  {citationsLoading ? <p className="hint">正在读取引用信息…</p> : citationGroup === 'outgoing' ? <>
				<div className="citation-filters" role="group" aria-label="引用筛选">
				  {([
					['all', '全部', citations.length],
					['linked', '库内', citationCounts.linked],
					['pending', '未解析', citationCounts.pending],
					['failed', '失败', citationCounts.failed],
				  ] as Array<[CitationFilter, string, number]>).map(([key, label, count]) => (
					<button key={key} className={citationFilter === key ? 'active' : ''} type="button"
					  aria-pressed={citationFilter === key} onClick={() => setCitationFilter(key)}>
					  {label} <span>{count}</span>
					</button>
				  ))}
				</div>
				{citations.length === 0
				  ? <p className="hint">尚无已提取的参考文献。</p>
				  : visibleCitations.length === 0
					? <p className="hint">没有符合筛选条件的引用。</p>
					: <ol className="citation-card-list">
					  {visibleCitations.map((citation, index) => {
						const linkedDocumentID = citation.citedDocumentId;
						const linked = linkedDocumentID ? citationContext[linkedDocumentID] : undefined;
						const linkedMetadata = linked?.metadata;
						const manual = citation.metadataSource === 'manual';
						const title = (manual ? citation.title?.trim() : '') ||
						  linkedMetadata?.title?.trim() || citation.title?.trim() || citationLabel(citation, index);
						const authors = manual
						  ? citation.authors
						  : (linkedMetadata?.authors?.length ? linkedMetadata.authors : citation.authors);
						const meta = citationMetaLine(
						  authors,
						  manual ? citation.venue : (linkedMetadata?.venue || citation.venue),
						  manual ? citation.publishedAt : (linkedMetadata?.publishedAt || citation.publishedAt),
						);
						const doi = manual ? citation.doi : (citation.doi || linked?.document.doi);
						const badge = citationBadge(citation);
						const actionBusy = citationActionBusy === citation.referenceId;
						const downloadInFlight = citationDownloadInFlight(citation);
						return <li className="citation-card" key={`${citation.citingDocumentId}-${citation.referenceId}`}>
						  <button className="citation-card-main" type="button"
							onClick={() => openCitationSourceInfo(linkedDocumentID, citation.rawReference || '', citation)}>
							<span className="citation-card-index">{index + 1}</span>
							<span className="citation-card-title">{title}</span>
							{meta && <span className="citation-card-meta">{meta}</span>}
							{doi && <span className="citation-card-doi">DOI {doi}</span>}
						  </button>
						  <div className="citation-card-footer">
							<span className={`citation-badge citation-badge-${badge.tone}`}>{badge.label}</span>
							<div className="citation-card-actions">
							  {linkedDocumentID
								? <button type="button" onClick={() => void openCitationDocument(linkedDocumentID)}>打开论文 →</button>
								: <>
								  <button type="button" disabled={actionBusy || downloadInFlight || !citation.sourceUrl}
									title={downloadInFlight ? '该引用的 PDF 正在下载'
									  : citation.sourceUrl ? '提交该引用的 PDF 下载' : '该引用没有可用的来源链接'}
									onClick={() => void downloadReferencePDF(citation.referenceId)}>
									{downloadInFlight ? '下载中…' : citation.downloadErrorMessage ? '重试下载' : '下载 PDF'}
								  </button>
								  <button type="button" disabled={actionBusy} onClick={() => void rematchReference(citation.referenceId)}>重新匹配</button>
								</>}
							  {doi && <button type="button" disabled={actionBusy}
									title="通过 doi.org 获取 BibTeX、RIS、CSL-JSON 或格式化引用"
									onClick={() => setExportCitation({ doi, title, rawReference: citation.rawReference })}>引文格式</button>}
								  <button type="button" disabled={actionBusy} onClick={() => setEditingCitation(citation)}>编辑</button>
							  <button className="citation-delete" type="button" disabled={actionBusy}
								onClick={() => void deleteCitation(citation)}>删除</button>
							</div>
						  </div>
						</li>;
					  })}
					</ol>}
			  </> : citedBy.length === 0
				? <p className="hint">尚未被库内论文引用。</p>
				: <ol className="citation-card-list">
				  {citedBy.map((citation, index) => {
					const peer = citationContext[citation.citingDocumentId];
					const title = peer?.metadata?.title?.trim() || peer?.document.originalFilename || '库内论文';
					const meta = citationMetaLine(peer?.metadata?.authors ?? [], peer?.metadata?.venue, peer?.metadata?.publishedAt);
					const doi = peer?.document.doi;
					return <li className="citation-card" key={`${citation.citingDocumentId}-${citation.referenceId}`}>
					  <button className="citation-card-main" type="button"
						onClick={() => openCitationSourceInfo(citation.citingDocumentId, citation.rawReference || '')}>
						<span className="citation-card-index">{index + 1}</span>
						<span className="citation-card-title">{title}</span>
						{meta && <span className="citation-card-meta">{meta}</span>}
						{doi && <span className="citation-card-doi">DOI {doi}</span>}
					  </button>
					  <div className="citation-card-footer">
						<span className="citation-badge citation-badge-linked">库内引用</span>
						<div className="citation-card-actions">
						  <button type="button" onClick={() => void openCitationDocument(citation.citingDocumentId)}>打开论文 →</button>
						</div>
					  </div>
					</li>;
				  })}
				</ol>}
			</section>}
          </div>
			{citationSourceInfoOpen && <div className="citation-source-backdrop" role="presentation" onMouseDown={() => setCitationSourceInfoOpen(false)}>
			  <section className="citation-source-dialog" role="dialog" aria-modal="true" aria-labelledby="citation-source-title" onMouseDown={(event) => event.stopPropagation()}>
				<header><div><p className="eyebrow">Citation extraction</p><h4 id="citation-source-title">Python 提取的引用源信息</h4></div><div className="detail-actions"><button type="button" onClick={() => setCitationSourceRawVisible((visible) => !visible)}>{citationSourceRawVisible ? '收起引用原文' : '查看引用原文'}</button><button type="button" onClick={() => setCitationSourceInfoOpen(false)}>关闭</button></div></header>
				{citationSourceRawVisible && <section className="citation-source-raw"><h5>引用原文</h5><p>{citationSourceRawReference || '未保留引用原文。'}</p></section>}
				{citationSourceLoading && <p className="hint">正在读取引用信息…</p>}
				{!citationSourceLoading && citationSourceError && !citationSourceReference && <p className="detail-error">读取失败：{citationSourceError}</p>}
				{!citationSourceLoading && citationSourceReference && <><p className="hint">该参考文献属于当前论文；解析状态：{citationReferenceStatusLabel(citationSourceReference.resolutionStatus)}。</p><dl>
				  <dt>当前来源</dt><dd>{citationSourceReference.metadataSource}</dd>
				  <dt>标题</dt><dd>{citationSourceReference.title || '未提取标题'}</dd>
				  <dt>作者</dt><dd>{citationSourceReference.authors.map((author) => author.name).filter(Boolean).join('、') || '未提取作者'}</dd>
				  <dt>发表信息</dt><dd>{[citationSourceReference.venue, citationSourceReference.publishedAt?.slice(0, 10), citationSourceReference.volume, citationSourceReference.issue, citationSourceReference.pages].filter(Boolean).join(' · ') || '未提取发表信息'}</dd>
				  <dt>DOI</dt><dd>{citationSourceReference.doi || citationSourceDocument?.doi || '未提取 DOI'}</dd>
				  <dt>来源</dt><dd>{citationSourceReference.sourceUrl ? <a href={citationSourceReference.sourceUrl} target="_blank" rel="noreferrer">打开来源</a> : '未提取来源'}</dd>
				  {citationSourceReference.citedDocumentId && <><dt>关联论文</dt><dd>{citationContext[citationSourceReference.citedDocumentId]?.metadata?.title || '已关联库内文档'}</dd></>}
				  <dt>PDF 下载</dt><dd>{referenceDownloadStatusLabel(citationSourceReference)}</dd>
				  {citationSourceReference.resolutionErrorMessage && <><dt>解析错误</dt><dd>{citationSourceReference.resolutionErrorMessage}</dd></>}
				</dl></>}
				{!citationSourceLoading && !citationSourceReference && !citationSourceError && citationSourceMetadata && <><p className="hint">字段初始由 Python 提取写入；若后续论文库查询补全过字段，当前来源会在下方标明。</p><dl>
				  <dt>当前来源</dt><dd>{citationSourceMetadata.metadataSource}</dd>
				  <dt>标题</dt><dd>{citationSourceMetadata.title || '未提取标题'}</dd>
				  <dt>作者</dt><dd>{citationSourceMetadata.authors.map((author) => author.name).filter(Boolean).join('、') || '未提取作者'}</dd>
				  <dt>发表信息</dt><dd>{[citationSourceMetadata.venue, citationSourceMetadata.publishedAt?.slice(0, 10), citationSourceMetadata.volume, citationSourceMetadata.issue, citationSourceMetadata.pages].filter(Boolean).join(' · ') || '未提取发表信息'}</dd>
				  <dt>DOI</dt><dd>{citationSourceDocument?.doi || '未提取 DOI'}</dd>
				  <dt>来源</dt><dd>{citationSourceMetadata.sourceName || '未提取来源'}{citationSourceMetadata.sourceUrl && <> · <a href={citationSourceMetadata.sourceUrl} target="_blank" rel="noreferrer">打开来源</a></>}</dd>
				</dl></>}
			  </section>
			</div>}
          </>}
        </section>
      </div>
    </section>
    {/* Local boundary: opening the dialog must not blank the console while its
        chunk loads. Rendering only when open keeps the chunk off first paint. */}
    <Suspense fallback={null}>
      {citationProgressOpen && <CitationProgressDialog open onClose={() => setCitationProgressOpen(false)} />}
    </Suspense>
    {editingCitation && <ReferenceEditorDialog
      reference={editingCitation}
      onClose={() => setEditingCitation(undefined)}
      onSaved={(updated) => {
        setCitations((current) => current.map((item) => (
          item.referenceId === updated.referenceId ? { ...item, ...updated } : item
        )));
        setEditingCitation(undefined);
        setMessage('引用信息已更新。');
      }}
    />}
    {exportCitation && <CitationExportDialog target={exportCitation} onClose={() => setExportCitation(undefined)} />}
    {exportBibliographyBase && <BibliographyExportDialog documentBase={exportBibliographyBase} onClose={() => setExportBibliographyBase(undefined)} />}
  </main>;
}

function Root() {
  const [route, setRoute] = useState(window.location.hash);

  useEffect(() => {
    const syncRoute = () => setRoute(window.location.hash);
    window.addEventListener('hashchange', syncRoute);
    return () => window.removeEventListener('hashchange', syncRoute);
  }, []);

  if (!route.startsWith('#/library')) return <App />;
  // #/library?doc=<id>&base=<baseID> opens a specific paper (optionally inside
  // a Base) straight in the reading library.
  const params = new URLSearchParams(route.includes('?') ? route.slice(route.indexOf('?') + 1) : '');
  return <Suspense fallback={<div className="app-route-loading">正在加载论文阅读库…</div>}>
    <PaperLibraryPage initialBaseID={params.get('base') ?? undefined} initialDocumentID={params.get('doc') ?? undefined} />
  </Suspense>;
}

createRoot(document.getElementById('root')!).render(<ErrorBoundary><Root /></ErrorBoundary>);
