"use client";

import {
  ArrowLeft,
  ArrowRightLeft,
  BookCopy,
  CalendarDays,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleDot,
  CircleX,
  Clock3,
  CopyPlus,
  Download,
  Edit3,
  FileQuestion,
  FileUp,
  Filter,
  GitCompareArrows,
  GitMerge,
  ImageUp,
  ListChecks,
  Loader2,
  PencilLine,
  Play,
  Plus,
  RotateCcw,
  Save,
  ScanText,
  Search,
  Shuffle,
  Sparkles,
  StickyNote,
  TextCursorInput,
  Timer,
  Trash2,
  Trophy,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { AUTH_REQUIRED_EVENT } from "./PasscodeGate";
import {
  batchFilesByLimits,
  formatBytes,
  IMPORT_IMAGE_BATCH_COUNT,
  IMPORT_IMAGE_COMPRESSION_CONCURRENCY,
  IMPORT_IMAGE_MAX_DIMENSION,
  IMPORT_IMAGE_TARGET_BYTES,
  MAX_IMPORT_IMAGE_BATCH_BYTES,
  MAX_IMPORT_IMAGE_BYTES,
  MAX_IMPORT_IMAGE_SELECTION,
  MAX_VISION_OCR_BATCH_BYTES,
  QUESTION_COMMIT_BATCH_SIZE,
  VISION_OCR_BATCH_COUNT,
} from "@/lib/imageImportLimits";
import {
  ACCEPTED_IMPORT_DOCUMENT_TYPES,
  IMPORT_DOCUMENT_BATCH_COUNT,
  MAX_IMPORT_DOCUMENT_BATCH_BYTES,
  MAX_IMPORT_DOCUMENT_BYTES,
} from "@/lib/documentImportLimits";
import {
  buildImportBatchMemory,
  buildImportTextBatches,
  formatTextPages,
  type ImportTextPage,
} from "@/lib/importTextBatches";
import { runBrowserOcr } from "@/lib/browserPaddleOcr";
import { APP_BUILD_ID } from "@/lib/buildId";
import type {
  VisionOcrDiagnostic,
  VisionOcrFailure,
  VisionOcrPage,
} from "@/lib/visionOcr";
import { RichText } from "./RichText";
import { AnswerContent, EssayPrompt } from "./EssayContent";
import { normalizeOcrImportText } from "@/lib/ocrImportNormalize";
import {
  annotateImportDuplicates,
  describeEssayMerge,
  hasAppendableEssayParts,
  questionHasCategory,
  splitCategories,
} from "@/lib/essay";
import { explanationDiffers } from "@/lib/text";
import {
  IMPORT_EXPECTED_COUNT_MAX,
  IMPORT_USER_PROMPT_MAX,
  parseImportGuidance,
} from "@/lib/importGuidance";
import {
  QUESTION_TYPE_LABEL,
  QUESTION_TYPES,
  type BankCompareResult,
  type Bank,
  type DuplicateMatch,
  type NewQuestionInput,
  type OptionItem,
  type Question,
  type QuestionType,
} from "@/lib/types";

type Screen = "banks" | "questions" | "practice" | "examSetup" | "exam" | "examResult";
type TypeFilter = QuestionType | "all";
type LoadState = "idle" | "loading" | "error";
type ExamMode = "random" | "full";
type ImportMode = "images" | "documents" | "text";
type ImageRecognizeMode = "ocr" | "ai";
type CompareAction = "left-to-right" | "right-to-left" | "merge";

type QuestionDraft = {
  type: QuestionType;
  category: string;
  stem: string;
  options: OptionItem[];
  answer: string[];
  referenceAnswer: string;
  explanation: string;
  note: string;
};

type ImportItem = {
  tempId: string;
  selected: boolean;
  updateExplanation: boolean;
  canUpdateExplanation: boolean;
  question: NewQuestionInput;
  duplicate: DuplicateMatch | null;
};

type ImportCapability = {
  imageProvider: "deepseek" | "openai";
  textProvider: "deepseek" | "openai";
  supportsImageImport: boolean;
  supportsTextImport: boolean;
  supportsVisionOcr?: boolean;
  supportsGeminiVisionOcr?: boolean;
  supportsOpenAiVisionOcr?: boolean;
  supportsWorkersAiOcr?: boolean;
  visionEngine?: "gemini" | "openai" | "workers-ai" | "none";
  imageMessage: string;
  textMessage: string;
};

/** Reply of /import-vision-ocr; page and failure indexes are positions in the batch. */
type VisionOcrResponse = {
  pages?: VisionOcrPage[];
  failures?: VisionOcrFailure[];
  diagnostics?: VisionOcrDiagnostic[];
};

type ExamResult = {
  total: number;
  graded: number;
  correct: number;
  wrong: number;
  subjective: number;
};

const TYPE_ICONS: Record<QuestionType, typeof CircleDot> = {
  single: CircleDot,
  multiple: CheckSquare,
  judge: CheckCircle2,
  essay: FileQuestion,
};

const EMPTY_DRAFT: QuestionDraft = {
  type: "single",
  category: "",
  stem: "",
  options: [
    { id: "A", text: "" },
    { id: "B", text: "" },
    { id: "C", text: "" },
    { id: "D", text: "" },
  ],
  answer: [],
  referenceAnswer: "",
  explanation: "",
  note: "",
};

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function ErrorBankApp() {
  const [banks, setBanks] = useState<Bank[]>([]);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [activeBankId, setActiveBankId] = useState<string | null>(null);
  const [screen, setScreen] = useState<Screen>("banks");
  const [loadState, setLoadState] = useState<LoadState>("idle");
  const [notice, setNotice] = useState("");
  const [newBankName, setNewBankName] = useState("");
  const [editingBankId, setEditingBankId] = useState<string | null>(null);
  const [editingBankName, setEditingBankName] = useState("");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [searchText, setSearchText] = useState("");
  const [expandedQuestionId, setExpandedQuestionId] = useState<string | null>(null);
  const [questionSheetOpen, setQuestionSheetOpen] = useState(false);
  const [editingQuestionId, setEditingQuestionId] = useState<string | null>(null);
  const [draft, setDraft] = useState<QuestionDraft>(EMPTY_DRAFT);
  const [importSheetOpen, setImportSheetOpen] = useState(false);
  const [importMode, setImportMode] = useState<ImportMode>("images");
  const [importCapability, setImportCapability] = useState<ImportCapability | null>(null);
  const [importSourceFiles, setImportSourceFiles] = useState<File[]>([]);
  const [importFiles, setImportFiles] = useState<File[]>([]);
  const [importDocumentFiles, setImportDocumentFiles] = useState<File[]>([]);
  const [importRawText, setImportRawText] = useState("");
  const [importItems, setImportItems] = useState<ImportItem[]>([]);
  const [importOcrText, setImportOcrText] = useState("");
  const [importExpectedCount, setImportExpectedCount] = useState("");
  const [importUserPrompt, setImportUserPrompt] = useState("");
  const [importBusy, setImportBusy] = useState(false);
  const [importCommitBusy, setImportCommitBusy] = useState(false);
  const [compareSheetOpen, setCompareSheetOpen] = useState(false);
  const [compareLeftBankId, setCompareLeftBankId] = useState("");
  const [compareRightBankId, setCompareRightBankId] = useState("");
  const [compareResult, setCompareResult] = useState<BankCompareResult | null>(null);
  const [compareBusy, setCompareBusy] = useState(false);
  const [compareActionBusy, setCompareActionBusy] = useState<CompareAction | null>(null);
  const [mergeBankName, setMergeBankName] = useState("");
  const [practiceQuestions, setPracticeQuestions] = useState<Question[]>([]);
  const [practiceIndex, setPracticeIndex] = useState(0);
  const [practiceAnswer, setPracticeAnswer] = useState<string[]>([]);
  const [practiceRevealed, setPracticeRevealed] = useState(false);
  const [examQuestions, setExamQuestions] = useState<Question[]>([]);
  const [examIndex, setExamIndex] = useState(0);
  const [examAnswers, setExamAnswers] = useState<Record<string, string[]>>({});
  const [examCount, setExamCount] = useState(10);
  const [examMode, setExamMode] = useState<ExamMode>("random");

  const activeBank = banks.find((bank) => bank.id === activeBankId) ?? null;

  const categories = useMemo(() => {
    const values = new Set<string>();
    questions.forEach((question) => {
      const parts = splitCategories(question.category);
      if (parts.length === 0) values.add(question.category || "未分类");
      parts.forEach((category) => values.add(category));
    });
    return Array.from(values).sort((left, right) => left.localeCompare(right, "zh-CN"));
  }, [questions]);

  const visibleQuestions = useMemo(() => {
    const keyword = searchText.trim().toLowerCase();
    return questions.filter((question) => {
      const typeMatches = typeFilter === "all" || question.type === typeFilter;
      const categoryMatches = questionHasCategory(question, categoryFilter);
      const keywordMatches =
        !keyword ||
        `${question.stem} ${question.note} ${question.category}`
          .toLowerCase()
          .includes(keyword);
      return typeMatches && categoryMatches && keywordMatches;
    });
  }, [categoryFilter, questions, searchText, typeFilter]);

  const examResult = useMemo<ExamResult>(() => {
    let correct = 0;
    let wrong = 0;
    let subjective = 0;

    for (const question of examQuestions) {
      if (question.type === "essay") {
        subjective += 1;
        continue;
      }
      if (isCorrect(question, examAnswers[question.id] ?? [])) {
        correct += 1;
      } else {
        wrong += 1;
      }
    }

    return {
      total: examQuestions.length,
      graded: correct + wrong,
      correct,
      wrong,
      subjective,
    };
  }, [examAnswers, examQuestions]);

  async function refreshBanks() {
    setLoadState("loading");
    try {
      const data = await api<{ banks: Bank[] }>("/api/banks");
      setBanks(data.banks);
      setLoadState("idle");
    } catch (error) {
      setLoadState("error");
      setNotice(toMessage(error));
    }
  }

  async function refreshQuestions(bankId: string) {
    setLoadState("loading");
    try {
      const data = await api<{ questions: Question[] }>(`/api/banks/${bankId}/questions`);
      setQuestions(data.questions);
      setLoadState("idle");
    } catch (error) {
      setLoadState("error");
      setNotice(toMessage(error));
    }
  }

  function mergeUpdatedQuestion(updatedQuestion: Question) {
    const replaceQuestion = (current: Question[]) =>
      current.map((question) =>
        question.id === updatedQuestion.id ? updatedQuestion : question,
      );

    setQuestions(replaceQuestion);
    setPracticeQuestions(replaceQuestion);
    setExamQuestions(replaceQuestion);
  }

  // A tab opened before a deploy still asks for the old version's lazily loaded
  // files (such as the OCR runtime), which the deploy removed. Reload once to
  // pick up the new version instead of failing with "Failed to fetch
  // dynamically imported module".
  useEffect(() => {
    const noticeTimer = window.setTimeout(() => {
      const reloadNotice = consumeStaleAssetReloadNotice();
      if (reloadNotice) setNotice(reloadNotice);
      const pendingText = consumePendingImportText();
      if (pendingText) {
        setImportMode("text");
        setImportRawText(pendingText);
      }
    }, 0);
    const onPreloadError = () => {
      if (reloadForStaleAssets()) setNotice("网站刚更新，正在刷新到新版本…");
    };
    window.addEventListener("vite:preloadError", onPreloadError);
    return () => {
      window.clearTimeout(noticeTimer);
      window.removeEventListener("vite:preloadError", onPreloadError);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void api<{ banks: Bank[] }>("/api/banks")
      .then((data) => {
        if (cancelled) return;
        setBanks(data.banks);
        setLoadState("idle");
      })
      .catch((error) => {
        if (cancelled) return;
        setLoadState("error");
        setNotice(toMessage(error));
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!activeBankId) return;
    let cancelled = false;
    void api<{ questions: Question[] }>(`/api/banks/${activeBankId}/questions`)
      .then((data) => {
        if (cancelled) return;
        setQuestions(data.questions);
        setLoadState("idle");
      })
      .catch((error) => {
        if (cancelled) return;
        setLoadState("error");
        setNotice(toMessage(error));
      });

    return () => {
      cancelled = true;
    };
  }, [activeBankId]);

  useEffect(() => {
    if (!importSheetOpen) return;
    void refreshImportCapability();
  }, [importSheetOpen]);

  /**
   * A page left open since before a deploy still runs the old import code.
   * Opening the import sheet with nothing in it reloads it at once.
   */
  function openImportSheet() {
    setImportSheetOpen(true);
    const inProgress =
      importFiles.length > 0 ||
      importDocumentFiles.length > 0 ||
      importRawText.trim() !== "" ||
      importItems.length > 0;
    if (inProgress) return; // Checked again before the next recognition.
    void isPageOutdated().then((outdated) => {
      if (outdated && reloadForStaleAssets("网站刚更新，已自动刷新到新版本，请重新打开导入。")) {
        setNotice("网站刚更新，正在刷新到新版本…");
      }
    });
  }

  /**
   * Before a recognition: reload a page that runs an older version than the
   * site. True when the reload is under way and the recognition must stop.
   * Pasted text is kept for after the reload; chosen files cannot be.
   */
  async function reloadIfOutdated(noticeAfterReload: string, pastedText = ""): Promise<boolean> {
    if (!(await isPageOutdated())) return false;
    if (pastedText) savePendingImportText(pastedText);
    // Reloaded a moment ago and still told otherwise: go on rather than loop.
    if (!reloadForStaleAssets(noticeAfterReload)) {
      if (pastedText) consumePendingImportText();
      return false;
    }
    setNotice("网站刚更新，正在刷新到新版本…");
    return true;
  }

  async function refreshImportCapability(): Promise<ImportCapability | null> {
    try {
      const capability = await api<ImportCapability>("/api/import/capability");
      setImportCapability(capability);
      return capability;
    } catch (error) {
      setNotice(toMessage(error));
      return null;
    }
  }

  async function createNewBank() {
    if (!newBankName.trim()) return;
    try {
      const data = await api<{ bank: Bank }>("/api/banks", {
        method: "POST",
        body: JSON.stringify({ name: newBankName }),
      });
      setBanks((current) => [data.bank, ...current]);
      setNewBankName("");
      setNotice("题库已创建。");
    } catch (error) {
      setNotice(toMessage(error));
    }
  }

  async function saveBankName(bankId: string) {
    if (!editingBankName.trim()) return;
    try {
      const data = await api<{ bank: Bank }>(`/api/banks/${bankId}`, {
        method: "PATCH",
        body: JSON.stringify({ name: editingBankName }),
      });
      setBanks((current) => current.map((bank) => (bank.id === bankId ? data.bank : bank)));
      setEditingBankId(null);
      setNotice("题库名称已更新。");
    } catch (error) {
      setNotice(toMessage(error));
    }
  }

  async function removeBank(bankId: string) {
    if (!window.confirm("删除后题目也会一起删除，确定继续吗？")) return;
    try {
      await api(`/api/banks/${bankId}`, { method: "DELETE" });
      setBanks((current) => current.filter((bank) => bank.id !== bankId));
      if (activeBankId === bankId) {
        setActiveBankId(null);
        setScreen("banks");
      }
      setNotice("题库已删除。");
    } catch (error) {
      setNotice(toMessage(error));
    }
  }

  function openBank(bankId: string) {
    if (bankId !== activeBankId) {
      setQuestions([]);
      setLoadState("loading");
    }
    setActiveBankId(bankId);
    setScreen("questions");
    setTypeFilter("all");
    setCategoryFilter("all");
    setSearchText("");
    setExpandedQuestionId(null);
  }

  function openCompare(defaultLeftBankId = activeBankId) {
    if (banks.length < 2) {
      setNotice("至少需要两个题库才能对比。");
      return;
    }

    const leftId =
      defaultLeftBankId && banks.some((bank) => bank.id === defaultLeftBankId)
        ? defaultLeftBankId
        : banks[0]?.id ?? "";
    const rightId = banks.find((bank) => bank.id !== leftId)?.id ?? "";
    const leftName = banks.find((bank) => bank.id === leftId)?.name ?? "";
    const rightName = banks.find((bank) => bank.id === rightId)?.name ?? "";

    setCompareLeftBankId(leftId);
    setCompareRightBankId(rightId);
    setCompareResult(null);
    setMergeBankName(leftName && rightName ? `${leftName} + ${rightName}` : "");
    setCompareSheetOpen(true);
    setNotice("");
  }

  function changeCompareLeftBankId(bankId: string) {
    setCompareLeftBankId(bankId);
    setCompareResult(null);
    const rightId =
      bankId === compareRightBankId || !compareRightBankId
        ? banks.find((bank) => bank.id !== bankId)?.id ?? ""
        : compareRightBankId;
    setCompareRightBankId(rightId);
    resetMergeBankName(bankId, rightId);
  }

  function changeCompareRightBankId(bankId: string) {
    setCompareRightBankId(bankId);
    setCompareResult(null);
    resetMergeBankName(compareLeftBankId, bankId);
  }

  function resetMergeBankName(leftBankId: string, rightBankId: string) {
    const leftName = banks.find((bank) => bank.id === leftBankId)?.name ?? "";
    const rightName = banks.find((bank) => bank.id === rightBankId)?.name ?? "";
    setMergeBankName(leftName && rightName ? `${leftName} + ${rightName}` : "");
  }

  async function runBankCompare() {
    if (!compareLeftBankId || !compareRightBankId) return;
    if (compareLeftBankId === compareRightBankId) {
      setNotice("请选择两个不同的题库。");
      return;
    }

    setCompareBusy(true);
    setNotice("");
    try {
      const data = await api<{ comparison: BankCompareResult }>("/api/banks/compare", {
        method: "POST",
        body: JSON.stringify({
          leftBankId: compareLeftBankId,
          rightBankId: compareRightBankId,
        }),
      });
      setCompareResult(data.comparison);
      setMergeBankName((current) =>
        current.trim()
          ? current
          : `${data.comparison.leftBank.name} + ${data.comparison.rightBank.name}`,
      );
      setNotice(
        `对比完成：重复 ${data.comparison.duplicatePairs.length} 道，A 独有 ${data.comparison.leftOnly.length} 道，B 独有 ${data.comparison.rightOnly.length} 道。`,
      );
    } catch (error) {
      setNotice(toMessage(error));
    } finally {
      setCompareBusy(false);
    }
  }

  async function applyBankCompareAction(action: CompareAction) {
    if (!compareLeftBankId || !compareRightBankId) return;

    setCompareActionBusy(action);
    setNotice("");
    try {
      const data = await api<{
        comparison: BankCompareResult;
        inserted: Question[];
        skipped: unknown[];
        targetBank?: Bank;
        bank?: Bank;
      }>("/api/banks/compare/apply", {
        method: "POST",
        body: JSON.stringify({
          leftBankId: compareLeftBankId,
          rightBankId: compareRightBankId,
          action,
          name: mergeBankName,
        }),
      });

      setCompareResult(data.comparison);
      await refreshBanks();
      if (
        activeBankId &&
        ((action === "left-to-right" && activeBankId === compareRightBankId) ||
          (action === "right-to-left" && activeBankId === compareLeftBankId))
      ) {
        await refreshQuestions(activeBankId);
      }

      if (action === "merge") {
        setNotice(`已合成新题库「${data.bank?.name ?? mergeBankName}」，共导入 ${data.inserted.length} 道题。`);
      } else {
        setNotice(`已导入 ${data.inserted.length} 道题，跳过 ${data.skipped.length} 道重复题。`);
      }
    } catch (error) {
      setNotice(toMessage(error));
    } finally {
      setCompareActionBusy(null);
    }
  }

  async function saveQuestion() {
    if (!activeBankId) return;
    try {
      const payload = draftToQuestionInput(draft, "manual");
      if (editingQuestionId) {
        const data = await api<{ question: Question }>(`/api/questions/${editingQuestionId}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        setQuestionSheetOpen(false);
        setEditingQuestionId(null);
        setDraft(EMPTY_DRAFT);
        mergeUpdatedQuestion(data.question);
        await refreshBanks();
        setNotice("错题已更新。");
        return;
      }

      const data = await api<{
        inserted: Question[];
        skipped: Array<{ duplicate: Question }>;
      }>(`/api/banks/${activeBankId}/questions`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setQuestionSheetOpen(false);
      setDraft(EMPTY_DRAFT);
      await refreshQuestions(activeBankId);
      await refreshBanks();
      setNotice(
        data.inserted.length > 0
          ? "错题已添加。"
          : `发现重复题：${data.skipped[0]?.duplicate.stem ?? ""}`,
      );
    } catch (error) {
      setNotice(toMessage(error));
    }
  }

  function openAddQuestion() {
    setEditingQuestionId(null);
    setDraft(EMPTY_DRAFT);
    setQuestionSheetOpen(true);
  }

  function openEditQuestion(question: Question) {
    setEditingQuestionId(question.id);
    setDraft(questionToDraft(question));
    setQuestionSheetOpen(true);
  }

  function exportActiveBank() {
    if (!activeBankId) return;
    window.location.href = `/api/banks/${activeBankId}/export`;
  }

  async function removeQuestion(questionId: string) {
    if (!window.confirm("确定删除这道错题吗？")) return;
    try {
      await api(`/api/questions/${questionId}`, { method: "DELETE" });
      setQuestions((current) => current.filter((question) => question.id !== questionId));
      await refreshBanks();
      setNotice("错题已删除。");
    } catch (error) {
      setNotice(toMessage(error));
    }
  }

  function changeImportMode(mode: ImportMode) {
    setImportMode(mode);
    setImportItems([]);
    setImportOcrText("");
    setNotice("");
  }

  async function recognizeActiveImport() {
    if (importMode === "documents") {
      await recognizeImportDocuments();
      return;
    }

    if (importMode === "text") {
      await recognizeImportText();
      return;
    }
  }

  async function recognizeImportImages(mode: ImageRecognizeMode) {
    if (!activeBankId || importFiles.length === 0) return;
    const oversized = importFiles.find((file) => file.size > MAX_IMPORT_IMAGE_BYTES);
    if (oversized) {
      setNotice(`图片 ${oversized.name} 仍然超过 ${formatBytes(MAX_IMPORT_IMAGE_BYTES)}。`);
      return;
    }

    const batches = buildImportFileBatches(importFiles);
    if (batches.length === 0) return;

    setImportBusy(true);
    setImportItems([]);
    setImportOcrText("");
    setNotice("");

    try {
      if (await reloadIfOutdated("网站刚更新，已自动刷新到新版本，请重新选择图片后再识别。")) return;
      const capability = importCapability ?? (await refreshImportCapability());
      if (!capability?.supportsTextImport && !capability?.supportsImageImport) {
        setNotice(capability?.textMessage ?? "当前没有可用的导入能力。");
        return;
      }

      if (mode === "ocr") {
        if (!capability?.supportsTextImport) {
          setNotice(capability?.textMessage ?? "当前没有可用的 OCR 文字解析能力。");
          return;
        }
        await recognizeImagesWithBrowserOcr(activeBankId);
        return;
      }

      // AI path: OpenAI direct import, or Gemini/Workers vision with OCR fallback.
      if (capability?.supportsImageImport) {
        await recognizeCompressedImageBatches(activeBankId, batches);
        return;
      }

      if (capability?.supportsVisionOcr && capability?.supportsTextImport) {
        // Falls back to local Paddle OCR for the images vision could not read.
        await recognizeImagesWithVisionOcr(activeBankId, capability);
        return;
      }

      if (capability?.supportsTextImport) {
        setNotice("当前未配置 AI 视觉，已改用本地 OCR。");
        await recognizeImagesWithBrowserOcr(activeBankId);
        return;
      }

      setNotice(capability?.textMessage ?? "当前没有可用的导入能力。");
    } catch (error) {
      setNotice(toMessage(error));
    } finally {
      setImportBusy(false);
    }
  }

  async function recognizeCompressedImageBatches(bankId: string, batches: File[][]) {
    const recognizedItems: ImportItem[] = [];
    const failedBatches: string[] = [];

    for (const [index, batch] of batches.entries()) {
      setNotice(`正在识别第 ${index + 1} / ${batches.length} 批（${batch.length} 张）。`);

      try {
        const formData = new FormData();
        batch.forEach((file) => formData.append("images", file));
        appendImportGuidance(formData, recognizedItems.length);
        const data = await api<{ items: ImportItem[] }>(
          `/api/banks/${bankId}/import`,
          {
            method: "POST",
            body: formData,
          },
        );
        recognizedItems.push(...data.items);
        setImportItems(mergeImportItems(questions, recognizedItems));
      } catch (error) {
        const message = toMessage(error);
        failedBatches.push(`第 ${index + 1} 批：${message}`);
        if (isImportConfigurationError(message)) break;
      }
    }

    finishImportPreview(recognizedItems, failedBatches);
  }

  async function recognizeImagesWithVisionOcr(bankId: string, capability: ImportCapability) {
    const engineLabel =
      capability.visionEngine === "gemini"
        ? "Gemini 视觉"
        : capability.visionEngine === "openai"
          ? "OpenAI 视觉"
          : capability.visionEngine === "workers-ai"
            ? "Cloudflare 视觉"
            : "视觉模型";
    const files = importFiles;
    // Uncompressed originals, same order, for local OCR of the images vision missed.
    const sourceFiles =
      importSourceFiles.length === files.length ? importSourceFiles : files;
    const pagesByIndex: (ImportTextPage | null)[] = files.map(() => null);
    const failedIndexes: number[] = [];
    const failureReasons: string[] = [];
    const models = new Set<string>();
    const startedAt = Date.now();

    // Batch by count and bytes so a request never exceeds the server's limits.
    const visionBatches = batchFilesByLimits(
      files.map((file, index) => ({ file, index, size: file.size })),
      VISION_OCR_BATCH_COUNT,
      MAX_VISION_OCR_BATCH_BYTES,
    );

    for (const [batchIndex, batch] of visionBatches.entries()) {
      setNotice(
        `正在用${engineLabel}识别第 ${batchIndex + 1} / ${visionBatches.length} 批图片（${batch.length} 张同时识别）。`,
      );
      try {
        const formData = new FormData();
        batch.forEach(({ file }) => formData.append("images", file));
        const data = await api<VisionOcrResponse>(`/api/banks/${bankId}/import-vision-ocr`, {
          method: "POST",
          body: formData,
        });
        const answered = new Set<number>();
        for (const page of data.pages ?? []) {
          const item = batch[page.index];
          if (!item) continue;
          pagesByIndex[item.index] = { fileName: page.fileName, text: page.text };
          answered.add(page.index);
        }
        for (const diagnostic of data.diagnostics ?? []) {
          if (diagnostic.ok && diagnostic.model) models.add(diagnostic.model);
        }
        for (const failure of data.failures ?? []) {
          failureReasons.push(failure.message);
        }
        batch.forEach((item, position) => {
          if (!answered.has(position)) failedIndexes.push(item.index);
        });
      } catch (error) {
        failureReasons.push(toMessage(error));
        failedIndexes.push(...batch.map((item) => item.index));
      }
    }

    const visionSeconds = Math.round((Date.now() - startedAt) / 1000);
    let localOcrError = "";
    if (failedIndexes.length > 0) {
      const reason = shortenNotice(failureReasons[0] ?? "");
      setNotice(
        `${failedIndexes.length} 张图片视觉识别失败，改用本地 Paddle OCR 识别这几张${reason ? `（${reason}）` : ""}。`,
      );
      try {
        const localPages = await runBrowserOcr(
          failedIndexes.map((index) => sourceFiles[index]),
          setNotice,
        );
        localPages.forEach((page, position) => {
          pagesByIndex[failedIndexes[position]] = page;
        });
      } catch (error) {
        localOcrError = toMessage(error);
      }
    }

    const pages = pagesByIndex.filter((page): page is ImportTextPage => page !== null);
    if (pages.length === 0) {
      throw new Error(
        localOcrError || failureReasons[0] || "视觉 OCR 没有返回文字，请重试或改用更清晰的截图。",
      );
    }

    const visionCount = files.length - failedIndexes.length;
    const summary = [
      visionCount > 0
        ? `${engineLabel}识别 ${visionCount} 张，用时 ${visionSeconds} 秒${models.size ? `（${[...models].join("、")}）` : ""}`
        : "",
      failedIndexes.length > 0 && !localOcrError ? `本地 OCR 识别 ${failedIndexes.length} 张` : "",
      localOcrError ? `${files.length - pages.length} 张未能识别（${shortenNotice(localOcrError)}）` : "",
    ]
      .filter(Boolean)
      .join("，");

    await recognizeTextPages(bankId, pages, "图片", `${summary}，正在用 DeepSeek 解析`);
  }

  async function recognizeImagesWithBrowserOcr(bankId: string) {
    const sourceFiles = importSourceFiles.length > 0 ? importSourceFiles : importFiles;
    setNotice("正在加载 PaddleOCR，模型会保存在本机，刷新后无需重新下载。");
    const pages = await runBrowserOcr(sourceFiles, setNotice);
    await recognizeTextPages(bankId, pages, "图片", "本地 OCR 完成，正在用 DeepSeek 解析");
  }

  async function recognizeImportDocuments() {
    if (!activeBankId || importDocumentFiles.length === 0) return;

    setImportBusy(true);
    setImportItems([]);
    setImportOcrText("");
    setNotice("");

    try {
      if (await reloadIfOutdated("网站刚更新，已自动刷新到新版本，请重新选择文档后再识别。")) return;
      const capability = importCapability ?? (await refreshImportCapability());
      if (!capability?.supportsTextImport) {
        setNotice(capability?.textMessage ?? "当前没有可用的文字导入能力。");
        return;
      }

      setNotice("正在读取文档文字。");
      const formData = new FormData();
      importDocumentFiles.forEach((file) => formData.append("documents", file));
      const data = await api<{ pages: ImportTextPage[] }>(
        `/api/banks/${activeBankId}/import-document`,
        {
          method: "POST",
          body: formData,
        },
      );
      await recognizeTextPages(activeBankId, data.pages, "文档", "文档已读取，正在用 DeepSeek 解析");
    } catch (error) {
      setNotice(toMessage(error));
    } finally {
      setImportBusy(false);
    }
  }

  async function recognizeImportText() {
    if (!activeBankId) return;
    const text = normalizeOcrImportText(importRawText);
    if (text.length < 10) {
      setNotice("请粘贴更完整的题目文字。");
      return;
    }

    setImportBusy(true);
    setImportItems([]);
    setImportOcrText("");
    setNotice("");

    try {
      const outdated = await reloadIfOutdated(
        "网站刚更新，已自动刷新到新版本，粘贴的文字已保留，请重新打开导入后再识别。",
        importRawText,
      );
      if (outdated) return;
      const capability = importCapability ?? (await refreshImportCapability());
      if (!capability?.supportsTextImport) {
        setNotice(capability?.textMessage ?? "当前没有可用的文字导入能力。");
        return;
      }

      await recognizeTextPages(
        activeBankId,
        [{ fileName: "粘贴文字", text }],
        "文本",
        "正在用 DeepSeek 解析",
      );
    } catch (error) {
      setNotice(toMessage(error));
    } finally {
      setImportBusy(false);
    }
  }

  async function recognizeTextPages(
    bankId: string,
    pages: ImportTextPage[],
    sourceLabel: string,
    progressPrefix: string,
  ) {
    const fullText = formatTextPages(pages, sourceLabel);
    setImportOcrText(fullText);

    if (!fullText.trim()) {
      throw new Error(`${sourceLabel}里没有读取到文字。`);
    }

    const textBatches = buildImportTextBatches(pages, sourceLabel);
    if (textBatches.length === 0) {
      throw new Error(`${sourceLabel}里没有可解析的文字。`);
    }

    const recognizedItems: ImportItem[] = [];
    let previousBatchText = "";
    let previousBatchItems: ImportItem[] = [];
    const failedBatches: string[] = [];

    for (const [index, text] of textBatches.entries()) {
      const memory =
        index === 0
          ? ""
          : buildImportBatchMemory(
              previousBatchText,
              previousBatchItems.map((item) => item.question),
            );
      setNotice(
        `${progressPrefix}第 ${index + 1} / ${textBatches.length} 小批。已识别 ${recognizedItems.length} 道。`,
      );
      try {
        const data = await api<{ items: ImportItem[] }>(
          `/api/banks/${bankId}/import-text`,
          {
            method: "POST",
            body: JSON.stringify({
              text,
              memory,
              ...importGuidanceFields(recognizedItems.length),
            }),
          },
        );
        recognizedItems.push(...data.items);
        previousBatchText = text;
        previousBatchItems = data.items;
        setImportItems(mergeImportItems(questions, recognizedItems));
      } catch (error) {
        previousBatchText = text;
        previousBatchItems = [];
        failedBatches.push(`第 ${index + 1} 小批：${toMessage(error)}`);
      }
    }

    finishImportPreview(recognizedItems, failedBatches);
  }

  function finishImportPreview(recognizedItems: ImportItem[], failedBatches: string[]) {
    const mergedItems = mergeImportItems(questions, recognizedItems);
    setImportItems(mergedItems);
    const skippedCount = mergedItems.filter((item) => item.duplicate).length;

    if (failedBatches.length > 0) {
      setNotice(
        mergedItems.length > 0
          ? `已识别 ${mergedItems.length} 道题，${skippedCount} 道疑似重复。${failedBatches[0]}`
          : summarizeFailedBatches(failedBatches),
      );
    } else {
      setNotice(`识别到 ${mergedItems.length} 道题，${skippedCount} 道疑似重复。`);
    }
  }

  function importGuidanceFields(alreadyRecognized = 0) {
    return parseImportGuidance({
      expectedCount: importExpectedCount,
      alreadyRecognized,
      userPrompt: importUserPrompt,
    });
  }

  function appendImportGuidance(formData: FormData, alreadyRecognized = 0) {
    const guidance = importGuidanceFields(alreadyRecognized);
    if (guidance.expectedCount) {
      formData.append("expectedCount", String(guidance.expectedCount));
    }
    if (guidance.alreadyRecognized) {
      formData.append("alreadyRecognized", String(guidance.alreadyRecognized));
    }
    if (guidance.userPrompt) {
      formData.append("userPrompt", guidance.userPrompt);
    }
  }

  async function prepareImportFiles(files: File[]) {
    setImportBusy(true);
    setNotice("");
    setImportItems([]);
    setImportOcrText("");

    try {
      const selectedFiles = files.filter((file) => file.type.startsWith("image/"));
      if (selectedFiles.length === 0) {
        setImportFiles([]);
        setNotice("请选择图片文件。");
        return;
      }

      if (selectedFiles.length > MAX_IMPORT_IMAGE_SELECTION) {
        setImportFiles([]);
        setNotice(`单次最多选择 ${MAX_IMPORT_IMAGE_SELECTION} 张图片。`);
        return;
      }

      setImportSourceFiles(selectedFiles);
      let compressedCount = 0;
      const compressedFiles = await mapWithConcurrency(
        selectedFiles,
        IMPORT_IMAGE_COMPRESSION_CONCURRENCY,
        async (file) => {
          const compressedFile = await compressImportImage(file);
          compressedCount += 1;
          setNotice(`正在压缩图片 ${compressedCount} / ${selectedFiles.length}。`);
          return compressedFile;
        },
      );
      const totalBytes = compressedFiles.reduce((sum, file) => sum + file.size, 0);
      const visionBatches = batchFilesByLimits(
        compressedFiles,
        VISION_OCR_BATCH_COUNT,
        MAX_VISION_OCR_BATCH_BYTES,
      ).length;

      setImportFiles(compressedFiles);

      const messages: string[] = [];
      if (selectedFiles.length !== files.length) {
        messages.push("已忽略非图片文件。");
      }
      messages.push(
        `已准备 ${compressedFiles.length} 张图片，压缩后 ${formatBytes(totalBytes)}。建议一次 ${VISION_OCR_BATCH_COUNT} 张，当前约 ${visionBatches} 批。`,
      );
      setNotice(messages.join(" "));
    } catch (error) {
      setImportFiles([]);
      setNotice(toMessage(error));
    } finally {
      setImportBusy(false);
    }
  }

  function prepareDocumentFiles(files: File[]) {
    setNotice("");
    setImportItems([]);
    setImportOcrText("");

    const selectedFiles = files.filter(isSupportedImportDocumentFile);
    if (selectedFiles.length === 0) {
      setImportDocumentFiles([]);
      setNotice("请选择 DOCX、TXT 或 MD 文档。");
      return;
    }

    if (selectedFiles.length > IMPORT_DOCUMENT_BATCH_COUNT) {
      setImportDocumentFiles([]);
      setNotice(`单批最多读取 ${IMPORT_DOCUMENT_BATCH_COUNT} 个文档。`);
      return;
    }

    const oversized = selectedFiles.find((file) => file.size > MAX_IMPORT_DOCUMENT_BYTES);
    if (oversized) {
      setImportDocumentFiles([]);
      setNotice(`文档 ${oversized.name} 超过 ${formatBytes(MAX_IMPORT_DOCUMENT_BYTES)}。`);
      return;
    }

    const totalBytes = selectedFiles.reduce((sum, file) => sum + file.size, 0);
    if (totalBytes > MAX_IMPORT_DOCUMENT_BATCH_BYTES) {
      setImportDocumentFiles([]);
      setNotice(`单批文档总大小不能超过 ${formatBytes(MAX_IMPORT_DOCUMENT_BATCH_BYTES)}。`);
      return;
    }

    setImportDocumentFiles(selectedFiles);
    const messages: string[] = [];
    if (selectedFiles.length !== files.length) {
      messages.push("已忽略暂不支持的文件。");
    }
    messages.push(`已准备 ${selectedFiles.length} 个文档，合计 ${formatBytes(totalBytes)}。`);
    setNotice(messages.join(" "));
  }

  async function commitImportItems() {
    if (!activeBankId || importCommitBusy) return;
    const selected = importItems.filter(
      (item) => item.selected && (!item.duplicate || hasAppendableEssayParts(item.duplicate)),
    );
    const explanationUpdates = importItems.filter(
      (item) => item.updateExplanation && item.canUpdateExplanation && item.duplicate,
    );
    if (selected.length === 0 && explanationUpdates.length === 0) return;

    const batchSize = QUESTION_COMMIT_BATCH_SIZE;
    const totalBatches = Math.ceil(selected.length / batchSize);
    let insertedTotal = 0;
    let skippedTotal = 0;
    let updatedTotal = 0;
    let appendedTotal = 0;

    setImportCommitBusy(true);
    setNotice("");

    try {
      for (const [index, item] of explanationUpdates.entries()) {
        const existing = questions.find((question) => question.id === item.duplicate?.questionId);
        if (!existing) continue;
        setNotice(`正在更新解析 ${index + 1} / ${explanationUpdates.length}…`);
        const data = await api<{ question: Question }>(`/api/questions/${existing.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            type: existing.type,
            category: existing.category,
            stem: existing.stem,
            options: existing.options,
            answer: existing.answer,
            explanation: item.question.explanation ?? "",
            note: existing.note,
          } satisfies NewQuestionInput),
        });
        mergeUpdatedQuestion(data.question);
        updatedTotal += 1;
      }

      for (let index = 0; index < selected.length; index += batchSize) {
        const batchNumber = Math.floor(index / batchSize) + 1;
        const batch = selected.slice(index, index + batchSize).map((item) => item.question);
        setNotice(
          totalBatches > 1
            ? `正在添加第 ${batchNumber} / ${totalBatches} 批，每批最多 ${batchSize} 道题…`
            : `正在添加 ${batch.length} 道题…`,
        );
        const data = await api<{
          inserted: Question[];
          skipped: unknown[];
          appended?: Question[];
        }>(
          `/api/banks/${activeBankId}/questions`,
          {
            method: "POST",
            body: JSON.stringify({ questions: batch }),
          },
        );
        insertedTotal += data.inserted.length;
        skippedTotal += data.skipped.length;
        appendedTotal += data.appended?.length ?? 0;
      }

      setImportSheetOpen(false);
      setImportSourceFiles([]);
      setImportFiles([]);
      setImportDocumentFiles([]);
      setImportRawText("");
      setImportItems([]);
      setImportOcrText("");
      await refreshQuestions(activeBankId);
      await refreshBanks();
      const parts: string[] = [];
      if (insertedTotal > 0) parts.push(`已添加 ${insertedTotal} 道题`);
      if (appendedTotal > 0) parts.push(`合并 ${appendedTotal} 道大题`);
      if (skippedTotal > 0) parts.push(`跳过 ${skippedTotal} 道重复题`);
      if (updatedTotal > 0) parts.push(`更新 ${updatedTotal} 道解析`);
      setNotice(`${parts.join("，") || "没有需要保存的题目"}。`);
    } catch (error) {
      setNotice(toMessage(error));
      if (updatedTotal > 0) {
        await refreshQuestions(activeBankId);
        await refreshBanks();
      }
    } finally {
      setImportCommitBusy(false);
    }
  }

  function startPractice() {
    const ordered = [...visibleQuestions].sort((left, right) =>
      left.createdAt.localeCompare(right.createdAt),
    );
    if (ordered.length === 0) {
      setNotice("当前筛选下没有题目。");
      return;
    }
    setPracticeQuestions(ordered);
    setPracticeIndex(0);
    setPracticeAnswer([]);
    setPracticeRevealed(false);
    setScreen("practice");
  }

  function openExamSetup(mode: ExamMode) {
    setExamMode(mode);
    setScreen("examSetup");
  }

  function startExam(mode = examMode) {
    const pool = visibleQuestions;
    if (pool.length === 0) {
      setNotice("当前筛选下没有题目。");
      return;
    }
    const picked = shuffle(pool).slice(0, mode === "full" ? pool.length : Math.min(examCount, pool.length));
    setExamQuestions(picked);
    setExamIndex(0);
    setExamAnswers({});
    setScreen("exam");
  }

  function answerPractice(question: Question, value: string) {
    if (question.type === "essay") {
      setPracticeAnswer([value]);
      return;
    }

    if (question.type === "multiple") {
      setPracticeAnswer((current) => toggleValue(current, value));
      return;
    }
    setPracticeAnswer([value]);
    setPracticeRevealed(true);
  }

  function goNextPractice() {
    if (practiceIndex + 1 >= practiceQuestions.length) {
      setScreen("questions");
      return;
    }
    setPracticeIndex((index) => index + 1);
    setPracticeAnswer([]);
    setPracticeRevealed(false);
  }

  function answerExam(question: Question, value: string) {
    setExamAnswers((current) => {
      const existing = current[question.id] ?? [];
      return {
        ...current,
        [question.id]:
          question.type === "multiple" ? toggleValue(existing, value) : [value],
      };
    });
  }

  function goNextExam() {
    if (examIndex + 1 >= examQuestions.length) {
      setScreen("examResult");
      return;
    }
    setExamIndex((index) => index + 1);
  }

  const shellClass = screen === "banks" ? "app-shell app-shell-home" : "app-shell";
  const requestBusy =
    importBusy ||
    importCommitBusy ||
    compareBusy ||
    compareActionBusy !== null;
  const toastMessage = notice || (requestBusy ? "处理中…" : "");

  return (
    <main className={shellClass}>
      <div className="app-bg-grid" aria-hidden="true" />
      {requestBusy ? <div className="request-blocker" aria-hidden="true" /> : null}
      {toastMessage ? (
        <div
          className={`toast ${requestBusy ? "toast-busy" : "toast-idle"}`}
          role="status"
          aria-live="polite"
          aria-busy={requestBusy}
        >
          {requestBusy ? <Loader2 className="toast-spinner spin" size={16} /> : null}
          <span>{toastMessage}</span>
          {!requestBusy ? (
            <button className="icon-button" onClick={() => setNotice("")} aria-label="关闭提示">
              <X size={16} />
            </button>
          ) : null}
        </div>
      ) : null}

      {screen === "banks" ? (
        <BanksScreen
          banks={banks}
          loadState={loadState}
          newBankName={newBankName}
          editingBankId={editingBankId}
          editingBankName={editingBankName}
          onNameChange={setNewBankName}
          onCreate={createNewBank}
          onOpen={openBank}
          onDelete={removeBank}
          onStartEdit={(bank) => {
            setEditingBankId(bank.id);
            setEditingBankName(bank.name);
          }}
          onEditNameChange={setEditingBankName}
          onSaveEdit={saveBankName}
          onCancelEdit={() => setEditingBankId(null)}
          onCompare={() => openCompare()}
        />
      ) : null}

      {screen === "questions" && activeBank ? (
        <QuestionsScreen
          bank={activeBank}
          questions={questions}
          visibleQuestions={visibleQuestions}
          categories={categories}
          typeFilter={typeFilter}
          categoryFilter={categoryFilter}
          searchText={searchText}
          expandedQuestionId={expandedQuestionId}
          loadState={loadState}
          onBack={() => setScreen("banks")}
          onTypeFilter={setTypeFilter}
          onCategoryFilter={setCategoryFilter}
          onSearch={setSearchText}
          onToggleExpand={(id) =>
            setExpandedQuestionId((current) => (current === id ? null : id))
          }
          onAdd={openAddQuestion}
          onImport={openImportSheet}
          onCompare={() => openCompare(activeBank.id)}
          onExport={exportActiveBank}
          onDeleteQuestion={removeQuestion}
          onEditQuestion={openEditQuestion}
          onQuestionUpdated={mergeUpdatedQuestion}
          onPractice={startPractice}
          onRandomExam={() => openExamSetup("random")}
          onFullExam={() => openExamSetup("full")}
        />
      ) : null}

      {screen === "practice" ? (
        <PracticeScreen
          questions={practiceQuestions}
          index={practiceIndex}
          answer={practiceAnswer}
          revealed={practiceRevealed}
          onBack={() => setScreen("questions")}
          onAnswer={answerPractice}
          onReveal={() => setPracticeRevealed(true)}
          onNext={goNextPractice}
          onQuestionUpdated={mergeUpdatedQuestion}
        />
      ) : null}

      {screen === "examSetup" && activeBank ? (
        <ExamSetupScreen
          bank={activeBank}
          mode={examMode}
          visibleCount={visibleQuestions.length}
          examCount={examCount}
          typeFilter={typeFilter}
          categoryFilter={categoryFilter}
          categories={categories}
          onBack={() => setScreen("questions")}
          onCount={setExamCount}
          onTypeFilter={setTypeFilter}
          onCategoryFilter={setCategoryFilter}
          onStart={() => startExam(examMode)}
        />
      ) : null}

      {screen === "exam" ? (
        <ExamScreen
          questions={examQuestions}
          index={examIndex}
          answers={examAnswers}
          onBack={() => setScreen("questions")}
          onAnswer={answerExam}
          onNext={goNextExam}
        />
      ) : null}

      {screen === "examResult" ? (
        <ExamResultScreen
          questions={examQuestions}
          answers={examAnswers}
          result={examResult}
          onBack={() => setScreen("questions")}
          onRestart={() => setScreen("examSetup")}
          mode={examMode}
          onQuestionUpdated={mergeUpdatedQuestion}
        />
      ) : null}

      {questionSheetOpen ? (
        <QuestionSheet
          title={editingQuestionId ? "编辑错题" : "手动添加错题"}
          saveLabel={editingQuestionId ? "保存修改" : "保存错题"}
          draft={draft}
          onChange={setDraft}
          onClose={() => {
            setQuestionSheetOpen(false);
            setEditingQuestionId(null);
            setDraft(EMPTY_DRAFT);
          }}
          onSave={saveQuestion}
        />
      ) : null}

      {importSheetOpen ? (
        <ImportSheet
          mode={importMode}
          capability={importCapability}
          imageFiles={importFiles}
          documentFiles={importDocumentFiles}
          rawText={importRawText}
          items={importItems}
          ocrText={importOcrText}
          expectedCount={importExpectedCount}
          userPrompt={importUserPrompt}
          busy={importBusy}
          commitBusy={importCommitBusy}
          onMode={changeImportMode}
          onFiles={(files) => void prepareImportFiles(files)}
          onDocumentFiles={prepareDocumentFiles}
          onRawText={setImportRawText}
          onExpectedCount={setImportExpectedCount}
          onUserPrompt={setImportUserPrompt}
          onItems={setImportItems}
          onRecognize={() => void recognizeActiveImport()}
          onRecognizeImages={(mode) => void recognizeImportImages(mode)}
          onCommit={() => void commitImportItems()}
          onClose={() => {
            if (importBusy || importCommitBusy) return;
            setImportSheetOpen(false);
          }}
        />
      ) : null}

      {compareSheetOpen ? (
        <CompareSheet
          banks={banks}
          leftBankId={compareLeftBankId}
          rightBankId={compareRightBankId}
          result={compareResult}
          busy={compareBusy}
          actionBusy={compareActionBusy}
          mergeBankName={mergeBankName}
          onLeftBank={changeCompareLeftBankId}
          onRightBank={changeCompareRightBankId}
          onMergeBankName={setMergeBankName}
          onCompare={() => void runBankCompare()}
          onApply={(action) => void applyBankCompareAction(action)}
          onClose={() => {
            if (compareBusy || compareActionBusy !== null) return;
            setCompareSheetOpen(false);
          }}
        />
      ) : null}
    </main>
  );
}

function BanksScreen(props: {
  banks: Bank[];
  loadState: LoadState;
  newBankName: string;
  editingBankId: string | null;
  editingBankName: string;
  onNameChange: (value: string) => void;
  onCreate: () => void;
  onOpen: (bankId: string) => void;
  onDelete: (bankId: string) => void;
  onStartEdit: (bank: Bank) => void;
  onEditNameChange: (value: string) => void;
  onSaveEdit: (bankId: string) => void;
  onCancelEdit: () => void;
  onCompare: () => void;
}) {
  const totalQuestions = props.banks.reduce((sum, bank) => sum + bank.total, 0);

  return (
    <section className="home-screen">
      <header className="hero-band">
        <div className="brand-row">
          <div className="brand-mark">
            <Sparkles size={20} />
          </div>
          <div>
            <p className="eyebrow">内部错题库</p>
            <h1>小群错题</h1>
          </div>
        </div>
        <div className="hero-stats">
          <span>{props.banks.length} 个题库</span>
          <span>{totalQuestions} 道错题</span>
        </div>
      </header>

      <section className="create-band">
        <div className="input-wrap">
          <PencilLine size={18} />
          <input
            value={props.newBankName}
            onChange={(event) => props.onNameChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") props.onCreate();
            }}
            placeholder="新建题库名称"
          />
        </div>
        <button className="primary-button" onClick={props.onCreate}>
          <Plus size={18} />
          新建
        </button>
      </section>

      <div className="home-actions">
        <button
          className="secondary-button wide"
          onClick={props.onCompare}
          disabled={props.banks.length < 2}
        >
          <GitCompareArrows size={17} />
          对比题库
        </button>
      </div>

      <section className="bank-list" aria-label="错题库列表">
        {props.loadState === "loading" && props.banks.length === 0 ? (
          <EmptyState icon={Loader2} title="正在读取题库" />
        ) : null}
        {props.loadState !== "loading" && props.banks.length === 0 ? (
          <EmptyState icon={FileQuestion} title="还没有题库" />
        ) : null}
        {props.banks.map((bank) => (
          <article className="bank-card" key={bank.id}>
            {props.editingBankId === bank.id ? (
              <div className="rename-row">
                <input
                  value={props.editingBankName}
                  onChange={(event) => props.onEditNameChange(event.target.value)}
                  autoFocus
                />
                <button className="icon-button solid" onClick={() => props.onSaveEdit(bank.id)} aria-label="保存名称">
                  <Save size={16} />
                </button>
                <button className="icon-button" onClick={props.onCancelEdit} aria-label="取消修改">
                  <X size={16} />
                </button>
              </div>
            ) : (
              <button className="bank-open" onClick={() => props.onOpen(bank.id)}>
                <div>
                  <h2>{bank.name}</h2>
                  <p>{bank.total} 道题</p>
                  <BankDateMeta bank={bank} />
                </div>
                <ChevronRight size={22} />
              </button>
            )}
            <div className="type-counts">
              {QUESTION_TYPES.map((type) => (
                <span key={type}>
                  {QUESTION_TYPE_LABEL[type]} {bank.counts[type]}
                </span>
              ))}
            </div>
            <div className="card-actions">
              <button className="ghost-button" onClick={() => props.onStartEdit(bank)}>
                <Edit3 size={16} />
                改名
              </button>
              <button className="ghost-button danger" onClick={() => props.onDelete(bank.id)}>
                <Trash2 size={16} />
                删除
              </button>
            </div>
          </article>
        ))}
      </section>
    </section>
  );
}

