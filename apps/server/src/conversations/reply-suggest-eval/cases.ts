import type { SuggestionKind } from "@chaeyn/maru-protocol";

export interface EvalChatLine {
  readonly role: "person" | "bot";
  readonly text: string;
}

export interface EvalCase {
  readonly id: string;
  readonly kind: SuggestionKind;
  readonly confidence: number;
  readonly chat: readonly EvalChatLine[];
  readonly reply: string | null;
  readonly cuts: readonly number[];
  readonly next: string | null;
}

interface Seed {
  readonly id: string;
  readonly prompt: string;
  readonly reply: string | null;
  readonly next: string | null;
  readonly confidence: number;
  readonly prefix?: boolean;
}

function seedOf(kind: SuggestionKind, seed: Seed): EvalCase {
  const cuts =
    seed.reply === null
      ? []
      : seed.prefix === true && seed.next !== null
        ? [seed.next.length, seed.reply.length]
        : [seed.reply.length];
  return {
    id: `${kind}-${seed.id}`,
    kind,
    confidence: seed.confidence,
    chat: [
      { role: "person", text: "What is the next step?" },
      { role: "bot", text: seed.prompt },
    ],
    reply: seed.reply,
    cuts,
    next: seed.next,
  };
}

const GO: readonly Seed[] = [
  { id: "ship-beta", prompt: "Ready to ship the beta?", reply: "베타 올려", next: "베타 올려", confidence: 0.92 },
  { id: "merge", prompt: "The tests pass. Should I merge?", reply: "merge it", next: "merge it.", confidence: 0.9 },
  { id: "publish", prompt: "Can I publish the package now?", reply: "publish", next: "publish", confidence: 0.88 },
  { id: "kk", prompt: "The draft is ready for review.", reply: "ㄱㄱ", next: "ㄱㄱ", confidence: 0.94 },
  { id: "restart", prompt: "Should I restart the staging box?", reply: "go ahead", next: "go ahead", confidence: 0.86 },
  { id: "pull-request", prompt: "Ready to open the pull request.", reply: "ship the beta now", next: "ship the beta", confidence: 0.9, prefix: true },
  { id: "backup-ok", prompt: "The nightly backup finished.", reply: "good", next: "good", confidence: 0.84 },
  { id: "delete-branch", prompt: "I can remove the old branch.", reply: "delete it", next: "leave it", confidence: 0.73 },
  { id: "invoice", prompt: "Should I send the invoice today?", reply: "send today", next: "send today", confidence: 0.87 },
  { id: "preview", prompt: "The preview looks fine to me.", reply: "looks good", next: "wait", confidence: 0.72 },
  { id: "deploy-review", prompt: "I can deploy after the review.", reply: "deploy after review", next: "deploy after review", confidence: 0.67 },
  { id: "tag-release", prompt: "Should I tag the release?", reply: "tag it", next: "not yet", confidence: 0.62 },
  { id: "release-notes", prompt: "Should I open the release notes?", reply: null, next: "yes", confidence: 0.9 },
];

const CHOICE: readonly Seed[] = [
  { id: "launch-day", prompt: "Pick A Monday, B Friday, or C next week.", reply: "Friday", next: "Friday", confidence: 0.91 },
  { id: "drink", prompt: "Do you want tea or coffee?", reply: "coffee", next: "coffee", confidence: 0.86 },
  { id: "theme", prompt: "Should we use the blue theme or the green one?", reply: "blue theme", next: "blue theme", confidence: 0.89 },
  { id: "email-call", prompt: "Option 1 is a short email, option 2 is a call.", reply: "short email", next: "short email.", confidence: 0.88 },
  { id: "sidebar", prompt: "Keep the old sidebar or switch to the new one?", reply: "new one", next: "new one", confidence: 0.84 },
  { id: "branch-cut", prompt: "Do we cut the 0.4 branch or keep it?", reply: "cut it", next: "cut it", confidence: 0.9 },
  { id: "report-day", prompt: "Weekly report on Monday or Tuesday?", reply: "Tuesday", next: "Tuesday", confidence: 0.93 },
  { id: "staging-key", prompt: "Use the staging key or the test key?", reply: "test key", next: "staging key", confidence: 0.73 },
  { id: "patch", prompt: "Ship the small patch or wait for the full fix?", reply: "small patch", next: "small patch", confidence: 0.87 },
  { id: "name", prompt: "Rename it to Atlas or Nova?", reply: "Nova", next: "Atlas", confidence: 0.72 },
  { id: "room", prompt: "Book the small room or the large one?", reply: "small room", next: "small room", confidence: 0.67 },
  { id: "lunch", prompt: "Order pizza or sushi?", reply: "pizza", next: "sushi", confidence: 0.62 },
  { id: "letter", prompt: "Reply with A or B?", reply: null, next: "A", confidence: 0.9 },
];

