export const RAW_TOOL_CALL_ERROR = "The reply was not posted: the model wrote a tool call as text.";

const RAW_TOOL_CALL_MARKUP = [
  /<\s*(?:antml:)?invoke\s+name\s*=\s*["'][^"']+["'][^>]*>/i,
  /<\s*\/\s*(?:antml:)?invoke\s*>/i,
  /<\s*(?:antml:)?(?:function_calls?|tool_calls?|tool_use)\b[^>]*>/i,
  /<\s*\/\s*(?:antml:)?(?:function_calls?|tool_calls?|tool_use)\s*>/i,
];

export function hasRawToolCallMarkup(text: string): boolean {
  return RAW_TOOL_CALL_MARKUP.some((pattern) => pattern.test(text));
}