function QuestionsScreen(props: {
  bank: Bank;
  questions: Question[];
  visibleQuestions: Question[];
  categories: string[];
  typeFilter: TypeFilter;
  categoryFilter: string;
  searchText: string;
  expandedQuestionId: string | null;
  loadState: LoadState;
  onBack: () => void;
  onTypeFilter: (type: TypeFilter) => void;
  onCategoryFilter: (category: string) => void;
  onSearch: (value: string) => void;
  onToggleExpand: (id: string) => void;
  onAdd: () => void;
  onImport: () => void;
  onCompare: () => void;
  onExport: () => void;
  onDeleteQuestion: (questionId: string) => void;
  onEditQuestion: (question: Question) => void;
  onQuestionUpdated: (question: Question) => void;
  onPractice: () => void;
  onRandomExam: () => void;
  onFullExam: () => void;
}) {
  return (
    <section className="workspace-screen">
      <TopBar title={props.bank.name} onBack={props.onBack}>
        <button className="icon-button solid" onClick={props.onCompare} aria-label="对比题库">
          <GitCompareArrows size={18} />
        </button>
        <button className="icon-button solid" onClick={props.onImport} aria-label="图片导入">
          <ImageUp size={18} />
        </button>
        <button className="icon-button solid" onClick={props.onAdd} aria-label="手动添加">
          <Plus size={18} />
        </button>
      </TopBar>

      <div className="bank-date-strip">
        <BankDateMeta bank={props.bank} />
      </div>

      <div className="action-strip">
        <button className="mode-button" onClick={props.onPractice}>
          <Play size={17} />
          测试
        </button>
        <button className="mode-button" onClick={props.onRandomExam}>
          <Timer size={17} />
          随机考试
        </button>
        <button className="mode-button" onClick={props.onFullExam}>
          <Shuffle size={17} />
          全量考试
        </button>
      </div>

      <div className="bank-tool-row">
        <button className="secondary-button" onClick={props.onCompare}>
          <GitCompareArrows size={17} />
          对比题库
        </button>
        <button className="secondary-button" onClick={props.onExport}>
          <Download size={17} />
          导出 Word
        </button>
      </div>

      <div className="filter-panel">
        <div className="search-wrap">
          <Search size={17} />
          <input
            value={props.searchText}
            onChange={(event) => props.onSearch(event.target.value)}
            placeholder="搜索题干、分类、笔记"
          />
        </div>
        <TypeSegment value={props.typeFilter} onChange={props.onTypeFilter} counts={props.bank.counts} />
        <CategoryChips
          categories={props.categories}
          value={props.categoryFilter}
          onChange={props.onCategoryFilter}
        />
      </div>

      <div className="question-total">
        <Filter size={16} />
        <span>{props.visibleQuestions.length} / {props.questions.length} 道</span>
      </div>

      <section className="question-list">
        {props.loadState === "loading" && props.questions.length === 0 ? (
          <EmptyState icon={Loader2} title="正在读取错题" />
        ) : null}
        {props.loadState !== "loading" && props.questions.length === 0 ? (
          <EmptyState icon={ListChecks} title="还没有错题" />
        ) : null}
        {props.questions.length > 0 && props.visibleQuestions.length === 0 ? (
          <EmptyState icon={Search} title="没有匹配的题目" />
        ) : null}
        {props.visibleQuestions.map((question) => (
          <QuestionCard
            key={question.id}
            question={question}
            expanded={props.expandedQuestionId === question.id}
            onToggle={() => props.onToggleExpand(question.id)}
            onDelete={() => props.onDeleteQuestion(question.id)}
            onEdit={() => props.onEditQuestion(question)}
            onQuestionUpdated={props.onQuestionUpdated}
          />
        ))}
      </section>
    </section>
  );
}

