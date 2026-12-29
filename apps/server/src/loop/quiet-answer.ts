const LIMIT = 120;

const PHRASES = new Set([
  "ok",
  "okay",
  "k",
  "noted",
  "got it",
  "understood",
  "acknowledged",
  "ack",
  "thanks",
  "thank you",
  "thanks a lot",
  "sounds good",
  "will do",
  "roger",
  "all good",
  "nothing new",
  "nothing new here",
  "nothing new to add",
  "nothing to add",
  "nothing to relay",
  "nothing more to add",
  "nothing further",
  "nothing further to add",
  "no update",
  "no updates",
  "no new updates",
  "no further updates",
  "no action needed",
  "no reply needed",
  "no separate message",
  "no separate relay",
  "no relay needed",
  "네",
  "넵",
  "예",
  "알겠습니다",
  "알겠어요",
  "확인",
  "확인했습니다",
  "확인했어요",
  "감사합니다",
  "고맙습니다",
  "고마워요",
  "좋습니다",
  "좋아요",
  "새로운 내용 없습니다",
  "새로운 내용은 없습니다",
  "새 소식 없습니다",
  "추가할 내용 없습니다",
  "추가할 내용은 없습니다",
  "추가 사항 없습니다",
  "특이사항 없습니다",
  "\ubcc4\ub3c4 \uc804\ub2ec \uc5c6\uc74c",
]);

export function quietAnswer(body: string): boolean {
  const plain = body
    .replace(/\p{Extended_Pictographic}|️/gu, " ")
    .toLowerCase()
    .trim();
  if (plain.length === 0) return true;
  if (plain.length > LIMIT) return false;
  const parts = plain
    .split(/[.!?。,;:()[\]\n~—–-]+/u)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter((part) => part.length > 0);
  return parts.every((part) => PHRASES.has(part));
}
