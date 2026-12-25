import { insertTranscriptAt, type TextSelection } from './voiceInput.ts';

export type VoiceDraft = {
  readonly base: string;
  readonly selection: TextSelection | null;
};

export type VoiceDraftEdit = {
  readonly text: string;
  readonly selection: TextSelection;
};

export function beginVoiceDraft(text: string, selection: TextSelection | null): VoiceDraft {
  return {
    base: text,
    selection: selection ? { start: selection.start, end: selection.end } : null,
  };
}

function clampSelection(text: string, selection: TextSelection | null): TextSelection {
  if (!selection) return { start: text.length, end: text.length };
  const start = Math.max(0, Math.min(text.length, selection.start));
  const end = Math.max(start, Math.min(text.length, selection.end));
  return { start, end };
}

export function previewVoiceDraft(draft: VoiceDraft, transcript: string): VoiceDraftEdit {
  if (transcript.trim().length === 0) return restoreVoiceDraft(draft);
  return insertTranscriptAt(draft.base, draft.selection, transcript);
}

export function commitVoiceDraft(draft: VoiceDraft, transcript: string): VoiceDraftEdit {
  return insertTranscriptAt(draft.base, draft.selection, transcript);
}

export function restoreVoiceDraft(draft: VoiceDraft): VoiceDraftEdit {
  return { text: draft.base, selection: clampSelection(draft.base, draft.selection) };
}