function PracticeScreen(props: {
  questions: Question[];
  index: number;
  answer: string[];
  revealed: boolean;
  onBack: () => void;
  onAnswer: (question: Question, value: string) => void;
  onReveal: () => void;
  onNext: () => void;
  onQuestionUpdated: (question: Question) => void;
}) {
  const question = props.questions[props.index];
  if (!question) return null;
  const correct = isCorrect(question, props.answer);

  return (
    <SessionScreen
      title="测试"
      index={props.index}
      total={props.questions.length}
      onBack={props.onBack}
    >
      <QuestionStage
        key={question.id}
        question={question}
        answer={props.answer}
        reveal={props.revealed}
        onAnswer={(value) => props.onAnswer(question, value)}
      />
      <div className="session-footer">
        {question.type === "multiple" && !props.revealed ? (
          <button className="primary-button wide" onClick={props.onReveal}>
            <Check size={18} />
            确认答案
          </button>
        ) : null}
        {question.type === "essay" && !props.revealed ? (
          <button className="primary-button wide" onClick={props.onReveal}>
            <ChevronDown size={18} />
            查看参考答案
          </button>
        ) : null}
        {props.revealed ? (
          <>
            <div className={correct || question.type === "essay" ? "result-line ok" : "result-line bad"}>
              {question.type === "essay" ? (
                <FileQuestion size={18} />
              ) : correct ? (
                <CheckCircle2 size={18} />
              ) : (
                <CircleX size={18} />
              )}
              <span>{question.type === "essay" ? "参考答案" : correct ? "回答正确" : "回答错误"}</span>
            </div>
            <AnswerPanel
              key={question.id}
              question={question}
              onQuestionUpdated={props.onQuestionUpdated}
            />
            <button className="primary-button wide" onClick={props.onNext}>
              <ChevronRight size={18} />
              {props.index + 1 >= props.questions.length ? "完成" : "下一题"}
            </button>
          </>
        ) : null}
      </div>
    </SessionScreen>
  );
}

