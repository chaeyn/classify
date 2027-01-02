import {
  VOICE_CALL_DUPLEX_QUIET_GAP_FRAMES,
  VOICE_CALL_DUPLEX_QUIET_RMS,
  VOICE_CALL_DUPLEX_SETTLE_FRAMES,
} from "@chaeyn/classify-protocol";

export { VOICE_CALL_DUPLEX_QUIET_GAP_FRAMES, VOICE_CALL_DUPLEX_SETTLE_FRAMES };

const DUPLEX_MAX_TRANSCRIPT_CHARS = 80;

function audioRms(pcm: Uint8Array): number {
  const count = Math.floor(pcm.byteLength / 2);
  if (count === 0) return 0;
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let total = 0;
  for (let index = 0; index < count; index += 1) {
    const sample = view.getInt16(index * 2, true);
    total += sample * sample;
  }
  return Math.sqrt(total / count);
}

export function isQuietDuplexOutput(text: string, audio: Uint8Array): boolean {
  if (text.trim().length > 0) return false;
  return audioRms(audio) < VOICE_CALL_DUPLEX_QUIET_RMS;
}

const SMALL_TALK =
  /^(?:hi|hello|hey|good morning|good afternoon|good evening|good night|how are you|how's it going|thanks|thank you|ok|okay|yes|no|yeah|nope|bye|goodbye|see you|nice to meet you|great|cool|sure|please|sorry|excuse me|i'm fine|i am fine|that's funny|really)[\s!.,~]*$|^(?:\uc548\ub155|\uc548\ub155\ud558\uc138\uc694|\uace0\ub9c8\uc6cc|\uace0\ub9c9\uc2b5\ub2c8\ub2e4|\uac10\uc0ac|\ub124|\uc608|\uc544\ub2c8|\uc751|\uc798\uac00|\uc88b\uc544|\uc54c\uaca0\uc5b4|\ubbf8\uc548|\uad1c\ucc2e\uc544)[\s!.,~]*$/i;

const WORK =
  /\b(?:send|email|mail|message|text|call|remind|schedule|calendar|book|order|buy|search|find|look up|check|open|close|read|write|create|make|delete|remove|set|reset|run|start|stop|fix|build|deploy|install|update|download|upload|play|pause|resume|turn on|turn off|post|publish|share|show|get|list|add|save|move|copy|rename|print|type|click|navigate|browse|google|weather|news|time|date|price|cost|stock|flight|directions|translate|summarize|explain|remember|note|todo|task|file|folder|document|spreadsheet|slide|meeting|invite|respond|reply|follow up)\b/i;

const KOREAN_WORK =
  /(?:\ubcf4\ub0b4|\uc774\uba54\uc77c|\ubb38\uc790|\uc804\ud654|\uc54c\ub9bc|\uc77c\uc815|\uc608\uc57d|\uac80\uc0c9|\ucc3e\uc544|\ud655\uc778|\uc5f4\uc5b4|\uc77d\uc5b4|\ub9cc\ub4e4\uc5b4|\uc0ad\uc81c|\uc9c0\uc6cc|\uc124\uc815|\uc2e4\ud589|\uc2dc\uc791|\uace0\uccd0|\uc124\uce58|\uc5c5\ub370\uc774\ud2b8|\uc7ac\uc0dd|\ud2c0\uc5b4|\ucf1c|\uaebc|\uacf5\uc720|\uc54c\ub824|\ubcf4\uc5ec|\ucd94\uac00|\uc800\uc7a5|\ub0a0\uc528|\ub274\uc2a4|\uc2dc\uac04|\ub0a0\uc9dc|\uac00\uaca9|\ubc88\uc5ed|\uc694\uc57d|\uae30\uc5b5|\uba54\ubaa8|\ud30c\uc77c|\ud3f4\ub354|\ubb38\uc11c|\ud68c\uc758|\ucd08\ub300|\ub2f5\uc7a5)/;

const QUESTION_START = /^(?:who|what|where|when|why|how|which|is|are|do|does|did|can|could|will|would|should|have|has)\b/i;

const KOREAN_QUESTION =
  /(?:\ubb50|\uc65c|\uc5b4\ub5bb\uac8c|\uc5b4\ub514|\uc5b8\uc81c|\ub204\uad6c|\uc5bc\ub9c8|\uba87|\ub098\uc694|\uae4c\uc694|\uc8e0|\uc788\ub098|\ud560\uae4c|\uc778\uac00)/;

export function needsBotTurn(transcript: string): boolean {
  const value = transcript.trim();
  if (value.length === 0) return false;
  if (SMALL_TALK.test(value)) return false;
  if (WORK.test(value) || KOREAN_WORK.test(value)) return true;
  if (value.includes("?") || QUESTION_START.test(value) || KOREAN_QUESTION.test(value)) return true;
  if (value.length > DUPLEX_MAX_TRANSCRIPT_CHARS) return true;
  return false;
}
