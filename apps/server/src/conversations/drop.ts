import type { DatabaseSync } from "node:sqlite";

export function dropConversation(db: DatabaseSync, id: string): void {
  const seats = db.prepare("SELECT id FROM conversations WHERE kind = 'seat' AND team_id = ?").all(id);
  for (const seat of seats) dropConversation(db, String(seat["id"]));
  db.prepare("UPDATE messages SET replaced_by = NULL WHERE conversation_id = ?").run(id);
  db.prepare(
    "UPDATE messages SET replaced_by = NULL WHERE replaced_by IN (SELECT id FROM messages WHERE conversation_id = ?)",
  ).run(id);
  db.prepare("DELETE FROM reactions WHERE message_id IN (SELECT id FROM messages WHERE conversation_id = ?)").run(id);
  db.prepare("DELETE FROM skill_evidence WHERE conversation_id = ?").run(id);
  db.prepare("DELETE FROM team_route_log WHERE conversation_id = ?").run(id);
  db.prepare("DELETE FROM messages WHERE conversation_id = ?").run(id);
  db.prepare("DELETE FROM turns WHERE conversation_id = ?").run(id);
  db.prepare("DELETE FROM approvals WHERE conversation_id = ?").run(id);
  db.prepare("DELETE FROM wakes WHERE conversation_id = ?").run(id);
  db.prepare("UPDATE media SET conversation_id = NULL WHERE conversation_id = ?").run(id);
  db.prepare("DELETE FROM team_members WHERE conversation_id = ?").run(id);
  db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
}
