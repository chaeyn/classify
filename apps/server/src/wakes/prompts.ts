const FOLLOW_UP_PROMPT =
  "This is the follow-up you scheduled earlier with classify later. It is not a message from the user. Your note: {note}\n\nIf there is something to tell the user now, say it. If not, run classify send --quiet and say nothing.";

export const CHECK_IN_PROMPT =
  "This is a scheduled check-in, not a message from the user. Look at what is open in this conversation, in your memory, and in your Workers. If something needs the user (a result, a question, a reminder that is due), run classify send with one short message. Your final text stays private. If nothing does, run classify send --quiet and say nothing.";

export const GREETING_PROMPT =
  "The user just created you and has not written yet. Greet them in two or three sentences, based on your instructions: who you are and what you can do. End with one question about what they need.";

export function greetingPrompt(language?: "en" | "ko"): string {
  if (language === undefined) return GREETING_PROMPT;
  const name = language === "ko" ? "Korean" : "English";
  return `${GREETING_PROMPT} Write the entire greeting in ${name}.`;
}

export function followUpPrompt(note: string): string {
  return FOLLOW_UP_PROMPT.replace("{note}", () => note);
}

const SKILL_NOTICE_PROMPT =
  "This is a note from Classify, not a message from the user. From earlier turns of your conversations, Classify just made you a new skill, skill:{name}. Its description: {description}\n\nTell the user in one short sentence, in the language they use with you, that you made a skill and what it is for. Do not ask them to approve it, do not read or change the skill, and do nothing else.";

export function skillNoticePrompt(name: string, description: string): string {
  return SKILL_NOTICE_PROMPT.replace("{name}", () => name).replace("{description}", () => description);
}
