import { useT } from '../i18n';
import { ArrowRightLeft, Check, ChevronDown, ChevronRight, CircleAlert, LoaderCircle, Paperclip, Pencil } from 'lucide-react-native';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { BotAvatar } from '../avatar/BotAvatar';
import { matchParts } from '../lib/chatExtras';
import { undoTeamRule } from '../lib/store';
import { stamp } from '../lib/time';
import { featureMissingText, type Bot, type ChoiceOption, type Message } from '../protocol';
import type { ReadAloud } from '../lib/readAloud';
import type { ReactionView } from '../lib/reactions';
import { ChoiceCard } from './ChoiceCard';
import { HandoffRouteCard } from './HandoffRouteCard';
import { Markdown } from './Markdown';
import { ReactionFooter } from './Reactions';
import { ReadAloudButton } from './ReadAloudButton';
import { SelectableText } from './SelectableText';
import { Text } from './Text';
import { radius, useTheme } from './theme';

export function MessageRow({
  message,
  speaker,
  connected,
  onPickChoice,
  readAloud,
  reactions,
  onToggleReaction,
  onOpenReactions,
  onAskAnotherBot,
  handoffPresent,
  reroute,
  onEdit,
  highlighted,
  highlightQuery,
}: {
  message: Message;
  speaker?: Bot;
  connected: boolean;
  onPickChoice: (message: Message, option: ChoiceOption) => void | Promise<void>;
  readAloud?: ReadAloud | null;
  reactions?: readonly ReactionView[];
  onToggleReaction?: (message: Message, emoji: string) => void | Promise<void>;
  onOpenReactions?: (message: Message) => void;
  onAskAnotherBot?: (message: Message) => void;
  handoffPresent?: boolean;
  reroute?: { label: string; onPress: () => void };
  onEdit?: () => void;
  highlighted?: boolean;
  highlightQuery?: string;
}) {
  const t = useTheme();
  const { t: tr } = useT();
  if (message.replaced) return null;
  switch (message.kind) {
    case 'user': {
      const parts = highlightQuery ? matchParts(message.text, highlightQuery) : null;
      const marked = parts?.some((part) => part.marked) ?? false;
      return (
        <View style={styles.userWrap}>
          <View
            style={[
              styles.user,
              { backgroundColor: t.userBubble },
              highlighted && { borderWidth: 2, borderColor: t.accentBlue },
            ]}
          >
            {message.text ? (
              marked && parts ? (
                <SelectableText
                  variant="body"
                  runs={parts.map((part) => (part.marked ? { text: part.text, bold: true, color: t.accentBlue } : { text: part.text }))}
                />
              ) : (
                <SelectableText variant="body" text={message.text} />
              )
            ) : null}
            <Attachments names={message.attachments.map((a) => a.name)} first={!message.text} />
          </View>
          {reroute ? (
            <Pressable
              onPress={reroute.onPress}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={reroute.label}
              style={({ pressed }) => [
                styles.reroute,
                { backgroundColor: pressed ? t.active : t.hover },
              ]}
            >
              <ArrowRightLeft size={14} color={t.textTertiary} strokeWidth={2} />
            </Pressable>
          ) : null}
          {onEdit ? (
            <Pressable
              onPress={onEdit}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={tr('chat.message.edit')}
              style={({ pressed }) => [styles.editButton, pressed && { opacity: 0.6 }]}
            >
              <Pencil size={13} color={t.textSecondary} />
              <Text variant="footnote" tone="secondary">
                {tr('chat.message.edit')}
              </Text>
            </Pressable>
          ) : null}
          <ReactionFooter
            align="right"
            views={reactions ?? []}
            connected={connected}
            onToggle={onToggleReaction ? (emoji) => onToggleReaction(message, emoji) : undefined}
            onAdd={onOpenReactions ? () => onOpenReactions(message) : undefined}
            onAskAnotherBot={onAskAnotherBot ? () => onAskAnotherBot(message) : undefined}
          />
        </View>
      );
    }
    case 'assistant':
      return (
        <View
          style={[
            styles.bot,
            highlighted && styles.botHighlighted,
            highlighted && { borderLeftColor: t.accentBlue },
          ]}
        >
          {speaker && <Speaker bot={speaker} />}
          {message.choice ? (
            <ChoiceCard
              card={message.choice}
              connected={connected}
              onPick={(option) => onPickChoice(message, option)}
            />
          ) : message.text ? (
            <Markdown text={message.text} />
          ) : null}
          <Attachments names={message.attachments.map((a) => a.name)} />
          {readAloud && message.post !== 'progress' && message.text.trim() !== '' ? (
            <View style={styles.actions}>
              <ReadAloudButton reader={readAloud} reply={message.id} text={message.text} />
            </View>
          ) : null}
          {message.post !== 'progress' ? (
            <ReactionFooter
              views={reactions ?? []}
              connected={connected}
              onToggle={onToggleReaction ? (emoji) => onToggleReaction(message, emoji) : undefined}
              onAdd={onOpenReactions ? () => onOpenReactions(message) : undefined}
            />
          ) : null}
        </View>
      );
    case 'event':
      if (message.route)
        return <HandoffRouteCard route={message.route} present={handoffPresent ?? false} />;
      if (message.teamMemory || message.teamRouting)
        return <TeamRuleEvent message={message} />;
      return message.text ? (
        <Text variant="footnote" tone="tertiary" style={styles.event} numberOfLines={4}>
          {message.text}
        </Text>
      ) : null;
    case 'card':
    case 'connect':
      return message.text ? (
        <Text variant="footnote" tone="tertiary" style={styles.event} numberOfLines={4}>
          {message.text}
        </Text>
      ) : null;
    default:
      return null;
  }
}

