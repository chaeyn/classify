import { useT, type T } from "../../i18n";
import * as DocumentPicker from "expo-document-picker";
import * as Haptics from "expo-haptics";
import * as ImagePicker from "expo-image-picker";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { goBack } from "../../components/FloatingHeader";
import {
  ArrowRightLeft,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  File as FileIcon,
  Image as ImageIcon,
  ListOrdered,
  Mic,
  Paperclip,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Square,
  Upload,
  X,
} from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Dimensions,
  FlatList,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  type TextInputInstance,
} from "react-native";
import { LoadingLabel } from "../../components/Loading";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BotAvatar } from "../../avatar/BotAvatar";
import { ActionSheet, type Sheet } from "../../components/ActionSheet";
import { ChatRequests } from "../../components/ChatRequests";
import { ChatWorkers } from "../../components/ChatWorkers";
import { ConnectionBanner } from "../../components/ConnectionBanner";
import { useElicitationBoard } from "../../components/ElicitationDock";
import { FailedReplyRow } from "../../components/FailedReplyRow";
import { Glass } from "../../components/Glass";
import { useWorkerNow } from "../../components/WorkerList";
import { IconButton } from "../../components/IconButton";
import { MessageQueueSheet } from "../../components/MessageQueueSheet";
import { MessageSearch } from "../../components/MessageSearch";
import {
  DraftRow,
  MessageRow,
  StepGroup,
  TimeSeparator,
  WorkingRow,
} from "../../components/MessageRow";
import { Text } from "../../components/Text";
import { radius, useTheme } from "../../components/theme";
import { ReactionPicker } from "../../components/Reactions";
import { VoiceCallBar } from "../../components/VoiceCallBar";
import { VoiceCallCard } from "../../components/VoiceCallCard";
import { VoiceCallRecapCard } from "../../components/VoiceCallRecap";
import { VoiceCallStartButton } from "../../components/VoiceCallStartButton";
import {
  featureMissingText,
  MESSAGE_ATTACHMENTS_MAX,
  type Approval,
  type Bot,
  type ChoiceOption,
  type Message,
  type QueuedItem,
  type Turn,
} from "../../protocol";
import {
  editableMessage,
  errorCode,
  errorMessage,
  failedReply,
  queueCounts,
  retryableTurnId,
  suggestionAfter,
  type ComposerPick as Pick,
  type FailedReply,
  type MessageSearchHit,
  type QueueAction,
} from "../../lib/chatExtras";
import { useReplySuggestion } from "../../lib/replySuggestion";
import {
  composerDrafts,
  editMessage,
  loadMessage,
  loadOlder,
  markRead,
  newId,
  openChat,
  queueAction,
  rerouteTeamPost,
  retryTurn,
  sendMessage,
  stopTurn,
  toggleMessageReaction,
  uploadFile,
  useClassify,
  type ChatState,
  type LocalFile,
} from "../../lib/store";
import { useViewing } from "../../lib/push";
import { elicitationConversationIds } from "../../lib/elicitations";
import { mergeTeamThread, teamMemberIds } from "../../lib/teams";
import { rerouteCandidates } from "../../lib/teamPost";
import { handoffComposerPresent } from "../../lib/teamOps";
import { RequestError } from "../../lib/client";
import { useReadAloud } from "../../lib/useReadAloud";
import { useVoiceCall } from "../../lib/voiceCallRuntime";
import {
  dedupeVoiceCallRecaps,
  voiceCallRecapOfMessage,
  voiceCallRecapTeamOf,
  type VoiceCallRecap,
  type VoiceCallRecapTeam,
} from "../../lib/voiceCall";
import { useServer, useServerFeature } from "../../lib/server";
import { useVoiceInput } from "../../lib/useVoiceInput";
import { useVoiceLocale } from "../../lib/voiceLanguageRuntime";
import { voiceLocaleShortLabel } from "../../lib/voiceSettings";
import { isLiveWorker, workerListSupported, workersForChat } from "../../lib/workers";
import {
  beginVoiceDraft,
  cleanupVoiceForSend,
  commitVoiceDraft,
  previewVoiceDraft,
  restoreVoiceDraft,
  type VoiceDraft,
} from "../../lib/voiceDraft";

type Row =
  | { key: string; kind: "message"; message: Message; speaker?: Bot }
  | { key: string; kind: "steps"; steps: Message[] }
  | { key: string; kind: "time"; at: string }
  | { key: string; kind: "draft"; text: string; speaker?: Bot }
  | { key: string; kind: "working"; label: string; speaker?: Bot }
  | { key: string; kind: "requests"; approvals: Approval[] }
  | { key: string; kind: "workers" }
  | { key: string; kind: "recap"; recap: VoiceCallRecap };

function hidesRoutingRow(message: Message): boolean {
  return message.kind === "event" && message.teamRouting?.op === "learn";
}

type HeldChat = {
  seq: number;
  draft: ChatState["draft"];
  turns: ChatState["turns"];
};

type Hold = {
  chats: Record<string, HeldChat>;
  approvals: ReadonlySet<string>;
};

const GAP_MS = 30 * 60 * 1000;
const BOTTOM_PX = 4;
const EMPTY_QUEUE: readonly QueuedItem[] = [];
const EMPTY_TURNS: Readonly<Record<string, Turn>> = {};

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function mapError(error: unknown, method: string, tr: T): string {
  const code = errorCode(error);
  if (code === "unknown_method" || code === "outdated") {
    return featureMissingText({ side: "server", feature: method });
  }
  if (code === "offline") return tr("client.notConnected");
  return errorMessage(error);
}

function queueMethod(action: QueueAction): string {
  switch (action.kind) {
    case "edit":
      return "conversation.queue.edit";
    case "remove":
      return "conversation.queue.remove";
    case "move":
      return "conversation.queue.move";
    case "send-now":
      return "conversation.queue.sendNow";
  }
}

function queueErrorText(error: unknown, action: QueueAction, tr: T): string {
  const code = errorCode(error);
  if (code === "conflict") return tr("composer.queue.conflict");
  if (code === "not_found") return tr("composer.queue.notFound");
  return mapError(error, queueMethod(action), tr);
}

function retryErrorText(error: unknown, tr: T): string {
  if (errorCode(error) === "conflict") return tr("chat.retry.conflict");
  return mapError(error, "conversation.retry", tr);
}