function ExamSetupScreen(props: {
  bank: Bank;
  mode: ExamMode;
  visibleCount: number;
  examCount: number;
  typeFilter: TypeFilter;
  categoryFilter: string;
  categories: string[];
  onBack: () => void;
  onCount: (count: number) => void;
  onTypeFilter: (type: TypeFilter) => void;
  onCategoryFilter: (category: string) => void;
  onStart: () => void;
}) {
  const isFull = props.mode === "full";

  return (
    <section className="workspace-screen">
      <TopBar title={isFull ? "全量考试设置" : "随机考试设置"} onBack={props.onBack} />
      <div className="exam-setup">
        <div className="setup-title">
          {isFull ? <ListChecks size={24} /> : <Trophy size={24} />}
          <div>
            <h2>{isFull ? "全部题目随机顺序" : "抽题模拟考试"}</h2>
            <p>{props.bank.name}，当前范围 {props.visibleCount} 道题</p>
          </div>
        </div>
        <TypeSegment value={props.typeFilter} onChange={props.onTypeFilter} counts={props.bank.counts} />
        <CategoryChips
          categories={props.categories}
          value={props.categoryFilter}
          onChange={props.onCategoryFilter}
        />
        {!isFull ? (
          <div className="count-grid">
            {[10, 15, 20].map((count) => (
              <button
                key={count}
                className={props.examCount === count ? "count-button active" : "count-button"}
                onClick={() => props.onCount(count)}
              >
                {count} 题
              </button>
            ))}
          </div>
        ) : null}
        <button className="primary-button wide" onClick={props.onStart}>
          {isFull ? <ListChecks size={18} /> : <Shuffle size={18} />}
          {isFull ? "开始全量考试" : "开始随机考试"}
        </button>
      </div>
    </section>
  );
}

