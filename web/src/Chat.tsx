import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import type { ReportAsk } from './ReportDialog.tsx';
import { createChatViewCache, type ChatViewCache } from './ram-cache.ts';
import { visibleStream } from './visible-stream.ts';
import { createPortal } from 'react-dom';
import {
  ArrowUp,
  Blocks,
  BookOpen,
  Brain,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Copy,
  Download,
  FileAudio,
  FileText,
  ListChecks,
  LoaderCircle,
  Mic,
  Paperclip,
  Pencil,
  Plus,
  Receipt,
  Save,
  Search,
  Sparkles,
  Square,
  Timer,
  Trash2,
  X,
} from './icons.tsx';
import type {
  AiSource,
  RunEffort,
  ChatMessage,
  Conversation,
  Run,
  Skill,
  SourceRef,
} from '../../packages/harness-core/src/contracts.ts';
import { errorView } from '../../packages/harness-core/src/index.ts';
import { ChatAnswer, preloadChatAnswer } from './ChatAnswer.tsx';
import { QuestionCard } from '../../harness/desktop/src/tool-question.tsx';
import { ChatNotes } from './ChatNotes.tsx';
import { WorkPlanChecklist } from './WorkPlanChecklist.tsx';
import { checkRunning } from './AnswerCheck.tsx';
import { ChatTranscript, documentParts } from './ChatTranscript.tsx';
import { MemoryNotices } from './MemoryNotices.tsx';
import { LearningSuggestionCard } from './LearningSuggestionCard.tsx';
import { ChatActivityTimeline } from './ChatActivityTimeline.tsx';
import {
  appendActivityStep,
  applyToolStep,
  resolvePendingFollowUp,
  SETTLED_RUN_STATUSES,
  type ActivityStep,
  type ToolCall,
} from './chat-activity.ts';
import { onForeground } from './foreground.ts';
import {
  ApiError,
  saveBlob,
  type ChatNotebook,
  type Host,
  type HostQuestion,
  type WorkPlanView,
} from './host.ts';
import { transferredFiles, uploadAccept, uploadFile } from './uploads.ts';
import { MeetingRecorderBar, useMeetingRecorder } from '../../harness/desktop/src/meeting-recorder.tsx';
import { audioAccept, isAudioFile, meetingRecorderApi, transcribeAudio } from './meeting-audio.ts';
import { DictationButton } from './DictationButton.tsx';
import { mayCarryPictures, picturesOf, visionImages, type VisionImage } from './vision-images.ts';
import { shrinkPhoto } from './shrink-photo.ts';
import { runClock } from './run-clock.ts';
import {
  Busy,
  FreeTierNote,
  MEMORY_KINDS,
  Modal,
  Segmented,
  Visibility,
  Meta,
  Swap,
  Skeleton,
} from './components.tsx';
import { WorkspaceFiles } from './WorkspaceFiles.tsx';
import type { ViewProps } from './App.tsx';
import type { ExportChoice } from './DraftExport.tsx';
import { openLetter } from './invitation-export.ts';
import { DraftReviewList } from '../../harness/desktop/src/draft-review-list.tsx';
import { startersFor, starterTeams } from '../../packages/harness-core/vendor/desktop/starters.ts';
import { teamLabel } from '../../packages/harness-core/vendor/desktop/teams.ts';
import { assistantName } from '../../packages/harness-core/src/assistant-profile.ts';
import {
  documentTool as findDocumentTool,
  type DocumentToolId,
} from '../../packages/harness-core/vendor/desktop/document-tools.ts';
import type { InvitationPresentation } from '../../packages/harness-core/vendor/desktop/invitation.ts';
import { resolvePresentation } from '../../packages/harness-core/vendor/desktop/document-presentation.ts';
import { isDocumentTool, turnDocumentTool } from '../../packages/harness-core/src/document-context.ts';
import { chatDocumentTool, requestedChatDocumentTool } from './chat-document-tool.ts';
import {
  missingParts,
  officialDraft,
  officialLayout,
  otherVariant,
  printDocument,
} from './official-draft.ts';
import { markdownDocument } from '../../harness/desktop/src/draft.ts';
import type { PreparedWork } from '../../packages/harness-core/src/desktop-workflows.ts';
import { useStaffGuide } from './staff-guide.tsx';
import { HomeIntro, WaitingTasks, type HomeAssistant } from './home-intro.tsx';
import { draftDirty, type DraftBook } from './drafts.ts';
import { extractStepFileImageMatches, isImageFileName, resolveWorkspaceImagePath } from './chat-images.ts';
import type { DraftImage } from './draft-images.ts';
import { prepareDraftImage } from './draft-images.ts';
import { History, MessageCircle, NotebookPen } from 'lucide-react';
import './mobile-notes.css';
import { cloudMode, pageAvailable, type FormExport } from './gateway.ts';
import { StartHeadline } from './start-headline.tsx';
import type { Page } from './routes.ts';
import { MorningBriefCard } from './MorningBrief.tsx';

/** Run codes for a plan that stopped part-way; the checklist's "ทำต่อตามแผน" continues it. */
const PLAN_STOP_CODES = new Set(['PLAN_INCOMPLETE', 'PLAN_BLOCKED', 'LONG_TASK_BUDGET']);

const cloud = cloudMode();
const UPLOADS_AT_ONCE = 3;
/** Waits between looks for the result of an answer's check, which takes some seconds after the answer. */
const CHECK_READS_MS = [5_000, 10_000, 20_000, 40_000, 60_000];
type AttachedFile = {
  id: string;
  name: string;
  file?: File;
  audio?: boolean;
  previewUrl?: string;
  reference?: string;
  /** The agency's Word form this draft is laid into. */
  form?: boolean;
};
// Word, PDF and the page preview load the Markdown reader, Garuda and layout only when a draft is exported or previewed.
/** Desktop's quick starts under the home composer (desktop/src/app-shared.tsx CHAT_STARTERS). */
const QUICK_STARTS = [
  {
    label: 'สรุปเอกสาร',
    request: 'ช่วยสรุปเอกสารที่แนบเป็นประเด็นสำคัญ พร้อมสิ่งที่ต้องทำต่อ',
    Icon: BookOpen,
  },
  { label: 'ร่างเอกสาร', request: 'ช่วยร่างเอกสารให้หน่อย ถามข้อมูลที่จำเป็นก่อนเริ่มร่าง', Icon: FileText },
  {
    label: 'ช่วยคิดไอเดีย',
    request: 'ช่วยคิดไอเดียสำหรับงานนี้ ถามเป้าหมายและข้อจำกัดก่อนเสนอแนวทาง',
    Icon: Sparkles,
  },
];
const DraftExport = lazy(() => import('./DraftExport.tsx').then((m) => ({ default: m.DraftExport })));
import { reviseRequest } from './answer-versions.ts';
import { AnswerFixRow, type AnswerFix } from './AnswerFixRow.tsx';
import { DraftHintBar } from './DraftHintBar.tsx';
import { BrowserPanel } from './BrowserPanel.tsx';
const DraftEditor = lazy(() => import('./DraftEditor.tsx').then((m) => ({ default: m.DraftEditor })));
const DraftHistory = lazy(() => import('./DraftHistory.tsx').then((m) => ({ default: m.DraftHistory })));
const DraftPage = lazy(() => import('./DraftPage.tsx').then((m) => ({ default: m.DraftPage })));
type Plan = {
  provider: string;
  providerConsent: string;
  documents: { id: string; name: string }[];
  memories: { id: string; title: string }[];
  google: boolean;
  /** Cloud Workspace: reading Google is offered for this request but not needed to start. */
  googleOptional?: boolean;
  /** The Google services the person connected, as the dialog names them. */
  googleLabel?: string;
  /** True when the employee's own name and answer style travel with the request. */
  profile?: boolean;
};
/** A Workspace file already uploaded for the request; a photo or PDF keeps its File so its pictures can go too. */
export type PreparedAttachment = {
  id: string;
  name: string;
  file?: File;
  audio?: boolean;
  reference?: string;
  /** The agency's Word form: the draft is exported as Word into it. */
  form?: boolean;
};
const EFFORT_LABEL: Record<RunEffort, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra',
  max: 'Max',
};
/** A request prepared on the home screen and handed to a newly created conversation. */
export type PreparedText = {
  sessionId: string;
  text: string;
  submit?: boolean;
  aiSource?: AiSource;
  documents?: string[];
  documentTool?: string;
  /** The document form's kind, sent with the first draft of that tool as Desktop does. */
  documentVariant?: string;
  /** An invitation letter's QR links and recipients, sent beside its first draft. */
  documentInvitation?: InvitationPresentation;
  /** Files the document form attached (its source, agency form or meeting transcript), shown in the composer. */
  attachments?: PreparedAttachment[];
  /** Pictures of the attached photos and scanned PDF pages, sent with the first turn. */
  images?: VisionImage[];
  /** Explicit workflow (`plan` drafts and holds for employee approval; `research` searches the web first). */
  workflow?: ChatWorkflow;
};
type ChatWorkflow = 'plan' | 'execute' | 'research';
/** Desktop's "/" token at the end of the composer (desktop/src/composer-command.ts trailingSkillToken). */
const trailingSkillToken = (value: string) => {
  const match = /(?:^|\s)\/([\p{L}\p{M}\p{N}_-]*)$/u.exec(value);
  return match ? { query: match[1], start: match.index + match[0].indexOf('/') } : undefined;
};
const strings = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);
const titleFrom = (text: string) => {
  const line = text.trim().split('\n')[0];
  return line.length > 60 ? line.slice(0, 57) + '…' : line || 'งานใหม่';
};
/**
 * How long to gather tokens before drawing again. Each draw parses the whole answer as Markdown, so a long answer
 * waits a little longer between draws (80 ms for a short one, at most 320 ms from about 12,000 characters). On a
 * phone this keeps the main thread free for typing; the words shown are the same, only fewer intermediate frames.
 */
export const streamBatchMs = (length: number) => Math.min(320, 80 + Math.floor(length / 50));

/** The run's answer when the transcript already ends with it (saved at or after the run started). */
export const savedAnswer = (messages: ChatMessage[], run: Run) => {
  const last = messages.at(-1);
  if (last?.role !== 'assistant') return undefined;
  const at = Date.parse(last.created_at);
  const started = Date.parse(run.created_at);
  return Number.isFinite(at) && Number.isFinite(started) && at >= started ? last.body : undefined;
};

/** Batch incoming tokens so rendering Markdown never blocks each individual stream event. */
function StreamingAnswer({
  host,
  workspaceId,
  documents,
  onPreviewFile,
  run,
  saved,
}: {
  host: Host;
  workspaceId?: string;
  documents?: ViewProps['data']['documents'];
  onPreviewFile?: (fileName: string) => void;
  run: Run;
  /** This run's answer, when the transcript already holds it while the run still reads as running. */
  saved?: string;
}) {
  const [streamed, setStreamed] = useState<string>();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let latest = '';
    const detach = host.watchRunText?.(run.id, (text) => {
      latest = text;
      timer ??= setTimeout(() => {
        timer = undefined;
        setStreamed(latest);
      }, streamBatchMs(text.length));
    });
    return () => {
      detach?.();
      clearTimeout(timer);
    };
  }, [host, run.id]);
  const raw = streamed ?? run.partial;
  const text = visibleStream(raw);
  // A fast answer can be saved before the run's status catches up: the transcript shows it, so it is not shown twice.
  const shown = saved !== undefined && text.trim() !== '' && saved.includes(text.trim());
  return text && !shown && !raw.includes('<document_draft>') ? (
    <ChatAnswer
      text={text}
      fromAI
      host={host}
      workspaceId={workspaceId}
      documents={documents}
      onPreviewFile={onPreviewFile}
    />
  ) : null;
}

const carriesFiles = (transfer: DataTransfer) =>
  transfer.types.includes('Files') || Array.from(transfer.items).some((item) => item.kind === 'file');

export type ChatSessionRead = {
  documentVariant?: string;
  session: Conversation;
  messages: ChatMessage[];
  runs: Run[];
  documentTool?: string;
};