function editErrorText(error: unknown, tr: T): string {
  const code = errorCode(error);
  if (code === "conflict") return tr("chat.edit.conflict");
  if (code === "not_found") return tr("chat.edit.notFound");
  return mapError(error, "conversation.edit", tr);
}

function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    const sub = Keyboard.addListener("keyboardWillChangeFrame", (e) => {
      Keyboard.scheduleLayoutAnimation(e);
      setHeight(
        Math.max(0, Dimensions.get("window").height - e.endCoordinates.screenY),
      );
    });
    return () => sub.remove();
  }, []);
  return height;
}

function tap() {
  if (Platform.OS !== "web")
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
}

export default function Chat() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <ChatThread key={id} id={id} />;
}

function ChatThread({ id }: { id: string }) {
  const t = useTheme();
  const { t: tr } = useT();
  const insets = useSafeAreaInsets();
  const conversation = useClassify((s) => s.conversations[id]);
  const bots = useClassify((s) => s.bots);
  const approvals = useClassify((s) => s.approvals);
  const chats = useClassify((s) => s.chats);
  const reactions = useClassify((s) => s.reactions);
  const chat = chats[id];
  const queue = chat?.queue ?? EMPTY_QUEUE;
  const voiceCall = useVoiceCall();
  const voiceCallRecaps = voiceCall.recaps[id];
  const connected = useClassify((s) => s.connection?.kind === "connected");
  const bot = conversation ? bots[conversation.bot] : undefined;
  const isTeam = conversation?.kind === "team";
  const seats = conversation?.seats;
  const recapTeam = useMemo<VoiceCallRecapTeam | undefined>(
    () => voiceCallRecapTeamOf(conversation, (botId) => bots[botId]?.name),
    [conversation, bots],
  );
  const [text, setText] = useState(() => composerDrafts.get(id)?.text ?? "");
  const [error, setError] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [editing, setEditing] = useState<{
    id: string;
    previousText: string;
    previousPicks: Pick[];
  } | null>(null);
  const [hiddenSuggestion, setHiddenSuggestion] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<{
    id: string;
    query: string;
    pending: boolean;
  } | null>(null);
  const visibleIds = useRef(new Set<string>());
  const noteVisible = useCallback(({ viewableItems }: { viewableItems: { item: Row }[] }) => {
    visibleIds.current = new Set(
      viewableItems.flatMap(({ item }) => item.kind === "message" ? [item.message.id] : []),
    );
  }, []);
  const input = useRef<TextInputInstance>(null);
  const selection = useRef<{ start: number; end: number } | null>(null);
  const voiceDraft = useRef<VoiceDraft | null>(null);
  const dictationLocale = useVoiceLocale();
  const voice = useVoiceInput((transcript) => {
    const draft = voiceDraft.current;
    voiceDraft.current = null;
    setText((current) => {
      const base = draft ?? beginVoiceDraft(current, selection.current);
      const next = commitVoiceDraft(base, transcript);
      selection.current = next.selection;
      return next.text;
    });
    requestAnimationFrame(() => input.current?.focus());
  });
  const voicePhase = voice.state.phase;
  const clearVoiceForSend = () => {
    const cleanup = cleanupVoiceForSend(voicePhase, voiceDraft.current);
    voiceDraft.current = cleanup.draft;
    if (cleanup.cancel) voice.cancel();
  };
  const voicePartial =
    voicePhase === "recording" || voicePhase === "transcribing"
      ? voice.state.partial
      : undefined;
  useEffect(() => {
    if (voicePhase === "idle") {
      const draft = voiceDraft.current;
      if (!draft) return;
      voiceDraft.current = null;
      const next = restoreVoiceDraft(draft);
      selection.current = next.selection;
      setText(next.text);
      return;
    }
    if (voiceDraft.current === null) {
      voiceDraft.current = beginVoiceDraft(text, selection.current);
    }
  }, [voicePhase, text]);
  useEffect(() => {
    const draft = voiceDraft.current;
    if (!draft || voicePartial === undefined) return;
    const next = previewVoiceDraft(draft, voicePartial);
    selection.current = next.selection;
    setText(next.text);
  }, [voicePartial]);
  const speech = useServerFeature("voice.tts.open");
  const rerouteFeature = useServerFeature("team.reroute");
  const classifying = useClassify((s) => s.classifying);
  const workers = useClassify((s) => s.workers);
  const workersSupported = useClassify((s) => workerListSupported(s.features));
  const workerNotice = useClassify((s) => s.workerNotice);
  const workersNow = useWorkerNow(
    workersSupported === true &&
      workerNotice === null &&
      Object.values(workers).some(isLiveWorker),
  );
  const searchFeature = useServerFeature("message.search");
  const suggestFeature = useServerFeature("conversation.suggestReply");
  const retryFeature = useServerFeature("conversation.retry");
  const editFeature = useServerFeature("conversation.edit");
  const queueFeature = useServerFeature("conversation.queue.list");
  const settings = useServer("settings.get", {});
  const readAloud = useReadAloud(id);
  const [composerHeight, setComposerHeight] = useState(72);
  const [picks, setPicks] = useState<Pick[]>(() => composerDrafts.get(id)?.picks ?? []);
  useEffect(() => {
    if (!editing) composerDrafts.save(id, text, picks);
  }, [id, text, picks, editing]);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const keyboard = useKeyboardHeight();
  const thread = useRef<FlatList<Row>>(null);
  const following = useRef(true);
  const dragging = useRef(false);
  const [hold, setHold] = useState<Hold | null>(null);
  const follow = (on: boolean) => {
    if (following.current === on) return;
    following.current = on;
    if (on || !conversation) {
      setHold(null);
      return;
    }
    const ids = isTeam
      ? [id, ...(seats ?? []).map((seat) => seat.conversation)]
      : [id];
    const snapshot: Record<string, HeldChat> = {};
    for (const conversationId of ids) {
      const current = chats[conversationId];
      if (!current) continue;
      snapshot[conversationId] = {
        seq: Math.max(0, ...Object.values(current.messages).map((m) => m.seq)),
        draft: current.draft,
        turns: current.turns,
      };
    }
    setHold({ chats: snapshot, approvals: new Set(Object.keys(approvals)) });
  };

  useViewing(id);
  useEffect(() => {
    void openChat(id);
  }, [id]);
  useEffect(() => {
    if (!isTeam) return;
    for (const seat of seats ?? []) void openChat(seat.conversation);
  }, [id, isTeam, seats]);
  useEffect(() => {
    void markRead(id);
  }, [id, conversation?.lastSeq]);

  const conversationIds = useMemo(
    () => elicitationConversationIds(id, conversation),
    [id, conversation],
  );
  const elicitationBoard = useElicitationBoard(conversationIds);

  const rows = useMemo<Row[]>(() => {
    const botOf = (conversationId: string): Bot | undefined => {
      if (!isTeam || !conversation) return undefined;
      if (conversationId === id) return bots[conversation.bot];
      const seat = (seats ?? []).find(
        (item) => item.conversation === conversationId,
      );
      return seat ? bots[seat.bot] : undefined;
    };
    const entries: { message: Message; speakerId: string | null }[] = [];
    if (isTeam) {
      if (!conversation) return [];
      const teamChat = chats[id];
      const memberMessages: Record<string, Message[]> = {};
      for (const seat of seats ?? []) {
        const seatChat = chats[seat.conversation];
        if (seatChat) memberMessages[seat.bot] = Object.values(seatChat.messages);
      }
      const teamMessages: Message[] = teamChat
        ? Object.values(teamChat.messages)
        : [];
      const merged = mergeTeamThread({
        team: conversation,
        bots,
        teamMessages,
        memberMessages,
      });
      for (const entry of merged) {
        if (hidesRoutingRow(entry.message)) continue;
        const held = hold?.chats[entry.message.conversation];
        if (held && entry.message.seq > held.seq) continue;
        entries.push({ message: entry.message, speakerId: entry.speakerId });
      }
    } else {
      const current = chats[id];
      if (!current) return [];
      const held = hold?.chats[id];
      const ordered = Object.values(current.messages)
        .filter(
          (m) =>
            !m.replaced &&
            (!held || m.seq <= held.seq) &&
            !hidesRoutingRow(m),
        )
        .sort((a, b) => a.seq - b.seq);
      for (const message of ordered)
        entries.push({ message, speakerId: null });
    }
    const list: Row[] = [];
    const storedRecaps: VoiceCallRecap[] = [];
    let last = 0;
    let lastSpeaker: string | undefined;
    for (const { message: m, speakerId } of entries) {
      const at = Date.parse(m.createdAt);
      if (at - last > GAP_MS) {
        list.push({ key: `t-${m.id}`, kind: "time", at: m.createdAt });
        lastSpeaker = undefined;
      }
      last = at;
      const recap = voiceCallRecapOfMessage(m);
      if (recap) {
        storedRecaps.push(recap);
        lastSpeaker = undefined;
        list.push({ key: m.id, kind: "recap", recap });
        continue;
      }
      if (m.kind === "step") {
        const prev = list[list.length - 1];
        if (prev?.kind === "steps") prev.steps.push(m);
        else list.push({ key: `s-${m.id}`, kind: "steps", steps: [m] });
        continue;
      }
      const speaker =
        m.kind === "assistant" && speakerId ? bots[speakerId] : undefined;
      const showSpeaker =
        speaker && speaker.id !== lastSpeaker ? speaker : undefined;
      if (m.kind === "assistant") lastSpeaker = speaker?.id;
      if (m.kind === "user") lastSpeaker = undefined;
      list.push({
        key: m.id,
        kind: "message",
        message: m,
        speaker: showSpeaker,
      });
    }
    const chatIds = isTeam
      ? [id, ...(seats ?? []).map((seat) => seat.conversation)]
      : [id];
    for (const conversationId of chatIds) {
      const current = chats[conversationId];
      if (!current) continue;
      const held = hold?.chats[conversationId];
      const draft: ChatState["draft"] = hold ? (held?.draft ?? null) : current.draft;
      const turns: ChatState["turns"] = hold ? (held?.turns ?? {}) : current.turns;
      const speaker = botOf(conversationId);
      const stored = draft && current.messages[draft.message];
      if (draft && !(stored && (!held || stored.seq <= held.seq))) {
        list.push({
          key: `d-${draft.turn}`,
          kind: "draft",
          text: draft.text,
          speaker,
        });
      }
      const active = Object.values(turns)
        .filter((turn) => turn.state === "running" || turn.state === "queued")
        .sort((a, b) =>
          a.state === b.state
            ? b.startedAt.localeCompare(a.startedAt)
            : a.state === "running"
              ? -1
              : 1,
        )[0];
      if (
        active &&
        draft?.turn !== active.id &&
        !Object.values(current.messages).some(
          (m) =>
            m.turn === active.id &&
            (m.kind === "assistant" || m.kind === "step"),
        )
      ) {
        list.push({
          key: `w-${active.id}`,
          kind: "working",
          label: active.status ?? tr("chat.thinking"),
          speaker,
        });
      }
    }
    if (isTeam && conversation) {
      const members = new Set(teamMemberIds(conversation));
      const workingSpeakers = new Set<string>();
      for (const row of list)
        if (row.kind === "working" && row.speaker)
          workingSpeakers.add(row.speaker.id);
      for (const entry of Object.values(classifying)) {
        if (entry.conversation !== id || !members.has(entry.bot)) continue;
        if (workingSpeakers.has(entry.bot)) continue;
        const speaker = bots[entry.bot];
        if (!speaker) continue;
        workingSpeakers.add(entry.bot);
        list.push({
          key: `c-${entry.post}-${entry.bot}`,
          kind: "working",
          label: tr("chat.classifying"),
          speaker,
        });
      }
    }
    const pending = Object.values(approvals).filter(
      (approval) =>
        approval.state === "pending" &&
        approval.conversation !== null &&
        conversationIds.includes(approval.conversation) &&
        (!hold || hold.approvals.has(approval.id)),
    );
    if (pending.length || (conversation && elicitationBoard.visible)) {
      list.push({ key: "requests", kind: "requests", approvals: pending });
    }
    if (
      conversation &&
      workersSupported === true &&
      workerNotice === null &&
      workersForChat(Object.values(workers), conversation, workersNow).length > 0
    ) {
      list.push({ key: "workers", kind: "workers" });
    }
    if (voiceCallRecaps) {
      for (const [index, recap] of dedupeVoiceCallRecaps(
        voiceCallRecaps,
        storedRecaps,
      ).entries()) {
        list.push({ key: `recap-${recap.callId}-${index}`, kind: "recap", recap });
      }
    }
    return list.reverse();
  }, [
    chats,
    conversation,
    approvals,
    hold,
    id,
    isTeam,
    seats,
    bots,
    classifying,
    tr,
    conversationIds,
    elicitationBoard.visible,
    workers,
    workersSupported,
    workerNotice,
    workersNow,
    voiceCallRecaps,
  ]);

  useEffect(() => {
    if (following.current && !highlight?.pending)
      thread.current?.scrollToOffset({ offset: 0, animated: false });
  }, [rows, keyboard, highlight?.pending]);

  const running = useMemo(() => {
    const ids =
      isTeam && conversation
        ? [id, ...(seats ?? []).map((seat) => seat.conversation)]
        : [id];
    return ids.some((conversationId) =>
      Object.values(chats[conversationId]?.turns ?? {}).some(
        (turn) => turn.state === "running",
      ),
    );
  }, [chats, conversation, id, isTeam, seats]);

  const threadTurns = useMemo<Readonly<Record<string, Turn>>>(() => {
    if (!isTeam) return chats[id]?.turns ?? EMPTY_TURNS;
    const merged: Record<string, Turn> = {};
    for (const conversationId of [id, ...(seats ?? []).map((seat) => seat.conversation)]) {
      const turns = chats[conversationId]?.turns;
      if (turns) Object.assign(merged, turns);
    }
    return merged;
  }, [chats, id, isTeam, seats]);

  const visibleMessages = useMemo<Message[]>(() => {
    const ordered: Message[] = [];
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index];
      if (!row) continue;
      if (row.kind === "message") ordered.push(row.message);
      else if (row.kind === "steps") ordered.push(...row.steps);
    }
    return ordered;
  }, [rows]);

  const pendingApproval = useMemo(() => {
    const seatIds = new Set((seats ?? []).map((seat) => seat.conversation));
    return Object.values(approvals).some(
      (approval) =>
        approval.state === "pending" &&
        (approval.conversation === id ||
          (isTeam && approval.conversation !== null && seatIds.has(approval.conversation))),
    );
  }, [approvals, id, isTeam, seats]);

  const afterSeq = useMemo(
    () => suggestionAfter(visibleMessages, threadTurns, running),
    [visibleMessages, threadTurns, running],
  );

  const editable = useMemo(() => {
    if (isTeam) return null;
    const current = chats[id];
    return current ? editableMessage(Object.values(current.messages), running) : null;
  }, [chats, id, isTeam, running]);

  const retryId = useMemo(
    () => retryableTurnId(threadTurns, running),
    [threadTurns, running],
  );

  const suggestionEnabled =
    connected &&
    suggestFeature === "ready" &&
    conversation?.replySuggest !== false &&
    settings.data !== null &&
    settings.data.replySuggest !== false &&
    !running &&
    !editing &&
    text.length === 0 &&
    picks.length === 0 &&
    !pendingApproval &&
    !searchOpen &&
    !queueOpen;

  const { suggestion: rawSuggestion, mark: markSuggestion } = useReplySuggestion({
    conversation: conversation ? id : null,
    after: afterSeq,
    enabled: suggestionEnabled,
  });
  const suggestion =
    rawSuggestion && rawSuggestion.id !== hiddenSuggestion ? rawSuggestion : null;
  const showSuggestion = suggestion !== null && suggestionEnabled;

  useEffect(() => {
    if (showSuggestion && suggestion) markSuggestion("shown", suggestion);
  }, [showSuggestion, suggestion, markSuggestion]);

  const targetIndex = highlight?.pending
    ? rows.findIndex((row) => row.kind === "message" && row.message.id === highlight.id)
    : -1;
  useEffect(() => {
    if (!highlight) return;
    if (!highlight.pending) {
      const timer = setTimeout(() => setHighlight(null), 4000);
      return () => clearTimeout(timer);
    }
    if (targetIndex < 0) return;
    let attempts = 0;
    const timer = setInterval(() => {
      if (attempts > 0 && (visibleIds.current.has(highlight.id) || attempts >= 12)) {
        clearInterval(timer);
        setHighlight((current) =>
          current?.id === highlight.id ? { ...current, pending: false } : current,
        );
        return;
      }
      attempts += 1;
      thread.current?.scrollToIndex({
        index: targetIndex,
        animated: attempts === 1,
        viewPosition: 0.4,
      });
    }, 160);
    return () => clearInterval(timer);
  }, [highlight, targetIndex]);

  const uploading = picks.some((p) => p.state === "uploading");
  const ready = picks.flatMap((p) =>
    p.state === "ready" ? [p.attachment] : [],
  );

  const attach = (files: LocalFile[]) => {
    setError(null);
    for (const file of files.slice(0, MESSAGE_ATTACHMENTS_MAX - picks.length)) {
      const key = newId("f");
      setPicks((p) => [...p, { key, name: file.name, state: "uploading" }]);
      uploadFile(file).then(
        (attachment) =>
          setPicks((p) =>
            p.map((x) =>
              x.key === key
                ? { key, name: x.name, state: "ready", attachment }
                : x,
            ),
          ),
        (e: unknown) => {
          setPicks((p) => p.filter((x) => x.key !== key));
          setError(
            tr("chat.uploadFailed", { name: file.name, reason: errorText(e) }),
          );
        },
      );
    }
  };
  const pickPhotos = async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images", "videos"],
      allowsMultipleSelection: true,
      selectionLimit: MESSAGE_ATTACHMENTS_MAX - picks.length,
      preferredAssetRepresentationMode:
        ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
    });
    if (result.canceled) return;
    attach(
      result.assets.map((a) => ({
        uri: a.uri,
        name: a.fileName ?? a.uri.split("/").pop() ?? "photo",
        type: a.mimeType ?? (a.type === "video" ? "video/mp4" : "image/jpeg"),
      })),
    );
  };
  const pickFiles = async () => {
    const result = await DocumentPicker.getDocumentAsync({
      multiple: true,
      copyToCacheDirectory: true,
    });
    if (result.canceled) return;
    attach(
      result.assets.map((a) => ({
        uri: a.uri,
        name: a.name,
        type: a.mimeType ?? "application/octet-stream",
      })),
    );
  };
  const openAttach = () => {
    tap();
    Keyboard.dismiss();
    setSheet({
      actions: [
        {
          label: tr("chat.attachPhoto"),
          icon: ImageIcon,
          onPress: () =>
            void pickPhotos().catch((e: unknown) => setError(errorText(e))),
        },
        {
          label: tr("chat.attachFile"),
          icon: FileIcon,
          onPress: () =>
            void pickFiles().catch((e: unknown) => setError(errorText(e))),
        },
      ],
    });
  };

  const send = async () => {
    const body = text.trim();
    if (editing) {
      if (!body || uploading) return;
      tap();
      setError(null);
      clearVoiceForSend();
      const target = editing;
      setEditing(null);
      setText(target.previousText);
      setPicks(target.previousPicks);
      selection.current = null;
      follow(true);
      thread.current?.scrollToOffset({ offset: 0, animated: true });
      try {
        await editMessage(id, target.id, body);
      } catch (e) {
        setEditing(target);
        setPicks([]);
        setText(body);
        setError(tr("chat.edit.failed", { error: editErrorText(e, tr) }));
      }
      return;
    }
    if ((!body && ready.length === 0) || uploading) return;
    tap();
    setError(null);
    clearVoiceForSend();
    setText("");
    selection.current = null;
    const kept = picks;
    setPicks([]);
    follow(true);
    thread.current?.scrollToOffset({ offset: 0, animated: true });
    try {
      await sendMessage(id, body, ready);
    } catch (e) {
      setText(body);
      setPicks(kept);
      setError(errorText(e));
    }
  };
  const acceptSuggestion = () => {
    if (!suggestion) return;
    tap();
    setText(suggestion.text);
    selection.current = null;
    setHiddenSuggestion(suggestion.id);
    markSuggestion("used", suggestion);
    requestAnimationFrame(() => input.current?.focus());
  };
  const dismissSuggestion = () => {
    if (!suggestion) return;
    tap();
    setHiddenSuggestion(suggestion.id);
    markSuggestion("dismissed", suggestion);
  };
  const startEdit = (message: Extract<Message, { kind: "user" }>) => {
    tap();
    setError(null);
    clearVoiceForSend();
    setEditing({ id: message.id, previousText: text, previousPicks: picks });
    setPicks([]);
    setText(message.text);
    selection.current = null;
    requestAnimationFrame(() => input.current?.focus());
  };
  const cancelEdit = () => {
    if (!editing) return;
    setEditing(null);
    setText(editing.previousText);
    setPicks(editing.previousPicks);
    selection.current = null;
  };
  const actQueue = async (action: QueueAction) => {
    tap();
    setError(null);
    try {
      await queueAction(id, action);
      if (
        (action.kind === "remove" || action.kind === "send-now") &&
        queue.length === 1
      ) {
        setQueueOpen(false);
      }
    } catch (e) {
      setError(
        tr("composer.queue.failed", { error: queueErrorText(e, action, tr) }),
      );
    }
  };
  const retry = async (reply: FailedReply, message: Message) => {
    if (!reply.turnId) return;
    tap();
    setError(null);
    follow(true);
    thread.current?.scrollToOffset({ offset: 0, animated: true });
    const target =
      threadTurns[reply.turnId]?.conversation ?? message.conversation ?? id;
    try {
      await retryTurn(target, reply.turnId);
    } catch (e) {
      setError(
        tr("chat.store.retryFailed", { error: retryErrorText(e, tr) }),
      );
    }
  };
  const openSearchHit = async (hit: MessageSearchHit, query: string) => {
    setSearchOpen(false);
    setError(null);
    try {
      const found = await loadMessage(hit.conversation, hit.message);
      if (!found) {
        setError(tr("chat.search.missing"));
        return;
      }
      follow(false);
      setHighlight({ id: hit.message, query, pending: true });
    } catch (e) {
      setError(
        tr("chat.search.failed", { error: mapError(e, "message.search", tr) }),
      );
    }
  };
  const pickChoice = async (message: Message, option: ChoiceOption) => {
    clearVoiceForSend();
    follow(true);
    thread.current?.scrollToOffset({ offset: 0, animated: true });
    await sendMessage(id, option.label, [], { replyTo: message.id });
  };
  const react = async (message: Message, emoji: string) => {
    setError(null);
    try {
      await toggleMessageReaction(message.id, emoji);
    } catch (e) {
      setError(tr("chat.reaction.serverRefused", { error: errorText(e) }));
    }
  };
  const openMessageActions = (message: Message, edit?: () => void) => {
    tap();
    Keyboard.dismiss();
    const actions: Sheet["actions"] = [];
    if (edit) actions.push({ label: tr("chat.message.edit"), icon: Pencil, onPress: edit });
    if (
      isTeam && conversation && rerouteFeature === "ready" &&
      message.kind === "user" && message.teamRoute
    ) {
      const candidates = rerouteCandidates({ team: conversation, route: message.teamRoute, bots });
      if (candidates.length) {
        actions.push({
          label: tr("chat.teamRoute.letAnswer"),
          icon: ArrowRightLeft,
          onPress: () => setSheet({
            title: tr("chat.teamRoute.letAnswer"),
            actions: candidates.map((candidate) => ({
              label: tr("chat.teamRoute.letNameAnswer", { name: candidate.name }),
              onPress: () => void reroute(message.id, candidate.id),
            })),
          }),
        });
      }
    }
    setSheet({
      header: (
        <ReactionPicker
          views={reactions[message.id] ?? []}
          onPick={(emoji) => {
            setSheet(null);
            void react(message, emoji);
          }}
        />
      ),
      actions,
    });
  };
  const reroute = async (post: string, botId: string) => {
    setError(null);
    try {
      await rerouteTeamPost(post, botId);
    } catch (e) {
      if (e instanceof RequestError && e.code === "unknown_method") {
        setError(featureMissingText({ side: "server", feature: "team.reroute" }));
      } else {
        setError(tr("chat.teamRoute.couldnt", { error: errorText(e) }));
      }
    }
  };
  const stop = async () => {
    tap();
    try {
      const ids = isTeam
        ? [id, ...(seats ?? []).map((seat) => seat.conversation)]
        : [id];
      await Promise.all(ids.map((conversationId) => stopTurn(conversationId)));
    } catch (e) {
      setError(errorText(e));
    }
  };

  const name = conversation?.title ?? bot?.name ?? "";
  const handoffPresent = handoffComposerPresent(text, picks);
  const headerTop = insets.top + 6;
  const members = (conversation?.members ?? [])
    .map((m) => bots[m.bot])
    .filter((b): b is Bot => !!b);
  const queueCount = queueCounts(queue);
  const queueTitle =
    queueCount.own > 0
      ? tr("composer.queue.count", { count: queueCount.own })
      : tr("composer.queue.waitingCount", { count: queue.length });
  const queueHint =
    queueCount.own > 0
      ? tr("composer.queue.hint")
      : tr("composer.queue.waitingHint");
  const canSend =
    connected && !uploading && (text.trim().length > 0 || ready.length > 0);
  const dockBottom = keyboard ? 10 : Math.max(insets.bottom, 10);
  const empty = chat && !chat.loading && rows.length === 0;
  const voicePlaceholder = tr(
    voice.state.phase === "starting"
      ? "chat.voice.starting"
      : voice.state.phase === "transcribing"
        ? "chat.voice.transcribing"
        : "chat.voice.listening",
  );
  const banner = error ?? voice.notice ?? readAloud.notice;
  const voiceCallBarVisible =
    voiceCall.call !== null &&
    (voiceCall.state.phase !== "idle" || voiceCall.state.failure !== null);
  const callInThisChat =
    voiceCallBarVisible && voiceCall.call?.conversation === id;
  const otherCall = voiceCallBarVisible && !callInThisChat;
  const callActive =
    voiceCall.call !== null &&
    voiceCall.state.phase !== "idle" &&
    voiceCall.state.failure === null;

  return (
    <View style={{ flex: 1, backgroundColor: t.pane }}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={{ flex: 1 }}>
        {empty && bot ? (
          <View
            style={[
              styles.empty,
              {
                paddingBottom: composerHeight + keyboard,
                paddingTop: headerTop + 50,
              },
            ]}
          >
            {isTeam && members.length ? (
              <View style={{ flexDirection: "row" }}>
                {members.slice(0, 3).map((member, index) => (
                  <View key={member.id} style={{ marginLeft: index ? -16 : 0 }}>
                    <BotAvatar botId={member.id} appearance={member.appearance} size={64} />
                  </View>
                ))}
              </View>
            ) : (
              <BotAvatar botId={bot.id} appearance={bot.appearance} size={88} />
            )}
            <Text variant="title2" weight="semibold" numberOfLines={2} style={{ textAlign: "center" }}>
              {name}
            </Text>
            <Text variant="subhead" tone="secondary" numberOfLines={2} style={{ textAlign: "center" }}>
              {isTeam && members.length
                ? members.map((member) => member.name).join(" · ")
                : tr("chat.emptyHint")}
            </Text>
          </View>
        ) : (
          <FlatList
            ref={thread}
            inverted
            style={{ marginTop: headerTop + 50, marginBottom: composerHeight + keyboard }}
            data={rows}
            keyExtractor={(r) => r.key}
            contentContainerStyle={[
              styles.thread,
              {
                paddingTop: 8,
                paddingBottom: 6,
              },
            ]}
            onViewableItemsChanged={noteVisible}
            onScrollBeginDrag={() => {
              setHighlight((current) => current?.pending ? null : current);
              dragging.current = true;
              follow(false);
            }}
            onScrollEndDrag={(e) => {
              dragging.current = false;
              follow(e.nativeEvent.contentOffset.y < BOTTOM_PX);
            }}
            onScroll={(e) => {
              if (!dragging.current && !highlight?.pending)
                follow(e.nativeEvent.contentOffset.y < BOTTOM_PX);
            }}
            scrollEventThrottle={16}
            keyboardDismissMode="interactive"
            onScrollToIndexFailed={(info) => {
              thread.current?.scrollToOffset({
                offset: info.averageItemLength * info.index,
                animated: false,
              });
            }}
            renderItem={({ item }) => {
              switch (item.kind) {
                case "message": {
                  const message = item.message;
                  const failed = failedReply(item.message, threadTurns);
                  if (failed) {
                    return (
                      <FailedReplyRow
                        reply={failed}
                        canRetry={
                          connected &&
                          retryFeature !== "missing" &&
                          failed.turnId !== null &&
                          failed.turnId === retryId
                        }
                        onRetry={() => void retry(failed, item.message)}
                      />
                    );
                  }
                  const isHighlighted = highlight?.id === item.message.id;
                  const editTarget =
                    connected &&
                    !editing &&
                    !uploading &&
                    editFeature !== "missing" &&
                    editable !== null &&
                    editable.id === item.message.id
                      ? editable
                      : null;
                  return (
                    <MessageRow
                      message={message}
                      speaker={item.speaker}
                      connected={connected}
                      onPickChoice={pickChoice}
                      readAloud={speech === "ready" ? readAloud.reader : null}
                      reactions={reactions[message.id] ?? []}
                      onToggleReaction={react}
                      onOpenActions={() => openMessageActions(
                        message,
                        editTarget ? () => startEdit(editTarget) : undefined,
                      )}
                      handoffPresent={handoffPresent}
                      highlighted={isHighlighted}
                      highlightQuery={isHighlighted ? highlight?.query : undefined}
                    />
                  );
                }
                case "steps":
                  return <StepGroup steps={item.steps} />;
                case "time":
                  return <TimeSeparator at={item.at} />;
                case "draft":
                  return <DraftRow text={item.text} speaker={item.speaker} />;
                case "working":
                  return (
                    <WorkingRow label={item.label} speaker={item.speaker} />
                  );
                case "requests":
                  return <ChatRequests approvals={item.approvals} board={elicitationBoard} />;
                case "workers":
                  return conversation ? (
                    <ChatWorkers conversation={conversation} bots={bots} />
                  ) : null;
                case "recap":
                  return <VoiceCallRecapCard recap={item.recap} team={recapTeam} />;
              }
            }}
            onEndReached={() => void loadOlder(id)}
            onEndReachedThreshold={0.3}
            ListFooterComponent={
              chat?.loading ? (
                <LoadingLabel style={{ margin: 16 }} />
              ) : undefined
            }
          />
        )}

        {callActive && (
          <VoiceCallCard
            conversationId={id}
            top={headerTop + 50}
            bottom={composerHeight + keyboard}
          />
        )}

        <View
          pointerEvents="none"
          style={[
            styles.statusShade,
            { height: insets.top, backgroundColor: t.pane },
          ]}
        />
        <View
          pointerEvents="box-none"
          style={[styles.header, { top: headerTop }]}
        >
          <IconButton
            icon={ChevronLeft}
            label={tr("common.back")}
            onPress={goBack}
          />
          {bot ? (
            <Pressable
              onPress={() => isTeam
                ? router.push({ pathname: "/team/[id]", params: { id } })
                : router.push({ pathname: "/bot/[id]", params: { id: bot.id } })
              }
              accessibilityRole="button"
              accessibilityLabel={isTeam ? tr("team.edit") : tr("bot.title")}
              style={({ pressed }) => ({
                flexShrink: 1,
                opacity: pressed ? 0.75 : 1,
              })}
            >
              <Glass interactive style={styles.titlePill}>
                {isTeam && members.length > 0 ? (
                  <View style={{ flexDirection: "row" }}>
                    {members.slice(0, 3).map((m, i) => (
                      <View key={m.id} style={{ marginLeft: i ? -8 : 0 }}>
                        <BotAvatar
                          botId={m.id}
                          appearance={m.appearance}
                          size={26}
                        />
                      </View>
                    ))}
                  </View>
                ) : (
                  <BotAvatar
                    botId={bot.id}
                    appearance={bot.appearance}
                    size={28}
                  />
                )}
                <Text
                  variant="headline"
                  weight="semibold"
                  numberOfLines={1}
                  style={{ flexShrink: 1 }}
                >
                  {name}
                </Text>
              </Glass>
            </Pressable>
          ) : (
            <View />
          )}
          {isTeam || conversation?.kind === "main" ? (
            <IconButton
              icon={Search}
              label={tr("chat.search.open")}
              onPress={() => {
                tap();
                Keyboard.dismiss();
                setSearchOpen(true);
              }}
            />
          ) : (
            <View style={{ width: 44 }} />
          )}
        </View>
        <View
          pointerEvents="box-none"
          style={[styles.banner, { top: headerTop + 50 }]}
        >
          <ConnectionBanner />
        </View>

        <View
          style={[styles.dock, { bottom: keyboard, paddingBottom: dockBottom }]}
          onLayout={(e) => setComposerHeight(e.nativeEvent.layout.height)}
          pointerEvents="box-none"
        >
          {banner && (
            <Text
              variant="footnote"
              tone="danger"
              style={{ paddingHorizontal: 8, paddingBottom: 6 }}
            >
              {banner}
            </Text>
          )}
          {editing && (
            <Glass style={styles.editStrip}>
              <Pencil size={14} color={t.textSecondary} />
              <Text
                variant="footnote"
                tone="secondary"
                numberOfLines={1}
                style={{ flex: 1 }}
              >
                {tr("chat.edit.banner")}
              </Text>
              <Pressable
                onPress={cancelEdit}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={tr("chat.edit.cancel")}
              >
                <X size={16} color={t.textSecondary} />
              </Pressable>
            </Glass>
          )}
          {queue.length > 0 && queueFeature !== "missing" && (
            <Pressable
              onPress={() => {
                tap();
                Keyboard.dismiss();
                setError(null);
                setQueueOpen(true);
              }}
              accessibilityRole="button"
              accessibilityLabel={`${tr("composer.queue.label")}, ${queueTitle}. ${queueHint}`}
              style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1 })}
            >
              <Glass interactive style={styles.queueBar}>
                <ListOrdered
                  size={16}
                  color={t.textSecondary}
                  strokeWidth={2}
                />
                <View style={{ flex: 1 }}>
                  <Text variant="footnote" weight="semibold">
                    {queueTitle}
                  </Text>
                  <Text
                    variant="caption"
                    tone="tertiary"
                    numberOfLines={1}
                  >
                    {queueHint}
                  </Text>
                </View>
                <ChevronRight size={16} color={t.textTertiary} />
              </Glass>
            </Pressable>
          )}
          {voiceCallBarVisible && (
            <VoiceCallBar conversationId={id} stacked={otherCall} />
          )}
          {!callInThisChat && showSuggestion && suggestion && (
            <Glass style={styles.suggestion}>
              <Pressable
                onPress={acceptSuggestion}
                accessibilityRole="button"
                accessibilityLabel={tr("chat.suggestion.describedAs", {
                  text: suggestion.text,
                })}
                style={({ pressed }) => [
                  styles.suggestionMain,
                  pressed && { opacity: 0.75 },
                ]}
              >
                <Sparkles size={15} color={t.textSecondary} strokeWidth={2} />
                <Text variant="subhead" numberOfLines={2} style={{ flexShrink: 1 }}>
                  {suggestion.text}
                </Text>
              </Pressable>
              <Pressable
                onPress={dismissSuggestion}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={tr("chat.suggestion.dismiss")}
                style={({ pressed }) => [
                  styles.suggestionDismiss,
                  pressed && { opacity: 0.6 },
                ]}
              >
                <X size={15} color={t.textSecondary} />
              </Pressable>
            </Glass>
          )}
          {!callInThisChat && picks.length > 0 && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.picks}
            >
              {picks.map((p) => (
                <Glass key={p.key} style={styles.pick}>
                  {p.state === "uploading" ? (
                    <Upload size={14} color={t.textSecondary} />
                  ) : (
                    <Paperclip size={14} color={t.textSecondary} />
                  )}
                  <Text
                    variant="footnote"
                    tone="secondary"
                    numberOfLines={1}
                    style={{ flexShrink: 1 }}
                  >
                    {p.name}
                  </Text>
                  <Pressable
                    onPress={() =>
                      setPicks((all) => all.filter((x) => x.key !== p.key))
                    }
                    hitSlop={8}
                    accessibilityLabel={tr("chat.attachRemove", {
                      name: p.name,
                    })}
                  >
                    <X size={14} color={t.textSecondary} />
                  </Pressable>
                </Glass>
              ))}
            </ScrollView>
          )}
          {!callInThisChat && voice.state.phase !== "idle" && (
            <Glass style={styles.voiceStrip}>
              <View
                style={[
                  styles.voiceDot,
                  {
                    backgroundColor:
                      voice.state.phase === "recording"
                        ? t.danger
                        : t.textTertiary,
                  },
                ]}
              />
              <Text
                variant="footnote"
                tone="secondary"
                numberOfLines={2}
                accessibilityLiveRegion="polite"
                style={styles.voiceStatus}
              >
                {voicePlaceholder}
              </Text>
              <Text variant="caption" tone="tertiary" numberOfLines={1}>
                {voiceLocaleShortLabel(dictationLocale, tr)}
              </Text>
              <Pressable
                onPress={voice.cancel}
                hitSlop={8}
                accessibilityLabel={tr("chat.voice.cancel")}
              >
                <X size={16} color={t.textSecondary} />
              </Pressable>
            </Glass>
          )}
          {!callInThisChat && (
          <Glass interactive style={styles.composer}>
            <Pressable
              onPress={openAttach}
              disabled={
                !connected ||
                editing !== null ||
                picks.length >= MESSAGE_ATTACHMENTS_MAX
              }
              accessibilityLabel={tr("chat.attach")}
              style={({ pressed }) => [
                styles.send,
                { opacity: pressed ? 0.6 : 1 },
              ]}
            >
              <Plus size={22} color={t.textSecondary} strokeWidth={2} />
            </Pressable>
            {(conversation?.kind === "main" || conversation?.kind === "team") && !editing && (
              <VoiceCallStartButton conversationId={id} />
            )}
            <TextInput
              ref={input}
              style={[styles.input, { color: t.text }]}
              value={text}
              onChangeText={setText}
              onSelectionChange={(event) => {
                selection.current = event.nativeEvent.selection;
              }}
              placeholder={
                connected
                  ? isTeam
                    ? tr("chat.teamPlaceholder")
                    : tr("chat.placeholder", { name: bot?.name ?? "Classify" })
                  : tr("chat.offlinePlaceholder")
              }
              placeholderTextColor={t.textSecondary}
              numberOfLines={Platform.OS === "web" ? 1 : undefined}
              multiline
            />
            {!editing && !voiceCallBarVisible && (voice.ready || voice.state.phase !== "idle") && (
              <Pressable
                onPress={
                  voice.state.phase === "recording" ? voice.stop : voice.toggle
                }
                disabled={
                  voice.state.phase === "starting" ||
                  voice.state.phase === "transcribing"
                }
                accessibilityLabel={tr(
                  voice.state.phase === "recording"
                    ? "chat.voice.stop"
                    : "chat.voice.start",
                )}
                style={({ pressed }) => [
                  styles.send,
                  { opacity: pressed ? 0.6 : 1 },
                  voice.state.phase === "recording" && {
                    backgroundColor: t.primary,
                  },
                ]}
              >
                {voice.state.phase === "recording" ? (
                  <Square size={13} color={t.onPrimary} fill={t.onPrimary} />
                ) : (
                  <Mic size={20} color={t.textSecondary} strokeWidth={2} />
                )}
              </Pressable>
            )}
            {running && !text && picks.length === 0 ? (
              <Pressable
                onPress={stop}
                accessibilityLabel={tr("chat.stop")}
                style={[styles.send, { backgroundColor: t.primary }]}
              >
                <Square size={13} color={t.onPrimary} fill={t.onPrimary} />
              </Pressable>
            ) : (
              <Pressable
                onPress={send}
                disabled={!canSend}
                accessibilityLabel={tr("chat.send")}
                style={({ pressed }) => [
                  styles.send,
                  {
                    backgroundColor: canSend ? t.primary : t.active,
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
              >
                <ArrowUp
                  size={20}
                  color={canSend ? t.onPrimary : t.textTertiary}
                  strokeWidth={2.4}
                />
              </Pressable>
            )}
          </Glass>
          )}
        </View>
      </View>
      <ActionSheet sheet={sheet} onClose={() => setSheet(null)} />
      <MessageQueueSheet
        visible={queueOpen}
        items={queue}
        names={Object.fromEntries(
          Object.values(bots).map((b) => [b.id, b.name]),
        )}
        error={error}
        onClose={() => setQueueOpen(false)}
        onAction={actQueue}
      />
      <MessageSearch
        visible={searchOpen}
        conversation={conversation ?? null}
        title={name}
        messages={visibleMessages}
        bots={bots}
        feature={searchFeature}
        connected={connected}
        onClose={() => setSearchOpen(false)}
        onOpen={(hit, query) => void openSearchHit(hit, query)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  statusShade: { position: "absolute", left: 0, right: 0, top: 0 },
  header: {
    position: "absolute",
    left: 12,
    right: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  titlePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: 44,
    borderRadius: radius.pill,
    paddingLeft: 8,
    paddingRight: 16,
    maxWidth: 240,
  },
  banner: { position: "absolute", left: 0, right: 0 },
  thread: { paddingHorizontal: 18, paddingVertical: 12 },
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 24,
  },
  dock: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 12,
    paddingTop: 6,
  },
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    borderRadius: radius.composer,
    paddingLeft: 7,
    paddingRight: 7,
    paddingVertical: 7,
    minHeight: 52,
  },
  input: {
    flex: 1,
    fontSize: 17,
    lineHeight: 22,
    maxHeight: 150,
    paddingTop: 8,
    paddingBottom: 8,
  },
  picks: { gap: 6, paddingHorizontal: 4, paddingBottom: 6 },
  editStrip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 6,
  },
  queueBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderRadius: radius.lg,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginBottom: 6,
  },
  suggestion: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: radius.xl,
    paddingLeft: 12,
    paddingRight: 6,
    paddingVertical: 8,
    marginBottom: 6,
  },
  suggestionMain: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
  },
  suggestionDismiss: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  voiceStrip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 6,
  },
  voiceDot: { width: 8, height: 8, borderRadius: 4 },
  voiceStatus: { flex: 1 },
  pick: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 32,
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    maxWidth: 220,
  },
  send: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
  },
});