function ExamScreen(props: {
  questions: Question[];
  index: number;
  answers: Record<string, string[]>;
  onBack: () => void;
  onAnswer: (question: Question, value: string) => void;
  onNext: () => void;
}) {
  const question = props.questions[props.index];
  if (!question) return null;

  return (
    <SessionScreen
      title="考试"
      index={props.index}
      total={props.questions.length}
      onBack={props.onBack}
    >
      <QuestionStage
        key={question.id}
        question={question}
        answer={props.answers[question.id] ?? []}
        reveal={false}
        onAnswer={(value) => props.onAnswer(question, value)}
      />
      <div className="session-footer">
        <button className="primary-button wide" onClick={props.onNext}>
          <ChevronRight size={18} />
          {props.index + 1 >= props.questions.length ? "交卷" : "下一题"}
        </button>
      </div>
    </SessionScreen>
  );
}

function ExamResultScreen(props: {
  questions: Question[];
  answers: Record<string, string[]>;
  result: ExamResult;
  onBack: () => void;
  onRestart: () => void;
  mode: ExamMode;
  onQuestionUpdated: (question: Question) => void;
}) {
  const accuracy =
    props.result.graded === 0
      ? 0
      : Math.round((props.result.correct / props.result.graded) * 100);

  return (
    <section className="workspace-screen">
      <TopBar title={props.mode === "full" ? "全量考试结果" : "随机考试结果"} onBack={props.onBack}>
        <button className="icon-button solid" onClick={props.onRestart} aria-label="重新设置">
          <RotateCcw size={18} />
        </button>
      </TopBar>
      <div className="score-band">
        <Trophy size={28} />
        <strong>{accuracy}%</strong>
        <span>
          对 {props.result.correct} 题，错 {props.result.wrong} 题，主观 {props.result.subjective} 题
        </span>
      </div>
      <section className="question-list review-list">
        {props.questions.map((question, index) => {
          const answer = props.answers[question.id] ?? [];
          const correct = question.type === "essay" ? null : isCorrect(question, answer);
          return (
            <article className="question-card expanded" key={question.id}>
              <div className="review-heading">
                <span>{index + 1}</span>
                <strong className={correct === null ? "neutral" : correct ? "ok-text" : "bad-text"}>
                  {correct === null ? "主观题" : correct ? "正确" : "错误"}
                </strong>
              </div>
              <QuestionBody question={question} />
              <div className="answer-grid">
                <p><b>你的答案</b><RichText text={formatAnswerByValues(question, answer)} /></p>
                <p><b>正确答案</b><AnswerContent question={question} text={formatAnswer(question)} /></p>
              </div>
              <AnswerPanel question={question} onQuestionUpdated={props.onQuestionUpdated} />
            </article>
          );
        })}
      </section>
    </section>
  );
}

function QuestionSheet(props: {
  title: string;
  saveLabel: string;
  draft: QuestionDraft;
  onChange: (draft: QuestionDraft) => void;
  onClose: () => void;
  onSave: () => void;
}) {
  const TypeIcon = TYPE_ICONS[props.draft.type];

  function update(next: Partial<QuestionDraft>) {
    props.onChange({ ...props.draft, ...next });
  }

  function changeType(type: QuestionType) {
    update({
      type,
      answer: [],
      referenceAnswer: "",
      options:
        type === "single" || type === "multiple"
          ? EMPTY_DRAFT.options
          : type === "judge"
            ? [
                { id: "正确", text: "正确" },
                { id: "错误", text: "错误" },
              ]
            : [],
    });
  }

  return (
    <Sheet title={props.title} onClose={props.onClose}>
      <div className="sheet-form">
        <div className="type-picker">
          {QUESTION_TYPES.map((type) => {
            const Icon = TYPE_ICONS[type];
            return (
              <button
                key={type}
                className={props.draft.type === type ? "type-choice active" : "type-choice"}
                onClick={() => changeType(type)}
              >
                <Icon size={17} />
                {QUESTION_TYPE_LABEL[type]}
              </button>
            );
          })}
        </div>

        <label className="field-label">
          <span>知识点</span>
          <input
            value={props.draft.category}
            onChange={(event) => update({ category: event.target.value })}
            placeholder="例如 合同法"
          />
        </label>

        <label className="field-label">
          <span>题干</span>
          <textarea
            value={props.draft.stem}
            onChange={(event) => update({ stem: event.target.value })}
            placeholder="输入完整题干"
            rows={5}
          />
        </label>

        {(props.draft.type === "single" || props.draft.type === "multiple") ? (
          <div className="option-editor">
            <div className="field-heading">
              <TypeIcon size={17} />
              <span>选项</span>
            </div>
            {props.draft.options.map((option, index) => (
              <div className="option-row" key={option.id}>
                <span>{option.id}</span>
                <input
                  value={option.text}
                  onChange={(event) => {
                    const options = props.draft.options.map((item, itemIndex) =>
                      itemIndex === index ? { ...item, text: event.target.value } : item,
                    );
                    update({ options });
                  }}
                  placeholder={`选项 ${option.id}`}
                />
                <button
                  className={
                    props.draft.answer.includes(option.id)
                      ? "icon-button solid"
                      : "icon-button"
                  }
                  onClick={() =>
                    update({
                      answer:
                        props.draft.type === "single"
                          ? [option.id]
                          : toggleValue(props.draft.answer, option.id),
                    })
                  }
                  aria-label={`设为答案 ${option.id}`}
                >
                  <Check size={16} />
                </button>
              </div>
            ))}
            <button
              className="secondary-button wide"
              onClick={() =>
                update({
                  options: [
                    ...props.draft.options,
                    {
                      id: String.fromCharCode(65 + props.draft.options.length),
                      text: "",
                    },
                  ],
                })
              }
            >
              <Plus size={17} />
              添加选项
            </button>
          </div>
        ) : null}

        {props.draft.type === "judge" ? (
          <div className="judge-row">
            {["正确", "错误"].map((value) => (
              <button
                key={value}
                className={props.draft.answer[0] === value ? "count-button active" : "count-button"}
                onClick={() => update({ answer: [value] })}
              >
                {value}
              </button>
            ))}
          </div>
        ) : null}

        {props.draft.type === "essay" ? (
          <label className="field-label">
            <span>参考答案</span>
            <textarea
              value={props.draft.referenceAnswer}
              onChange={(event) => update({ referenceAnswer: event.target.value })}
              placeholder="输入参考答案"
              rows={4}
            />
          </label>
        ) : null}

        <label className="field-label">
          <span>解析</span>
          <textarea
            value={props.draft.explanation}
            onChange={(event) => update({ explanation: event.target.value })}
            placeholder="输入原解析"
            rows={4}
          />
        </label>

        <label className="field-label">
          <span>自定义注释</span>
          <textarea
            value={props.draft.note}
            onChange={(event) => update({ note: event.target.value })}
            placeholder="记录自己的理解、易错点或复习提醒"
            rows={4}
          />
        </label>

        <button className="primary-button wide" onClick={props.onSave}>
          <Save size={18} />
          {props.saveLabel}
        </button>
      </div>
    </Sheet>
  );
}

