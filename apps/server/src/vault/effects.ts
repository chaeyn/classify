import type { ToolEffect } from "@chaeyn/classify-protocol";

export const NOTES_CONNECTOR = "documents";

const ASKS: ReadonlySet<string> = new Set(["move_document", "delete_document"]);

export function notesCallEffect(tool: string): ToolEffect | null {
  return ASKS.has(tool) ? "irreversible" : null;
}

export function notesCallAsks(connectorId: string, tool: string): boolean {
  return connectorId === NOTES_CONNECTOR && ASKS.has(tool);
}
