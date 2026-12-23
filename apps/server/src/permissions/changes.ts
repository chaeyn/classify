import type { MethodName } from "@chaeyn/classify-protocol";

export const CONNECTOR_CHANGE_METHODS = [
  "connector.add",
  "connector.update",
  "connector.remove",
  "connection.remove",
  "connection.update",
] as const satisfies readonly MethodName[];