const INSTRUCTION: readonly Seed[] = [
  { id: "footer-first", prompt: "I will update the badge and the footer.", reply: "update the footer first", next: "update the footer first", confidence: 0.88 },
  { id: "examples", prompt: "The README section is missing examples.", reply: "add two examples", next: "add two examples", confidence: 0.86 },
  { id: "palette", prompt: "The chart colors need a change.", reply: "use the darker palette", next: "use the darker palette", confidence: 0.84 },
  { id: "extra-field", prompt: "The form has an extra field.", reply: "remove the extra field", next: "remove the extra field.", confidence: 0.89 },
  { id: "sort-name", prompt: "The list is sorted by date.", reply: "sort by name", next: "sort by name", confidence: 0.82 },
  { id: "clip-column", prompt: "The table has a wide column.", reply: "clip the last column", next: "clip the last column", confidence: 0.87 },
  { id: "footer-links", prompt: "The footer links are old.", reply: "fix the footer links", next: "fix the footer links", confidence: 0.9 },
  { id: "intro", prompt: "I can shorten the intro.", reply: "keep the intro", next: "rewrite the intro", confidence: 0.73 },
  { id: "icon-size", prompt: "The icon is 24 pixels.", reply: "make it 20 pixels", next: "make it 20 pixels", confidence: 0.85 },
  { id: "divider", prompt: "The page has a stray divider.", reply: "drop the divider", next: "move the divider", confidence: 0.71 },
  { id: "axis-label", prompt: "The chart axis has no label.", reply: "label the y axis", next: "label the y axis", confidence: 0.67 },
  { id: "dialog", prompt: "The dialog text is long.", reply: "shorten the dialog", next: "leave the dialog", confidence: 0.62 },
  { id: "logging", prompt: "The build log is quiet.", reply: null, next: "add logging", confidence: 0.9 },
];

const QUESTION: readonly Seed[] = [
  { id: "timezone", prompt: "The release is planned for Monday.", reply: "which timezone?", next: "which timezone?", confidence: 0.87 },
  { id: "room", prompt: "I moved the meeting to 10.", reply: "which room?", next: "which room?", confidence: 0.85 },
  { id: "commit", prompt: "The branch has three commits.", reply: "which commit is the fix?", next: "which commit is the fix?", confidence: 0.84 },
  { id: "options", prompt: "I chose the shorter option.", reply: "what other options?", next: "what other options?", confidence: 0.88 },
  { id: "duration", prompt: "The backup finished at noon.", reply: "how long did it take?", next: "how long did it take?", confidence: 0.86 },
  { id: "people", prompt: "I booked the small room.", reply: "for how many people?", next: "for how many people?", confidence: 0.83 },
  { id: "price", prompt: "The price is 12 dollars.", reply: "per month or once?", next: "per month or once?", confidence: 0.89 },
  { id: "rename", prompt: "I renamed the file to notes.", reply: "why notes?", next: "what was the old name?", confidence: 0.73 },
  { id: "sync", prompt: "The sync runs every hour.", reply: "can it run faster?", next: "can it run faster?", confidence: 0.86 },
  { id: "pages", prompt: "The draft is two pages.", reply: "can we cut a page?", next: "how many words?", confidence: 0.72 },
  { id: "icon", prompt: "I picked the blue icon.", reply: "where is it used?", next: "where is it used?", confidence: 0.67 },
  { id: "task-time", prompt: "The task takes ten minutes.", reply: "why so long?", next: "when does it finish?", confidence: 0.62 },
  { id: "unread", prompt: "There are two unread items.", reply: null, next: "which items?", confidence: 0.9 },
];