function ImportSheet(props: {
  mode: ImportMode;
  capability: ImportCapability | null;
  imageFiles: File[];
  documentFiles: File[];
  rawText: string;
  items: ImportItem[];
  ocrText: string;
  expectedCount: string;
  userPrompt: string;
  busy: boolean;
  commitBusy: boolean;
  onMode: (mode: ImportMode) => void;
  onFiles: (files: File[]) => void;
  onDocumentFiles: (files: File[]) => void;
  onRawText: (text: string) => void;
  onExpectedCount: (value: string) => void;
  onUserPrompt: (value: string) => void;
  onItems: (items: ImportItem[]) => void;
  onRecognize: () => void;
  onRecognizeImages: (mode: ImageRecognizeMode) => void;
  onCommit: () => void;
  onClose: () => void;
}) {
  const blocked = props.busy || props.commitBusy;
  const selectedCount = props.items.filter((item) => item.selected).length;
  const duplicateCount = props.items.filter((item) => item.duplicate).length;
  const appendableCount = props.items.filter((item) => hasAppendableEssayParts(item.duplicate)).length;
  const updateCount = props.items.filter((item) => item.updateExplanation && item.canUpdateExplanation)
    .length;
  const updateableCount = props.items.filter((item) => item.canUpdateExplanation).length;
  const commitBatchCount =
    selectedCount > 0 ? Math.ceil(selectedCount / QUESTION_COMMIT_BATCH_SIZE) : 0;
  const imageTotalBytes = props.imageFiles.reduce((sum, file) => sum + file.size, 0);
  const imageBatchCount = batchFilesByLimits(
    props.imageFiles,
    VISION_OCR_BATCH_COUNT,
    MAX_VISION_OCR_BATCH_BYTES,
  ).length;
  const documentTotalBytes = props.documentFiles.reduce((sum, file) => sum + file.size, 0);
  const hasImportInput =
    props.mode === "images"
      ? props.imageFiles.length > 0
      : props.mode === "documents"
        ? props.documentFiles.length > 0
        : normalizeOcrImportText(props.rawText).length >= 10;
  const canUseLocalOcr = Boolean(props.capability?.supportsTextImport);
  const canUseAiVision = Boolean(
    props.capability?.supportsImageImport || props.capability?.supportsVisionOcr,
  );
  const recognizeLabel =
    props.mode === "documents" ? "读取并识别文档" : "整理并识别文字";
  const sourceTextLabel =
    props.mode === "images"
      ? "识别文字"
      : props.mode === "documents"
        ? "文档文字"
        : "原始文字";

  return (
    <Sheet title="批量导入" onClose={props.onClose} closeDisabled={blocked}>
      <div className="sheet-form">
        <div className="import-mode-segment" role="tablist" aria-label="导入方式">
          <button
            className={props.mode === "images" ? "active" : ""}
            disabled={blocked}
            onClick={() => props.onMode("images")}
            aria-label="图片导入"
          >
            <ImageUp size={17} />
            图片
          </button>
          <button
            className={props.mode === "documents" ? "active" : ""}
            disabled={blocked}
            onClick={() => props.onMode("documents")}
          >
            <FileUp size={17} />
            文档
          </button>
          <button
            className={props.mode === "text" ? "active" : ""}
            disabled={blocked}
            onClick={() => props.onMode("text")}
          >
            <TextCursorInput size={17} />
            文本
          </button>
        </div>

        {props.mode === "images" ? (
          <label className={`upload-zone${blocked ? " disabled" : ""}`}>
            <Upload size={24} />
            <span>{props.imageFiles.length > 0 ? `${props.imageFiles.length} 张图片` : "选择图片"}</span>
            {props.imageFiles.length > 0 ? (
              <small>
                {formatBytes(imageTotalBytes)} · 约 {imageBatchCount} 批（建议每批 {VISION_OCR_BATCH_COUNT} 张）
              </small>
            ) : (
              <small>
                建议一次上传 {VISION_OCR_BATCH_COUNT} 张 · 最多 {MAX_IMPORT_IMAGE_SELECTION} 张
              </small>
            )}
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              disabled={blocked}
              onChange={(event) => props.onFiles(Array.from(event.target.files ?? []))}
            />
          </label>
        ) : null}

        {props.mode === "documents" ? (
          <label className={`upload-zone${blocked ? " disabled" : ""}`}>
            <FileUp size={24} />
            <span>
              {props.documentFiles.length > 0
                ? `${props.documentFiles.length} 个文档`
                : "选择文档"}
            </span>
            {props.documentFiles.length > 0 ? (
              <small>{formatBytes(documentTotalBytes)} · DOCX/TXT/MD</small>
            ) : (
              <small>DOCX/TXT/MD</small>
            )}
            <input
              type="file"
              accept={ACCEPTED_IMPORT_DOCUMENT_TYPES}
              multiple
              disabled={blocked}
              onChange={(event) => props.onDocumentFiles(Array.from(event.target.files ?? []))}
            />
          </label>
        ) : null}

        {props.mode === "text" ? (
          <label className="field-label">
            <span>题目文字</span>
            <textarea
              value={props.rawText}
              onChange={(event) => props.onRawText(event.target.value)}
              placeholder="粘贴大段题目文字"
              rows={10}
              disabled={blocked}
            />
          </label>
        ) : null}

        <div className="import-hints">
          <label className="import-hint-count">
            <span>题数</span>
            <input
              type="number"
              min={1}
              max={IMPORT_EXPECTED_COUNT_MAX}
              inputMode="numeric"
              placeholder="自动"
              value={props.expectedCount}
              disabled={blocked}
              aria-label="预计题目数量"
              onChange={(event) => {
                const value = event.target.value;
                if (value === "") {
                  props.onExpectedCount("");
                  return;
                }
                const parsed = Number.parseInt(value, 10);
                if (!Number.isInteger(parsed) || parsed < 1) return;
                props.onExpectedCount(String(Math.min(parsed, IMPORT_EXPECTED_COUNT_MAX)));
              }}
            />
          </label>
          <label className="import-hint-prompt">
            <span>补充要求</span>
            <textarea
              rows={2}
              maxLength={IMPORT_USER_PROMPT_MAX}
              placeholder="选填，如只要单选题"
              value={props.userPrompt}
              disabled={blocked}
              aria-label="用户补充提示词"
              onChange={(event) => props.onUserPrompt(event.target.value)}
            />
          </label>
        </div>

        {props.mode === "images" ? (
          <div className="import-recognize-actions">
            <button
              className="secondary-button wide"
              onClick={() => props.onRecognizeImages("ocr")}
              disabled={blocked || !hasImportInput || !canUseLocalOcr}
            >
              {props.busy ? <Loader2 className="spin" size={18} /> : <ScanText size={18} />}
              {props.busy ? "识别中…" : "本地 OCR"}
            </button>
            <button
              className="primary-button wide"
              onClick={() => props.onRecognizeImages("ai")}
              disabled={blocked || !hasImportInput || !canUseAiVision}
            >
              {props.busy ? <Loader2 className="spin" size={18} /> : <Sparkles size={18} />}
              {props.busy ? "识别中…" : "AI 视觉识别（更慢，相对更准确）"}
            </button>
          </div>
        ) : (
          <button
            className="primary-button wide"
            onClick={props.onRecognize}
            disabled={blocked || !hasImportInput}
          >
            {props.busy ? <Loader2 className="spin" size={18} /> : <Sparkles size={18} />}
            {props.busy ? "识别中…" : recognizeLabel}
          </button>
        )}

        {props.ocrText ? (
          <label className="field-label">
            <span>{sourceTextLabel}</span>
            <textarea value={props.ocrText} readOnly rows={6} />
          </label>
        ) : null}

        {props.items.length > 0 ? (
          <>
            <div className="import-toolbar">
              <button
                className="ghost-button"
                disabled={blocked}
                onClick={() =>
                  props.onItems(
                    props.items.map((item) => ({
                      ...item,
                      selected: !item.duplicate || hasAppendableEssayParts(item.duplicate),
                    })),
                  )
                }
              >
                <Check size={16} />
                只选未重复
              </button>
              <button
                className="ghost-button"
                disabled={blocked}
                onClick={() =>
                  props.onItems(props.items.map((item) => ({ ...item, selected: false })))
                }
              >
                <X size={16} />
                取消全选
              </button>
              <span>
                已选 {selectedCount} / {props.items.length}
                {duplicateCount > 0 ? `，重复 ${duplicateCount}` : ""}
                {appendableCount > 0 ? `，可合并 ${appendableCount}` : ""}
                {updateableCount > 0 ? `，解析不同 ${updateableCount}` : ""}
              </span>
            </div>
            <section className="import-list">
              {props.items.map((item) => (
                <article
                  key={item.tempId}
                  className={item.duplicate ? "import-card duplicate" : "import-card"}
                >
                  <label className="select-line">
                    <input
                      type="checkbox"
                      checked={item.selected}
                      disabled={
                        blocked ||
                        (Boolean(item.duplicate) && !hasAppendableEssayParts(item.duplicate))
                      }
                      onChange={(event) =>
                        props.onItems(
                          props.items.map((current) =>
                            current.tempId === item.tempId
                              ? { ...current, selected: event.target.checked }
                              : current,
                          ),
                        )
                      }
                    />
                    <span>{QUESTION_TYPE_LABEL[item.question.type]}</span>
                    <span>{item.question.category || "未分类"}</span>
                  </label>
                  <h3><RichText text={item.question.stem} /></h3>
                  {item.question.options && item.question.options.length > 0 ? (
                    <div className="import-options">
                      {item.question.options.map((option) => (
                        <p key={option.id}>
                          <b>{option.id}</b>
                          {option.text}
                        </p>
                      ))}
                    </div>
                  ) : null}
                  <p className="import-answer">
                    <b>答案</b>
                    <AnswerContent question={item.question} text={formatImportAnswer(item.question)} />
                  </p>
                  {item.duplicate ? (
                    <p className="duplicate-note">
                      {hasAppendableEssayParts(item.duplicate)
                        ? describeEssayMerge(item.duplicate)
                        : `相似度 ${Math.round(item.duplicate.similarity * 100)}%，疑似重复：${item.duplicate.stem}`}
                    </p>
                  ) : null}
                  {hasAppendableEssayParts(item.duplicate) ? (
                    <div className="import-append-parts">
                      {(item.duplicate?.appendParts ?? []).map((part, index) => (
                        <p key={`${item.tempId}-append-${index}`}>
                          {[part.label, part.prompt].filter(Boolean).join(" ") || "小问"}
                        </p>
                      ))}
                    </div>
                  ) : null}
                  {item.canUpdateExplanation && item.duplicate ? (
                    <div className="import-explanation-diff">
                      <div>
                        <b>原解析</b>
                        <p><RichText text={item.duplicate.explanation.trim() || "（无）"} /></p>
                      </div>
                      <div>
                        <b>新解析</b>
                        <p><RichText text={(item.question.explanation ?? "").trim() || "（无）"} /></p>
                      </div>
                      <label className="select-line">
                        <input
                          type="checkbox"
                          checked={item.updateExplanation}
                          disabled={blocked}
                          onChange={(event) =>
                            props.onItems(
                              props.items.map((current) =>
                                current.tempId === item.tempId
                                  ? { ...current, updateExplanation: event.target.checked }
                                  : current,
                              ),
                            )
                          }
                        />
                        <span>用新解析更新原题</span>
                      </label>
                    </div>
                  ) : null}
                </article>
              ))}
            </section>
            <button
              className="primary-button wide"
              onClick={props.onCommit}
              disabled={(selectedCount === 0 && updateCount === 0) || blocked}
            >
              {props.commitBusy ? <Loader2 className="spin" size={18} /> : <Save size={18} />}
              {props.commitBusy
                ? selectedCount === 0
                  ? "正在更新解析…"
                  : "正在分批添加…"
                : selectedCount > 0 && updateCount > 0
                  ? "添加题目并更新解析"
                  : updateCount > 0
                    ? `更新 ${updateCount} 道解析`
                    : commitBatchCount > 1
                      ? `添加选中题目（${commitBatchCount} 批）`
                      : "添加选中题目"}
            </button>
          </>
        ) : null}
      </div>
    </Sheet>
  );
}

