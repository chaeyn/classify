export type RealTarget = {
  readonly id: string;
  readonly title: string;
  readonly url: string | null;
  readonly client: "typed-required" | "typed-or-registration" | "admission";
  readonly question: string;
  readonly records: readonly string[];
};

export const OPT_IN = "CLASSIFY_CONNECTOR_PROOF";

export const REAL_TARGETS: readonly RealTarget[] = [
  {
    id: "google-personal",
    title: "Google remote MCP with a personal account and the user's own desktop client",
    url: null,
    client: "typed-required",
    question: "Do Google's remote MCP servers accept a personal account signed in with a client from the user's own Cloud project?",
    records: [
      "discovery: the 401 challenge, the RFC 9728 document, the issuer and whether it lists S256",
      "registration-typed: whether the typed desktop client id and secret are accepted for a personal account",
      "the error text if the account type is refused, which decides the C14 bridge",
    ],
  },
  {
    id: "gmail",
    title: "Gmail remote MCP",
    url: null,
    client: "typed-required",
    question: "Does a read tool answer, and how large is the tool list?",
    records: ["tool-count and definition sizes", "annotations sent per tool", "protocol-current and protocol-older", "handoff-refresh with the typed client"],
  },
  {
    id: "calendar",
    title: "Google Calendar remote MCP",
    url: null,
    client: "typed-required",
    question: "Does a read tool answer, and how large is the tool list?",
    records: ["tool-count and definition sizes", "annotations sent per tool", "protocol-current and protocol-older", "handoff-refresh with the typed client"],
  },
  {
    id: "drive",
    title: "Google Drive remote MCP",
    url: null,
    client: "typed-required",
    question: "Does a read tool answer, and how large is the tool list?",
    records: ["tool-count and definition sizes", "annotations sent per tool", "protocol-current and protocol-older", "handoff-refresh with the typed client"],
  },
  {
    id: "slack",
    title: "Slack remote MCP with the user's own Slack app",
    url: "https://mcp.slack.com/mcp",
    client: "typed-required",
    question: "Does the vendor server take a typed client id and secret, and which redirect rules does it apply to loopback?",
    records: [
      "discovery and the registration paths the metadata offers",
      "registration-typed with the user's app; redirect-loopback: whether a port-less registered loopback redirect accepts any port",
      "redirect-paste, handoff-refresh, tool-count, annotations, and both protocol shapes",
    ],
  },
  {
    id: "figma",
    title: "Figma remote MCP",
    url: "https://mcp.figma.com/mcp",
    client: "admission",
    question: "Does the vendor server admit Maru's client metadata document or a dynamically registered client?",
    records: [
      "discovery: whether the metadata offers a client metadata document or dynamic registration",
      "registration-metadata-document and registration-dynamic: the refusal text if Maru is not admitted",
      "when admitted: tool-count, annotations, and both protocol shapes",
    ],
  },
  {
    id: "flow",
    title: "Flow remote MCP",
    url: "https://flow.team/ai/mcp",
    client: "admission",
    question: "Does Flow's authorization server admit Maru's client metadata document, and does a read tool answer with the member's own permissions?",
    records: [
      "discovery: the RFC 9728 document at the resource path, the issuer on its own host, the `user` scope, S256, and both registration paths",
      "registration-metadata-document, then registration-dynamic: which client the sign-in used, and the refusal text if one was refused",
      "tool-count against the 43 tools in Flow's published list, annotations, both protocol shapes, and handoff-refresh",
    ],
  },
];
