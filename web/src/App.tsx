import { ownTasks, ownNotes } from './assistant-work.ts';
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  ActiveAssistantCard,
  AssistantHomeStrip,
  AssistantShortcut,
  useActiveAssistant,
  useMascotActivityMood,
} from './ActiveAssistant.tsx';
import { needsYou } from './assistant-feed.ts';
import { ShieldCheck, Brain, FolderOpen, Check, RefreshCw, Timer } from './icons.tsx';
import { useStaffGuide } from './staff-guide.tsx';
import { useRunElapsed } from './run-clock.ts';
import { useZoom } from './zoom.ts';
import type {
  AiSource,
  RunEffort,
  PresenceMember,
  Snapshot,
  Workspace,
  Conversation,
  Skill,
} from '../../packages/harness-core/src/contracts.ts';
import { ApiError, configured, loadSnapshot, supabase, webHost, type Host } from './host.ts';
import { onForeground } from './foreground.ts';
import { demoHost } from './demo.ts';
import { fetchGatewaySession, gatewayConfig, gatewayHost, pageAvailable } from './gateway.ts';
import { CREDENTIAL_EVENT, GoogleSignIn, signOutOfGoogle } from './GoogleSignIn.tsx';
import { Art, BrandSymbol, ErrorNotice, Modal, Skeleton } from './components.tsx';
import { Chat, type ChatSessionRead, type PreparedText } from './Chat.tsx';
import { CommandPalette } from './CommandPalette.tsx';
import { NoteSheet, type NoteSheetView } from './NoteSheet.tsx';
import { TitleBar, mod, type MenuGroup } from './TitleBar.tsx';
import { ReportDialog, type ReportAsk } from './ReportDialog.tsx';
import { Sidebar, SidebarRail, sidebarChoice, tools } from './Sidebar.tsx';
import { useTheme } from './ThemeSelect.tsx';
import type { PreparedWork } from '../../packages/harness-core/src/desktop-workflows.ts';
import { exchangeCodeOnce, verifiedIdentity } from './auth.ts';
import {
  canStepBack,
  canStepForward,
  createHistoryState,
  currentNavEntry,
  pushNavEntry,
  sameNavEntry,
  stepNavBack,
  stepNavForward,
  type NavEntry,
  type NavHistoryState,
} from './nav-history.ts';
import {
  currentRoute,
  loginPath,
  navigate,
  pagePaths,
  returnPath,
  returnPathKey,
  routePage,
  subscribeRoute,
  type Page,
} from './routes.ts';
export type { Page } from './routes.ts';
import { assistantName } from '../../packages/harness-core/src/assistant-profile.ts';
import { DraftBook } from './drafts.ts';
import { createChatViewCache } from './ram-cache.ts';
import { computeKeyboardViewport } from './keyboard-viewport.ts';
import { pageLoaders, prefetchCommonPages } from './page-loaders.ts';
import { Tour, TOUR_VERSION } from './Tour.tsx';
import { AnnouncementPopup } from './announcement-card.tsx';
import { useWhatsNew } from './WhatsNew.tsx';
import { Snowfall } from './Snowfall.tsx';
import { MascotTeam, mascotTeamId } from './team-mascot.ts';
import { SetupWizard, SETUP_VERSION } from './SetupWizard.tsx';
// Tool pages load on first open (or idle/hover prefetch), so the first screen does not wait for Word/Desktop bundles.
const Documents = lazy(pageLoaders.documents);
const Artifacts = lazy(pageLoaders.artifacts);
const Memories = lazy(pageLoaders.memory);
const ReceiptView = lazy(pageLoaders.receipt);
const SettingsView = lazy(pageLoaders.settings);
const SkillsHub = lazy(pageLoaders.skills);
const DocumentTools = lazy(pageLoaders['document-tools']);
const MediaStudio = lazy(pageLoaders.media);
const Help = lazy(pageLoaders.help);
const Schedules = lazy(pageLoaders.schedules);
const History = lazy(pageLoaders.history);
export interface ViewProps {
  host: Host;
  data: Snapshot;
  tenant: string;
  workspace: Workspace | null;
  refresh: () => Promise<void>;
  fail: (error: unknown) => void;
}
/** Cloud Workspace mode (ADR 0001 phase 3b) is chosen at build time; otherwise the app runs on Supabase. */
const gateway = gatewayConfig();
const coarsePointer = window.matchMedia('(pointer: coarse)');
const narrow = window.matchMedia('(max-width: 900px), (pointer: coarse) and (max-height: 500px)');
const subscribeNarrow = (onChange: () => void) => {
  narrow.addEventListener('change', onChange);
  return () => narrow.removeEventListener('change', onChange);
};
function StatusTimer() {
  const elapsed = useRunElapsed();
  return elapsed ? (
    <span className="status-item" title="เวลาที่งานนี้ใช้">
      <Timer size={12} />
      {elapsed}
    </span>
  ) : null;
}