export function Chat({
  host,
  data,
  tenant,
  workspace,
  refresh,
  fail,
  session,
  setSession,
  skill,
  clearSkill,
  onSkill,
  onOpenPage,
  onOpenNotes,
  notesOpen = false,
  onMicBusy,
  onReport,
  newSession,
  prepared,
  aiSource,
  onAiSourceChange,
  effort,
  onEffortChange,
  consumePrepared,
  assistantDraft,
  consumeAssistantDraft,
  assistantHome,
  homeAssistant,
  compact = false,
  tasks = [],
  onPrepare,
  artifactSlot,
  drafts,
  viewCache,
}: ViewProps & {
  session: Conversation | null;
  setSession: Dispatch<SetStateAction<Conversation | null>>;
  skill: Skill | null;
  clearSkill: () => void;
  /** Picks a Skill for this task from the composer's / menu, keeping the open conversation. */
  onSkill: (skill: Skill) => void;
  onOpenPage: (page: Page) => void;
  /** Opens AI Note, which the app keeps beside the pages (NoteSheet). */
  onOpenNotes?: () => void;
  notesOpen?: boolean;
  /** Tells AI Note while the chat itself records a meeting or dictates. */
  onMicBusy?: (busy: boolean) => void;
  /** Desktop's "แจ้งปัญหา / เสนอแนะ", when the Gateway has the administrators' intake. */
  onReport?: (ask: ReportAsk) => void;
  newSession: () => void;
  prepared: PreparedText | null;
  aiSource: AiSource;
  onAiSourceChange: (source: AiSource) => void;
  /** How hard the organization's AI thinks; unset = the model's own default. */
  effort?: RunEffort;
  onEffortChange: (effort: RunEffort | undefined) => void;
  consumePrepared: () => void;
  assistantDraft?: string;
  consumeAssistantDraft: () => void;
  assistantHome?: ReactNode;
  homeAssistant?: HomeAssistant;
  compact?: boolean;
  tasks?: Conversation[];
  onPrepare: (
    work: PreparedWork,
    options?: Pick<PreparedText, 'submit' | 'documents' | 'aiSource' | 'images'>,
  ) => Promise<void>;
  artifactSlot: HTMLElement | null;
  drafts: DraftBook;
  viewCache?: ChatViewCache<ChatSessionRead, PreparedText>;
}) {
  const localCacheRef = useRef<ChatViewCache<ChatSessionRead, PreparedText> | null>(null);
  if (!viewCache && !localCacheRef.current) {
    localCacheRef.current = createChatViewCache<ChatSessionRead, PreparedText>();
  }
  const cache = viewCache ?? localCacheRef.current!;
  const initialHandoff = prepared && prepared.sessionId === session?.id ? prepared : null;
  const initialCached =
    session && !initialHandoff?.submit ? cache.sessions.get(session.id)?.value : undefined;
  const initialToolCandidate =
    initialHandoff?.documentTool ||
    initialCached?.documentTool ||
    initialCached?.runs.find((entry) => entry.document_tool)?.document_tool;
  const [messages, setMessages] = useState<ChatMessage[]>(() => initialCached?.messages ?? []),
    [run, setRun] = useState<Run | null>(() =>
      initialCached
        ? initialCached.runs.find((entry) =>
            ['queued', 'running', 'waiting_approval'].includes(entry.status),
          ) ||
          initialCached.runs[0] ||
          null
        : null,
    ),
    [text, setText] = useState(() => initialHandoff?.text ?? cache.unsent.get(session?.id ?? '') ?? ''),
    [busy, setBusy] = useState(Boolean(initialHandoff?.submit));
  const guide = useStaffGuide(session?.id ?? '');
  const writeUnsent = useCallback(
    (targetId: string, value: string) => {
      if (value) cache.unsent.set(targetId, value);
      else cache.unsent.delete(targetId);
    },
    [cache],
  );
  /**
   * A first question sent from the home screen, shown as its turn at once while its task is created and the run
   * starts (several round trips), so the screen changes layout right after the tap instead of a moment later.
   */
  const [pending, setPending] = useState<ChatMessage | null>(null);
  const [queuedPrompt, setQueuedPrompt] = useState<{ text: string; sessionId: string; runId: string } | null>(
    null,
  );
  const [interruptPending, setInterruptPending] = useState<{ text: string; sessionId: string } | null>(null);
  const [activityLog, setActivityLog] = useState<{
    runId: string;
    sessionId: string;
    steps: ActivityStep[];
    /** Each tool call the Gateway told, for the tool card; empty from a host that does not tell them. */
    tools?: ToolCall[];
    endedAt?: number;
  } | null>(null);
  const dispatchedFollowUpRef = useRef('');
  const [localModel, setLocalModel] = useState<string | null>(null);
  // The levels the organization's chat model takes now; empty = no choice shown.
  const [levels, setLevels] = useState<{ efforts: RunEffort[]; default: RunEffort | null }>({
    efforts: [],
    default: null,
  });
  useEffect(() => {
    if (!cloud) return;
    let active = true;
    void host.call<{ efforts: RunEffort[]; default: RunEffort | null }>('cloud.aiEfforts').then(
      ({ efforts, default: own }) => {
        if (active) setLevels({ efforts, default: own && efforts.includes(own) ? own : null });
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [host]);
  useEffect(preloadChatAnswer, []);
  useEffect(() => {
    if (!cloud) return;
    let active = true;
    void host.call<{ localModel: string | null }>('cloud.aiSources').then(
      (sources) => {
        if (active) setLocalModel(sources.localModel);
      },
      () => {
        if (active) setLocalModel(null);
      },
    );
    return () => {
      active = false;
    };
  }, [host]);
  const useMemory = true;
  const [documents, setDocuments] = useState<string[]>([]),
    [showStarters, setShowStarters] = useState(false),
    [showFiles, setShowFiles] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null),
    [googleConsent, setGoogleConsent] = useState(false),
    [draftOpen, setDraftOpen] = useState(false),
    [menu, setMenu] = useState(false);
  const [workPanel, setWorkPanel] = useState<'draft' | 'documents'>('draft');
  const [previewFileName, setPreviewFileName] = useState<string | null>(null);
  const [source, setSource] = useState<{ title: string; body: string } | null>(null),
    [remember, setRemember] = useState<ChatMessage | null>(null),
    [fixing, setFixing] = useState<ChatMessage | null>(null),
    [learningTick, setLearningTick] = useState(0);
  const [documentTool, setDocumentTool] = useState<DocumentToolId | undefined>(() =>
    chatDocumentTool(initialToolCandidate, initialCached?.messages ?? []),
  );
  // Keep the subtype for page preview and export, including after a reload.
  const [documentVariant, setDocumentVariant] = useState<string | undefined>();
  const [documentInvitation, setDocumentInvitation] = useState<InvitationPresentation | undefined>();
  const [questions, setQuestions] = useState<HostQuestion[]>([]);
  // The conversation's approved plan (Gateway PlanView), updated live by the event stream while the AI works on it.
  const [workPlan, setWorkPlan] = useState<WorkPlanView | null>(null);
  const [mobilePanel, setMobilePanel] = useState<'options'>();
  const [planMode, setPlanModeOnly] = useState(false);
  // Deep Research ("ค้นลึก"): the next message is researched on the web in rounds before the report is written.
  const [researchMode, setResearchModeOnly] = useState(false);
  const [research, setResearch] = useState<{ available: boolean; leftToday: number } | null>(null);
  // The two modes shape the same next message, so turning one on turns the other off.
  const setPlanMode = useCallback((value: boolean | ((on: boolean) => boolean)) => {
    setPlanModeOnly((on) => {
      const next = typeof value === 'function' ? value(on) : value;
      if (next) setResearchModeOnly(false);
      return next;
    });
  }, []);
  const setResearchMode = useCallback((value: boolean | ((on: boolean) => boolean)) => {
    setResearchModeOnly((on) => {
      const next = typeof value === 'function' ? value(on) : value;
      if (next) setPlanModeOnly(false);
      return next;
    });
  }, []);
  // The conversation's notebook (สมุดงาน, Desktop src/chat-notes.tsx), read again after each answer for its documents.
  const [notebook, setNotebook] = useState<ChatNotebook | null>(null);
  const [slashIndex, setSlashIndex] = useState(0),
    [slashAtCaret, setSlashAtCaret] = useState(false),
    // A photo or PDF keeps its File, so its pictures can go to the AI with the turn (vision-images.ts).
    [attached, setAttached] = useState<AttachedFile[]>([]),
    // Shown the moment a file is picked, with how much of it has been sent.
    [uploads, setUploads] = useState<
      { key: string; name: string; previewUrl?: string; percent: number; stop: () => void }[]
    >([]),
    [attaching, setAttaching] = useState(false),
    [draggingFiles, setDraggingFiles] = useState(false);
  const attachedPreviewUrls = useRef(new Set<string>());
  useEffect(
    () => () => {
      for (const url of attachedPreviewUrls.current) URL.revokeObjectURL(url);
      attachedPreviewUrls.current.clear();
    },
    [],
  );
  const filePicker = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const uploadGeneration = useRef<number | null>(null);
  // Meeting transcription on the organization's ASR, with Desktop's recorder and bar.
  const [meeting, setMeeting] = useState<{ available: boolean; minutesLeft: number } | null>(null);
  const [transcribing, setTranscribing] = useState<{ name: string; percent?: number; ahead?: number } | null>(
    null,
  );
  const transcribeStop = useRef<AbortController | null>(null);
  const meetingWorkspace = useRef<string | null>(null);
  meetingWorkspace.current = (session ? session.workspace_id : workspace?.id) ?? null;
  const refreshMeeting = useCallback(() => {
    if (!cloud) return;
    void host
      .call<{ available: boolean; minutesLeft: number }>('meeting.status')
      .then(setMeeting, () => setMeeting(null));
  }, [host]);
  // AI Note uses the same daily minutes, so they are read again when it closes.
  useEffect(refreshMeeting, [refreshMeeting, notesOpen]);
  const refreshResearch = useCallback(() => {
    if (!cloud) return;
    void host
      .call<{ available: boolean; leftToday: number }>('research.status')
      .then(setResearch, () => setResearch(null));
  }, [host]);
  useEffect(refreshResearch, [refreshResearch]);
  const meetingApi = useMemo(() => meetingRecorderApi(host, () => meetingWorkspace.current), [host]);
  const recorder = useMeetingRecorder({
    api: cloud && meeting?.available ? meetingApi : undefined,
    audioEngine: 'ai',
    ensureSession: async () => 'web',
    onAttached: (_id, attachment) => {
      setAttached((list) => [...list, { id: attachment.id, name: attachment.name, audio: true }]);
      refreshMeeting();
    },
  });
  const [dictating, setDictating] = useState(false);
  const meetingBusy = recorder.state !== 'idle' || Boolean(transcribing);
  const recordingBusy = meetingBusy || dictating;
  useEffect(() => {
    onMicBusy?.(recordingBusy);
    return () => onMicBusy?.(false);
  }, [onMicBusy, recordingBusy]);
  useEffect(() => {
    const off = host.watchQuestions?.(setQuestions);
    return () => off?.();
  }, [host]);
  useEffect(() => {
    if (!cloud || !session?.id) return;
    void host.call('question.list', { sessionId: session.id }).catch(() => {});
  }, [cloud, host, session?.id]);
  // The start page answers short AI questions of waiting tasks in place, so it asks for theirs too.
  const waitingKey = tasks
    .filter((task) => task.status === 'waiting')
    .slice(0, 3)
    .map((task) => task.id)
    .join(' ');
  useEffect(() => {
    if (!cloud || session?.id || !waitingKey) return;
    const seen = new Set<string>();
    for (const id of waitingKey.split(' ')) {
      const workspace = id.split('.')[0];
      if (seen.has(workspace)) continue;
      seen.add(workspace);
      void host.call('question.list', { sessionId: id }).catch(() => {});
    }
  }, [cloud, host, session?.id, waitingKey]);
  useEffect(() => {
    setWorkPlan(null);
    if (!cloud || !session?.id) return;
    const id = session.id;
    let current = true;
    void host.call<WorkPlanView | null>('session.plan', { tenant, id }).then(
      (plan) => current && setWorkPlan(plan),
      () => {},
    );
    const off = host.watchEvents?.((event) => {
      if (event.type === 'plan' && event.sessionId === id && event.plan) setWorkPlan(event.plan);
    });
    return () => {
      current = false;
      off?.();
    };
  }, [cloud, host, session?.id, tenant]);
  const memberProfile = data.profiles?.find((p) => p.tenant_id === tenant);
  const assistant = assistantName(memberProfile);
  const profileTeam =
    memberProfile?.team && starterTeams.includes(memberProfile.team) ? memberProfile.team : '';
  const [starterTeam, setStarterTeam] = useState(profileTeam);
  useEffect(() => {
    setStarterTeam(profileTeam);
  }, [profileTeam]);
  // Export layout follows the document tool, as on Desktop: official drafts start on the สารบรรณ page with page numbers.
  const [presentation, setPresentation] = useState(() => resolvePresentation()),
    [exportChoice, setExportChoice] = useState<ExportChoice>({ font: 'auto', garuda: 'auto' }),
    [draftView, setDraftView] = useState<'edit' | 'page' | 'markdown'>('edit');
  const [draftHistory, setDraftHistory] = useState(false);
  const [draftReplacement, setDraftReplacement] = useState<{
    text: string;
    sourceIndex?: number;
    document?: Conversation['draft_document'];
  }>();
  const richDraft = cloud || host.demo;
  const fileWorkspaceId =
    session?.workspace_id ||
    /^(ws_[0-9a-f]{32})\//.exec(session?.id ?? '')?.[1] ||
    workspace?.id ||
    data.documents.map((d) => /^(ws_[0-9a-f]{32})\//.exec(d.object_path ?? '')?.[1]).find(Boolean) ||
    (host.demo ? data.workspaces[0]?.id : undefined);
  const openDocumentPreview = useCallback(
    (fileName: string) => {
      setDraftOpen(true);
      setWorkPanel('documents');
      setPreviewFileName(fileName);
      void refresh();
    },
    [refresh],
  );
  const composer = useRef<HTMLTextAreaElement>(null);
  const conversationRef = useRef<HTMLDivElement>(null);
  const hydratedScrollRef = useRef<string | null>(
    initialCached && session?.id && cache.scrollTop.has(session.id) ? session.id : null,
  );
  const bottom = useRef<HTMLDivElement>(null),
    currentSession = useRef(session?.id);
  currentSession.current = session?.id;
  // On a phone the work pane covers the message box. A text box still focused under it kept iOS's keyboard state
  // (data-keyboard), so the pane stayed squeezed to the keyboard's height after the keyboard had gone (2026-12-27).
  useEffect(() => {
    if (!draftOpen || !window.matchMedia('(max-width: 980px)').matches) return;
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      !active.closest('.artifact-pane') &&
      (active.isContentEditable || active.matches('textarea, input:not([type=checkbox]):not([type=radio])'))
    )
      active.blur();
  }, [draftOpen, previewFileName]);
  useSyncExternalStore(drafts.subscribe, drafts.revision);
  const draftState = session ? drafts.get(session) : null;
  const draft = draftState?.text || '';
  const proposal =
    draftState?.sourceIndex === undefined
      ? undefined
      : messages.find((m) => m.role === 'assistant' && m.draftSummary && m.index === draftState.sourceIndex);
  const draftTool = isDocumentTool(proposal?.documentTool) ? proposal.documentTool : documentTool;
  const draftVariant = proposal?.documentTool ? proposal.documentVariant : documentVariant;
  useEffect(() => {
    // An invitation letter has one print standard, without page numbers.
    setPresentation(
      resolvePresentation(draftVariant === 'invitation' ? { pageNumber: 'none' } : {}, draftTool || false),
    );
    setExportChoice({ font: 'auto', garuda: 'auto' });
  }, [session?.id, draftTool, draftVariant]);
  const invitation = draftVariant === 'invitation' ? session?.draft_invitation : undefined;
  const letterPresentation = useMemo(
    () => (invitation ? { ...presentation, invitation } : presentation),
    [presentation, invitation],
  );
  // Blanks the register fills on every letter are not the employee's to fill in the draft.
  const checkedDraft = useMemo(
    () =>
      invitation ? openLetter(draft, draftState?.document ?? markdownDocument(draft), invitation) : draft,
    [draft, draftState?.document, invitation],
  );
  const formatted = useMemo(
    () => (draftState?.document ? draft : officialDraft(draft, draftTool)),
    [draft, draftState?.document, draftTool],
  );
  const layoutTool = officialLayout(draftTool, draftVariant);
  const printDraft = useMemo(
    () =>
      layoutTool !== draftTool
        ? printDocument(draftState?.document ?? markdownDocument(formatted), draftVariant)
        : draftState?.document,
    [layoutTool, draftTool, draftState?.document, formatted, draftVariant],
  );
  const missing = useMemo(
    () => missingParts(formatted, draftState?.document, draftTool, draftVariant),
    [formatted, draftState?.document, draftTool, draftVariant],
  );
  const unsavedDraft = draftState && draftDirty(draftState);
  const setDraft = (value: string, document?: Conversation['draft_document']) => {
    if (session) drafts.edit(session, value, document);
  };
  const openDraft = useCallback(
    (
      value: { text: string; document?: Conversation['draft_document']; sourceIndex?: number },
      replace = false,
    ) => {
      if (!session) return;
      const current = drafts.get(session);
      const same =
        value.text === current.text &&
        (!value.document || value.document === current.document) &&
        (value.sourceIndex === undefined || value.sourceIndex === current.sourceIndex);
      if (!replace && !same && draftDirty(current) && !current.staged) {
        setDraftReplacement(value);
        return;
      }
      if (!same) {
        if (!replace && !current.saving && value.sourceIndex !== undefined)
          drafts.stage(session, value.text, value.sourceIndex);
        else drafts.edit(session, value.text, value.document, value.sourceIndex ?? null);
      }
      setDraftOpen(true);
      setWorkPanel('draft');
      setDraftView('edit');
      setDraftHistory(false);
    },
    [drafts, session],
  );
  // Resolve images for all ways of opening a draft, including the pane toggle and
  // a later proposal arriving while the workbench is already visible.
  const imageLinks = useMemo(() => (richDraft ? extractStepFileImageMatches(draft) : []), [richDraft, draft]);
  const [failedImport, setFailedImport] = useState<{ id: string; text: string }>();
  const importFailed = failedImport?.id === session?.id && failedImport?.text === draft;
  const importing = imageLinks.length > 0 && !importFailed && !draftState?.document;
  useEffect(() => {
    if (!session || !draftOpen || workPanel !== 'draft' || !importing || draftState?.saving) return;
    let cancelled = false;
    const target = session;
    const activeDraft = drafts.get(target);
    void (async () => {
      const assets = new Map<string, string>();
      let next = '';
      let offset = 0;
      try {
        for (const match of imageLinks) {
          if (cancelled) return;
          let id = assets.get(match.fileName);
          if (!id) {
            const path = resolveWorkspaceImagePath(
              match.fileName,
              fileWorkspaceId,
              data.documents,
              target.workspace_id ?? null,
            );
            if (!path) throw new Error('DOCUMENT_IMAGE_NOT_FOUND');
            const blob = await host.download(path);
            if (cancelled) return;
            const mime = /\.png$/i.test(match.fileName)
              ? 'image/png'
              : /\.webp$/i.test(match.fileName)
                ? 'image/webp'
                : 'image/jpeg';
            const prepared = await prepareDraftImage(
              new File([blob], match.fileName, { type: blob.type.startsWith('image/') ? blob.type : mime }),
            );
            if (cancelled) return;
            const added = await host.call<{ assetId: string }>('session.addDraftImage', {
              id: target.id,
              ...prepared,
            });
            id = added.assetId;
            assets.set(match.fileName, id);
          }
          // Desktop only recognizes a standalone asset paragraph.
          next +=
            draft.slice(offset, match.index) +
            '\n\n![' +
            match.alt.replace(/\\/g, '\\\\') +
            '](step-asset:' +
            id +
            ')\n\n';
          offset = match.index + match.length;
        }
        const latest = drafts.get(target);
        if (
          cancelled ||
          latest.text !== draft ||
          latest.document ||
          latest.sourceIndex !== activeDraft.sourceIndex ||
          latest.saving
        )
          return;
        next = (next + draft.slice(offset)).trim();
        if (latest.staged) drafts.stage(target, next, latest.sourceIndex);
        else drafts.edit(target, next);
      } catch {
        if (!cancelled) setFailedImport({ id: target.id, text: draft });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    session,
    draftOpen,
    workPanel,
    importing,
    draftState?.saving,
    draftState?.sourceIndex,
    drafts,
    imageLinks,
    fileWorkspaceId,
    data.documents,
    host,
    draft,
  ]);
  const draftSessionId = session?.id;
  const imageCache = useMemo(() => new Map<string, Promise<DraftImage>>(), [host, draftSessionId]);
  const loadDraftImage = useCallback(
    (assetId: string) => {
      const existing = imageCache.get(assetId);
      if (existing) return existing;
      const pending = host
        .call<DraftImage>('session.draftImage', { id: draftSessionId, assetId })
        .catch((error) => {
          imageCache.delete(assetId);
          throw error;
        });
      imageCache.set(assetId, pending);
      return pending;
    },
    [host, draftSessionId, imageCache],
  );
  const denyRead = (error: unknown, id: string) => {
    const code = error instanceof ApiError ? error.code : error instanceof Error ? error.message : '';
    if (code !== 'ACCESS_DENIED' && code !== 'UNAUTHENTICATED') return;
    if (code === 'UNAUTHENTICATED') {
      cache.clear();
      drafts.clear();
    } else {
      cache.sessions.delete(id);
      cache.unsent.delete(id);
      cache.scrollTop.delete(id);
      drafts.forget(id);
    }
    if (code === 'UNAUTHENTICATED' || currentSession.current === id) setText('');
    setDraftOpen(false);
    setSession((current) => (current?.id === id ? null : current));
  };
  useEffect(() => {
    if (viewCache) return;
    return () => cache.clear();
  }, [viewCache, cache, tenant, host, data.user.id]);
  const receiveConversation = useCallback(
    (result: ChatSessionRead, preparedTool?: string) => {
      setMessages(result.messages);
      drafts.receive(result.session);
      setSession((current) =>
        current?.id === result.session.id && current.version <= result.session.version
          ? result.session
          : current,
      );
      const tool =
        preparedTool ||
        result.documentTool ||
        result.runs.find((entry) => entry.document_tool)?.document_tool;
      const selected = chatDocumentTool(tool, result.messages);
      setDocumentTool(selected);
      if (!preparedTool) setDocumentVariant(result.documentVariant);
      setRun(
        result.runs.find((entry) => ['queued', 'running', 'waiting_approval'].includes(entry.status)) ||
          result.runs[0] ||
          null,
      );
      return selected;
    },
    [drafts, setSession],
  );
  useEffect(() => {
    if (!assistantDraft || session) return;
    setText((current) => [current, assistantDraft].filter(Boolean).join('\n\n'));
    consumeAssistantDraft();
    requestAnimationFrame(() => composer.current?.focus());
  }, [assistantDraft, consumeAssistantDraft, session]);

  const navigation = useRef(0);
  const previousTask = useRef(session?.id);
  useEffect(() => {
    const previous = previousTask.current;
    previousTask.current = session?.id;
    if (previous === session?.id) return;
    if (previous && text && tasks.some((s) => s.id === previous)) cache.unsent.set(previous, text);
    else cache.unsent.delete(previous ?? '');
    if (!previous && text && !prepared) cache.unsent.set('', text);
  }, [session?.id, prepared, tasks, text, cache]);
  useEffect(() => {
    const generation = ++navigation.current;
    return () => {
      if (navigation.current === generation) navigation.current++;
    };
  }, [session?.id, tenant, host]);
  useEffect(() => {
    const received = prepared && prepared.sessionId === session?.id ? prepared : null;
    // An invitation's recipients exist only here until the request is sent, so its task gets them back when reopened.
    if (received?.documentInvitation && !received.submit) cache.handoffs.set(received.sessionId, received);
    const handoff = received ?? cache.handoffs.get(session?.id ?? '') ?? null;
    if (!handoff && skill?.metadata.personal === true) clearSkill();
    if (!handoff?.submit) setPending(null);
    const cached = session && !handoff?.submit ? cache.sessions.get(session.id)?.value : undefined;
    if (cached) {
      if (cache.scrollTop.has(session!.id)) hydratedScrollRef.current = session!.id;
      receiveConversation(cached, handoff?.documentTool);
    } else {
      hydratedScrollRef.current = null;
      setMessages([]);
      setRun(null);
      setDocumentTool(isDocumentTool(handoff?.documentTool) ? handoff.documentTool : undefined);
    }
    setBusy(Boolean(handoff?.submit));
    setText(received?.text ?? cache.unsent.get(session?.id ?? '') ?? handoff?.text ?? '');
    if (received) consumePrepared();
    setDocuments(handoff?.documents || []);
    setDocumentVariant(handoff?.documentTool ? handoff.documentVariant : cached?.documentVariant);
    setDocumentInvitation(handoff?.documentInvitation);
    setPlan(null);
    setMenu(false);
    setGoogleConsent(false);
    setQueuedPrompt((current) => (current?.sessionId === session?.id ? current : null));
    setInterruptPending((current) => (current?.sessionId === session?.id ? current : null));
    dispatchedFollowUpRef.current = '';
    for (const url of attachedPreviewUrls.current) URL.revokeObjectURL(url);
    attachedPreviewUrls.current.clear();
    setAttached(handoff?.attachments ?? []);
    setUploads([]);
    setPreviewFileName(null);
    setAttaching(false);
    dragDepth.current = 0;
    setDraggingFiles(false);
    setDraftHistory(false);
    setDraftReplacement(undefined);
    setDraftView('edit');
    setWorkPanel('draft');
    const draftSource = cached?.session ?? session;
    setDraftOpen(
      Boolean(draftSource && ((received && draftSource.draft) || draftDirty(drafts.get(draftSource)))),
    );
    if (!session) return;
    const id = session.id;
    let active = true;
    void host
      .call<ChatSessionRead>('session.read', { tenant, id })
      .then((result) => {
        cache.sessions.set(id, result);
        if (!active) return;
        // A reopened drafting task keeps its document tool, recorded on its earlier runs.
        const tool = receiveConversation(result, handoff?.documentTool);
        if (handoff?.submit) {
          if (cloud) {
            void submit(handoff.text, {
              id,
              documentIds: handoff.documents ?? [],
              tool,
              preparedVariant: handoff.documentVariant,
              hasAnswer: false,
              source: handoff.aiSource,
              images: handoff.images,
              workflow: handoff.workflow,
              form: handoff.attachments?.find((f) => f.form)?.id,
            });
          } else void preview(id, handoff.text, handoff.documents || []);
        }
      })
      .catch((e) => {
        if (active) {
          setBusy(false);
          setPending(null);
          denyRead(e, id);
          fail(e);
        }
      });
    return () => {
      active = false;
    };
  }, [session?.id, tenant, host, drafts]);
  useEffect(() => {
    if (!run || !['queued', 'running', 'waiting_approval'].includes(run.status)) return;
    const TRANSIENT_POLL_ERRORS = new Set(['NETWORK_ERROR', 'SERVER_ERROR', 'INTERNAL_ERROR']);
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let transientErrors = 0;
    const poll = async () => {
      try {
        const updated = await host.call<Run>('run.read', { tenant, id: run.id });
        if (stopped) return;
        transientErrors = 0;
        // A status read of the stopped run can land just after "interrupt and send" started the next one: it must
        // not put the old run back, or the new answer is never shown.
        setRun((current) => (current && current.id !== updated.id ? current : updated));
        if (['queued', 'running', 'waiting_approval'].includes(updated.status)) {
          timer = setTimeout(poll, document.hidden ? 5000 : 1500);
          return;
        }
        if (session) {
          const result = await host
            .call<ChatSessionRead>('session.read', {
              tenant,
              id: session.id,
            })
            .catch((error) => {
              if (!stopped) denyRead(error, session.id);
              throw error;
            });
          cache.sessions.set(session.id, result);
          if (!stopped) {
            setMessages(result.messages);
            drafts.receive(result.session);
            setSession((current) =>
              current?.id === result.session.id && current.version <= result.session.version
                ? result.session
                : current,
            );
            // Stage a fresh proposal for editing and let the transcript show it without opening the pane.
            const tool = chatDocumentTool(
              result.documentTool ||
                result.runs.find((entry) => entry.document_tool)?.document_tool ||
                documentTool,
              result.messages,
            );
            setDocumentTool(tool);
            if (result.documentVariant) setDocumentVariant(result.documentVariant);
            const answer = result.messages.at(-1);
            const staged =
              updated.status === 'completed' && tool && answer?.role === 'assistant'
                ? documentParts(answer.body, tool)
                : null;
            if (staged)
              drafts.stage(result.session, staged.draft, answer?.draftSummary ? answer.index : undefined);
            if (cloud && !host.demo && updated.status === 'completed') {
              setTimeout(() => setLearningTick((n) => n + 1), 350);
            }
            await refresh();
          }
        }
      } catch (e) {
        if (!stopped) {
          const transient = e instanceof ApiError && TRANSIENT_POLL_ERRORS.has(e.code);
          if (!transient || ++transientErrors >= 3) fail(e);
          timer = setTimeout(poll, transient && !document.hidden ? 1500 : 5000);
        }
      }
    };
    const promptPoll = () => {
      if (stopped || document.hidden) return;
      clearTimeout(timer);
      timer = setTimeout(poll, 250);
    };
    const onVisibility = () => {
      if (!document.hidden) promptPoll();
    };
    const onSwMessage = (event: MessageEvent) => {
      if (event.data && typeof event.data === 'object' && event.data.type === 'step-notification-open') {
        promptPoll();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', onSwMessage);
    timer = setTimeout(poll, 1000);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      if ('serviceWorker' in navigator) navigator.serviceWorker.removeEventListener('message', onSwMessage);
    };
  }, [run?.id, tenant, host, session?.id, documentTool]);
  useLayoutEffect(() => {
    const id = session?.id;
    if (!id || hydratedScrollRef.current !== id || !conversationRef.current) return;
    const savedTop = cache.scrollTop.get(id);
    if (typeof savedTop === 'number') conversationRef.current.scrollTop = savedTop;
  }, [session?.id, messages.length, cache]);
  useEffect(() => {
    // Restore saved scroll position after cache hydration; scroll to bottom only for active or uncached turns.
    if (session?.id && hydratedScrollRef.current === session.id) {
      hydratedScrollRef.current = null;
      return;
    }
    if (messages.length) bottom.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [messages.length, run?.status, session?.id]);
  const active = Boolean(run && ['queued', 'running', 'waiting_approval'].includes(run.status));
  useEffect(() => {
    const id = session?.id;
    if (!cloud || !id || busy || active) return;
    let closed = false;
    let pending = false;
    const stop = onForeground(() => {
      if (pending) return;
      pending = true;
      void host
        .call<ChatSessionRead>('session.read', { tenant, id })
        .then((result) => {
          cache.sessions.set(id, result);
          if (closed || currentSession.current !== id) return;
          receiveConversation(result);
        })
        .catch((error) => {
          if (!closed && currentSession.current === id) denyRead(error, id);
        })
        .finally(() => (pending = false));
    });
    return () => {
      closed = true;
      stop();
    };
  }, [session?.id, tenant, host, receiveConversation, active, busy]);
  // The check of an answer against the STeP documents ends some seconds after the run: read the task again for it.
  const checkedAnswer = messages.at(-1);
  const checkPending = checkRunning(checkedAnswer) ? checkedAnswer?.checkPending : undefined;
  useEffect(() => {
    const id = session?.id;
    if (!cloud || !id || !checkPending || busy || active) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    const waits = [...CHECK_READS_MS];
    const next = () => {
      const wait = waits.shift();
      if (wait === undefined) return;
      timer = setTimeout(async () => {
        const result = await host
          .call<ChatSessionRead>('session.read', { tenant, id })
          .catch(() => undefined);
        if (closed || currentSession.current !== id) return;
        if (!result || checkRunning(result.messages.at(-1))) return next();
        cache.sessions.set(id, result);
        setMessages(result.messages);
      }, wait);
    };
    next();
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [checkPending, cloud, host, session?.id, tenant, active, busy, cache]);
  useEffect(() => setNotebook(null), [session?.id]);
  useEffect(() => {
    if (!cloud || !session?.id || active) return;
    let current = true;
    void host.call<ChatNotebook>('session.notes', { tenant, id: session.id }).then(
      (next) => current && setNotebook(next),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [active, cloud, host, session?.id, tenant]);
  // The status bar shows how long the open task's run has taken, as on Desktop.
  const startedAt = active && run ? Date.parse(run.created_at) || 0 : 0;
  useEffect(() => {
    runClock.set(startedAt);
    return () => runClock.set(0);
  }, [startedAt]);
  // Desktop's one working line: the run's latest step, else what it is waiting on; each replaces the last.
  const working =
    run?.status === 'queued'
      ? 'กำลังรอคิว AI'
      : run?.activity || (visibleStream(run?.partial ?? '') ? 'กำลังเขียนคำตอบ' : 'กำลังเตรียมคำตอบ');
  // Track live activity steps chronologically for the active run (instant SSE + polling fallback).
  useEffect(() => {
    const runId = run?.id;
    const sessionId = session?.id;
    if (!runId || !sessionId || !active) return;
    setActivityLog((current) => {
      const base = current && current.runId === runId && current.sessionId === sessionId ? current.steps : [];
      const steps = appendActivityStep(base, working);
      if (current && current.runId === runId && current.sessionId === sessionId && steps === current.steps)
        return current;
      return {
        ...(current?.runId === runId && current.sessionId === sessionId ? current : {}),
        runId,
        sessionId,
        steps,
      };
    });
  }, [active, run?.id, session?.id, working]);
  useEffect(() => {
    const runId = run?.id;
    const sessionId = session?.id;
    if (!runId || !sessionId || !active || !host.watchEvents) return;
    return host.watchEvents((event) => {
      if (event.sessionId !== sessionId || (event.runId && event.runId !== runId)) return;
      if (event.type === 'tool' && event.step) {
        const step = event.step;
        setActivityLog((current) => {
          const same = current && current.runId === runId && current.sessionId === sessionId;
          const base = same ? (current.tools ?? []) : [];
          const tools = applyToolStep(base, step);
          if (same && tools === current.tools) return current;
          return { runId, sessionId, steps: same ? current.steps : [], tools };
        });
        return;
      }
      if (event.type !== 'activity' || typeof event.text !== 'string') return;
      const stepText = event.text;
      setActivityLog((current) => {
        const base =
          current && current.runId === runId && current.sessionId === sessionId ? current.steps : [];
        const steps = appendActivityStep(base, stepText);
        if (current && current.runId === runId && current.sessionId === sessionId && steps === current.steps)
          return current;
        return {
          ...(current?.runId === runId && current.sessionId === sessionId ? current : {}),
          runId,
          sessionId,
          steps,
        };
      });
    });
  }, [active, host, run?.id, session?.id]);
  useEffect(() => {
    if (active || !run?.id || !SETTLED_RUN_STATUSES.has(run.status)) return;
    setActivityLog((current) =>
      current && current.runId === run.id && !current.endedAt ? { ...current, endedAt: Date.now() } : current,
    );
  }, [active, run?.id, run?.status]);
  const lastAnswer = messages.findLastIndex((m) => m.role === 'assistant');
  const lastRequest = [...messages].reverse().find((m) => m.role === 'user')?.body ?? '';
  // "/" lists the Skills this person can use, their team's first, as Desktop's composer does.
  const slash = trailingSkillToken(text);
  const myTeam = memberProfile?.team || '';
  const forTeam = (s: Skill) =>
    Boolean(myTeam) && (s.metadata.owner === myTeam || strings(s.metadata.teams).includes(myTeam));
  const slashQuery = slash?.query.toLowerCase();
  const slashMatches =
    slashQuery === undefined
      ? []
      : data.skills
          .filter(
            (s) =>
              (!s.tenant_id || s.tenant_id === tenant) &&
              !s.metadata.developerOnly &&
              !s.metadata.webUnsupported &&
              s.skill_key !== 'receipt-audit' &&
              (!slashQuery ||
                [s.skill_key, s.title, s.description, ...strings(s.metadata.triggers)].some((v) =>
                  v.toLowerCase().includes(slashQuery),
                )),
          )
          .sort(
            (a, b) =>
              Number(!a.skill_key.startsWith(slashQuery)) - Number(!b.skill_key.startsWith(slashQuery)) ||
              Number(b.metadata.personal === true) - Number(a.metadata.personal === true) ||
              Number(!forTeam(a)) - Number(!forTeam(b)),
          )
          .slice(0, 8);
  const activeSlash = slashAtCaret ? slashMatches[slashIndex] || slashMatches[0] : undefined;
  const activeSlashOption = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (activeSlash) activeSlashOption.current?.scrollIntoView({ block: 'nearest' });
  }, [activeSlash?.id]);
  const caretAtEnd = (input: HTMLTextAreaElement) =>
    input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
  const pickSkill = (picked: Skill) => {
    onSkill(picked);
    setText((current) => {
      const token = trailingSkillToken(current);
      return token ? current.slice(0, token.start).trimEnd() : current;
    });
    setSlashIndex(0);
    setTimeout(() => composer.current?.focus(), 0);
  };
  const canAttach = (cloud || host.demo === true) && !active && !attaching && !busy && !recordingBusy;
  // The picker, drop and paste all attach to the same private Workspace and never start a run.
  const attach = async (files: File[]) => {
    const generation = navigation.current;
    if (!canAttach || !files.length || uploadGeneration.current === generation) return;
    const id = session?.id;
    const workspaceId = (session ? session.workspace_id : workspace?.id) ?? null;
    const current = () => navigation.current === generation && currentSession.current === id;
    uploadGeneration.current = generation;
    setAttaching(true);
    let uploadedAny = false;
    try {
      let error: unknown;
      // A few files travel together; they stay in the order they were picked.
      const batch: (AttachedFile | undefined)[] = [];
      const place = (index: number, item: AttachedFile) => {
        batch[index] = item;
        setAttached((list) => {
          const shown = batch.filter(
            (f): f is AttachedFile => Boolean(f) && (f === item || list.some((x) => x.id === f!.id)),
          );
          return [...list.filter((x) => !shown.some((f) => f.id === x.id)), ...shown];
        });
      };
      const waiting = files.map((file, index) => {
        const stop = new AbortController();
        const image = isImageFileName(file.name) || file.type.startsWith('image/');
        const previewUrl = image ? URL.createObjectURL(file) : undefined;
        if (previewUrl) attachedPreviewUrls.current.add(previewUrl);
        return { file, index, stop, previewUrl, key: crypto.randomUUID() };
      });
      const isMeetingAudio = (file: File) => Boolean(meeting?.available && isAudioFile(file));
      const drop = (previewUrl?: string) => {
        if (!previewUrl) return;
        URL.revokeObjectURL(previewUrl);
        attachedPreviewUrls.current.delete(previewUrl);
      };
      setUploads(
        waiting
          .filter(({ file }) => !isMeetingAudio(file))
          .map(({ key, file, previewUrl, stop }) => ({
            key,
            name: file.name || 'ไฟล์แนบ',
            previewUrl,
            percent: 0,
            stop: () => {
              stop.abort();
              setUploads((list) => list.filter((u) => u.key !== key));
            },
          })),
      );
      const one = async ({
        file: picked,
        index,
        stop: cancel,
        previewUrl,
        key,
      }: (typeof waiting)[number]) => {
        if (!current() || cancel.signal.aborted) return drop(previewUrl);
        let kept = false;
        try {
          if (meeting?.available && isAudioFile(picked)) {
            // A meeting recording becomes its transcript; the audio itself is not kept (docs/meeting-audio.md).
            const stop = new AbortController();
            transcribeStop.current = stop;
            setTranscribing({ name: picked.name });
            try {
              const saved = await transcribeAudio(host, {
                workspace: workspaceId,
                file: picked,
                type: picked.type,
                name: picked.name,
                signal: stop.signal,
                onUpdate: (job) =>
                  setTranscribing({ name: picked.name, percent: job.progress?.percent, ahead: job.ahead }),
              });
              if (current()) place(index, { ...saved, audio: true });
            } finally {
              transcribeStop.current = null;
              setTranscribing(null);
              refreshMeeting();
            }
            return;
          }
          const file = await shrinkPhoto(picked);
          if (cancel.signal.aborted) return;
          const carries = mayCarryPictures(file.name);
          if (cloud && carries) void picturesOf(file).catch(() => {});
          const doc = await uploadFile(host, tenant, workspaceId, 'private', file, undefined, {
            signal: cancel.signal,
            onProgress: (sent) => {
              const percent = Math.min(99, Math.floor(sent * 100));
              setUploads((list) =>
                list.map((u) => (u.key === key && u.percent !== percent ? { ...u, percent } : u)),
              );
            },
          });
          if (cancel.signal.aborted) {
            void host.call('document.delete', { tenant, id: doc.id }).catch(() => {});
            return;
          }
          uploadedAny = true;
          const fileName = doc.name || file.name;
          if (current()) {
            kept = true;
            place(index, {
              id: doc.id,
              name: fileName,
              ...(isImageFileName(fileName) && doc.file_reference ? { reference: doc.file_reference } : {}),
              ...(carries ? { file } : {}),
              ...(previewUrl ? { previewUrl } : {}),
            });
          }
        } catch (e) {
          if (!(e instanceof ApiError && e.code === 'CANCELLED')) error ??= e;
        } finally {
          if (!kept) drop(previewUrl);
          if (current()) setUploads((list) => list.filter((u) => u.key !== key));
        }
      };
      // Recordings are transcribed one at a time, after the files.
      const queue = waiting.filter(({ file }) => !isMeetingAudio(file));
      const take = async () => {
        for (let next = queue.shift(); next; next = queue.shift()) await one(next);
      };
      await Promise.all(Array.from({ length: UPLOADS_AT_ONCE }, take));
      for (const recording of waiting.filter(({ file }) => isMeetingAudio(file))) await one(recording);
      if (uploadedAny) void refresh();
      if (error && current()) fail(error);
    } finally {
      if (uploadGeneration.current === generation) uploadGeneration.current = null;
      if (current()) setAttaching(false);
    }
  };
  const request = (base = text) => {
    if (!attached.length) return base;
    const trimmed = base.trim();
    const list = attached.map((f) => f.reference || f.name).join(', ');
    return trimmed ? `${trimmed}\n\nไฟล์แนบ: ${list}` : `ไฟล์แนบ: ${list}`;
  };
  const visibleDocs = data.documents.filter(
    (d) =>
      d.tenant_id === tenant &&
      d.status === 'ready' &&
      (session?.visibility !== 'workspace' ||
        (d.visibility === 'workspace' && d.workspace_id === workspace?.id)),
  );
  // Cloud sends directly. The Supabase pilot binds its review to the provider returned by context.plan.
  const preview = async (id = session?.id, message = text, documentIds = documents) => {
    if (!id || !message.trim() || active) return;
    if (cloud) return submit(message, { id, documentIds });
    const generation = navigation.current;
    setBusy(true);
    try {
      const result = await host.call<Plan>('context.plan', {
        tenant,
        session: id,
        message,
        documentIds,
        useMemory,
      });
      if (currentSession.current === id && navigation.current === generation) {
        setPlan(result);
        setGoogleConsent(false);
      }
    } catch (e) {
      if (navigation.current === generation) fail(e);
    } finally {
      if (navigation.current === generation) setBusy(false);
    }
  };
  // Dispatch a pending interrupt (on any settled status) or queued follow-up (only on completed).
  useEffect(() => {
    if (active || busy || !session?.id || !run?.id) return;
    const decision = resolvePendingFollowUp({
      runStatus: run.status,
      interruptText: interruptPending?.sessionId === session.id ? interruptPending.text : null,
      queuedText:
        queuedPrompt?.sessionId === session.id && queuedPrompt.runId === run.id ? queuedPrompt.text : null,
    });
    if (!decision) return;
    const key = `${run.id}:${decision.kind}:${decision.text}`;
    if (dispatchedFollowUpRef.current === key) return;
    dispatchedFollowUpRef.current = key;
    if (decision.kind === 'interrupt') setInterruptPending(null);
    else setQueuedPrompt(null);
    void submit(decision.text, { id: session.id });
  }, [active, busy, interruptPending, queuedPrompt, run?.id, run?.status, session?.id]);
  const hasAttachedImage = attached.some((f) => Boolean(f.previewUrl) || isImageFileName(f.name));
  const reusePrompt = useCallback(
    (value: string) => {
      setText(value);
      writeUnsent(session?.id ?? '', value);
      requestAnimationFrame(() => composer.current?.focus());
    },
    [session?.id, writeUnsent],
  );
  const queueFollowUp = (rawBody: string) => {
    const trimmed = rawBody.trim();
    if (!session?.id || !run?.id || !trimmed) return;
    setQueuedPrompt({ text: trimmed, sessionId: session.id, runId: run.id });
    setText('');
    writeUnsent(session.id, '');
    composer.current?.focus();
  };
  const interruptAndSend = async (overrideText?: string) => {
    if (!session?.id || !run?.id || !active || run.actor_id !== data.user.id) return;
    const raw = (overrideText ?? text).trim();
    if (!raw) return;
    const targetSession = session.id;
    const targetRun = run.id;
    const fromComposer = overrideText === undefined;
    dispatchedFollowUpRef.current = '';
    setInterruptPending({ text: raw, sessionId: targetSession });
    if (queuedPrompt?.sessionId === targetSession) setQueuedPrompt(null);
    if (fromComposer) {
      setText('');
      writeUnsent(targetSession, '');
    }
    try {
      await host.call('run.cancel', { tenant, id: targetRun });
      setRun((r) => (r && r.id === targetRun ? { ...r, status: 'cancelled' } : r));
    } catch (e) {
      setInterruptPending(null);
      if (fromComposer) {
        setText(raw);
        writeUnsent(targetSession, raw);
      }
      fail(e);
    }
  };
  const send = async () => {
    if (
      (!text.trim() && !hasAttachedImage) ||
      busy ||
      attaching ||
      uploadGeneration.current === navigation.current
    )
      return;
    if (active) {
      if (session?.id && text.trim()) queueFollowUp(text);
      return;
    }
    const slashPlan = /^\/plan(?:\s+([\s\S]*))?$/i.exec(text.trim());
    const slashResearch = research?.available
      ? /^\/(?:research|ค้นลึก)(?:\s+([\s\S]*))?$/i.exec(text.trim())
      : null;
    if ((slashPlan && !slashPlan[1]?.trim()) || (slashResearch && !slashResearch[1]?.trim())) {
      if (slashPlan) setPlanMode(true);
      else setResearchMode(true);
      setText('');
      writeUnsent(session?.id ?? '', '');
      composer.current?.focus();
      return;
    }
    const researching = cloud && (researchMode || Boolean(slashResearch)) && !slashPlan;
    const workflow: ChatWorkflow | undefined = researching
      ? 'research'
      : cloud && (planMode || Boolean(slashPlan))
        ? 'plan'
        : undefined;
    const rawBody = slashPlan
      ? (slashPlan[1] || '').trim()
      : slashResearch
        ? (slashResearch[1] || '').trim()
        : text;
    // Deep Research reads the public web only; an attached file would be left out silently.
    if (researching && (attached.length || documents.length)) return fail(new ApiError('RESEARCH_NO_FILES'));
    if (!attached.length && !documents.length && !skill && !workflow && guide.ask(rawBody)) {
      setText('');
      writeUnsent(session?.id ?? '', '');
      return;
    }
    // Photos and scanned PDF pages go to the AI as pictures, as on Desktop (the organization's reader reads them).
    const pictureFiles = cloud ? attached.flatMap((f) => (f.file ? [f.file] : [])) : [];
    let images: VisionImage[] = [];
    if (pictureFiles.length) {
      setBusy(true);
      try {
        images = await visionImages(pictureFiles);
      } catch (e) {
        setBusy(false);
        return fail(e);
      }
      setBusy(false);
    }
    const body = request(rawBody);
    if (session)
      return images.length || workflow
        ? submit(body, {
            id: session.id,
            documentIds: documents,
            ...(images.length ? { images } : {}),
            workflow,
          })
        : preview(session.id, body, documents);
    setBusy(true);
    if (cloud)
      setPending({
        id: 'pending',
        role: 'user',
        body,
        sources: [],
        created_at: new Date().toISOString(),
      });
    try {
      await onPrepare(
        { title: titleFrom(rawBody || body), draft: '', message: body, skillKey: skill?.skill_key },
        {
          submit: true,
          documents,
          aiSource,
          ...(images.length ? { images } : {}),
          ...(workflow ? { workflow } : {}),
        },
      );
    } catch (e) {
      setPending(null);
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const submit = async (
    message: string,
    {
      id = session?.id,
      documentIds = documents,
      providerConsent,
      source = aiSource,
      tool = documentTool,
      preparedVariant,
      hasAnswer = messages.some((m) => m.role === 'assistant'),
      images,
      continuePlan,
      workflow,
      form = attached.find((f) => f.form)?.id,
    }: {
      id?: string;
      documentIds?: string[];
      providerConsent?: string;
      source?: AiSource;
      tool?: DocumentToolId;
      preparedVariant?: string;
      hasAnswer?: boolean;
      images?: VisionImage[];
      /** Carry on with the approved plan's open tasks instead of a new request. */
      continuePlan?: boolean;
      workflow?: ChatWorkflow;
      /** The attached agency form's file. */
      form?: string;
    } = {},
  ) => {
    if (!id) return;
    const generation = navigation.current;
    const turnTool = turnDocumentTool(
      (hasAnswer && requestedChatDocumentTool(message, [])) ||
        tool ||
        requestedChatDocumentTool(message, messages),
      message,
      hasAnswer,
    );
    // The first drafting turn carries its kind; the engine keeps it on the conversation after that.
    const variant =
      turnTool &&
      ((!hasAnswer && (preparedVariant || documentVariant)) ||
        (turnTool === 'other' && otherVariant(message)) ||
        undefined);
    setBusy(true);
    try {
      const result = await host.call<Run>('run.start', {
        tenant,
        session: id,
        kind: 'chat',
        requestId: crypto.randomUUID(),
        message,
        skill: continuePlan && skill?.metadata.personal === true ? undefined : skill?.skill_key,
        documentTool: turnTool,
        ...(variant ? { documentVariant: variant } : {}),
        ...(cloud && turnTool === 'letter' && variant === 'invitation' && documentInvitation
          ? { documentInvitation }
          : {}),
        ...(cloud && turnTool && form && !continuePlan ? { documentForm: form } : {}),
        documentIds,
        useMemory,
        consent: true,
        providerConsent,
        ...(cloud ? { aiSource: source } : { googleConsent }),
        ...(cloud && source === 'organization' && effort ? { effort } : {}),
        ...(cloud && images?.length ? { images } : {}),
        ...(cloud && continuePlan ? { continuePlan: true } : {}),
        ...(cloud && !continuePlan && workflow ? { workflow } : {}),
      });
      if (currentSession.current !== id || navigation.current !== generation) return;
      if (turnTool) setDocumentTool(turnTool);
      if (turnTool && (variant || turnTool !== documentTool)) setDocumentVariant(variant);
      if (!continuePlan && skill?.metadata.personal === true) clearSkill();
      setPlan(null);
      setGoogleConsent(false);
      if (!continuePlan) {
        setText('');
        writeUnsent(id, '');
        writeUnsent('', '');
        cache.handoffs.delete(id);
        setDocumentInvitation(undefined);
        setAttached([]);
        for (const url of attachedPreviewUrls.current) URL.revokeObjectURL(url);
        attachedPreviewUrls.current.clear();
        setPlanMode(false);
        setResearchMode(false);
      }
      if (workflow === 'research') refreshResearch();
      setRun(result);
      const state = await host
        .call<ChatSessionRead>('session.read', {
          tenant,
          id,
        })
        .catch((error) => {
          if (navigation.current === generation) denyRead(error, id);
          throw error;
        });
      cache.sessions.set(id, state);
      if (currentSession.current !== id || navigation.current !== generation) return;
      setMessages(state.messages);
      setPending(null);
      await refresh();
    } catch (e) {
      if (navigation.current === generation) {
        setPlan(null);
        setPending(null);
        fail(e);
      }
    } finally {
      if (navigation.current === generation) setBusy(false);
    }
  };
  const openSource = useCallback(
    async (ref: SourceRef) => {
      try {
        if (ref.kind === 'organization') {
          const value = await host.call<{ title: string; body: string }>('knowledge.read', {
            tenant,
            key: ref.id,
          });
          setSource(value);
        } else if (ref.kind === 'document') {
          const doc = data.documents.find((d) => d.id === ref.id);
          if (doc?.object_path) saveBlob(await host.download(doc.object_path), doc.name);
        } else
          setSource({
            title: ref.title,
            body: 'อ่านจาก Google Calendar ของบัญชีที่คุณเชื่อมต่อ ภายในช่วงเวลาที่ระบุในแหล่งอ้างอิง',
          });
      } catch (e) {
        fail(e);
      }
    },
    [data.documents, fail, host, tenant],
  );
  // Desktop's 👍/👎: saved on the answer in the Workspace; the list shows it at once.
  const rate = useCallback(
    async (message: ChatMessage, rating: 'good' | 'fix' | null) => {
      const id = draftSessionId;
      if (!id || typeof message.index !== 'number') return false;
      try {
        await host.call('message.feedback', { tenant, id, index: message.index, rating });
        if (currentSession.current === id)
          setMessages((list) =>
            list.map((m) => {
              if (m.id !== message.id) return m;
              const { feedback: _old, ...rest } = m;
              return rating ? { ...rest, feedback: rating } : rest;
            }),
          );
        return true;
      } catch (e) {
        fail(e);
        return false;
      }
    },
    [draftSessionId, fail, host, tenant],
  );
  // 👎 opens the reason row under that answer; 👎 again closes it.
  const fixAnswer = useCallback(
    (message: ChatMessage) => setFixing((open) => (open?.id === message.id ? null : message)),
    [],
  );
  const submitFix = async (answer: ChatMessage, fix: AnswerFix) => {
    setFixing(null);
    if (fix.learn && cloud && !host.demo) {
      try {
        await host.call('learning.create', {
          kind: 'preference',
          title: fix.note.length > 48 ? `${fix.note.slice(0, 48)}…` : fix.note,
          rule: fix.note,
          mode: 'pending',
        });
        setLearningTick((n) => n + 1);
      } catch (err) {
        fail(err);
      }
    }
    if (!(await rate(answer, 'fix')) || !fix.redo || !fix.note || active || !session) return;
    // As on Desktop, a note asks for a better answer now; the web still shows what goes to the AI first.
    const revised = reviseRequest(fix.note, answer.body, messages.indexOf(answer) === lastAnswer);
    setText(revised);
    void preview(session.id, revised);
  };
  // ↻ on the newest answer: the same request again, through the same preview as any message.
  const redoAnswer = (answer: ChatMessage) => {
    if (active || !session) return;
    const revised = reviseRequest('ตอบใหม่อีกครั้ง', answer.body, true);
    setText(revised);
    void preview(session.id, revised);
  };
  const removeSession = async () => {
    if (!session) return;
    const id = session.id;
    try {
      await host.call('session.delete', { tenant, id });
      cache.sessions.delete(id);
      cache.unsent.delete(id);
      cache.scrollTop.delete(id);
      drafts.forget(id);
      setSession((current) => (current?.id === id ? null : current));
      await refresh();
    } catch (e) {
      fail(e);
    }
  };
  const forkSession = async () => {
    if (!session || active || busy || draftState?.saving) return;
    const generation = navigation.current;
    setMenu(false);
    setBusy(true);
    try {
      const saved = await drafts.save(session, (input) => host.call<Conversation>('session.draft', input));
      if (!saved || navigation.current !== generation) return;
      const { id } = await host.call<{ id: string }>('session.fork', { tenant, id: session.id });
      await refresh();
      if (navigation.current === generation)
        setSession({ ...saved, id, title: saved.title + ' (fork)', status: 'idle' });
    } catch (error) {
      if (navigation.current === generation) fail(error);
    } finally {
      if (navigation.current === generation) setBusy(false);
    }
  };
  const saveDraft = async () => {
    if (!session) return;
    const id = session.id,
      generation = navigation.current;
    try {
      const saved = await drafts.save(session, (input) => host.call<Conversation>('session.draft', input));
      if (saved && navigation.current === generation) {
        setSession((current) => (current?.id === id && current.version <= saved.version ? saved : current));
        if (isDocumentTool(proposal?.documentTool) && saved.draft_source_index === proposal.index) {
          setDocumentTool(proposal.documentTool);
          setDocumentVariant(proposal.documentVariant);
        }
      }
    } catch (error) {
      if (navigation.current === generation) fail(error);
    }
  };
  const called = memberProfile?.display_name || data.user.name?.split(' ')[0] || '';
  // As on Desktop: the name the employee chose, then their team.
  const greeting =
    (called ? 'สวัสดีครับ คุณ' + called : 'สวัสดีครับ') +
    (memberProfile?.team ? ' ทีม ' + teamLabel(memberProfile.team) : '');
  const assistantLabel = memberProfile?.assistant_name?.trim();
  const personaCue = [
    assistantLabel ? 'ผู้ช่วย ' + assistantLabel : '',
    memberProfile?.language_style === 'northern-thai'
      ? 'สำเนียงภาษาเหนือ'
      : memberProfile?.language_style === 'custom' && memberProfile.custom_language_style
        ? memberProfile.custom_language_style
        : '',
    memberProfile?.chat_language === 'en' ? 'English' : '',
  ].filter(Boolean);
  const starters = startersFor(starterTeam);
  // Every source the answers in this task cited, once each, so the draft keeps its provenance in view.
  const draftSources = [
    ...new Map(messages.flatMap((m) => m.sources || []).map((s) => [s.kind + s.id, s])).values(),
  ];
  const turns = messages.length || !pending ? messages : [pending];
  const home = !turns.length;
  const example = 'พิมพ์งานที่อยากให้ช่วย เช่น สรุปบันทึกประชุมนี้เป็นตาราง หรือพิมพ์ / เพื่อเลือก Skill';
  const chatOptions = cloud && (
    <>
      <button
        type="button"
        className={'pill composer-plan-toggle' + (planMode ? ' active' : '')}
        aria-pressed={planMode}
        title="โหมดวางแผน: ให้ AI ร่างแผนงานเป็นขั้นตอนเพื่อตรวจและอนุมัติก่อนลงมือทำ"
        disabled={active || busy}
        onClick={() => setPlanMode((v) => !v)}
      >
        <ListChecks size={15} aria-hidden="true" />
        <span>วางแผน</span>
      </button>
      {research?.available && (
        <button
          type="button"
          className={'pill composer-plan-toggle' + (researchMode ? ' active' : '')}
          aria-pressed={researchMode}
          title={`ค้นลึก: AI ค้นเว็บหลายรอบแล้วเขียนรายงานพร้อมแหล่งอ้างอิง (เหลือวันนี้ ${research.leftToday} ครั้ง)`}
          disabled={active || busy || (!researchMode && research.leftToday < 1)}
          onClick={() => setResearchMode((v) => !v)}
        >
          <Search size={15} aria-hidden="true" />
          <span>ค้นลึก</span>
        </button>
      )}
      <select
        className="composer-ai-source"
        aria-label="แหล่ง AI สำหรับแชต"
        title={aiSource === 'local' && localModel ? localModel : 'แหล่ง AI สำหรับคำขอถัดไป'}
        value={aiSource}
        disabled={active || busy}
        onChange={(event) =>
          onAiSourceChange(event.currentTarget.value === 'local' ? 'local' : 'organization')
        }
      >
        <option value="organization">AI ขององค์กร</option>
        <option value="local" disabled={!localModel}>
          {localModel ? 'Local LLM' : 'Local LLM (ยังไม่ตั้งค่า)'}
        </option>
      </select>
      {compact && <ChevronDown size={15} aria-hidden="true" />}
      {aiSource === 'organization' && levels.efforts.length > 0 && (
        <select
          className="composer-ai-source"
          aria-label="ระดับการคิดของ AI (Effort)"
          title="ระดับการคิดของ AI ยิ่งสูงยิ่งละเอียด แต่ใช้เวลาและโควตามากขึ้น"
          value={effort && levels.efforts.includes(effort) ? effort : (levels.default ?? '')}
          disabled={active || busy}
          onChange={(event) => {
            const level = levels.efforts.find((item) => item === event.currentTarget.value);
            // The model's own level is sent as no choice, so it follows the model when an administrator changes it.
            onEffortChange(level === levels.default ? undefined : level);
          }}
        >
          {!levels.default && <option value="">Effort: Default</option>}
          {levels.efforts.map((level) => (
            <option key={level} value={level}>
              Effort: {EFFORT_LABEL[level]}
            </option>
          ))}
        </select>
      )}
      {session?.id && notebook && (
        <ChatNotes
          notebook={notebook}
          disabled={busy || active}
          save={async (notes) =>
            setNotebook(
              await host.call<ChatNotebook>('session.notesSave', {
                tenant,
                id: session.id,
                notes,
              }),
            )
          }
        />
      )}
    </>
  );
  const chooseStarter = (request: string) => {
    setShowStarters(false);
    setText(request);
    requestAnimationFrame(() => composer.current?.focus());
  };
  const startTools = home && (!compact || showStarters) && (
    <div className="welcome-extras">
      <div className="welcome-quick-starts" role="group" aria-label="ลองเริ่มจาก">
        {QUICK_STARTS.map(({ label, request, Icon }) => (
          <button
            key={label}
            type="button"
            className="quiet"
            title={request}
            onClick={() => chooseStarter(request)}
          >
            <Icon size={15} aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>
      <WaitingTasks
        tasks={tasks.filter((s) => s.id !== session?.id)}
        open={(item) => {
          setShowStarters(false);
          setSession(item);
        }}
        questions={questions}
        answer={
          cloud
            ? (question, choice) =>
                host.call('question.respond', {
                  sessionId: question.sessionId,
                  questionId: question.id,
                  answer: choice,
                })
            : undefined
        }
      />
      <details className="welcome-tools" open={compact || undefined}>
        <summary>{compact ? 'ตัวอย่างงาน' : 'ตัวช่วยเริ่มงาน'}</summary>
        {/* With the assistant's own daily brief on, today's plan is already on the start page: one brief, not two. */}
        {cloud && !homeAssistant?.fullBrief && (
          <MorningBriefCard host={host} onError={fail} onAsk={chooseStarter} />
        )}
        <div className="suggestions-label">
          <span>
            {starterTeam ? 'ลองงานแรกของทีม ' + teamLabel(starterTeam) : 'ลองงานแรกที่คนส่วนใหญ่ใช้บ่อย'}
          </span>
          <select
            aria-label="ตัวอย่างงานตามทีม"
            value={starterTeam}
            onChange={(e) => setStarterTeam(e.target.value)}
          >
            <option value="">งานทั่วไป</option>
            {starterTeams.map((team) => (
              <option key={team} value={team}>
                ทีม {team.toUpperCase()}
              </option>
            ))}
          </select>
        </div>
        <div className="suggestions">
          {starters.map((starter) => (
            <button key={starter.th} onClick={() => chooseStarter(starter.th)}>
              <Sparkles size={16} />
              <span>
                <small className="starter-tag">{starter.tag.th}</small>
                {starter.th}
              </span>
              <ChevronRight size={15} />
            </button>
          ))}
        </div>
      </details>
    </div>
  );

  return (
    <div className={compact ? 'chat-layout mobile-chat' : 'chat-layout'}>
      {guide.panel}
      {mobilePanel === 'options' && (
        <Modal title="ตัวเลือกแชต" className="mobile-tools" onClose={() => setMobilePanel(undefined)}>
          <div className="mobile-tools-list">
            {home && (
              <button
                type="button"
                onClick={() => {
                  setMobilePanel(undefined);
                  setShowStarters(true);
                }}
              >
                <Blocks size={18} />
                ตัวช่วยเริ่มงาน
              </button>
            )}
            {chatOptions}
          </div>
        </Modal>
      )}
      <div
        className="conversation-col"
        onDragEnter={(event) => {
          if (!cloud || !carriesFiles(event.dataTransfer)) return;
          event.preventDefault();
          dragDepth.current++;
          setDraggingFiles(true);
        }}
        onDragOver={(event) => {
          if (!cloud || !carriesFiles(event.dataTransfer)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = canAttach ? 'copy' : 'none';
        }}
        onDragLeave={() => {
          if (dragDepth.current && --dragDepth.current === 0) setDraggingFiles(false);
        }}
        onDrop={(event) => {
          if (!cloud || !carriesFiles(event.dataTransfer)) return;
          event.preventDefault();
          dragDepth.current = 0;
          setDraggingFiles(false);
          void attach(transferredFiles(event.dataTransfer));
        }}
      >
        {(!compact || session || skill || !home) && (
          <header className="topbar">
            <div className="topbar-title">
              <span className="topbar-heading">
                {/* With a conversation open the task title is the page's heading; the welcome screen has its own. */}
                {messages.length ? (
                  <h1 className="topbar-name">
                    {session?.title || (skill ? skill.title : 'เริ่มต้นงานที่อยากทำ')}
                  </h1>
                ) : (
                  <strong>{session?.title || (skill ? skill.title : 'เริ่มต้นงานที่อยากทำ')}</strong>
                )}
                {session && (
                  <button
                    className="icon-button"
                    aria-label="ตัวเลือกงานนี้"
                    title="ตัวเลือกงานนี้"
                    aria-haspopup="menu"
                    aria-expanded={menu}
                    onClick={() => setMenu(!menu)}
                  >
                    <ChevronDown size={16} />
                  </button>
                )}
              </span>
              {menu && session && (
                <>
                  <button
                    className="menu-backdrop"
                    tabIndex={-1}
                    aria-hidden="true"
                    onClick={() => setMenu(false)}
                  />
                  <div
                    className="title-menu"
                    role="menu"
                    aria-label="ตัวเลือกงานนี้"
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') setMenu(false);
                    }}
                  >
                    {cloud && (
                      <button
                        role="menuitem"
                        autoFocus
                        disabled={active || busy || draftState?.saving}
                        onClick={() => void forkSession()}
                      >
                        <Copy size={15} />
                        ทำสำเนาเป็นงานใหม่
                      </button>
                    )}
                    <button
                      role="menuitem"
                      autoFocus={!cloud}
                      onClick={() => {
                        setMenu(false);
                        saveBlob(
                          new Blob(
                            [
                              messages
                                .map((m) => `## ${m.role === 'user' ? 'คุณ' : assistant}\n\n${m.body}`)
                                .join('\n\n'),
                            ],
                            { type: 'text/markdown;charset=utf-8' },
                          ),
                          'บทสนทนา.md',
                        );
                      }}
                    >
                      <Download size={15} />
                      ส่งออก Markdown
                    </button>
                    <button
                      role="menuitem"
                      onClick={() => {
                        setMenu(false);
                        saveBlob(
                          new Blob(
                            [
                              JSON.stringify(
                                {
                                  title: session.title,
                                  messages: messages.map((m) => ({
                                    role: m.role,
                                    text: m.body,
                                    ...(m.created_at ? { at: m.created_at } : {}),
                                  })),
                                  draft,
                                },
                                null,
                                2,
                              ),
                            ],
                            { type: 'application/json;charset=utf-8' },
                          ),
                          'บทสนทนา.json',
                        );
                      }}
                    >
                      <Download size={15} />
                      บันทึกบทสนทนาเป็นไฟล์
                    </button>
                    <hr />
                    {pageAvailable('memory') && (
                      <button
                        role="menuitem"
                        onClick={() => {
                          setMenu(false);
                          onOpenPage('memory');
                        }}
                      >
                        <Brain size={15} />
                        ความจำ
                      </button>
                    )}
                    {pageAvailable('schedules') && (
                      <button
                        role="menuitem"
                        title="ตั้งให้ผู้ช่วยทำงานซ้ำตามเวลา เช่น ทุกเช้าวันทำงาน"
                        onClick={() => {
                          setMenu(false);
                          onOpenPage('schedules');
                        }}
                      >
                        <CalendarClock size={15} />
                        งานตั้งเวลา
                      </button>
                    )}
                    <hr />
                    <button
                      role="menuitem"
                      className="titlebar-danger"
                      onClick={() => {
                        setMenu(false);
                        setSource({ title: 'ลบงานนี้', body: 'delete-confirm' });
                      }}
                    >
                      <Trash2 size={15} />
                      ลบงานนี้
                    </button>
                  </div>
                </>
              )}
              {session && (
                // As on Desktop: one plain line under the title, the same words as the task list.
                <Meta
                  className="small"
                  items={[
                    session.visibility === 'workspace' && 'แชร์ใน workspace',
                    session.draft.trim() && 'มีร่าง',
                  ]}
                />
              )}
            </div>
            {/* Help sits here on every page, home included. Phones keep it on the mascot (the ผู้ช่วย tab, or the
                button by the composer at home), so a task's title keeps the width beside เปิดร่าง. */}
            {(session || (home && !compact)) && (
              <div className="topbar-actions">
                {!compact && (
                  <button type="button" className="quiet staff-how" onClick={() => guide.open()}>
                    ถามวิธีใช้
                  </button>
                )}
                {session && (
                  <button
                    data-word-step={draftOpen ? undefined : 'open'}
                    className="quiet"
                    onClick={() => setDraftOpen((v) => !v)}
                    aria-pressed={draftOpen}
                  >
                    <FileText size={16} />
                    {draftOpen ? 'ซ่อนร่าง' : 'เปิดร่าง'}
                  </button>
                )}
              </div>
            )}
          </header>
        )}
        {/* Home: greeting, composer, then first tasks, centred as in STeP Desktop. A task: its turns above the composer. */}
        <div className={'chat-stage' + (home ? ' home' : '')}>
          <div
            ref={conversationRef}
            className="conversation"
            aria-live="polite"
            onScroll={(e) => {
              if (session?.id) cache.scrollTop.set(session.id, e.currentTarget.scrollTop);
            }}
          >
            <ChatTranscript
              key={session?.id ?? 'home'}
              messages={turns}
              assistant={assistant}
              latest={active ? -1 : lastAnswer}
              documentTool={documentTool}
              host={host}
              workspaceId={fileWorkspaceId}
              documents={data.documents}
              onPreviewFile={openDocumentPreview}
              onError={fail}
              onSource={openSource}
              onOpenDraft={openDraft}
              onRate={rate}
              onFix={fixAnswer}
              fixing={
                fixing
                  ? {
                      id: fixing.id,
                      row: (
                        <AnswerFixRow
                          key={fixing.id}
                          canLearn={cloud && !host.demo}
                          canRedo={!active && Boolean(session)}
                          onClose={() => setFixing(null)}
                          onSubmit={(fix) => void submitFix(fixing, fix)}
                          {...(onReport && session && typeof fixing.index === 'number'
                            ? {
                                onReport: (note: string) => {
                                  onReport({ answerOf: session.id, index: fixing.index!, text: note });
                                  setFixing(null);
                                },
                              }
                            : {})}
                        />
                      ),
                    }
                  : undefined
              }
              {...(!active && session ? { onRedo: redoAnswer } : {})}
              onRemember={setRemember}
              onReuse={reusePrompt}
              latestActivity={
                activityLog &&
                activityLog.sessionId === session?.id &&
                activityLog.endedAt &&
                run?.status === 'completed'
                  ? { steps: activityLog.steps, tools: activityLog.tools, endedAt: activityLog.endedAt }
                  : undefined
              }
            />
            {active && (
              // As on Desktop: the answer streams in place, with a collapsible live activity timeline under it.
              <article className="message assistant" aria-label={assistant}>
                {run && (
                  <StreamingAnswer
                    key={run.id}
                    host={host}
                    workspaceId={fileWorkspaceId}
                    documents={data.documents}
                    onPreviewFile={openDocumentPreview}
                    run={run}
                    saved={savedAnswer(turns, run)}
                  />
                )}
                <ChatActivityTimeline
                  steps={
                    activityLog && activityLog.runId === run?.id && activityLog.sessionId === session?.id
                      ? activityLog.steps
                      : []
                  }
                  tools={
                    activityLog && activityLog.runId === run?.id && activityLog.sessionId === session?.id
                      ? activityLog.tools
                      : undefined
                  }
                  working={working}
                  startedAt={startedAt}
                  active
                />
              </article>
            )}
            {cloud && session?.id && (
              <MemoryNotices
                host={host}
                conversationId={session.id}
                onOpenMemories={() => onOpenPage('memory')}
                onError={fail}
              />
            )}
            {run && ['failed', 'interrupted', 'cancelled'].includes(run.status) && (
              <div
                className={
                  'run-status ' +
                  (run.status === 'cancelled' || PLAN_STOP_CODES.has(run.error_code || '') ? 'neutral' : '')
                }
                role="status"
              >
                <strong>
                  {run.status === 'cancelled'
                    ? 'หยุดงานแล้ว'
                    : errorView(run.error_code || 'RUN_INTERRUPTED').title}
                </strong>
                <p>
                  {run.status === 'cancelled'
                    ? 'คำตอบที่บันทึกแล้วจะยังอยู่'
                    : errorView(run.error_code || 'RUN_INTERRUPTED').detail}
                </p>
                <small>รหัสปัญหา: {run.error_code || run.status}</small>
              </div>
            )}
            {run &&
              ['failed', 'interrupted'].includes(run.status) &&
              lastRequest &&
              // A plan that stopped part-way goes on from its checklist, not by sending the request again.
              !PLAN_STOP_CODES.has(run.error_code || '') && (
                // As on Desktop: try the same request again, or put it back in the box to edit.
                <div className="retry-row">
                  <button
                    disabled={busy}
                    onClick={() => {
                      setText(lastRequest);
                      void preview(session?.id, lastRequest);
                    }}
                  >
                    ลองอีกครั้ง
                  </button>
                  <button
                    className="quiet"
                    onClick={() => {
                      setText(lastRequest);
                      setTimeout(() => composer.current?.focus(), 0);
                    }}
                  >
                    แก้คำขอ
                  </button>
                </div>
              )}
            <div ref={bottom} />
          </div>
          <div className="composer-area">
            {home && (
              <HomeIntro compact={compact} assistant={homeAssistant}>
                <div className="welcome">
                  <p className="welcome-greeting">{greeting}</p>
                  {personaCue.length > 0 && <Meta className="small muted persona-cue" items={personaCue} />}
                  <StartHeadline
                    host={host}
                    enabled={cloud && !host.demo}
                    typing={Boolean(text.trim())}
                    context={{
                      brief: homeAssistant?.fullBrief,
                      cards: homeAssistant?.cards,
                      quiet: homeAssistant?.inQuietHours,
                      tasks,
                    }}
                  />
                </div>
              </HomeIntro>
            )}
            {cloud && !host.demo && session?.id && (
              <BrowserPanel host={host} sessionId={session.id} working={active || busy} />
            )}
            {cloud && !host.demo && session?.id && (
              <LearningSuggestionCard
                host={host}
                enabled={cloud && !host.demo}
                refreshKey={learningTick}
                onOpenMemories={() => onOpenPage('memory')}
                onError={fail}
              />
            )}
            {session?.id &&
              questions
                .filter((q) => q.sessionId === session.id)
                .map((q) => (
                  <QuestionCard
                    key={q.id}
                    question={q}
                    onAnswer={async (answer) => {
                      await host.call('question.respond', {
                        sessionId: session.id,
                        questionId: q.id,
                        answer,
                      });
                    }}
                  />
                ))}
            {session?.id && workPlan && (
              <WorkPlanChecklist
                plan={workPlan}
                running={active || busy}
                careful={
                  aiSource === 'organization' && (effort === 'high' || effort === 'xhigh' || effort === 'max')
                }
                onContinue={() => void submit('ทำต่อตามแผน', { continuePlan: true })}
                onApproveAndExecute={
                  cloud
                    ? async () => {
                        try {
                          const approved = await host.call<WorkPlanView>('session.plan.approve', {
                            tenant,
                            id: session.id,
                          });
                          setWorkPlan(approved);
                          await submit('อนุมัติและเริ่มทำตามแผน', { continuePlan: true });
                        } catch (e) {
                          fail(e);
                        }
                      }
                    : undefined
                }
                onComment={
                  cloud
                    ? async (taskIndex, comment) => {
                        try {
                          const updated = await host.call<WorkPlanView>('session.plan.comment', {
                            tenant,
                            id: session.id,
                            taskIndex,
                            comment,
                          });
                          setWorkPlan(updated);
                        } catch (e) {
                          fail(e);
                        }
                      }
                    : undefined
                }
                onRevise={
                  cloud
                    ? (hasComments) => {
                        if (hasComments) {
                          void submit('ปรับแผนตามหมายเหตุที่ระบุในแต่ละขั้นตอน', { workflow: 'plan' });
                        } else {
                          setPlanMode(true);
                          setText('ช่วยปรับแผนงานนี้โดย ');
                          composer.current?.focus();
                        }
                      }
                    : undefined
                }
              />
            )}
            <form
              data-tour="composer"
              className={
                'composer' +
                (draggingFiles && canAttach ? ' composer-drop-active' : '') +
                (planMode || researchMode ? ' composer-plan-mode' : '')
              }
              onSubmit={(e) => {
                e.preventDefault();
                if (!dictating) void send();
              }}
            >
              {draggingFiles && canAttach && (
                <div className="composer-drop-hint" role="status">
                  <Paperclip size={18} aria-hidden="true" />
                  วางไฟล์เพื่อแนบ
                </div>
              )}
              {planMode && (
                <div className="composer-plan-banner" role="status">
                  <ListChecks size={14} aria-hidden="true" />
                  <span>โหมดวางแผน: AI จะร่างแผนเป็นขั้นตอนให้คุณตรวจและอนุมัติก่อนลงมือทำ</span>
                  <button
                    type="button"
                    className="quiet"
                    aria-label="ปิดโหมดวางแผน"
                    onClick={() => setPlanMode(false)}
                  >
                    <X size={13} />
                  </button>
                </div>
              )}
              {researchMode && (
                <div className="composer-plan-banner" role="status">
                  <Search size={14} aria-hidden="true" />
                  <span>ค้นลึก: AI ค้นเว็บหลายรอบ ใช้เวลา 2–5 นาที แล้วส่งรายงานพร้อมแหล่งอ้างอิง</span>
                  <button
                    type="button"
                    className="quiet"
                    aria-label="ปิดค้นลึก"
                    onClick={() => setResearchMode(false)}
                  >
                    <X size={13} />
                  </button>
                </div>
              )}
              {skill && (
                // As on Desktop: the chosen Skill, then its / command.
                <div className="skill-chip">
                  <Blocks size={13} />
                  ใช้ Skill: <strong>{skill.title}</strong>
                  <code>/{skill.skill_key}</code>
                  <button
                    type="button"
                    aria-label="นำ Skill ออก"
                    title="เลิกใช้ Skill นี้"
                    onClick={clearSkill}
                  >
                    <X size={13} />
                  </button>
                </div>
              )}
              {activeSlash && (
                <div id="composer-skills" className="slash-menu" role="listbox" aria-label="เลือก Skill">
                  {slashMatches.map((s) => {
                    const current = s.id === activeSlash.id;
                    return (
                      <button
                        key={s.id}
                        id={`composer-skill-${s.skill_key}`}
                        ref={current ? activeSlashOption : undefined}
                        type="button"
                        tabIndex={-1}
                        role="option"
                        aria-selected={current}
                        className={current ? 'active' : ''}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => pickSkill(s)}
                      >
                        <span className="slash-title">
                          {s.title}
                          {forTeam(s) && <small className="team-mark">ทีมคุณ</small>}
                        </span>
                        <small className="slash-desc">{s.description}</small>
                        <code>/{s.skill_key}</code>
                      </button>
                    );
                  })}
                </div>
              )}
              {attached.length + uploads.length > 0 && (
                <div className="composer-files" aria-label="ไฟล์ที่แนบกับคำขอนี้">
                  {attached.map((f) => (
                    <span key={f.id} className={f.previewUrl ? 'has-thumb' : undefined}>
                      {f.previewUrl ? (
                        <img className="composer-file-thumb" src={f.previewUrl} alt={f.name} />
                      ) : (
                        <Paperclip size={12} aria-hidden="true" />
                      )}
                      <span>{f.name}</span>
                      <button
                        type="button"
                        aria-label={'นำไฟล์ออก ' + f.name}
                        title="นำไฟล์ออก"
                        onClick={() => {
                          if (f.previewUrl) {
                            URL.revokeObjectURL(f.previewUrl);
                            attachedPreviewUrls.current.delete(f.previewUrl);
                          }
                          setAttached((list) => list.filter((x) => x.id !== f.id));
                        }}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))}
                  {uploads.map((f) => (
                    <span key={f.key} className={f.previewUrl ? 'uploading has-thumb' : 'uploading'}>
                      {f.previewUrl ? (
                        <img className="composer-file-thumb" src={f.previewUrl} alt="" />
                      ) : (
                        <LoaderCircle size={12} className="spin" aria-hidden="true" />
                      )}
                      <span>{f.name}</span>
                      <progress max={100} value={f.percent} aria-label={'กำลังส่ง ' + f.name} />
                      <small aria-hidden="true">{f.percent}%</small>
                      <button
                        type="button"
                        aria-label={'ยกเลิกการส่ง ' + f.name}
                        title="ยกเลิกการส่ง"
                        onClick={f.stop}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              {transcribing && (
                <div className="meeting-recorder-bar transcribing" role="status">
                  <LoaderCircle size={15} className="spin" />
                  <span className="recorder-status-text">
                    {transcribing.ahead
                      ? `รอคิวถอดเสียง (ก่อนหน้า ${transcribing.ahead}) ${transcribing.name}`
                      : `กำลังถอดเสียง${transcribing.percent ? ` ${transcribing.percent}%` : '…'} ${transcribing.name}`}
                  </span>
                  <div className="recorder-actions">
                    <button type="button" className="quiet" onClick={() => transcribeStop.current?.abort()}>
                      ยกเลิก
                    </button>
                  </div>
                </div>
              )}
              <MeetingRecorderBar recorder={recorder} />
              {attached.some((f) => f.audio) && !text.trim() && !active && (
                // As on Desktop: two ready requests for a meeting transcript.
                <div className="composer-chips" role="group" aria-label="คำสั่งด่วนสำหรับไฟล์เสียงประชุม">
                  <button
                    type="button"
                    className="source-chip quiet"
                    onClick={() => {
                      setText(
                        'ช่วยสรุปมติที่ประชุม ประเด็นสำคัญ และรายการงาน (Action Items พร้อมผู้รับผิดชอบและกำหนดส่ง) จากบันทึกเสียงที่ถอดข้อความไว้',
                      );
                      composer.current?.focus();
                    }}
                  >
                    <FileAudio size={13} /> สรุปมติและ Action Items
                  </button>
                  <button
                    type="button"
                    className="source-chip quiet"
                    onClick={() => {
                      setText(
                        'ช่วยร่างรายงานการประชุมฉบับทางการจากบันทึกเสียงที่ถอดข้อความไว้ แยกระเบียบวาระ มติ และสิ่งที่ต้องติดตาม',
                      );
                      composer.current?.focus();
                    }}
                  >
                    <FileText size={13} /> ร่างรายงานการประชุม
                  </button>
                </div>
              )}
              {session?.id &&
                ((interruptPending && interruptPending.sessionId === session.id) ||
                  (queuedPrompt && queuedPrompt.sessionId === session.id)) && (
                  <div className="queued-prompt-banner" role="status" aria-live="polite">
                    <Timer size={14} aria-hidden="true" />
                    <div className="queued-prompt-body">
                      <strong>
                        {interruptPending?.sessionId === session.id
                          ? compact
                            ? 'กำลังส่งแทรก…'
                            : 'กำลังหยุดงานเดิมเพื่อส่งคำสั่งแทรก…'
                          : active && queuedPrompt?.runId === run?.id
                            ? compact
                              ? 'เข้าคิวรอส่ง'
                              : 'เข้าคิวรอส่งหลังงานนี้จบ'
                            : compact
                              ? 'รอส่งอีกครั้ง'
                              : 'คำสั่งนี้รอให้คุณกดส่งเอง'}
                      </strong>
                      <span className="queued-prompt-text">
                        {interruptPending?.sessionId === session.id
                          ? interruptPending.text
                          : queuedPrompt?.text}
                      </span>
                    </div>
                    <div className="queued-prompt-actions">
                      {queuedPrompt?.sessionId === session.id && !interruptPending && (
                        <>
                          {active ? (
                            <button
                              type="button"
                              className="quiet"
                              disabled={run?.actor_id !== data.user.id || busy}
                              onClick={() => void interruptAndSend(queuedPrompt.text)}
                            >
                              แทรกทันที
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="quiet"
                              disabled={busy}
                              onClick={() => {
                                const nextText = queuedPrompt.text;
                                setQueuedPrompt(null);
                                void submit(nextText, { id: session.id });
                              }}
                            >
                              ส่งเลย
                            </button>
                          )}
                          <button
                            type="button"
                            className="icon-button"
                            aria-label="แก้ไขคำสั่งที่รอส่ง"
                            title="แก้ไข"
                            onClick={() => {
                              const nextText = queuedPrompt.text;
                              setQueuedPrompt(null);
                              reusePrompt(nextText);
                            }}
                          >
                            <Pencil size={13} />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="icon-button"
                        aria-label="ยกเลิกคำสั่งที่รอส่ง"
                        title="ยกเลิก"
                        onClick={() => {
                          setQueuedPrompt((current) => (current?.sessionId === session.id ? null : current));
                          setInterruptPending((current) =>
                            current?.sessionId === session.id ? null : current,
                          );
                        }}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  </div>
                )}
              <div className="composer-entry">
                <textarea
                  ref={composer}
                  aria-label="ข้อความถึง AI"
                  aria-description={compact && !skill && !documentTool ? example : undefined}
                  enterKeyHint="send"
                  aria-controls={activeSlash ? 'composer-skills' : undefined}
                  aria-activedescendant={activeSlash ? `composer-skill-${activeSlash.skill_key}` : undefined}
                  placeholder={
                    active && !skill && !documentTool
                      ? compact
                        ? 'พิมพ์คำสั่งถัดไป…'
                        : 'พิมพ์คำสั่งถัดไป (Enter เพื่อเข้าคิว) หรือกดแทรกทันที…'
                      : skill && (!documentTool || findDocumentTool(documentTool)?.skill !== skill.skill_key)
                        ? `บอกงานสำหรับ ${skill.title} เช่น สิ่งที่ต้องการหรือแนบเอกสารประกอบ…`
                        : documentTool
                          ? 'พิมพ์สิ่งที่อยากแก้ในเอกสารนี้ เช่น ระยะเวลาดำเนินการ 90 วัน หรือถามเกี่ยวกับร่างได้'
                          : compact
                            ? 'ถาม STeP AI'
                            : example
                  }
                  // A first message on its way already shows above, not again here with its file references.
                  value={busy && pending ? '' : text}
                  maxLength={20000}
                  onChange={(e) => {
                    setSlashAtCaret(caretAtEnd(e.currentTarget));
                    setText(e.target.value);
                    writeUnsent(session?.id ?? '', e.target.value);
                    setSlashIndex(0);
                  }}
                  onSelect={(e) => setSlashAtCaret(caretAtEnd(e.currentTarget))}
                  onBlur={() => setSlashAtCaret(false)}
                  onPaste={(event) => {
                    if (!cloud && !host.demo) return;
                    const files = transferredFiles(event.clipboardData);
                    if (!files.length) return;
                    if (!event.clipboardData.getData('text/plain')) event.preventDefault();
                    void attach(files);
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                    const atSlash =
                      slash && caretAtEnd(e.currentTarget) && !e.altKey && !e.ctrlKey && !e.metaKey;
                    if (atSlash && e.key === 'Escape') {
                      e.preventDefault();
                      const next = text.slice(0, slash.start).trimEnd();
                      setText(next);
                      writeUnsent(session?.id ?? '', next);
                      return;
                    }
                    if (
                      atSlash &&
                      activeSlash &&
                      !e.shiftKey &&
                      ['ArrowDown', 'ArrowUp', 'Tab', 'Enter'].includes(e.key)
                    ) {
                      e.preventDefault();
                      if (e.key === 'ArrowDown')
                        setSlashIndex((i) => Math.min(i + 1, slashMatches.length - 1));
                      else if (e.key === 'ArrowUp') setSlashIndex((i) => Math.max(i - 1, 0));
                      else pickSkill(activeSlash);
                      return;
                    }
                    if (e.key === 'Backspace' && !text && skill) {
                      clearSkill();
                      return;
                    }
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      if (!dictating) void send();
                    }
                  }}
                  rows={1}
                />
                <div className="composer-tools">
                  <div className="composer-options">
                    {(cloud || host.demo) && (
                      <>
                        <button
                          type="button"
                          data-tour="attach"
                          className="icon-button composer-add composer-attach"
                          aria-label="แนบไฟล์"
                          title="เลือกไฟล์ ลากมาวางในแชต หรือวางจากคลิปบอร์ด"
                          disabled={!canAttach}
                          onClick={() => {
                            if (cloud) {
                              filePicker.current?.click();
                              return;
                            }
                            const picker = document.createElement('input');
                            picker.type = 'file';
                            picker.multiple = true;
                            picker.accept = uploadAccept;
                            picker.onchange = () => {
                              const files = Array.from(picker.files ?? []);
                              if (files.length) void attach(files);
                            };
                            picker.click();
                          }}
                        >
                          {attaching ? <LoaderCircle size={18} className="spin" /> : <Plus size={18} />}
                        </button>
                        {cloud && (
                          <input
                            ref={filePicker}
                            type="file"
                            hidden
                            multiple
                            accept={meeting?.available ? `${uploadAccept},${audioAccept}` : uploadAccept}
                            aria-label="เลือกไฟล์แนบ"
                            onChange={(event) => {
                              const files = Array.from(event.currentTarget.files ?? []);
                              event.currentTarget.value = '';
                              void attach(files);
                            }}
                          />
                        )}
                        {cloud &&
                          meeting?.available &&
                          (skill?.skill_key === 'meeting-summary' ||
                            documentTool === 'minutes' ||
                            recorder.state !== 'idle' ||
                            Boolean(recorder.error)) && (
                            // As on Desktop: shown for meeting work only, so everyday chat stays uncluttered.
                            <button
                              type="button"
                              className={`icon-button composer-add${recorder.state === 'recording' || recorder.state === 'paused' ? ' active' : ''}`}
                              aria-label="อัดเสียงประชุมสด"
                              title={
                                meeting.minutesLeft > 0
                                  ? 'อัดเสียงประชุมจากไมโครโฟน แล้วถอดเป็นข้อความ (สูงสุด 60 นาที)'
                                  : 'วันนี้ถอดเสียงครบโควตาแล้ว'
                              }
                              disabled={!canAttach || meeting.minutesLeft <= 0}
                              onClick={() => void recorder.start()}
                            >
                              <Mic size={18} />
                            </button>
                          )}
                        {cloud && !compact && chatOptions}
                      </>
                    )}
                    {!cloud && (
                      <button
                        type="button"
                        className="composer-add"
                        aria-label={
                          documents.length ? `เอกสารที่เลือก ${documents.length} รายการ` : 'เลือกเอกสาร'
                        }
                        title="เลือกเอกสารให้ AI อ่าน"
                        onClick={() => setShowFiles((v) => !v)}
                      >
                        <Plus size={15} />
                        {!compact && (documents.length ? `${documents.length} เอกสาร` : 'เอกสาร')}
                      </button>
                    )}
                  </div>
                  <div className="composer-submit">
                    {cloud &&
                      meeting?.available &&
                      typeof MediaRecorder !== 'undefined' &&
                      typeof navigator.mediaDevices?.getUserMedia === 'function' && (
                        <DictationButton
                          key={session?.id ?? workspace?.id ?? 'home'}
                          host={host}
                          workspace={meetingWorkspace.current}
                          disabled={active || busy || attaching || meetingBusy || meeting.minutesLeft <= 0}
                          onBusy={setDictating}
                          onError={fail}
                          onText={(draft) => {
                            setText((current) => (current ? `${current}\n${draft}` : draft));
                            refreshMeeting();
                            composer.current?.focus();
                          }}
                        />
                      )}
                    {active ? (
                      <>
                        {text.trim() && run?.actor_id === data.user.id && !busy && (
                          <button
                            type="button"
                            className="send steer"
                            title="หยุดงานเดิมแล้วส่งคำสั่งนี้ทันที (กด Enter เพื่อเข้าคิวหลังงานจบ)"
                            onClick={() => void interruptAndSend()}
                          >
                            <ArrowUp size={16} aria-hidden="true" />
                            <span className={compact ? 'sr-only' : undefined}>ส่งแทรกทันที</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="send stop"
                          title="หยุดงาน"
                          disabled={run?.actor_id !== data.user.id}
                          onClick={() =>
                            void host
                              .call('run.cancel', { tenant, id: run?.id })
                              .then(() => setRun((r) => (r ? { ...r, status: 'cancelled' } : null)))
                              .catch(fail)
                          }
                        >
                          <Square size={15} aria-hidden="true" />
                          <span className={compact ? 'sr-only' : undefined}>หยุดงาน</span>
                        </button>
                      </>
                    ) : (
                      <button
                        className="send"
                        title="ส่งคำขอ (Enter), ขึ้นบรรทัดใหม่ (Shift+Enter)"
                        disabled={(!text.trim() && !hasAttachedImage) || busy || attaching || recordingBusy}
                      >
                        {busy ? <Busy label="" /> : <ArrowUp size={18} aria-hidden="true" />}
                        <span className={compact ? 'sr-only' : undefined}>ส่งคำขอ</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </form>
            {!cloud && !session && workspace && (
              <p className="composer-note">
                ข้อความจากหน้านี้เริ่มงานส่วนตัว กด “เริ่มงานใหม่” เพื่อแชร์ใน {workspace.name}
              </p>
            )}

            {compact ? (
              cloud ? (
                <nav aria-label="เมนูหลักบนมือถือ" className="mobile-dock unified-dock">
                  <button
                    className="quiet chat-tab"
                    type="button"
                    aria-label="ตัวเลือกแชต"
                    aria-haspopup="dialog"
                    onClick={() => setMobilePanel('options')}
                  >
                    <span className="mobile-tab-symbol">
                      {planMode ? (
                        <ListChecks size={21} />
                      ) : researchMode ? (
                        <Search size={21} />
                      ) : (
                        <MessageCircle size={21} />
                      )}
                    </span>
                    {planMode ? 'วางแผน' : researchMode ? 'ค้นลึก' : 'แชต'}
                  </button>
                  <button className="quiet" type="button" aria-haspopup="dialog" onClick={onOpenNotes}>
                    <span className="mobile-tab-symbol">
                      <NotebookPen size={21} />
                    </span>
                    AI Note
                  </button>
                  {pageAvailable('receipt') && (
                    <button
                      className="quiet"
                      type="button"
                      data-tour="receipt"
                      aria-label="ผู้ช่วยเบิกจ่าย"
                      onClick={() => onOpenPage('receipt')}
                    >
                      <span className="mobile-tab-symbol">
                        <Receipt size={21} />
                      </span>
                      เบิกจ่าย
                    </button>
                  )}
                  {assistantHome}
                </nav>
              ) : (
                <div className="mobile-dock">
                  {home && (
                    <button
                      className="quiet"
                      type="button"
                      aria-label="ตัวช่วยเริ่มงาน"
                      title="ตัวช่วยเริ่มงาน"
                      aria-haspopup="dialog"
                      onClick={() => setShowStarters(true)}
                    >
                      <Blocks size={21} />
                    </button>
                  )}
                  {/* Used most on a phone, so it stays in this bar on every chat screen; the folded-away menu leaves it out. */}
                  {pageAvailable('receipt') && (
                    <button
                      className="quiet"
                      type="button"
                      data-tour="receipt"
                      aria-label="ผู้ช่วยเบิกจ่าย"
                      title="ผู้ช่วยเบิกจ่าย"
                      onClick={() => onOpenPage('receipt')}
                    >
                      <Receipt size={21} />
                    </button>
                  )}

                  {home && (
                    <button
                      className="quiet"
                      type="button"
                      aria-label="ถามวิธีใช้"
                      title="ถามวิธีใช้"
                      onClick={() => guide.open()}
                    >
                      <CircleHelp size={21} />
                    </button>
                  )}
                </div>
              )
            ) : (
              startTools
            )}
            {compact && home && showStarters && (
              <Modal
                className="mobile-starters"
                title="ตัวช่วยเริ่มงาน"
                onClose={() => setShowStarters(false)}
              >
                <p className="muted small">{example}</p>
                {startTools}
              </Modal>
            )}
          </div>
        </div>
      </div>
      {draftOpen &&
        session &&
        artifactSlot &&
        createPortal(
          <aside className="artifact-pane" aria-label="ผลงาน">
            <header className="artifact-header">
              {cloud || host.demo ? (
                <Segmented
                  label="ผลงาน"
                  className="segmented artifact-tabs"
                  value={workPanel}
                  onChange={setWorkPanel}
                  options={[
                    { value: 'draft', label: 'ร่างผลงาน' },
                    { value: 'documents', label: 'เอกสาร' },
                  ]}
                />
              ) : (
                <>
                  <FileText size={17} />
                  <strong>ผลงาน</strong>
                </>
              )}
              <button className="icon-button" onClick={() => setDraftOpen(false)} aria-label="ปิดร่าง">
                <X size={17} />
              </button>
            </header>
            {workPanel === 'documents' && (
              <WorkspaceFiles
                key={session.id}
                host={host}
                data={data}
                tenant={tenant}
                workspaceId={session.workspace_id ?? null}
                fileWorkspaceId={fileWorkspaceId}
                requestedFileName={previewFileName}
                onClearRequestedFile={() => setPreviewFileName(null)}
                onAskFix={(request) => {
                  setText(request);
                  writeUnsent(session.id, request);
                  composer.current?.focus();
                }}
                refresh={refresh}
                fail={fail}
              />
            )}
            <div
              className="artifact-draft"
              role={cloud || host.demo ? 'tabpanel' : undefined}
              aria-label={cloud || host.demo ? 'ร่างผลงาน' : undefined}
              hidden={workPanel !== 'draft'}
            >
              <div className="draft-title">
                <small>
                  {draftState?.saving
                    ? 'กำลังบันทึกร่าง'
                    : unsavedDraft
                      ? 'ร่างยังไม่บันทึก'
                      : !draft.trim()
                        ? 'ยังไม่มีร่าง ใช้คำตอบเป็นร่าง หรือพิมพ์เองได้'
                        : `บันทึกเวอร์ชัน ${session.version - 1} แล้ว`}
                </small>
                {richDraft && (
                  <button
                    className="icon-button"
                    aria-label="ประวัติเวอร์ชัน"
                    aria-pressed={draftHistory}
                    title="ประวัติเวอร์ชัน"
                    onClick={() => setDraftHistory(!draftHistory)}
                  >
                    <History size={17} />
                  </button>
                )}
              </div>
              {draftHistory && (
                <Suspense fallback={<Skeleton label="กำลังเปิดประวัติเวอร์ชัน" />}>
                  <DraftHistory
                    key={session.id}
                    session={session}
                    host={host}
                    draft={draft}
                    onRestore={openDraft}
                  />
                </Suspense>
              )}
              <Segmented
                label="มุมมองร่าง"
                className="segmented draft-view"
                value={draftView}
                onChange={setDraftView}
                options={[
                  { value: 'edit', label: 'แก้ไข' },
                  { value: 'page', label: 'หน้ากระดาษ', disabled: !draft.trim() },
                  ...(richDraft ? [{ value: 'markdown' as const, label: 'Markdown' }] : []),
                ]}
              />
              <DraftHintBar
                sessionId={session.id}
                title={session.title}
                draft={checkedDraft}
                documentTool={draftTool}
                brief={homeAssistant?.fullBrief}
                quietHours={homeAssistant?.inQuietHours}
                onUsePrompt={(prompt) => {
                  setText((current) => [current, prompt].filter(Boolean).join('\n\n'));
                  requestAnimationFrame(() => composer.current?.focus());
                }}
              />
              <div className="draft-body">
                {proposal &&
                  unsavedDraft &&
                  (!draftState?.staged ||
                    messages.some((m) => m.draftSummary && (m.index ?? -1) > (proposal.index ?? -1))) && (
                    <p className="small muted" role="note">
                      บันทึกร่างนี้ก่อน หากต้องการให้ AI แก้ไขต่อจากฉบับที่เปิดอยู่
                    </p>
                  )}
                {importing && <Busy label="กำลังเตรียมรูปภาพในร่าง" />}
                {!importing && imageLinks.length > 0 && (
                  <div role="alert">
                    ยังแนบรูปภาพในร่างไม่สำเร็จ โปรดตรวจสอบไฟล์ต้นฉบับหรือลิงก์รูปภาพก่อนส่งออก
                    {!draftState?.document && (
                      <button type="button" onClick={() => setFailedImport(undefined)}>
                        ลองอีกครั้ง
                      </button>
                    )}
                  </div>
                )}
                {richDraft && !importing && (
                  <div className="rich-draft" hidden={draftView !== 'edit'}>
                    {draftView === 'edit' || draftState?.document ? (
                      <Suspense fallback={<Skeleton label="กำลังเปิดตัวแก้ไขร่าง" lines={6} />}>
                        <DraftEditor
                          key={session.id}
                          value={{ ...draftState!, text: formatted }}
                          onChange={(value) => setDraft(value.text, value.document)}
                          onUnavailable={() => setDraftView('markdown')}
                          onError={fail}
                          loadImage={loadDraftImage}
                          addImage={(image: Awaited<ReturnType<typeof prepareDraftImage>>) =>
                            host.call('session.addDraftImage', { id: session.id, ...image })
                          }
                        />
                      </Suspense>
                    ) : null}
                  </div>
                )}
                {draftView === 'page' && draft.trim() && !importing ? (
                  <Suspense fallback={<Skeleton label="กำลังจัดหน้า" lines={6} />}>
                    <DraftPage
                      draft={formatted}
                      richDocument={printDraft}
                      loadImage={loadDraftImage}
                      documentTool={layoutTool}
                      choice={exportChoice}
                      presentation={letterPresentation}
                    />
                  </Suspense>
                ) : (
                  (draftView === 'markdown' || !richDraft) && (
                    <>
                      {!richDraft && (
                        <div className="draft-tools" role="toolbar" aria-label="จัดรูปแบบร่าง">
                          {[
                            { label: 'หัวข้อ', text: '\n\n## หัวข้อ\n' },
                            { label: 'รายการ', text: '\n- รายการ\n' },
                            {
                              label: 'ตาราง',
                              text: '\n\n| หัวข้อ | รายละเอียด |\n| --- | --- |\n| รายการ | รอยืนยัน |\n',
                            },
                          ].map(({ label, text }) => (
                            <button key={label} className="quiet" onClick={() => setDraft(draft + text)}>
                              {label}
                            </button>
                          ))}
                        </div>
                      )}
                      {draftState?.document && (
                        <p className="draft-note">
                          การแก้ใน Markdown จะแทนที่รูปแบบเฉพาะของเอกสาร เช่น ขนาดรูปและคำบรรยาย
                        </p>
                      )}
                      <textarea
                        className="draft-editor markdown-editor"
                        aria-label={richDraft ? 'ร่าง Markdown' : 'ร่างเอกสาร'}
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        placeholder="ใช้คำตอบเป็นร่าง หรือเริ่มพิมพ์เองได้"
                      />
                    </>
                  )
                )}
              </div>
              <DraftReviewList text={checkedDraft} />
              <details className="draft-sources">
                <summary>แหล่งอ้างอิงที่ใช้ ({draftSources.length})</summary>
                {draftSources.length ? (
                  <ul>
                    {draftSources.map((s) => (
                      <li key={s.kind + s.id}>
                        <button onClick={() => void openSource(s)}>
                          <BookOpen size={12} />
                          {s.title}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="small muted">คำตอบในงานนี้ยังไม่ได้อ้างอิงเอกสารหรือความรู้องค์กร</p>
                )}
              </details>
              <Suspense
                fallback={
                  <footer className="artifact-footer">
                    <Busy label="กำลังเตรียมการส่งออก" />
                  </footer>
                }
              >
                <DraftExport
                  key={session.id}
                  draft={formatted}
                  missing={missing}
                  unresolvedImages={imageLinks.length > 0}
                  richDocument={printDraft}
                  loadImage={loadDraftImage}
                  title={session.title}
                  documentTool={layoutTool}
                  form={session.draft_form}
                  exportForm={(input) =>
                    host.call<FormExport>('session.exportForm', { tenant, id: session.id, ...input })
                  }
                  choice={exportChoice}
                  onChoice={setExportChoice}
                  presentation={letterPresentation}
                  saveInvitation={async (value) => {
                    const id = session.id;
                    const draft_invitation = await host.call<InvitationPresentation>('session.invitation', {
                      tenant,
                      id,
                      invitation: value,
                    });
                    cache.sessions.delete(id);
                    setSession((current) =>
                      current?.id === id ? { ...current, draft_invitation } : current,
                    );
                  }}
                  onPresentation={setPresentation}
                  onError={fail}
                  writing={active}
                  leading={
                    <button
                      onClick={() => void saveDraft()}
                      disabled={!unsavedDraft || draftState?.saving || importing}
                    >
                      <Save size={15} />
                      บันทึก
                    </button>
                  }
                />
              </Suspense>
            </div>
          </aside>,
          artifactSlot,
        )}
      {draftReplacement && (
        <Modal title="แทนที่ร่างที่ยังไม่บันทึก" onClose={() => setDraftReplacement(undefined)}>
          <p>การแก้ไขที่ยังไม่ได้บันทึกจะถูกแทนที่ด้วยร่างที่เลือก</p>
          <footer>
            <button className="quiet" onClick={() => setDraftReplacement(undefined)}>
              กลับไปแก้ร่าง
            </button>
            <button
              className="primary"
              onClick={() => {
                openDraft(draftReplacement, true);
                setDraftReplacement(undefined);
              }}
            >
              แทนที่ร่าง
            </button>
          </footer>
        </Modal>
      )}
      {showFiles && (
        <Modal title="เอกสารที่ให้ AI อ่านในงานนี้" onClose={() => setShowFiles(false)}>
          <p className="muted">
            เลือกเฉพาะเอกสารที่เกี่ยวข้องกับคำถาม บทสนทนาที่แชร์จะใช้เอกสารส่วนตัวไม่ได้
          </p>
          <div className="file-options">
            {visibleDocs.map((d) => (
              <label key={d.id} className="checkbox-row">
                <input
                  type="checkbox"
                  checked={documents.includes(d.id)}
                  disabled={!documents.includes(d.id) && documents.length >= 8}
                  onChange={(e) =>
                    setDocuments((old) =>
                      e.target.checked ? [...old, d.id] : old.filter((id) => id !== d.id),
                    )
                  }
                />
                <span>
                  {d.name}
                  <Visibility shared={d.visibility === 'workspace'} />
                </span>
              </label>
            ))}
            {!visibleDocs.length && (
              <p className="muted">ยังไม่มีเอกสารที่พร้อมใช้ เพิ่มได้จากเมนู “เอกสาร”</p>
            )}
          </div>
          <footer>
            <button className="primary" onClick={() => setShowFiles(false)}>
              ใช้เอกสารที่เลือก
            </button>
          </footer>
        </Modal>
      )}
      {plan && (
        <Modal title="ข้อมูลที่จะให้ AI อ่าน" onClose={() => setPlan(null)}>
          <p className="muted">ส่งให้ {plan.provider} เพื่อทำงานตามคำขอนี้</p>
          <ul className="consent-list">
            <li>ข้อความที่พิมพ์และบทสนทนาที่เกี่ยวข้อง</li>
            {plan.profile && <li>ชื่อเรียก ทีม และสไตล์การตอบที่คุณตั้งไว้</li>}
            {plan.documents.map((d) => (
              <li key={d.id}>เอกสาร: {d.name}</li>
            ))}
            {plan.memories.map((m) => (
              <li key={m.id}>ความจำ: {m.title}</li>
            ))}
          </ul>
          {plan.google && (
            <label className="checkbox-row consent-check">
              <input
                type="checkbox"
                checked={googleConsent}
                onChange={(e) => setGoogleConsent(e.target.checked)}
              />
              {plan.googleOptional
                ? `ให้ AI อ่าน Google ของฉันสำหรับคำขอนี้ (${plan.googleLabel})`
                : 'อ่าน Google Calendar ของฉันตามช่วงเวลาที่ถาม'}
            </label>
          )}
          <FreeTierNote ai={data.ai} />
          <p className="small muted">การอ่านครั้งนี้ไม่อนุญาตให้ส่งอีเมล เปลี่ยนปฏิทิน หรือแชร์ไฟล์</p>
          <footer>
            <button onClick={() => setPlan(null)}>กลับไปแก้ข้อความ</button>
            <button
              className="primary"
              disabled={busy || (plan.google && !plan.googleOptional && !googleConsent)}
              onClick={() => void submit(request(), { providerConsent: plan.providerConsent })}
            >
              <Swap busy={busy} label="เริ่มงาน" busyLabel="กำลังเริ่มงาน" />
            </button>
          </footer>
        </Modal>
      )}
      {source && (
        <Modal title={source.title} onClose={() => setSource(null)}>
          {source.body === 'delete-confirm' ? (
            <>
              <p>ลบบทสนทนาและร่างนี้ออกจากระบบ ข้อมูลสำรองอาจยังอยู่ตามระยะเวลาที่องค์กรกำหนด</p>
              <footer>
                <button onClick={() => setSource(null)}>ยกเลิก</button>
                <button
                  className="danger"
                  onClick={() => {
                    setSource(null);
                    void removeSession();
                  }}
                >
                  ลบบทสนทนา
                </button>
              </footer>
            </>
          ) : (
            <pre className="source-text">{source.body}</pre>
          )}
        </Modal>
      )}
      {remember && (
        <Modal title="บันทึกความจำส่วนตัว" onClose={() => setRemember(null)}>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              try {
                await host.call('memory.save', {
                  tenant,
                  workspace: null,
                  visibility: 'private',
                  title: form.get('title'),
                  body: form.get('body'),
                  kind: form.get('kind'),
                  origin: 'chat',
                });
                setRemember(null);
                await refresh();
              } catch (error) {
                fail(error);
              }
            }}
          >
            <p className="muted">
              เก็บเฉพาะสิ่งที่ต้องการให้ใช้ในงานถัดไป ตรวจข้อความก่อนบันทึก ความจำไม่ใช่การยืนยันว่าคำตอบ AI
              ถูกต้อง
            </p>
            <label>
              ชื่อความจำ
              <input name="title" maxLength={120} placeholder="เช่น รูปแบบการสรุปบันทึกประชุม" required />
            </label>
            <label>
              ประเภท
              <select name="kind" defaultValue="preference">
                {MEMORY_KINDS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              สิ่งที่ต้องการจำ
              <textarea
                name="body"
                rows={7}
                maxLength={4000}
                placeholder="เช่น สรุปเป็นตาราง แยกผู้รับผิดชอบและกำหนดส่ง"
                defaultValue={remember.body.slice(0, 4000)}
                required
              />
            </label>
            <footer>
              <button type="button" onClick={() => setRemember(null)}>
                ยกเลิก
              </button>
              <button className="primary">ยืนยันและบันทึก</button>
            </footer>
          </form>
        </Modal>
      )}
    </div>
  );
}