function CompareSheet(props: {
  banks: Bank[];
  leftBankId: string;
  rightBankId: string;
  result: BankCompareResult | null;
  busy: boolean;
  actionBusy: CompareAction | null;
  mergeBankName: string;
  onLeftBank: (bankId: string) => void;
  onRightBank: (bankId: string) => void;
  onMergeBankName: (name: string) => void;
  onCompare: () => void;
  onApply: (action: CompareAction) => void;
  onClose: () => void;
}) {
  const canCompare =
    props.banks.length >= 2 &&
    Boolean(props.leftBankId) &&
    Boolean(props.rightBankId) &&
    props.leftBankId !== props.rightBankId;
  const actionDisabled = props.busy || props.actionBusy !== null;
  const leftLabel = props.result?.leftBank.name ?? "A";
  const rightLabel = props.result?.rightBank.name ?? "B";

  return (
    <Sheet title="题库对比" onClose={props.onClose} closeDisabled={actionDisabled}>
      <div className="sheet-form">
        {props.banks.length < 2 ? (
          <EmptyState icon={BookCopy} title="至少需要两个题库" />
        ) : (
          <>
            <div className="compare-picker-grid">
              <label className="field-label">
                <span>A 题库</span>
                <select
                  value={props.leftBankId}
                  onChange={(event) => props.onLeftBank(event.target.value)}
                >
                  {props.banks.map((bank) => (
                    <option key={bank.id} value={bank.id} disabled={bank.id === props.rightBankId}>
                      {bank.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field-label">
                <span>B 题库</span>
                <select
                  value={props.rightBankId}
                  onChange={(event) => props.onRightBank(event.target.value)}
                >
                  {props.banks.map((bank) => (
                    <option key={bank.id} value={bank.id} disabled={bank.id === props.leftBankId}>
                      {bank.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <button
              className="primary-button wide"
              onClick={props.onCompare}
              disabled={props.busy || !canCompare}
            >
              {props.busy ? <Loader2 className="spin" size={18} /> : <GitCompareArrows size={18} />}
              开始对比
            </button>
          </>
        )}

        {props.result ? (
          <>
            <div className="compare-stats">
              <div>
                <b>{props.result.duplicatePairs.length}</b>
                <span>重复</span>
              </div>
              <div>
                <b>{props.result.leftOnly.length}</b>
                <span>A 独有</span>
              </div>
              <div>
                <b>{props.result.rightOnly.length}</b>
                <span>B 独有</span>
              </div>
            </div>

            <div className="compare-actions">
              <button
                className="secondary-button wide"
                onClick={() => props.onApply("left-to-right")}
                disabled={actionDisabled || props.result.leftOnly.length === 0}
              >
                {props.actionBusy === "left-to-right" ? (
                  <Loader2 className="spin" size={17} />
                ) : (
                  <CopyPlus size={17} />
                )}
                A 独有导入 B
              </button>
              <button
                className="secondary-button wide"
                onClick={() => props.onApply("right-to-left")}
                disabled={actionDisabled || props.result.rightOnly.length === 0}
              >
                {props.actionBusy === "right-to-left" ? (
                  <Loader2 className="spin" size={17} />
                ) : (
                  <ArrowRightLeft size={17} />
                )}
                B 独有导入 A
              </button>
            </div>

            <label className="field-label">
              <span>新题库名称</span>
              <input
                value={props.mergeBankName}
                onChange={(event) => props.onMergeBankName(event.target.value)}
                placeholder={`${props.result.leftBank.name} + ${props.result.rightBank.name}`}
              />
            </label>
            <button
              className="primary-button wide"
              onClick={() => props.onApply("merge")}
              disabled={actionDisabled}
            >
              {props.actionBusy === "merge" ? (
                <Loader2 className="spin" size={18} />
              ) : (
                <GitMerge size={18} />
              )}
              合成新题库
            </button>

            <div className="compare-groups">
              <CompareResultGroup
                title="重复题"
                count={props.result.duplicatePairs.length}
                icon={GitCompareArrows}
                emptyTitle="没有发现重复题"
              >
                {props.result.duplicatePairs.map((pair) => (
                  <ComparePairCard key={`${pair.left.id}-${pair.right.id}`} pair={pair} />
                ))}
              </CompareResultGroup>

              <CompareResultGroup
                title={`${leftLabel} 独有`}
                count={props.result.leftOnly.length}
                icon={CopyPlus}
                emptyTitle="A 没有独有题"
              >
                {props.result.leftOnly.map((question) => (
                  <CompareQuestionCard key={question.id} label="A" question={question} />
                ))}
              </CompareResultGroup>

              <CompareResultGroup
                title={`${rightLabel} 独有`}
                count={props.result.rightOnly.length}
                icon={ArrowRightLeft}
                emptyTitle="B 没有独有题"
              >
                {props.result.rightOnly.map((question) => (
                  <CompareQuestionCard key={question.id} label="B" question={question} />
                ))}
              </CompareResultGroup>
            </div>
          </>
        ) : null}
      </div>
    </Sheet>
  );
}

function CompareResultGroup(props: {
  title: string;
  count: number;
  icon: typeof FileQuestion;
  emptyTitle: string;
  children: React.ReactNode;
}) {
  const Icon = props.icon;
  return (
    <section className="compare-group">
      <div className="compare-group-heading">
        <span>
          <Icon size={17} />
          {props.title}
        </span>
        <b>{props.count}</b>
      </div>
      {props.count === 0 ? (
        <div className="compare-empty">{props.emptyTitle}</div>
      ) : (
        <div className="compare-list">{props.children}</div>
      )}
    </section>
  );
}

function ComparePairCard({ pair }: { pair: BankCompareResult["duplicatePairs"][number] }) {
  return (
    <article className="compare-card duplicate">
      <div className="compare-pair">
        <CompareQuestionSide label="A" question={pair.left} />
        <CompareQuestionSide label="B" question={pair.right} />
      </div>
      <p className="duplicate-note">相似度 {Math.round(pair.similarity * 100)}%</p>
    </article>
  );
}

function CompareQuestionCard({
  label,
  question,
}: {
  label: string;
  question: Question;
}) {
  return (
    <article className="compare-card">
      <CompareQuestionSide label={label} question={question} />
    </article>
  );
}

function CompareQuestionSide({ label, question }: { label: string; question: Question }) {
  const Icon = TYPE_ICONS[question.type];
  return (
    <div className="compare-side">
      <div className="question-meta">
        <span>
          <Icon size={15} />
          {label} · {QUESTION_TYPE_LABEL[question.type]}
        </span>
        <span>{question.category}</span>
        <QuestionDateMeta question={question} />
      </div>
      <EssayPrompt question={question} />
      <QuestionBody question={question} />
      {question.note ? (
        <p className="import-answer note-line">
          <b>注释</b>
          <RichText text={question.note} />
        </p>
      ) : null}
      <p className="import-answer">
        <b>答案</b>
        <AnswerContent question={question} text={formatAnswer(question)} />
      </p>
    </div>
  );
}


function QuestionCard(props: {
  question: Question;
  expanded: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onQuestionUpdated: (question: Question) => void;
}) {
  const Icon = TYPE_ICONS[props.question.type];

  return (
    <article className={props.expanded ? "question-card expanded" : "question-card"}>
      <button
        className="question-summary"
        onClick={props.onToggle}
        aria-expanded={props.expanded}
        aria-label={props.expanded ? "收起题目选项" : "展开题目选项"}
      >
        <div className="question-meta">
          <span><Icon size={15} />{QUESTION_TYPE_LABEL[props.question.type]}</span>
          <span>{props.question.category}</span>
          <QuestionDateMeta question={props.question} />
        </div>
        <EssayPrompt question={props.question} />
        {props.expanded ? <ChevronDown size={20} /> : <ChevronRight size={20} />}
      </button>
      {props.expanded ? (
        <QuestionCardDetail
          question={props.question}
          onEdit={props.onEdit}
          onDelete={props.onDelete}
          onQuestionUpdated={props.onQuestionUpdated}
        />
      ) : null}
    </article>
  );
}

function QuestionCardDetail(props: {
  question: Question;
  onEdit: () => void;
  onDelete: () => void;
  onQuestionUpdated: (question: Question) => void;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);

  return (
    <div className="question-detail">
      <QuestionBody question={props.question} />
      <button
        type="button"
        className={detailsOpen ? "question-reveal is-open" : "question-reveal"}
        onClick={() => setDetailsOpen((open) => !open)}
        aria-expanded={detailsOpen}
        aria-label={detailsOpen ? "收起题目解析" : "展开题目解析"}
      >
        {detailsOpen ? <ChevronDown size={20} /> : <ChevronRight size={20} />}
      </button>
      {detailsOpen ? (
        <>
          <AnswerPanel question={props.question} onQuestionUpdated={props.onQuestionUpdated} />
          <div className="question-actions">
            <button className="ghost-button" onClick={props.onEdit}>
              <PencilLine size={16} />
              编辑题目
            </button>
            <button className="ghost-button danger" onClick={props.onDelete}>
              <Trash2 size={16} />
              删除题目
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}

function QuestionBody({ question }: { question: Question }) {
  return (
    <div className="question-body">
      {question.options.length > 0 ? (
        <div className="option-list">
          {question.options.map((option) => (
            <div className="option-item" key={option.id}>
              <span>{option.id}</span>
              <p>{option.text}</p>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function AnswerPanel({
  question,
  onQuestionUpdated,
}: {
  question: Question;
  onQuestionUpdated?: (question: Question) => void;
}) {
  const [generatedQuestion, setGeneratedQuestion] = useState<Question | null>(null);
  const [busyQuestionId, setBusyQuestionId] = useState<string | null>(null);
  const [error, setError] = useState<{ questionId: string; message: string } | null>(null);
  const displayQuestion =
    generatedQuestion?.id === question.id ? generatedQuestion : question;
  const isBusy = busyQuestionId === displayQuestion.id;
  const errorMessage = error?.questionId === displayQuestion.id ? error.message : "";

  async function createAIExplanation() {
    setBusyQuestionId(displayQuestion.id);
    setError(null);
    try {
      const data = await api<{ question: Question }>(
        `/api/questions/${displayQuestion.id}/explanation`,
        { method: "POST" },
      );
      setGeneratedQuestion(data.question);
      onQuestionUpdated?.(data.question);
    } catch (requestError) {
      setError({ questionId: displayQuestion.id, message: toMessage(requestError) });
    } finally {
      setBusyQuestionId(null);
    }
  }

  return (
    <div className="answer-panel">
      <div className="answer-item">
        <b>答案</b>
        <span className="answer-text"><AnswerContent question={displayQuestion} text={formatAnswer(displayQuestion)} /></span>
      </div>
      {displayQuestion.note ? (
        <div className="answer-item note-answer-item">
          <div className="answer-title-row">
            <b>自定义注释</b>
            <StickyNote size={16} />
          </div>
          <span className="answer-text"><RichText text={displayQuestion.note} /></span>
        </div>
      ) : null}
      <div className="answer-item">
        <div className="answer-title-row">
          <b>原解析</b>
          <button
            className="ghost-button ai-explain-button"
            onClick={createAIExplanation}
            disabled={isBusy}
            aria-label="用 AI 生成解析"
          >
            {isBusy ? <Loader2 size={15} className="spin" /> : <Sparkles size={15} />}
            {isBusy ? "生成中" : displayQuestion.aiExplanation ? "重新生成" : "AI解析"}
          </button>
        </div>
        <span className="answer-text"><RichText text={displayQuestion.explanation || "暂无原解析"} /></span>
      </div>
      {displayQuestion.aiExplanation || isBusy || errorMessage ? (
        <div className="answer-item ai-answer-item">
          <b>AI解析</b>
          <span className="answer-text">
            {isBusy ? "正在生成更清楚的解析..." : <RichText text={displayQuestion.aiExplanation} />}
          </span>
          {displayQuestion.aiEvidence ? (
            <span className="evidence-text">
              <b>依据来源</b>
              {displayQuestion.aiEvidence}
            </span>
          ) : null}
          {errorMessage ? <span className="inline-error">{errorMessage}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

function QuestionStage(props: {
  question: Question;
  answer: string[];
  reveal: boolean;
  onAnswer: (value: string) => void;
}) {
  const choices =
    props.question.type === "essay"
      ? []
      : props.question.type === "judge"
        ? [
            { id: "正确", text: "正确" },
            { id: "错误", text: "错误" },
          ]
        : props.question.options;

  return (
    <article className="question-stage">
      <div className="question-meta">
        <span>{QUESTION_TYPE_LABEL[props.question.type]}</span>
        <span>{props.question.category}</span>
        <QuestionDateMeta question={props.question} />
      </div>
      <EssayPrompt question={props.question} titleTag="h2" />
      {choices.length > 0 ? (
        <div className="answer-choices">
          {choices.map((choice) => {
            const selected = props.answer.includes(choice.id);
            const correct = props.reveal && props.question.answer.includes(choice.id);
            const wrong = props.reveal && selected && !props.question.answer.includes(choice.id);
            return (
              <button
                key={choice.id}
                className={
                  correct
                    ? "answer-choice correct"
                    : wrong
                      ? "answer-choice wrong"
                      : selected
                        ? "answer-choice selected"
                        : "answer-choice"
                }
                onClick={() => props.onAnswer(choice.id)}
              >
                <span>{selected ? <Check size={16} /> : <Circle size={16} />}</span>
                <b>{choice.id}</b>
                <p>{choice.text}</p>
              </button>
            );
          })}
        </div>
      ) : (
        <label className="essay-answer">
          <span>
            <FileQuestion size={17} />
            我的作答
          </span>
          <textarea
            value={props.answer[0] ?? ""}
            onChange={(event) => props.onAnswer(event.target.value)}
            placeholder="写下你的答案或答题思路"
            rows={10}
            disabled={props.reveal}
          />
        </label>
      )}
    </article>
  );
}

function SessionScreen(props: {
  title: string;
  index: number;
  total: number;
  onBack: () => void;
  children: React.ReactNode;
}) {
  const progress = props.total === 0 ? 0 : ((props.index + 1) / props.total) * 100;
  return (
    <section className="session-screen">
      <TopBar title={props.title} onBack={props.onBack}>
        <span className="progress-text">{props.index + 1}/{props.total}</span>
      </TopBar>
      <div className="progress-track">
        <div style={{ width: `${progress}%` }} />
      </div>
      {props.children}
    </section>
  );
}

function TypeSegment(props: {
  value: TypeFilter;
  onChange: (value: TypeFilter) => void;
  counts: Record<QuestionType, number>;
}) {
  return (
    <div className="type-segment" role="tablist" aria-label="题型筛选">
      <button
        className={props.value === "all" ? "active" : ""}
        onClick={() => props.onChange("all")}
      >
        全部
      </button>
      {QUESTION_TYPES.map((type) => (
        <button
          key={type}
          className={props.value === type ? "active" : ""}
          onClick={() => props.onChange(type)}
        >
          {QUESTION_TYPE_LABEL[type]} {props.counts[type]}
        </button>
      ))}
    </div>
  );
}

function CategoryChips(props: {
  categories: string[];
  value: string;
  onChange: (value: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const showScrollHint = props.categories.length > 2;

  function renderChip(category: string) {
    const isAll = category === "all";
    return (
      <button
        key={category}
        className={props.value === category ? "active" : ""}
        onClick={() => props.onChange(category)}
      >
        {isAll ? "全部分类" : category}
      </button>
    );
  }

  return (
    <div className="category-block">
      <div className="category-heading">
        <span>知识点</span>
      </div>
      <div className="category-toolbar">
        <div className={showScrollHint ? "category-scroll is-scrollable" : "category-scroll"}>
          <div className="category-chips" aria-label="知识点筛选">
            {renderChip("all")}
            {props.categories.map((category) => renderChip(category))}
          </div>
        </div>
        <button
          className={expanded ? "icon-button category-toggle is-open" : "icon-button category-toggle"}
          aria-label={expanded ? "收起知识点分类" : "展开知识点分类"}
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
        >
          <ChevronDown size={18} />
        </button>
      </div>
      {expanded ? (
        <div className="category-grid" aria-label="全部知识点">
          {renderChip("all")}
          {props.categories.map((category) => renderChip(category))}
        </div>
      ) : null}
    </div>
  );
}

function TopBar(props: {
  title: string;
  onBack: () => void;
  children?: React.ReactNode;
}) {
  return (
    <header className="top-bar">
      <button className="icon-button" onClick={props.onBack} aria-label="返回">
        <ArrowLeft size={20} />
      </button>
      <h1>{props.title}</h1>
      <div className="top-actions">{props.children}</div>
    </header>
  );
}

function Sheet(props: {
  title: string;
  onClose: () => void;
  closeDisabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="sheet-backdrop">
      <section className="sheet">
        <header className="sheet-header">
          <h2>{props.title}</h2>
          <button
            className="icon-button"
            onClick={props.onClose}
            disabled={props.closeDisabled}
            aria-label="关闭"
          >
            <X size={20} />
          </button>
        </header>
        {props.children}
      </section>
    </div>
  );
}

function EmptyState(props: { icon: typeof FileQuestion; title: string }) {
  const Icon = props.icon;
  return (
    <div className="empty-state">
      <Icon size={28} className={props.icon === Loader2 ? "spin" : ""} />
      <p>{props.title}</p>
    </div>
  );
}

function BankDateMeta({ bank }: { bank: Bank }) {
  return (
    <div className="bank-date-meta">
      <span>
        <CalendarDays size={14} />
        创建 {formatDateTime(bank.createdAt)}
      </span>
      <span>
        <Clock3 size={14} />
        更新 {formatDateTime(bank.updatedAt)}
      </span>
    </div>
  );
}

function QuestionDateMeta({ question }: { question: Question }) {
  const hasBeenUpdated = isDifferentStoredDate(question.createdAt, question.updatedAt);

  return (
    <>
      <span className="date-chip">
        <Clock3 size={14} />
        加入 {formatDateTime(question.createdAt)}
      </span>
      {hasBeenUpdated ? (
        <span className="date-chip">
          <Edit3 size={14} />
          更新 {formatDateTime(question.updatedAt)}
        </span>
      ) : null}
    </>
  );
}

function draftToQuestionInput(draft: QuestionDraft, source: "manual" | "ai"): NewQuestionInput {
  const answer = draft.type === "essay" ? [draft.referenceAnswer.trim()].filter(Boolean) : draft.answer;
  return {
    type: draft.type,
    category: draft.category,
    stem: draft.stem,
    options: draft.options,
    answer,
    explanation: draft.explanation,
    note: draft.note,
    source,
  };
}

function questionToDraft(question: Question): QuestionDraft {
  return {
    type: question.type,
    category: question.category,
    stem: question.stem,
    options:
      question.type === "single" || question.type === "multiple"
        ? question.options.map((option) => ({ ...option }))
        : question.type === "judge"
          ? [
              { id: "正确", text: "正确" },
              { id: "错误", text: "错误" },
            ]
          : [],
    answer: question.type === "essay" ? [] : [...question.answer],
    referenceAnswer: question.type === "essay" ? question.answer[0] ?? "" : "",
    explanation: question.explanation,
    note: question.note,
  };
}

function formatAnswer(question: Question): string {
  return formatAnswerByValues(question, question.answer);
}

function formatImportAnswer(question: NewQuestionInput): string {
  const answer = question.answer ?? [];
  if (answer.length === 0) return "未填写";
  return question.type === "essay" ? answer[0] ?? "未填写" : answer.join("、");
}

function formatAnswerByValues(question: Question, values: string[]): string {
  if (values.length === 0) return "未作答";
  if (question.type === "essay") return values[0]?.trim() || "未作答";
  return values.join("、");
}

function formatDateTime(value: string): string {
  const date = parseStoredDate(value);
  if (!date) return value || "未知时间";
  return DATE_TIME_FORMATTER.format(date);
}

function isDifferentStoredDate(left: string, right: string): boolean {
  const leftDate = parseStoredDate(left);
  const rightDate = parseStoredDate(right);
  if (!leftDate || !rightDate) return left !== right;
  return Math.abs(rightDate.getTime() - leftDate.getTime()) >= 1000;
}

function parseStoredDate(value: string): Date | null {
  const cleanValue = value.trim();
  if (!cleanValue) return null;

  const normalizedValue = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(cleanValue)
    ? `${cleanValue.replace(" ", "T")}Z`
    : cleanValue;
  const date = new Date(normalizedValue);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isCorrect(question: Question, answer: string[]): boolean {
  if (question.type === "essay") return false;
  const left = [...question.answer].sort().join("|");
  const right = [...answer].sort().join("|");
  return left === right;
}

function toggleValue(values: string[], value: string): string[] {
  return values.includes(value)
    ? values.filter((item) => item !== value)
    : [...values, value];
}

function shuffle<T>(items: T[]): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const randomIndex = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[randomIndex]] = [copy[randomIndex], copy[index]];
  }
  return copy;
}

function buildImportFileBatches(files: File[]): File[][] {
  const batches: File[][] = [];
  let currentBatch: File[] = [];
  let currentBytes = 0;

  for (const file of files) {
    if (file.size > MAX_IMPORT_IMAGE_BYTES) {
      throw new Error(`图片 ${file.name} 超过 ${formatBytes(MAX_IMPORT_IMAGE_BYTES)}。`);
    }

    const shouldStartNewBatch =
      currentBatch.length >= IMPORT_IMAGE_BATCH_COUNT ||
      (currentBatch.length > 0 &&
        currentBytes + file.size > MAX_IMPORT_IMAGE_BATCH_BYTES);

    if (shouldStartNewBatch) {
      batches.push(currentBatch);
      currentBatch = [];
      currentBytes = 0;
    }

    currentBatch.push(file);
    currentBytes += file.size;
  }

  if (currentBatch.length > 0) batches.push(currentBatch);
  return batches;
}

function mergeImportItems(existingQuestions: Question[], items: ImportItem[]): ImportItem[] {
  const existingIds = new Set(existingQuestions.map((question) => question.id));
  const annotated = annotateImportDuplicates(
    items.map((item) => item.question),
    existingQuestions,
  );

  return items.map((item, index) => {
    const duplicate = annotated[index]?.duplicate ?? null;
    const canAppend = hasAppendableEssayParts(duplicate);
    const canUpdateExplanation = Boolean(
      duplicate &&
        !canAppend &&
        existingIds.has(duplicate.questionId) &&
        explanationDiffers(duplicate.explanation, item.question.explanation),
    );

    return {
      ...item,
      selected: duplicate && !canAppend ? false : canAppend ? true : item.selected,
      duplicate,
      canUpdateExplanation,
      updateExplanation: canUpdateExplanation ? Boolean(item.updateExplanation) : false,
    };
  });
}

function isImportConfigurationError(message: string): boolean {
  return (
    message.includes("DeepSeek") ||
    message.includes("OPENAI_API_KEY") ||
    message.includes("未配置") ||
    message.includes("配置为")
  );
}

function summarizeFailedBatches(failedBatches: string[]): string {
  if (failedBatches.length <= 2) return failedBatches.join("；");
  return `${failedBatches.slice(0, 2).join("；")}；另有 ${failedBatches.length - 2} 批失败。`;
}

function isSupportedImportDocumentFile(file: File): boolean {
  const extension = file.name.trim().toLowerCase().replace(/^.*\./, "");
  return (
    extension === "docx" ||
    extension === "txt" ||
    extension === "md" ||
    extension === "markdown" ||
    file.type === "text/plain" ||
    file.type === "text/markdown" ||
    file.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  );
}

async function mapWithConcurrency<T, U>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<U>,
): Promise<U[]> {
  const results = new Array<U>(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await mapper(items[currentIndex], currentIndex);
    }
  }

  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

async function compressImportImage(file: File): Promise<File> {
  const image = await loadImage(file);
  try {
    const qualitySteps = [0.82, 0.72, 0.62, 0.54, 0.46];
    const dimensionSteps = [
      IMPORT_IMAGE_MAX_DIMENSION,
      1200,
      1000,
      850,
    ];
    let bestResult: { blob: Blob; width: number; height: number } | null = null;

    for (const maxDimension of dimensionSteps) {
      const { canvas, width, height } = drawImageToCanvas(image, maxDimension);
      for (const quality of qualitySteps) {
        const blob = await canvasToBlob(canvas, quality);
        if (!bestResult || blob.size < bestResult.blob.size) {
          bestResult = { blob, width, height };
        }
        if (blob.size <= IMPORT_IMAGE_TARGET_BYTES) break;
      }
      if (bestResult && bestResult.blob.size <= MAX_IMPORT_IMAGE_BYTES) break;
    }

    if (!bestResult) throw new Error("浏览器无法压缩图片。");
    if (bestResult.blob.size > MAX_IMPORT_IMAGE_BYTES) {
      throw new Error(`图片 ${file.name} 压缩后仍超过 ${formatBytes(MAX_IMPORT_IMAGE_BYTES)}。`);
    }

    if (
      file.size <= MAX_IMPORT_IMAGE_BYTES &&
      bestResult.blob.size >= file.size &&
      bestResult.width === image.width &&
      bestResult.height === image.height &&
      file.type !== "image/png"
    ) {
      return file;
    }

    return new File([bestResult.blob], toJpegName(file.name), {
      type: "image/jpeg",
      lastModified: file.lastModified,
    });
  } finally {
    URL.revokeObjectURL(image.src);
  }
}

function drawImageToCanvas(image: HTMLImageElement, maxDimension: number) {
  const scale = Math.min(1, maxDimension / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext("2d");
  if (!context) throw new Error("浏览器无法压缩图片。");

  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);

  return { canvas, width, height };
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => {
      URL.revokeObjectURL(image.src);
      reject(new Error(`图片 ${file.name} 无法读取。`));
    };
    image.src = URL.createObjectURL(file);
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error("浏览器无法压缩图片。"));
        }
      },
      "image/jpeg",
      quality,
    );
  });
}

function toJpegName(name: string): string {
  const dotIndex = name.lastIndexOf(".");
  const baseName = dotIndex > 0 ? name.slice(0, dotIndex) : name;
  return `${baseName}.jpg`;
}

async function api<T = unknown>(url: string, init: RequestInit = {}): Promise<T> {
  const headers =
    init.body instanceof FormData
      ? init.headers
      : {
          "Content-Type": "application/json",
          ...(init.headers ?? {}),
        };
  const response = await fetch(url, { cache: "no-store", ...init, headers });
  const responseText = await response.text();
  const data = parseJsonResponse(responseText);
  if (response.status === 401) {
    // APP_PASSCODE session missing/expired: PasscodeGate shows the login screen.
    window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT));
  }
  if (!response.ok) {
    const message =
      data &&
      typeof data === "object" &&
      "error" in data &&
      typeof data.error === "string"
        ? data.error
        : responseText || "请求失败。";
    throw new Error(message);
  }
  return data as T;
}

function parseJsonResponse(text: string): unknown {
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function toMessage(error: unknown): string {
  if (!(error instanceof Error)) return "请求失败。";
  if (isStaleAssetError(error.message)) {
    return "网站刚更新过，这个页面还是旧版本，请刷新页面后再试。";
  }
  return error.message;
}

const STALE_ASSET_RELOAD_KEY = "error-bank:stale-asset-reload";
const STALE_ASSET_NOTICE_KEY = "error-bank:stale-asset-notice";
const STALE_ASSET_RELOAD_GUARD_MS = 60_000;
const STALE_ASSET_DEFAULT_NOTICE = "网站刚更新，已自动刷新到新版本，请重新选择图片或文件后再试。";
const PENDING_IMPORT_TEXT_KEY = "error-bank:pending-import-text";

/** True when the site was deployed again after this page loaded. */
async function isPageOutdated(): Promise<boolean> {
  if (!APP_BUILD_ID) return false;
  try {
    const { buildId } = await api<{ buildId?: string }>("/api/version");
    return Boolean(buildId) && buildId !== APP_BUILD_ID;
  } catch {
    return false; // Cannot tell: never hold up an import over it.
  }
}

function isStaleAssetError(message: string): boolean {
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i.test(
    message,
  );
}

/**
 * Reload once per minute at most, so a file that is really missing cannot
 * loop. `noticeAfterReload` is shown once the new version has loaded.
 */
function reloadForStaleAssets(noticeAfterReload = STALE_ASSET_DEFAULT_NOTICE): boolean {
  try {
    const last = Number(window.sessionStorage.getItem(STALE_ASSET_RELOAD_KEY));
    if (Number.isFinite(last) && Date.now() - last < STALE_ASSET_RELOAD_GUARD_MS) return false;
    window.sessionStorage.setItem(STALE_ASSET_RELOAD_KEY, String(Date.now()));
    window.sessionStorage.setItem(STALE_ASSET_NOTICE_KEY, noticeAfterReload);
  } catch {
    return false; // No sessionStorage: cannot guard against a loop, so do not reload.
  }
  window.location.reload();
  return true;
}

/** The notice to show once, on the first load after reloadForStaleAssets reloaded the page. */
function consumeStaleAssetReloadNotice(): string {
  try {
    const pending = window.sessionStorage.getItem(STALE_ASSET_NOTICE_KEY) ?? "";
    window.sessionStorage.removeItem(STALE_ASSET_NOTICE_KEY);
    // Pages from before custom notices stored "1".
    return pending === "1" ? STALE_ASSET_DEFAULT_NOTICE : pending;
  } catch {
    return "";
  }
}

function savePendingImportText(text: string) {
  try {
    window.sessionStorage.setItem(PENDING_IMPORT_TEXT_KEY, text);
  } catch {
    // No sessionStorage: the text is lost with the reload.
  }
}

/** Text pasted for import before a version reload, once. */
function consumePendingImportText(): string {
  try {
    const text = window.sessionStorage.getItem(PENDING_IMPORT_TEXT_KEY) ?? "";
    window.sessionStorage.removeItem(PENDING_IMPORT_TEXT_KEY);
    return text;
  } catch {
    return "";
  }
}

function shortenNotice(message: string): string {
  const compact = message.replace(/\s+/g, " ").trim();
  if (!compact) return "";
  if (/location is not supported|出站节点地区不可用|香港节点/i.test(compact)) {
    return "Gemini 地区受限";
  }
  if (/quota|rate.?limit|额度不足|限流/i.test(compact)) {
    return "Gemini 额度不足";
  }
  if (/no longer available|模型已下线/i.test(compact)) {
    return "Gemini 模型需更新";
  }
  return compact.length > 80 ? `${compact.slice(0, 80)}…` : compact;
}