export function App() {
  const route = useSyncExternalStore(subscribeRoute, currentRoute);
  const pathname = route.split('?')[0];
  const page = routePage(pathname);
  const [demo, setDemo] = useState(new URLSearchParams(location.search).get('demo') === '1');
  const authEntry = useMemo(() => new URL(location.href), [demo]);
  const host = useMemo(
    () =>
      demo
        ? demoHost()
        : gateway
          ? gatewayHost({
              ...gateway,
              onUnauthorized: () => {
                window.dispatchEvent(new CustomEvent(CREDENTIAL_EVENT, { detail: '' }));
              },
            })
          : webHost(),
    [demo],
  );
  const [settingsTab, setSettingsTab] = useState(
    new URLSearchParams(location.search).has('google')
      ? 'google'
      : new URLSearchParams(location.search).has('connector')
        ? 'apps'
        : 'profile',
  );
  const [switchingAccount, setSwitchingAccount] = useState(false);
  const [signedIn, setSignedIn] = useState(demo),
    // Cloud Workspace mode reads its credential first, so a signed-in tab never shows (or loads) the sign-in button.
    [authReady, setAuthReady] = useState(demo || (!configured() && !gateway));
  const [data, setData] = useState<Snapshot | null>(null),
    [tenant, setTenant] = useState(''),
    [workspaceId, setWorkspaceId] = useState('');
  const [onlinePeople, setOnlinePeople] = useState<PresenceMember[]>();
  const [pendingSkillProposals, setPendingSkillProposals] = useState(0);
  const [session, setSession] = useState<Conversation | null>(null),
    [skill, setSkill] = useState<Skill | null>(null);
  const [error, setError] = useState<unknown>(null),
    [loading, setLoading] = useState(true),
    [mobile, setMobile] = useState(false),
    [dialog, setDialog] = useState<'workspace' | 'share' | 'conversation' | 'update' | null>(null),
    [removing, setRemoving] = useState<Conversation | null>(null),
    [report, setReport] = useState<ReportAsk | null>(null),
    [knowledgeDoc, setKnowledgeDoc] = useState<{ title: string; body: string } | null>(null),
    [intake, setIntake] = useState('');
  const [update, setUpdate] = useState(false),
    [online, setOnline] = useState(navigator.onLine);
  const [fullSidebar, setFullSidebar] = useState(sidebarChoice.read()),
    [palette, setPalette] = useState(false),
    [tour, setTour] = useState(false),
    // The newest tour this account has seen, kept by the Gateway; undefined until read, null where none is kept.
    [tourSeen, setTourSeen] = useState<number | null>(),
    [setupOpen, setSetupOpen] = useState(false),
    [setupSeen, setSetupSeen] = useState<number | null>(),
    [historyQuery, setHistoryQuery] = useState('');
  const [navHistory, setNavHistory] = useState<NavHistoryState>(() =>
    createHistoryState({ page: routePage(pathname), sessionId: null }),
  );
  const navRestoreTarget = useRef<NavEntry | null>(null);
  const [theme, setTheme] = useTheme();
  const zoom = useZoom();
  const isNarrow = useSyncExternalStore(subscribeNarrow, () => narrow.matches);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!isNarrow || !viewport) return;
    const root = document.documentElement;
    let blurTimer: number | undefined;
    let openCheck: number | undefined;
    const focusTimers: number[] = [];
    let baselineHeight = Math.max(window.innerHeight, root.clientHeight, viewport.height);
    let baselineWidth = Math.round(viewport.width || window.innerWidth);
    const clearFocusTimers = () => {
      while (focusTimers.length) window.clearTimeout(focusTimers.pop());
    };
    // Keep looking while a text box has focus, not only once the keyboard is seen: on an iPhone Home Screen app
    // (iOS 26, 2027-01-02) the keyboard can settle after the last check at 300 ms with no viewport event at all, and the
    // composer then stayed behind it. Reading the viewport every 250 ms costs nothing; it stops with the focus.
    const watch = () => {
      if (openCheck === undefined) openCheck = window.setInterval(sync, 250);
    };
    const stopWatching = () => {
      window.clearInterval(openCheck);
      openCheck = undefined;
    };
    const NON_TEXT_INPUTS = new Set([
      'checkbox',
      'radio',
      'button',
      'submit',
      'reset',
      'file',
      'range',
      'color',
      'image',
      'hidden',
    ]);
    const isEditableFocused = () => {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement)) return false;
      if (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
      return (
        el.tagName === 'INPUT' &&
        !NON_TEXT_INPUTS.has(((el as HTMLInputElement).type || 'text').toLowerCase())
      );
    };
    const clear = () => {
      const wasOpen = root.dataset.keyboard === 'open';
      root.style.removeProperty('--keyboard-height');
      root.style.removeProperty('--keyboard-top');
      delete root.dataset.keyboard;
      if (wasOpen && !isEditableFocused() && window.scrollY > 0) window.scrollTo(0, 0);
    };
    const sync = () => {
      const next = computeKeyboardViewport({
        editableFocused: isEditableFocused(),
        viewportHeight: viewport.height,
        viewportWidth: viewport.width || window.innerWidth,
        viewportOffsetTop: viewport.offsetTop,
        viewportScale: viewport.scale,
        innerHeight: window.innerHeight,
        clientHeight: root.clientHeight,
        baselineHeight,
        baselineWidth,
      });
      baselineHeight = next.baselineHeight;
      baselineWidth = next.baselineWidth;
      if (!next.open) {
        if (!isEditableFocused()) stopWatching();
        return clear();
      }
      // iOS does not always send a last viewport event once the keyboard has gone (a swipe down, the Done key);
      // without it the page stayed squeezed to the keyboard's height. Look again while the keyboard counts as open.
      watch();
      const wasOpen = root.dataset.keyboard === 'open';
      const before = wasOpen
        ? Number.parseFloat(root.style.getPropertyValue('--keyboard-height')) || next.height
        : 0;
      root.style.setProperty('--keyboard-height', next.height + 'px');
      root.style.setProperty('--keyboard-top', next.top + 'px');
      root.dataset.keyboard = 'open';
      // Show the newest message once, as the keyboard comes up; after that the person may scroll up to read. The checks
      // run every 250 ms while typing, and scrolling to the end on each of them held the chat at the bottom
      // (iPhone 2027-01-02). When the keyboard only changes height, keep the same lines in view.
      if (wasOpen && before === next.height) return;
      if (document.activeElement instanceof HTMLElement && document.activeElement.closest('.chat-stage')) {
        window.requestAnimationFrame(() => {
          const conv = document.querySelector('.chat-stage .conversation');
          if (!conv) return;
          if (!wasOpen) conv.scrollTop = conv.scrollHeight;
          else conv.scrollTop += before - next.height;
        });
      }
    };
    const onFocusIn = () => {
      if (!isEditableFocused()) return;
      window.clearTimeout(blurTimer);
      clearFocusTimers();
      sync();
      focusTimers.push(window.setTimeout(sync, 80), window.setTimeout(sync, 300));
      watch();
    };
    const onFocusOut = () => {
      clearFocusTimers();
      window.clearTimeout(blurTimer);
      blurTimer = window.setTimeout(() => {
        if (!isEditableFocused()) sync();
      }, 120);
    };
    const onOrientationChange = () => {
      clearFocusTimers();
      focusTimers.push(window.setTimeout(sync, 120));
    };
    sync();
    viewport.addEventListener('resize', sync);
    viewport.addEventListener('scroll', sync);
    window.addEventListener('resize', sync);
    window.addEventListener('orientationchange', onOrientationChange);
    window.addEventListener('pageshow', sync);
    document.addEventListener('visibilitychange', sync);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      window.clearTimeout(blurTimer);
      window.clearInterval(openCheck);
      clearFocusTimers();
      viewport.removeEventListener('resize', sync);
      viewport.removeEventListener('scroll', sync);
      window.removeEventListener('resize', sync);
      window.removeEventListener('orientationchange', onOrientationChange);
      window.removeEventListener('pageshow', sync);
      document.removeEventListener('visibilitychange', sync);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      clear();
    };
  }, [isNarrow]);
  const [artifactSlot, setArtifactSlot] = useState<HTMLDivElement | null>(null);
  // On a phone an open task's title and draft button sit in the title bar itself: one header row, not two.
  const [taskSlot, setTaskSlot] = useState<HTMLDivElement | null>(null);
  // AI Note stays open across pages, so a recording is not cut off by looking something up.
  const [notes, setNotes] = useState<NoteSheetView | null>(null);
  const [chatMicBusy, setChatMicBusy] = useState(false);
  const openNotes = useCallback(() => setNotes('open'), []);
  const [prepared, setPrepared] = useState<PreparedText | null>(null);
  const [aiSource, setAiSource] = useState<AiSource>('organization');
  // Kept while the app is open, not between visits: more thinking costs more, so each visit starts at the model's default.
  const [effort, setEffort] = useState<RunEffort | undefined>();
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantDraft, setAssistantDraft] = useState<{ text: string; scope: DraftBook } | null>(null);
  const consumeAssistantDraft = useCallback(() => setAssistantDraft(null), []);
  const consumePrepared = useCallback(() => setPrepared(null), []);
  const activeTenant = useRef(tenant);
  activeTenant.current = tenant;
  const epoch = useRef(0);
  const authenticatedUser = useRef('');
  const [authGeneration, setAuthGeneration] = useState(0);
  const drafts = useMemo(() => new DraftBook(tenant), [host, tenant, authGeneration, data?.user.id]);
  const chatCache = useMemo(
    () => createChatViewCache<ChatSessionRead, PreparedText>(),
    [host, tenant, authGeneration, data?.user.id],
  );
  const draftScope = useRef(drafts);
  draftScope.current = drafts;
  const [discardAction, setDiscardAction] = useState<(() => void) | null>(null);
  const hasUnsaved = useSyncExternalStore(drafts.subscribe, drafts.hasUnsaved);
  useEffect(() => () => drafts.clear(), [drafts]);
  useEffect(() => () => chatCache.clear(), [chatCache]);
  const whatsNew = useWhatsNew(host, data?.user.id, Boolean(gateway) && !demo);
  // Desktop's "แจ้งปัญหา / เสนอแนะ" goes to the administrators' intake; it shows only when the Gateway has one.
  useEffect(() => {
    if (!gateway || !data?.user.id) return;
    let live = true;
    host
      .call<{ available: boolean; host?: string }>('feedback.state', {})
      .then((state) => live && setIntake(state.available ? state.host || '' : ''))
      .catch(() => live && setIntake(''));
    return () => {
      live = false;
    };
  }, [host, data?.user.id]);
  // The first-time setup wizard and tour show once per account, on any browser or phone.
  useEffect(() => {
    if (!gateway || demo || !data?.user.id) return;
    let live = true;
    Promise.all([
      host.call<{ tour: number | null }>('onboarding.state', {}).catch(() => ({ tour: null })),
      host.call<{ setup: number | null }>('onboarding.setup.state', {}).catch(() => ({ setup: null })),
    ]).then(([tourState, setupState]) => {
      if (!live) return;
      setTourSeen(typeof tourState.tour === 'number' ? tourState.tour : null);
      setSetupSeen(typeof setupState.setup === 'number' ? setupState.setup : null);
    });
    return () => {
      live = false;
    };
  }, [host, demo, data?.user.id]);
  useEffect(() => {
    if (typeof setupSeen !== 'number' || setupSeen >= SETUP_VERSION || page !== 'chat' || session) return;
    setSetupSeen(SETUP_VERSION);
    setMobile(false);
    setSetupOpen(true);
  }, [setupSeen, page, session]);
  useEffect(() => {
    // Opens by itself only after setup wizard is done (or not needed), on the start screen.
    if (setupOpen || (typeof setupSeen === 'number' && setupSeen < SETUP_VERSION) || setupSeen === undefined)
      return;
    if (typeof tourSeen !== 'number' || tourSeen >= TOUR_VERSION || page !== 'chat' || session) return;
    setTourSeen(TOUR_VERSION);
    setMobile(false);
    setTour(true);
  }, [setupOpen, setupSeen, tourSeen, page, session]);
  useEffect(() => {
    if (!hasUnsaved) return;
    const protect = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [hasUnsaved]);
  const protectDrafts = (action: () => void) => {
    if (drafts.hasUnsaved()) setDiscardAction(() => action);
    else action();
  };
  /** A different account (or none) clears everything the previous one had open. */
  const applyIdentity = useCallback((next: string) => {
    if (next !== authenticatedUser.current) {
      authenticatedUser.current = next;
      epoch.current++;
      draftScope.current.clear();
      setDiscardAction(null);
      setAuthGeneration((v) => v + 1);
      setLoading(true);
      setData(null);
      setOnlinePeople(undefined);
      setSession(null);
      setAiSource('organization');
      setEffort(undefined);
      setTenant('');
      setWorkspaceId('');
      setDialog(null);
      setError(null);
      setTour(false);
      setTourSeen(undefined);
      setNotes(null);
      setSetupOpen(false);
      setSetupSeen(undefined);
    }
    setSignedIn(Boolean(next));
  }, []);
  useEffect(() => {
    if (demo || !gateway) return;
    // Cloud Workspace: the Gateway keeps a sliding 15-day HttpOnly cookie session across tabs and reloads.
    let active = true;
    const checkSession = () =>
      fetchGatewaySession(gateway.baseUrl)
        .then((me) => {
          if (!active) return;
          applyIdentity(me?.userId ?? '');
        })
        .catch((err) => {
          if (!active) return;
          applyIdentity('');
          setError(err);
        })
        .finally(() => {
          if (active) setAuthReady(true);
        });
    void checkSession();
    // Back from Google's consent screen (the Gateway's callback redirects here with the result).
    if (authEntry.pathname === '/settings' && authEntry.searchParams.has('google')) {
      const result = authEntry.searchParams.get('google') || '';
      navigate('/settings', true);
      if (result !== 'connected')
        setError(new ApiError(/^[A-Z_]{3,60}$/.test(result) ? result : 'GOOGLE_LOGIN_FAILED'));
    }
    const onCredential = (event: Event) => {
      if (event instanceof CustomEvent && typeof event.detail === 'string') {
        applyIdentity(event.detail);
        setAuthReady(true);
      } else {
        void checkSession();
      }
    };
    window.addEventListener(CREDENTIAL_EVENT, onCredential);
    return () => {
      active = false;
      window.removeEventListener(CREDENTIAL_EVENT, onCredential);
    };
  }, [demo, applyIdentity, authEntry]);
  useEffect(() => {
    if (demo) {
      setSignedIn(true);
      setAuthReady(true);
      return;
    }
    if (!configured() || gateway) return;
    let active = true;
    let initializing = true;
    let validation = 0;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const db = supabase();
    const validate = async () => {
      const current = ++validation;
      try {
        const id = await verifiedIdentity(db);
        if (active && current === validation) applyIdentity(id);
      } catch (e) {
        if (active && current === validation) {
          applyIdentity('');
          setError(e);
        }
      } finally {
        if (active && current === validation) setAuthReady(true);
      }
    };
    const initialize = async () => {
      try {
        if (authEntry.pathname === '/settings' && authEntry.searchParams.has('google')) {
          const result = authEntry.searchParams.get('google') || '';
          navigate('/settings', true);
          if (result !== 'connected')
            throw new ApiError(/^[A-Z_]{3,60}$/.test(result) ? result : 'GOOGLE_LOGIN_FAILED');
        }
        if (authEntry.pathname === '/auth/callback') {
          const params = authEntry.searchParams;
          const code = params.get('code');
          if (params.has('error') || !code) throw new ApiError('GOOGLE_LOGIN_FAILED');
          await exchangeCodeOnce(db, code);
          if (active) {
            const destination = returnPath(sessionStorage.getItem(returnPathKey));
            sessionStorage.removeItem(returnPathKey);
            navigate(destination, true);
          }
        }
        if (active) await validate();
      } catch (e) {
        if (active) {
          applyIdentity('');
          sessionStorage.removeItem(returnPathKey);
          navigate('/login', true);
          setError(e);
        }
      } finally {
        initializing = false;
        if (active) setAuthReady(true);
      }
    };
    void initialize();
    const {
      data: { subscription },
    } = db.auth.onAuthStateChange((event, s) => {
      if (!active || event === 'INITIAL_SESSION') return;
      if (!s) {
        validation++;
        applyIdentity('');
        setAuthReady(true);
      } else if (!initializing) {
        if (s.user.id !== authenticatedUser.current) applyIdentity('');
        setAuthReady(false);
        // Supabase callbacks run under an Auth lock. Validate after releasing it.
        const timer = setTimeout(() => {
          timers.delete(timer);
          void validate();
        }, 0);
        timers.add(timer);
      }
    });
    return () => {
      active = false;
      for (const timer of timers) clearTimeout(timer);
      subscription.unsubscribe();
    };
  }, [demo, authEntry]);
  useEffect(() => {
    if (!authReady) return;
    if (!signedIn && pathname !== '/login') navigate(loginPath(pathname), true);
    else if (signedIn && pathname === '/login')
      navigate(returnPath(new URLSearchParams(location.search).get('next')), true);
    else if (signedIn && !pageAvailable(page)) navigate('/', true);
  }, [authReady, signedIn, pathname, route, page]);
  const snapshotRequest = useRef(0);
  const snapshotApplied = useRef(0);
  const refresh = useCallback(async () => {
    const current = epoch.current;
    const request = ++snapshotRequest.current;
    const snapshot = await loadSnapshot(host);
    if (current !== epoch.current || request < snapshotApplied.current) return;
    snapshotApplied.current = request;
    setData(snapshot);
    setTenant((t) => (snapshot.tenants.some((x) => x.id === t) ? t : snapshot.tenants[0]?.id || ''));
  }, [host]);
  useEffect(() => {
    if (!signedIn || !authReady) return;
    setLoading(true);
    void refresh()
      .catch(setError)
      .finally(() => setLoading(false));
  }, [signedIn, authReady, refresh, authGeneration]);
  // Refresh the organization's online list while this tab is visible, including when returning to it.
  useEffect(() => {
    if (!gateway || demo || !signedIn || !authReady) return;
    let active = true;
    let pending = false;
    const current = epoch.current;
    const ping = async () => {
      if (document.hidden || pending) return;
      pending = true;
      try {
        const result = await host.call<{ people?: PresenceMember[] }>('cloud.presence');
        if (active && epoch.current === current) setOnlinePeople(result.people);
      } catch {
        if (active && epoch.current === current) setOnlinePeople(undefined);
      } finally {
        pending = false;
      }
    };
    let refreshing = false;
    const stop = onForeground(() => {
      void ping();
      if (refreshing) return;
      refreshing = true;
      void refresh()
        .catch(() => undefined)
        .finally(() => (refreshing = false));
    });
    void ping();
    const onSwMessage = (event: MessageEvent) => {
      if (!event.data || typeof event.data !== 'object' || event.data.type !== 'step-notification-open')
        return;
      if (event.data.url === '/settings' && page !== 'settings') changePage('settings');
      void refresh()
        .then(() =>
          setError((prev: unknown) =>
            prev instanceof ApiError && (prev.code === 'NETWORK_ERROR' || prev.code === 'SERVER_ERROR')
              ? null
              : prev,
          ),
        )
        .catch(() => undefined);
    };
    if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', onSwMessage);
    const timer = setInterval(ping, 60_000);
    return () => {
      active = false;
      clearInterval(timer);
      if ('serviceWorker' in navigator) navigator.serviceWorker.removeEventListener('message', onSwMessage);
      stop();
    };
  }, [host, demo, signedIn, authReady, authGeneration, refresh, page]);
  const ownRole = data?.memberships.find((m) => m.tenant_id === tenant)?.role;
  const isCloudAdmin = Boolean(
    gateway && !demo && signedIn && authReady && (ownRole === 'owner' || ownRole === 'admin'),
  );
  useEffect(() => {
    if (!isCloudAdmin) {
      setPendingSkillProposals(0);
      return;
    }
    let active = true;
    const current = epoch.current;
    const poll = async () => {
      if (document.hidden) return;
      try {
        const result = await host.call<{ count: number }>('adminSkills.pendingCount');
        if (active && epoch.current === current) setPendingSkillProposals(Number(result.count) || 0);
      } catch {
        /* A missing or unreachable count leaves the last known badge alone. */
      }
    };
    const stop = onForeground(() => void poll());
    void poll();
    const timer = setInterval(poll, 60_000);
    return () => {
      active = false;
      clearInterval(timer);
      stop();
    };
  }, [host, isCloudAdmin, tenant, authGeneration]);
  useEffect(() => {
    const on = () => setOnline(true),
      off = () => setOnline(false),
      ready = () => setUpdate(true);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    window.addEventListener('step-update-ready', ready);
    let active = true;
    if (import.meta.env.PROD && 'serviceWorker' in navigator)
      void navigator.serviceWorker
        .getRegistration()
        .then((registration) => {
          if (active && registration?.waiting && navigator.serviceWorker.controller) ready();
        })
        .catch(() => undefined);
    return () => {
      active = false;
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
      window.removeEventListener('step-update-ready', ready);
    };
  }, []);
  useEffect(() => {
    setPrepared(null);
    setSession(null);
    setSkill(null);
    setWorkspaceId('');
    setNavHistory(createHistoryState({ page: 'chat', sessionId: null }));
    if (tenant) setError(null);
  }, [tenant]);
  const workspaces = data?.workspaces.filter((w) => w.tenant_id === tenant) || [];
  const workspace = workspaces.find((w) => w.id === workspaceId) || null;
  const sessionsForNav = useMemo(
    () =>
      data?.sessions.filter(
        (s) => s.tenant_id === tenant && (!workspace || s.workspace_id === workspace.id),
      ) || [],
    [data?.sessions, tenant, workspace],
  );
  const currentSessionId = session?.id ?? null;
  useEffect(() => {
    if (!signedIn || !data) return;
    const entry: NavEntry = { page, sessionId: currentSessionId };
    if (navRestoreTarget.current && sameNavEntry(navRestoreTarget.current, entry)) {
      navRestoreTarget.current = null;
      return;
    }
    setNavHistory((prev) => pushNavEntry(prev, entry));
  }, [signedIn, data, page, currentSessionId]);
  const applyNav = useCallback(
    (nextState: NavHistoryState) => {
      const target = currentNavEntry(nextState);
      if (!target) return;
      navRestoreTarget.current = target;
      setNavHistory(nextState);
      setMobile(false);
      setSession(target.sessionId ? sessionsForNav.find((s) => s.id === target.sessionId) || null : null);
      navigate(pagePaths[target.page] + (demo ? '?demo=1' : ''), true);
    },
    [sessionsForNav, demo],
  );
  const canBack = canStepBack(navHistory);
  const canForward = canStepForward(navHistory);
  const goBack = useCallback(() => {
    if (!canBack) return;
    applyNav(stepNavBack(navHistory));
  }, [canBack, navHistory, applyNav]);
  const goForward = useCallback(() => {
    if (!canForward) return;
    applyNav(stepNavForward(navHistory));
  }, [canForward, navHistory, applyNav]);
  const changePage = (p: Page) => {
    setMobile(false);
    navigate(pagePaths[p] + (demo ? '?demo=1' : ''));
  };
  const fail = useCallback((e: unknown) => setError(e), []);
  const [documentRequest, setDocumentRequest] = useState<string | null>(null);
  const clearDocumentRequest = useCallback(() => setDocumentRequest(null), []);
  // Finished or skipped both count as seen; a failed save only means the tour may show once more.
  const closeTour = useCallback(() => {
    setTour(false);
    if (gateway && !demo) void host.call('onboarding.seen', { tour: TOUR_VERSION }).catch(() => undefined);
  }, [host, demo]);
  // Replaying starts from the start screen, where every step has its target.
  const startTour = () => {
    setPalette(false);
    setSession(null);
    setSkill(null);
    changePage('chat');
    setTour(true);
  };
  const openSetupWizard = () => {
    setPalette(false);
    setTour(false);
    setSession(null);
    setSkill(null);
    changePage('chat');
    setSetupOpen(true);
  };
  const completeSetupWizard = useCallback(
    (action: 'done' | 'tour' | 'skip') => {
      setSetupOpen(false);
      setSetupSeen(SETUP_VERSION);
      if (gateway && !demo) {
        void host.call('onboarding.setup.seen', { setup: SETUP_VERSION }).catch(() => undefined);
        if (action === 'done' || action === 'skip') {
          setTourSeen(TOUR_VERSION);
          void host.call('onboarding.seen', { tour: TOUR_VERSION }).catch(() => undefined);
        }
      }
      if (action === 'tour') {
        setPalette(false);
        setSession(null);
        setSkill(null);
        changePage('chat');
        setTour(true);
      }
    },
    [host, demo],
  );
  const account = gateway && !demo && signedIn && data ? data.user.id + ':' + authGeneration : undefined;
  const assistant = useActiveAssistant(host, account, fail);
  const mobileGuide = useStaffGuide(account ?? '');
  useEffect(() => {
    setAssistantOpen(false);
    consumeAssistantDraft();
  }, [account, consumeAssistantDraft]);
  useEffect(() => {
    if (!signedIn || !data) return;
    return prefetchCommonPages();
  }, [signedIn, data]);
  // Only what needs the person now (urgent or prepared for review), so the number means "open me".
  const assistantCount = needsYou(assistant.state, assistant.answer.answering?.id);
  const mascotActivity = useMascotActivityMood({
    assistantState: assistant.state,
    assistantBusy: assistant.busy,
    sessions: data?.sessions,
  });
  const assistantShortcut = assistant.state ? (
    <AssistantShortcut
      count={assistantCount}
      activity={mascotActivity}
      onOpen={() => {
        setMobile(false);
        setAssistantOpen(true);
      }}
    />
  ) : null;
  const useSkill = (selected: Skill) => {
    if (selected.metadata.personal === true) return;
    if (selected.skill_key === 'receipt-audit') changePage('receipt');
    else {
      setSkill(selected);
      setSession(null);
      changePage('chat');
    }
  };
  const prepareWork = async (
    work: PreparedWork,
    options: Pick<
      PreparedText,
      'submit' | 'documents' | 'aiSource' | 'images' | 'workflow' | 'attachments'
    > = {},
  ) => {
    const selected = data?.skills.find(
      (s) =>
        (!s.tenant_id || s.tenant_id === tenant) &&
        s.skill_key === work.skillKey &&
        !s.metadata.developerOnly &&
        !s.metadata.webUnsupported,
    );
    if (work.skillKey && !selected && !host.demo) throw new ApiError('HARNESS_INCOMPLETE');
    const current = epoch.current;
    let created = await host.call<Conversation>('session.create', {
      tenant,
      workspace: gateway && !host.demo ? (workspace?.id ?? null) : null,
      visibility: 'private',
      title: work.title,
    });
    if (work.draft)
      created = await host.call<Conversation>('session.draft', {
        tenant,
        id: created.id,
        version: created.version,
        draft: work.draft,
      });
    if (current !== epoch.current || activeTenant.current !== tenant) return;
    await refresh();
    if (current !== epoch.current || activeTenant.current !== tenant) return;
    setWorkspaceId(created.workspace_id ?? '');
    setSession(created);
    setSkill(selected || null);
    setPrepared({
      sessionId: created.id,
      text: work.message,
      documentTool: work.documentTool,
      ...(work.documentVariant ? { documentVariant: work.documentVariant } : {}),
      ...(work.documentInvitation ? { documentInvitation: work.documentInvitation } : {}),
      ...options,
    });
    changePage('chat');
  };
  const newTask = () => {
    if (workspace) setDialog('conversation');
    else {
      setSession(null);
      setSkill(null);
      changePage('chat');
    }
  };
  useEffect(() => {
    if (!signedIn || !data) return;
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.isComposing || e.repeat) return;
      const k = e.key.toLowerCase();
      if (k === 'k' && !e.altKey) {
        e.preventDefault();
        setPalette((v) => !v);
      } else if (k === 'n' && e.altKey) {
        e.preventDefault();
        newTask();
      } else if (k === 'm' && e.shiftKey) {
        e.preventDefault();
        changePage('memory');
      } else if (k === 'b' && e.shiftKey && pageAvailable('schedules')) {
        e.preventDefault();
        changePage('schedules');
      } else if (k === ',') {
        e.preventDefault();
        changePage('settings');
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [signedIn, data, demo, workspace]);

  const endSession = async () => {
    setSignedIn(false);
    epoch.current++;
    drafts.clear();
    chatCache.clear();
    setDiscardAction(null);
    setLoading(true);
    setData(null);
    setSession(null);
    setAiSource('organization');
    setEffort(undefined);
    setError(null);
    setPrepared(null);
    setPalette(false);
    setNotes(null);
    if (gateway) signOutOfGoogle();
    await host.signOut().catch(() => {});
    setSignedIn(false);
    setDemo(false);
    sessionStorage.removeItem(returnPathKey);
    navigate('/login', true);
  };
  const logout = () => protectDrafts(() => void endSession());
  const switchAccount = () =>
    protectDrafts(() => {
      setSwitchingAccount(true);
      void (async () => {
        try {
          await endSession();
          await host.signIn();
        } catch (e) {
          setError(e);
        } finally {
          setSwitchingAccount(false);
        }
      })();
    });
  const applyUpdate = async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    if (registration?.waiting) {
      navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
      registration.waiting.postMessage('activate-update');
    } else location.reload();
  };
  const updateApp = () => protectDrafts(() => void applyUpdate());
  const toggleSidebar = () => {
    sidebarChoice.save(!fullSidebar);
    setFullSidebar(!fullSidebar);
  };

  const opening = switchingAccount || !authReady || (signedIn && loading && !data);
  const splash = useRef<HTMLElement>(null);
  const origin = useRef<DOMRect | null>(null);
  useLayoutEffect(() => {
    if (opening) {
      origin.current = splash.current?.querySelector('.brand-symbol')?.getBoundingClientRect() ?? null;
      return;
    }
    const from = origin.current;
    origin.current = null;
    if (!from || !isNarrow || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const logo = document.querySelector<HTMLElement>('.mobile-welcome .brand-symbol');
    if (!logo?.animate) return;
    const to = logo.getBoundingClientRect();
    if (!to.height) return;
    // Both marks are centred horizontally. Animate only the first hand-off, never a new chat or refresh.
    const dy = from.top + from.height / 2 - to.top - to.height / 2;
    const easing = 'cubic-bezier(.22,.8,.24,1)';
    logo.animate(
      [
        { transform: 'translateY(' + dy + 'px) scale(' + from.height / to.height + ')' },
        { transform: 'none' },
      ],
      { duration: 520, easing },
    );
    for (const part of document.querySelectorAll(
      '.titlebar, .mobile-welcome .welcome, .staff-meeting-label, .composer, .mobile-dock',
    )) {
      part.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 360,
        delay: 110,
        fill: 'backwards',
        easing,
      });
    }
  }, [opening, isNarrow]);
  if (opening)
    return (
      <main className="workspace-splash" ref={splash}>
        <div role="status">
          <BrandSymbol />
          <span className="sr-only">{switchingAccount ? 'กำลังเปลี่ยนบัญชี' : 'กำลังเปิดพื้นที่ทำงาน'}</span>
        </div>
      </main>
    );
  if (!signedIn)
    return (
      <main className="login">
        <div className="login-card">
          <BrandSymbol />
          <h1>
            พื้นที่ทำงานของคุณ
            <br />
            <em>พร้อม AI ที่เข้าใจงาน</em>
          </h1>
          <p>
            เก็บงาน เอกสาร และความจำไว้ด้วยกัน
            <br />
            เลือกแชร์กับทีมได้เมื่อคุณพร้อม
          </p>
          {Boolean(error) && <ErrorNotice error={error} onDismiss={() => setError(null)} />}
          {gateway ? (
            <GoogleSignIn clientId={gateway.clientId} baseUrl={gateway.baseUrl} onError={setError} />
          ) : configured() ? (
            <button className="primary login-button" onClick={() => void host.signIn().catch(setError)}>
              ลงชื่อเข้าใช้ด้วย Google
            </button>
          ) : (
            <div className="setup-note">
              <ShieldCheck size={20} />
              <p>
                ระบบยังไม่เปิดให้เข้าใช้งานจริง
                <br />
                ผู้ดูแลกำลังเตรียมการเชื่อมต่อบัญชีองค์กร
              </p>
            </div>
          )}
          <button
            className="text-button"
            onClick={() => {
              setDemo(true);
              setSignedIn(true);
              setError(null);
              navigate('/?demo=1');
            }}
          >
            ดูตัวอย่างหน้าจอ
          </button>
          <small>สำหรับบัญชีที่ได้รับเชิญจาก STeP เท่านั้น</small>
        </div>
        <div className="login-art">
          <Art scene="teamwork" />
          <ul className="welcome-trust">
            <li>
              <Brain size={16} />
              <span>
                <strong>จำสิ่งที่ช่วยให้ทำงานง่ายขึ้น</strong>
                ความจำส่วนตัว แก้ไขและลบได้
              </span>
            </li>
            <li>
              <FolderOpen size={16} />
              <span>
                <strong>เอกสารอยู่เป็นที่ หาได้เมื่อใช้</strong>
                อัปโหลดเอง หรือเลือกจาก Google Drive
              </span>
            </li>
            <li>
              <ShieldCheck size={16} />
              <span>
                <strong>คุณเลือกเองว่าจะแชร์อะไร</strong>
                workspace ส่วนตัว พร้อมชวนทีมมาทำงาน
              </span>
            </li>
          </ul>
        </div>
      </main>
    );
  if (!data?.tenants.length)
    return (
      <main className="login login-wait">
        <div className="login-card">
          <BrandSymbol />
          <h1>บัญชีนี้ยังไม่ได้รับเชิญ</h1>
          <p>{data?.user.email || 'ขอให้ผู้ดูแลเพิ่มบัญชี Google ของคุณในรายชื่อพนักงาน'}</p>
          {Boolean(error) && <ErrorNotice error={error} onDismiss={() => setError(null)} />}
          <button className="primary" onClick={() => void refresh().catch(setError)}>
            ตรวจอีกครั้ง
          </button>
          <button onClick={switchAccount}>เปลี่ยนบัญชี</button>
        </div>
      </main>
    );
  const props: ViewProps = { host, data, tenant, workspace, refresh, fail };
  const assistantScope = { user: data.user.id, tenant, workspace: workspace?.id ?? null };
  const sessions = data.sessions.filter(
    (s) => s.tenant_id === tenant && (!workspace || s.workspace_id === workspace.id),
  );
  const own = data.memberships.find((m) => m.tenant_id === tenant && m.user_id === data.user.id);
  const memberProfile = data.profiles?.find((p) => p.tenant_id === tenant);
  const shownName = memberProfile?.display_name || data.user.name || 'บัญชีของฉัน';
  const profile = {
    initial: (memberProfile?.display_name || data.user.name || data.user.email || 'S')
      .slice(0, 1)
      .toUpperCase(),
    avatar: memberProfile?.avatar || '',
    picture: memberProfile?.avatar_image,
    name: shownName,
    // As on Desktop: the assistant and team once the employee has set them, otherwise the organization and role.
    detail: memberProfile
      ? 'ผู้ช่วย ' +
        assistantName(memberProfile) +
        (memberProfile.team ? ' ทีม ' + memberProfile.team.toUpperCase() : '')
      : [
          data.tenants.find((t) => t.id === tenant)?.name,
          own?.role === 'owner' ? 'เจ้าขององค์กร' : own?.role === 'admin' ? 'ผู้ดูแลองค์กร' : 'พนักงาน',
        ]
          .filter(Boolean)
          .join(' '),
  };
  const zoomItems = [
    { id: 'zoom-in', label: 'ขยายตัวอักษร', hint: mod + '=', run: zoom.in },
    { id: 'zoom-out', label: 'ย่อตัวอักษร', hint: mod + '-', run: zoom.out },
    { id: 'zoom-reset', label: 'ขนาดปกติ', hint: mod + '0', run: zoom.reset },
  ];
  // Desktop's task-row actions. Pin and rename keep the task where it is; deleting asks first, as on Desktop.
  const taskActions = {
    pin: (s: Conversation) =>
      void host
        .call('session.pin', { tenant, id: s.id, pinned: !s.pinned })
        .then(() => refresh())
        .catch(setError),
    rename: (s: Conversation, title: string) =>
      void host
        .call('session.rename', { tenant, id: s.id, title })
        .then(async () => {
          await refresh();
          if (session?.id === s.id) setSession({ ...session, title });
        })
        .catch(setError),
    remove: (s: Conversation) => setRemoving(s),
  };
  const skillCount = data.skills.filter(
    (s) => (!s.tenant_id || s.tenant_id === tenant) && !s.metadata.developerOnly,
  ).length;
  const rail = !fullSidebar && !isNarrow;
  const phoneTask = isNarrow && page === 'chat' && Boolean(session);
  const menu: MenuGroup[] = [
    {
      label: 'งาน',
      items: [
        // The phone bar has these as arrows, except in a task, where the title takes their place.
        ...(phoneTask && canBack ? [{ id: 'back', label: 'ย้อนกลับ', run: goBack }] : []),
        ...(phoneTask && canForward ? [{ id: 'forward', label: 'ไปข้างหน้า', run: goForward }] : []),
        { id: 'new', label: 'เริ่มงานใหม่', hint: mod + 'Alt+N', run: newTask },
        { id: 'palette', label: 'ค้นหางานและคำสั่ง', hint: mod + 'K', run: () => setPalette(true) },
        { id: 'receipt', label: 'ผู้ช่วยเบิกจ่าย', run: () => changePage('receipt') },
      ],
    },
    {
      label: 'มุมมอง',
      theme: true,
      items: isNarrow
        ? zoomItems
        : [{ id: 'left', label: fullSidebar ? 'ย่อแถบงาน' : 'ขยายแถบงาน', run: toggleSidebar }, ...zoomItems],
    },
    {
      label: 'เครื่องมือ',
      items: tools
        .filter((t) => t.id !== 'receipt')
        .map((t) => ({
          id: t.id,
          label: t.label,
          hint: t.id === 'memory' ? mod + 'Shift+M' : t.id === 'schedules' ? mod + 'Shift+B' : undefined,
          run: () => changePage(t.id),
        })),
    },
    {
      label: 'ช่วยเหลือ',
      items: [
        ...(pageAvailable('settings')
          ? [
              {
                id: 'settings',
                label: 'การตั้งค่า',
                hint: mod + ',',
                badge: pendingSkillProposals > 0 ? pendingSkillProposals : undefined,
                run: () => changePage('settings'),
              },
            ]
          : []),
        { id: 'help', label: 'คู่มือและความสามารถ', run: () => changePage('help') },
        ...(intake ? [{ id: 'feedback', label: 'แจ้งปัญหา / เสนอแนะ', run: () => setReport({}) }] : []),
        { id: 'logout', label: 'ออกจากระบบ', run: () => void logout(), danger: true },
      ],
    },
  ];
  const shellContent = (
    <div className="shell">
      <TitleBar
        compact={isNarrow}
        groups={menu}
        theme={theme}
        onTheme={setTheme}
        sidebarOpen={fullSidebar}
        onSidebar={toggleSidebar}
        onMobileMenu={() => setMobile(true)}
        onPalette={() => setPalette(true)}
        canBack={canBack}
        canForward={canForward}
        onBack={goBack}
        onForward={goForward}
        onTaskSlot={phoneTask ? setTaskSlot : undefined}
        onFeedback={intake ? () => setReport({}) : undefined}
        onWhatsNew={whatsNew.open}
        whatsNewUnseen={whatsNew.unseen}
        adminBadgeCount={pendingSkillProposals}
        presence={gateway && !demo ? { people: onlinePeople } : undefined}
        workspaces={workspaces}
        workspaceId={workspaceId}
        onWorkspace={(id) => {
          setWorkspaceId(id);
          setSession(null);
        }}
        onCreateWorkspace={() => setDialog('workspace')}
        // A Cloud Workspace is private in this release (ADR 0001 §1.2); sharing comes later by explicit ACL.
        onShare={!gateway && workspace?.created_by === data.user.id ? () => setDialog('share') : undefined}
      />
      <div className="app">
        {mobile && (
          <button
            className="sidebar-scrim"
            tabIndex={-1}
            aria-hidden="true"
            onClick={() => setMobile(false)}
          />
        )}
        {rail ? (
          <SidebarRail
            page={page}
            profile={profile}
            onPage={changePage}
            onNew={newTask}
            onPalette={() => setPalette(true)}
            onExpand={toggleSidebar}
            assistantShortcut={assistantShortcut}
            settingsBadge={pendingSkillProposals}
          />
        ) : (
          <Sidebar
            page={page}
            sessions={sessions}
            currentSession={session?.id}
            team={memberProfile?.team}
            skillCount={skillCount}
            profile={profile}
            update={update}
            mobileOpen={mobile}
            docked={isNarrow ? ['receipt'] : []}
            onCloseMobile={() => setMobile(false)}
            onPage={changePage}
            onSession={(s) => {
              setSession(s);
              changePage('chat');
            }}
            onTask={gateway ? taskActions : undefined}
            onNew={newTask}
            onUpdate={() => setDialog('update')}
            assistantShortcut={assistantShortcut}
            settingsBadge={pendingSkillProposals}
          />
        )}
        <main className="main-pane">
          <div className={'page ' + (page === 'chat' ? 'chat-page' : '')}>
            <Suspense fallback={<Skeleton lines={4} />}>
              {page === 'chat' && (
                <Chat
                  compact={isNarrow}
                  {...props}
                  key={tenant + workspaceId}
                  session={session}
                  setSession={setSession}
                  skill={skill}
                  clearSkill={() => setSkill(null)}
                  newSession={() => setDialog('conversation')}
                  prepared={prepared}
                  aiSource={aiSource}
                  onAiSourceChange={setAiSource}
                  effort={effort}
                  onEffortChange={setEffort}
                  consumePrepared={consumePrepared}
                  assistantDraft={assistantDraft?.scope === drafts ? assistantDraft.text : undefined}
                  consumeAssistantDraft={consumeAssistantDraft}
                  homeAssistant={{
                    activity: mascotActivity,
                    brief:
                      assistant.state?.enabled &&
                      assistant.state.automations?.some(
                        (a) => a.id === 'morning-brief' && a.enabled && a.available,
                      )
                        ? assistant.state.brief
                        : null,
                    fullBrief:
                      assistant.state?.enabled &&
                      assistant.state.automations?.some(
                        (a) => a.id === 'morning-brief' && a.enabled && a.available,
                      )
                        ? assistant.state.brief
                        : null,
                    inQuietHours: assistant.state?.inQuietHours,
                    cards: assistant.state?.suggestions,
                    read: (id) => host.call('assistant.meeting', { id }),
                  }}
                  tasks={sessions}
                  assistantHome={
                    <AssistantHomeStrip
                      count={assistantCount}
                      state={assistant.state}
                      activity={mascotActivity}
                      onOpen={() => (assistant.state ? setAssistantOpen(true) : mobileGuide.open())}
                    />
                  }
                  onPrepare={prepareWork}
                  artifactSlot={artifactSlot}
                  taskSlot={phoneTask ? taskSlot : undefined}
                  drafts={drafts}
                  viewCache={chatCache}
                  onSkill={setSkill}
                  onOpenPage={changePage}
                  onOpenNotes={openNotes}
                  notesOpen={notes !== null}
                  onMicBusy={setChatMicBusy}
                  onReport={intake ? setReport : undefined}
                />
              )}
              {page === 'documents' && (
                <Documents
                  {...props}
                  openFileName={documentRequest}
                  onOpenedFile={clearDocumentRequest}
                  onUseInChat={(text) =>
                    void prepareWork({ title: 'งานจากไฟล์ใน workspace', draft: '', message: text })
                  }
                />
              )}
              {page === 'memory' && <Memories {...props} />}
              {page === 'receipt' && <ReceiptView {...props} />}
              {page === 'schedules' && (
                <Schedules
                  {...props}
                  onOpen={(s) => {
                    setSession(s);
                    changePage('chat');
                  }}
                />
              )}
              {page === 'settings' && (
                <SettingsView
                  {...props}
                  key={tenant}
                  initialTab={settingsTab}
                  onBack={() => changePage('chat')}
                  theme={theme}
                  onTheme={setTheme}
                  onLogout={() => void logout()}
                  onTour={gateway && !demo ? startTour : undefined}
                  onSetupWizard={gateway && !demo ? openSetupWizard : undefined}
                  pendingSkillProposals={pendingSkillProposals}
                  onPendingSkillProposals={setPendingSkillProposals}
                  onTenantChange={(id) => {
                    if (id === tenant) return;
                    protectDrafts(() => {
                      epoch.current++;
                      drafts.clear();
                      chatCache.clear();
                      setSession(null);
                      setSettingsTab('profile');
                      setTenant(id);
                    });
                  }}
                />
              )}
              {page === 'skills' && <SkillsHub {...props} onUse={useSkill} />}
              {page === 'document-tools' && (
                <DocumentTools
                  {...props}
                  onPrepare={(work: PreparedWork, options) => prepareWork(work, options)}
                />
              )}
              {page === 'media' && (
                <MediaStudio
                  {...props}
                  workspaceId={workspace?.id}
                  onPrepare={(work: PreparedWork) => prepareWork(work)}
                  onOpenFile={(name) => {
                    setDocumentRequest(name);
                    changePage('documents');
                  }}
                />
              )}
              {page === 'history' && (
                <History
                  {...props}
                  key={tenant + workspaceId + historyQuery}
                  initialQuery={historyQuery}
                  onOpen={(s) => {
                    setSession(s);
                    changePage('chat');
                  }}
                />
              )}
              {page === 'artifacts' && (
                <Artifacts
                  {...props}
                  onOpenTask={(s) => {
                    setSession(s);
                    changePage('chat');
                  }}
                  onUseInChat={(text) =>
                    void prepareWork({ title: 'งานจากผลงานเดิม', draft: '', message: text })
                  }
                />
              )}
              {page === 'help' && <Help onOpen={(p) => changePage(p as Page)} />}
            </Suspense>
          </div>
          <footer className="statusbar" aria-label="สถานะ">
            <span className="status-item" role="status">
              <span className={'status-dot ' + (online ? 'ok' : 'off')} aria-hidden="true" />
              {/* Online needs no words: the dot says it. Offline is the one state worth reading. */}
              {online ? (
                <span className="sr-only">เชื่อมต่อแล้ว</span>
              ) : (
                'ออฟไลน์ เชื่อมต่ออินเทอร์เน็ตเพื่อเปิดข้อมูลและเริ่มงาน'
              )}
            </span>
            <StatusTimer />
            {demo && <span className="badge demo">ตัวอย่าง ไม่ใช่ข้อมูลจริง</span>}
          </footer>
        </main>
        <div ref={setArtifactSlot} className="artifact-slot" />
      </div>
      {mobileGuide.panel}
      {notes && (
        <NoteSheet
          key={JSON.stringify([tenant, data.user.id])}
          host={host}
          owner={data.user.id}
          view={notes}
          onView={setNotes}
          micBusy={chatMicBusy}
          overComposer={page === 'chat'}
        />
      )}
      {assistantOpen && assistant.state && (
        <Modal title="ผู้ช่วยของฉัน" className="assistant-modal" onClose={() => setAssistantOpen(false)}>
          <ActiveAssistantCard
            onHelp={
              isNarrow
                ? () => {
                    setAssistantOpen(false);
                    mobileGuide.open();
                  }
                : undefined
            }
            work={{
              scope: JSON.stringify(assistantScope),
              tasks: ownTasks(sessions, assistantScope),
              notes: ownNotes(data.memories, assistantScope),
              openTask: (id) => {
                const chosen = sessions.find((s) => s.id === id);
                if (!chosen) return;
                setAssistantOpen(false);
                setSession(chosen);
                changePage('chat');
              },
            }}
            readMeeting={(id) => host.call('assistant.meeting', { id })}
            state={assistant.state}
            busy={assistant.busy}
            activity={mascotActivity}
            update={assistant.update}
            act={assistant.act}
            mail={assistant.mail}
            answer={assistant.answer}
            onRun={(prompt, title) => {
              setAssistantOpen(false);
              changePage('chat');
              void prepareWork(
                { title: title || 'ข้อเสนอจากผู้ช่วย', draft: '', message: prompt },
                { submit: true },
              ).catch(fail);
            }}
            onDraft={(text) => {
              setAssistantOpen(false);
              if (page === 'chat' && !session) setAssistantDraft({ text, scope: drafts });
              else void prepareWork({ title: 'ข้อเสนอจากผู้ช่วย', draft: '', message: text }).catch(fail);
            }}
          />
        </Modal>
      )}
      {Boolean(error) && (
        <div className="toast-region">
          <ErrorNotice
            error={error}
            onDismiss={() => setError(null)}
            onAction={(code) => {
              setError(null);
              if (code === 'UNAUTHENTICATED') {
                void endSession();
                return;
              }
              if (code === 'GOOGLE_PRIVATE_CONTEXT') {
                changePage('chat');
                setDialog('conversation');
                return;
              }
              if (code === 'SERVER_ERROR' || /NETWORK/.test(code)) {
                void refresh().catch(setError);
                return;
              }
              if (/AI|GOOGLE|HARNESS|SERVER|MEMBER_LIMIT/.test(code)) {
                setSettingsTab(
                  code === 'AI_QUOTA'
                    ? 'usage'
                    : code.startsWith('GOOGLE_')
                      ? 'google'
                      : code === 'MEMBER_LIMIT'
                        ? 'team'
                        : 'ai',
                );
                changePage('settings');
              } else if (/STORAGE|DOCUMENT|FILE_INVALID|UPLOAD_PENDING/.test(code)) changePage('documents');
              else if (code === 'MEMORY_LIMIT') changePage('memory');
              else if (code === 'ACCESS_DENIED') {
                setSession(null);
                changePage('chat');
              } else if (/NETWORK/.test(code)) void refresh().catch(setError);
            }}
          />
        </div>
      )}
      {report && (
        <ReportDialog
          host={host}
          tenant={tenant}
          ask={report}
          intake={intake}
          userName={memberProfile?.display_name || data.user.name || ''}
          team={memberProfile?.team || ''}
          googleClientId={gateway?.clientId}
          gatewayBaseUrl={gateway?.baseUrl}
          onClose={() => setReport(null)}
        />
      )}
      {removing && (
        <Modal title="ลบงานนี้?" onClose={() => setRemoving(null)}>
          <p>“{removing.title}” พร้อมบทสนทนาและร่างจะถูกลบออกจาก Workspace และกู้คืนไม่ได้</p>
          <footer>
            <button onClick={() => setRemoving(null)}>ยกเลิก</button>
            <button
              className="danger"
              onClick={() => {
                const target = removing;
                setRemoving(null);
                void host
                  .call('session.delete', { tenant, id: target.id })
                  .then(async () => {
                    drafts.forget(target.id);
                    if (session?.id === target.id) setSession(null);
                    await refresh();
                  })
                  .catch(setError);
              }}
            >
              ลบงาน
            </button>
          </footer>
        </Modal>
      )}
      {discardAction && (
        <Modal title="มีร่างที่ยังไม่บันทึก" onClose={() => setDiscardAction(null)}>
          <p>
            ร่างที่ยังไม่บันทึกจะหายเมื่อออกจากบัญชี เปลี่ยนองค์กร หรือเปิดแอปใหม่
            กลับไปบันทึกก่อนดำเนินการต่อได้
          </p>
          <footer>
            <button onClick={() => setDiscardAction(null)}>กลับไปทำงาน</button>
            <button
              className="danger"
              onClick={() => {
                const action = discardAction;
                setDiscardAction(null);
                drafts.clear();
                action();
              }}
            >
              ทิ้งร่างและดำเนินการต่อ
            </button>
          </footer>
        </Modal>
      )}
      {setupOpen && data && (
        <SetupWizard
          host={host}
          data={data}
          tenant={tenant}
          theme={theme}
          onTheme={setTheme}
          refresh={refresh}
          fail={fail}
          onComplete={completeSetupWizard}
        />
      )}
      {gateway && !demo && data && (
        <AnnouncementPopup
          host={host}
          held={
            setupOpen ||
            tour ||
            setupSeen === undefined ||
            tourSeen === undefined ||
            (typeof setupSeen === 'number' && setupSeen < SETUP_VERSION) ||
            (typeof tourSeen === 'number' && tourSeen < TOUR_VERSION)
          }
        />
      )}
      {whatsNew.dialog}
      {tour && (
        <Tour
          context={{
            receipt: pageAvailable('receipt'),
            feedback: Boolean(intake),
            touch: coarsePointer.matches,
          }}
          onClose={closeTour}
        />
      )}
      {palette && (
        <CommandPalette
          data={data}
          tenant={tenant}
          sessions={sessions}
          host={host}
          workspaceId={workspace?.id}
          onClose={() => setPalette(false)}
          onNew={newTask}
          onTheme={setTheme}
          onTour={gateway && !demo ? startTour : undefined}
          onWhatsNew={whatsNew.open}
          onOpenDocument={(doc) => setKnowledgeDoc(doc)}
          onAskPrompt={(prompt) => {
            void prepareWork({ title: 'ค้นข้อมูล STeP', draft: '', message: prompt }).catch(fail);
          }}
          onSearchAll={(query) => {
            setHistoryQuery(query);
            changePage('history');
            setPalette(false);
          }}
          onPage={(p) => {
            changePage(p as Page);
            setPalette(false);
          }}
          onSkill={(s) => {
            useSkill(s);
            setPalette(false);
          }}
          onSession={(s) => {
            setSession(s);
            changePage('chat');
            setPalette(false);
          }}
        />
      )}
      {knowledgeDoc && (
        <Modal title={knowledgeDoc.title} onClose={() => setKnowledgeDoc(null)}>
          <div className="knowledge-preview-body">
            <pre>{knowledgeDoc.body}</pre>
          </div>
          <footer>
            <button onClick={() => setKnowledgeDoc(null)}>ปิด</button>
            <button
              className="primary"
              onClick={() => {
                const doc = knowledgeDoc;
                setKnowledgeDoc(null);
                void prepareWork({
                  title: doc.title,
                  draft: '',
                  message: `ช่วยสรุปและตอบคำถามจากเอกสารองค์กรเรื่อง “${doc.title}”`,
                }).catch(fail);
              }}
            >
              ถามผู้ช่วยต่อจากเอกสารนี้
            </button>
          </footer>
        </Modal>
      )}
      {/* On a phone the sidebar's update card is behind ☰, and a Home Screen app can run an old version for days. */}
      {isNarrow && update && dialog !== 'update' && (
        <button type="button" className="mobile-update" onClick={() => setDialog('update')}>
          <RefreshCw size={15} aria-hidden="true" />
          มีแอปรุ่นใหม่ แตะเพื่ออัปเดต
        </button>
      )}
      {dialog === 'update' && (
        <Modal title="อัปเดตแอป" onClose={() => setDialog(null)}>
          <p>บันทึกร่างที่แก้ไขก่อนอัปเดต แอปจะเปิดใหม่ งานที่เริ่มแล้วจะยังอยู่ในระบบ</p>
          <footer>
            <button onClick={() => setDialog(null)}>ภายหลัง</button>
            <button className="primary" onClick={() => void updateApp()}>
              <Check size={16} />
              อัปเดตตอนนี้
            </button>
          </footer>
        </Modal>
      )}
      {dialog === 'workspace' && (
        <Modal title="สร้าง workspace" onClose={() => setDialog(null)}>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              try {
                const w = await host.call<Workspace>('workspace.create', {
                  tenant,
                  name: form.get('name'),
                  description: form.get('description'),
                });
                await refresh();
                setWorkspaceId(w.id);
                setSession(null);
                setDialog(null);
              } catch (err) {
                fail(err);
              }
            }}
          >
            <p className="muted">เริ่มเป็นพื้นที่ส่วนตัว คุณเลือกเชิญทีมได้ภายหลัง</p>
            <label>
              ชื่อ workspace
              <input name="name" required maxLength={100} placeholder="เช่น เตรียมงานประชุม" autoFocus />
            </label>
            <label>
              รายละเอียด
              <textarea
                name="description"
                maxLength={1000}
                rows={3}
                placeholder="เช่น รวมเอกสารและร่างงานสำหรับการประชุมประจำเดือน (เว้นไว้ได้)"
              />
            </label>
            <footer>
              <button type="button" onClick={() => setDialog(null)}>
                ยกเลิก
              </button>
              <button className="primary">สร้าง workspace</button>
            </footer>
          </form>
        </Modal>
      )}
      {dialog === 'share' && workspace && (
        <Modal title={'เชิญทีมเข้า ' + workspace.name} onClose={() => setDialog(null)}>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              try {
                await host.call('workspace.share', {
                  tenant,
                  id: workspace.id,
                  email: form.get('email'),
                  role: form.get('role'),
                });
                setDialog(null);
              } catch (err) {
                fail(err);
              }
            }}
          >
            <p className="muted">
              สมาชิกจะเห็นเฉพาะข้อมูลที่เลือก “แชร์ใน workspace” ความจำและบทสนทนาส่วนตัวยังเป็นของคุณ
            </p>
            <label>
              อีเมลพนักงานที่เป็นสมาชิก STeP แล้ว
              <input name="email" type="email" placeholder="ชื่อ@step.cmu.ac.th" required autoFocus />
            </label>
            <label>
              สิทธิ์
              <select name="role">
                <option value="editor">แก้ไขข้อมูลที่แชร์ได้</option>
                <option value="viewer">อ่านข้อมูลที่แชร์ได้</option>
              </select>
            </label>
            <footer>
              <button type="button" onClick={() => setDialog(null)}>
                ยกเลิก
              </button>
              <button className="primary">เพิ่มสมาชิก</button>
            </footer>
          </form>
        </Modal>
      )}
      {dialog === 'conversation' && (
        <Modal title="เริ่มงานใหม่" onClose={() => setDialog(null)}>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              try {
                const s = await host.call<Conversation>('session.create', {
                  tenant,
                  workspace: workspace?.id || null,
                  visibility: form.get('visibility'),
                });
                await refresh();
                setSession(s);
                setDialog(null);
                changePage('chat');
              } catch (err) {
                fail(err);
              }
            }}
          >
            <p className="muted">เลือกคนที่เห็นบทสนทนานี้ก่อนเริ่ม พื้นที่ส่วนตัวจะใช้ความจำของคุณได้</p>
            <label className="radio-row">
              <input type="radio" name="visibility" value="private" defaultChecked />
              ส่วนตัว (คุณเห็นคนเดียว)
            </label>
            {workspace && (
              <label className="radio-row">
                <input type="radio" name="visibility" value="workspace" />
                แชร์กับสมาชิกใน {workspace.name}
              </label>
            )}
            <footer>
              <button type="button" onClick={() => setDialog(null)}>
                ยกเลิก
              </button>
              <button className="primary">เริ่มงาน</button>
            </footer>
          </form>
        </Modal>
      )}
      <Snowfall />
    </div>
  );
  return <MascotTeam.Provider value={mascotTeamId(memberProfile?.team)}>{shellContent}</MascotTeam.Provider>;
}