type EventMessage = Extract<Message, { kind: 'event' }>;

function TeamRuleEvent({ message }: { message: EventMessage }) {
  const { t: tr } = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const memory = message.teamMemory;
  const routing = message.teamRouting;
  if (!memory && !routing) return null;
  const kind = memory ? 'memory' : 'routing';
  const undone = memory ? memory.undone : routing ? routing.undone : false;
  const undo = async () => {
    setBusy(true);
    setError(null);
    try {
      await undoTeamRule(kind, message);
    } catch (e) {
      const code = (e as { code?: unknown } | null)?.code;
      if (code === 'unknown_method') {
        setError(
          featureMissingText({
            side: 'server',
            feature: kind === 'memory' ? 'team.memory.change' : 'team.routing.change',
          }),
        );
      } else {
        const reason = e instanceof Error ? e.message : String(e);
        setError(
          tr(kind === 'memory' ? 'chat.teamMemory.couldnt' : 'chat.teamRouting.couldnt', {
            error: reason,
          }),
        );
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={styles.ruleEvent}>
      <Text variant="footnote" tone="tertiary" style={styles.ruleText}>
        {message.text}
      </Text>
      <View style={styles.ruleActions}>
        {undone ? (
          <Text variant="footnote" tone="tertiary">
            {tr(kind === 'memory' ? 'chat.teamMemory.undone' : 'chat.teamRouting.undone')}
          </Text>
        ) : (
          <Pressable
            onPress={() => void undo()}
            disabled={busy}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={tr(kind === 'memory' ? 'chat.teamMemory.undo' : 'chat.teamRouting.undo')}
          >
            <Text variant="footnote" weight="semibold" tone={busy ? 'tertiary' : 'secondary'}>
              {tr(kind === 'memory' ? 'chat.teamMemory.undo' : 'chat.teamRouting.undo')}
            </Text>
          </Pressable>
        )}
      </View>
      {error ? (
        <Text variant="footnote" tone="danger">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

function Speaker({ bot }: { bot: Bot }) {
  return (
    <View style={styles.speaker}>
      <BotAvatar botId={bot.id} appearance={bot.appearance} size={22} />
      <Text variant="subhead" weight="semibold" tone="secondary">
        {bot.name}
      </Text>
    </View>
  );
}

function Attachments({ names, first }: { names: string[]; first?: boolean }) {
  const t = useTheme();
  if (names.length === 0) return null;
  return (
    <View style={[styles.chips, first && { marginTop: 0 }]}>
      {names.map((name) => (
        <View key={name} style={[styles.chip, { backgroundColor: t.active }]}>
          <Paperclip size={14} color={t.textSecondary} />
          <Text variant="footnote" tone="secondary" numberOfLines={1}>
            {name}
          </Text>
        </View>
      ))}
    </View>
  );
}

type Step = Extract<Message, { kind: 'step' }>;

export function StepGroup({ steps }: { steps: Message[] }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const list = steps as Step[];
  const running = list.some((s) => s.status === 'running');
  const failed = list.filter((s) => s.status === 'failed' || s.status === 'denied').length;
  const tools = [...new Set(list.map((s) => s.tool))];
  const Icon = running ? LoaderCircle : failed ? CircleAlert : Check;
  const { t: tr } = useT();
  const summary = running
    ? tr('chat.stepRunning', { tool: list[list.length - 1].tool })
    : list.length === 1
      ? `${list[0].tool}${list[0].summary ? ` · ${list[0].summary}` : ''}`
      : tr('chat.stepsUsed', { count: list.length, tools: tools.slice(0, 3).join(', ') + (tools.length > 3 ? tr('chat.stepsMore') : '') });
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <View style={styles.steps}>
      <Pressable onPress={() => setOpen((v) => !v)} hitSlop={6} style={styles.stepHead}>
        <Icon size={14} color={failed && !running ? t.danger : t.textTertiary} strokeWidth={2.2} />
        <Text variant="footnote" tone="tertiary" numberOfLines={1} style={{ flexShrink: 1 }}>
          {summary}
          {failed && !running ? tr('chat.stepsFailed', { count: failed }) : ''}
        </Text>
        <Chevron size={14} color={t.textTertiary} />
      </Pressable>
      {open && (
        <View style={[styles.stepList, { borderLeftColor: t.border }]}>
          {list.map((step) => (
            <View key={step.id} style={{ gap: 2 }}>
              <Text variant="footnote" weight="semibold" tone="secondary">
                {step.tool}
                <Text variant="footnote" tone={step.status === 'failed' ? 'danger' : 'tertiary'}>
                  {step.status === 'done' ? '' : `  ${tr(`chat.step.${step.status}`)}`}
                </Text>
              </Text>
              {step.summary ? (
                <Text variant="footnote" weight="mono" tone="tertiary" numberOfLines={4}>
                  {step.summary}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

export function DraftRow({ text, speaker }: { text: string; speaker?: Bot }) {
  const t = useTheme();
  return (
    <View style={styles.bot}>
      {speaker && <Speaker bot={speaker} />}
      {text ? (
        <Markdown text={text} streaming />
      ) : (
        <View style={styles.typing}>
          {[0, 1, 2].map((i) => (
            <View key={i} style={[styles.typingDot, { backgroundColor: t.textTertiary }]} />
          ))}
        </View>
      )}
    </View>
  );
}

export function WorkingRow({ label, speaker }: { label: string; speaker?: Bot }) {
  const t = useTheme();
  return (
    <View style={styles.bot}>
      {speaker && <Speaker bot={speaker} />}
      <View style={styles.working}>
        <ActivityIndicator size="small" color={t.textTertiary} />
        <Text variant="footnote" tone="tertiary" numberOfLines={1} style={{ flexShrink: 1 }}>
          {label}
        </Text>
      </View>
    </View>
  );
}

export function TimeSeparator({ at }: { at: string }) {
  return (
    <Text variant="footnote" weight="medium" tone="tertiary" style={styles.time}>
      {stamp(at)}
    </Text>
  );
}

const styles = StyleSheet.create({
  userWrap: { alignSelf: 'stretch', alignItems: 'flex-end' },
  user: { alignSelf: 'flex-end', maxWidth: '84%', borderRadius: radius.bubble, paddingHorizontal: 16, paddingVertical: 10, marginTop: 14, marginBottom: 4 },
  reroute: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginTop: 2, marginRight: 4 },
  editButton: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4, paddingVertical: 2 },
  bot: { alignSelf: 'stretch', marginTop: 14, marginBottom: 4 },
  botHighlighted: { borderLeftWidth: 3, paddingLeft: 10, marginLeft: -13 },
  speaker: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 },
  steps: { marginTop: 12, marginBottom: 2 },
  stepHead: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', maxWidth: '100%' },
  stepList: { marginTop: 8, marginLeft: 6, paddingLeft: 12, borderLeftWidth: 2, gap: 10 },
  event: { marginVertical: 8, textAlign: 'center', paddingHorizontal: 24 },
  ruleEvent: { marginVertical: 8, alignItems: 'center', gap: 4, paddingHorizontal: 24 },
  ruleText: { textAlign: 'center' },
  ruleActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  time: { textAlign: 'center', marginTop: 22, marginBottom: 4 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  actions: { flexDirection: 'row', alignItems: 'center', marginTop: 4, marginLeft: -6 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: radius.sm, paddingHorizontal: 9, paddingVertical: 5, maxWidth: 260 },
  working: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
  typing: { flexDirection: 'row', gap: 5, paddingVertical: 10 },
  typingDot: { width: 7, height: 7, borderRadius: 4 },
});