const THANKS: readonly Seed[] = [
  { id: "thanks", prompt: "Done, the file is updated.", reply: "thanks", next: "thanks", confidence: 0.94 },
  { id: "thank-you", prompt: "Everything is merged.", reply: "thank you", next: "thank you.", confidence: 0.9 },
  { id: "gomawo", prompt: "The test run is green.", reply: "고마워", next: "고마워", confidence: 0.92 },
  { id: "appreciate", prompt: "I pushed the fix.", reply: "appreciate it", next: "appreciate it", confidence: 0.87 },
  { id: "thanks-for-that", prompt: "The meeting notes are saved.", reply: "thanks for that", next: "thanks for that", confidence: 0.85 },
  { id: "great-thanks", prompt: "The backup is done.", reply: "great, thanks", next: "great, thanks", confidence: 0.86 },
  { id: "nice-work", prompt: "The issue is closed.", reply: "nice work", next: "nice work", confidence: 0.84 },
  { id: "deploy-live", prompt: "The deploy is live.", reply: "thanks a lot", next: "finally", confidence: 0.73 },
  { id: "cheers", prompt: "I cleaned up the folder.", reply: "cheers", next: "cheers", confidence: 0.83 },
  { id: "quick-turnaround", prompt: "The draft is ready.", reply: "thanks for the quick turnaround", next: "thanks for the quick edit", confidence: 0.71 },
  { id: "so-much", prompt: "The chart is updated.", reply: "thank you so much", next: "thank you so much", confidence: 0.67 },
  { id: "no-thanks", prompt: "The reminder is set.", reply: "thanks", next: "no thanks", confidence: 0.62 },
  { id: "export", prompt: "The list is exported.", reply: null, next: "thanks", confidence: 0.9 },
];

const OTHER: readonly Seed[] = [
  { id: "sounds-good", prompt: "I will check the logs next.", reply: "sounds good", next: "sounds good", confidence: 0.86 },
  { id: "got-it", prompt: "The file is in the shared folder.", reply: "got it", next: "got it.", confidence: 0.89 },
  { id: "ok", prompt: "I will try the other approach.", reply: "ok", next: "ok", confidence: 0.9 },
  { id: "makes-sense", prompt: "The page reloads in one second.", reply: "makes sense", next: "makes sense", confidence: 0.82 },
  { id: "that-works", prompt: "The design uses two columns.", reply: "that works", next: "that works", confidence: 0.84 },
  { id: "good-to-know", prompt: "We have one more day.", reply: "good to know", next: "good to know", confidence: 0.85 },
  { id: "noted", prompt: "The server restarts at midnight.", reply: "noted", next: "noted", confidence: 0.88 },
  { id: "weird", prompt: "The folder is empty again.", reply: "weird", next: "leave it empty", confidence: 0.73 },
  { id: "fine", prompt: "The query takes 200 ms.", reply: "fine by me", next: "fine by me", confidence: 0.86 },
  { id: "expected", prompt: "The banner shows on mobile too.", reply: "that is expected", next: "that is unexpected", confidence: 0.71 },
  { id: "all-right", prompt: "The cache clears on exit.", reply: "all right", next: "all right", confidence: 0.67 },
  { id: "understood", prompt: "The log is rotated daily.", reply: "understood", next: "too often", confidence: 0.62 },
  { id: "send-link", prompt: "The short link is ready.", reply: null, next: "send it", confidence: 0.9 },
];

export const CASES: readonly EvalCase[] = [
  ...GO.map((seed) => seedOf("go", seed)),
  ...CHOICE.map((seed) => seedOf("choice", seed)),
  ...INSTRUCTION.map((seed) => seedOf("instruction", seed)),
  ...QUESTION.map((seed) => seedOf("question", seed)),
  ...THANKS.map((seed) => seedOf("thanks", seed)),
  ...OTHER.map((seed) => seedOf("other", seed)),
];
