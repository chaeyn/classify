import type { ModelTool } from "../providers/index.js";

const objectSchema = {
  type: "object",
  additionalProperties: false,
} as const;

const purposeDescription = {
  type: "string",
  description:
    "Short purpose label shown in the chat progress timeline, in the user's language (3-8 words). Do not include secrets, file contents, or raw commands.",
} as const;

export const MODEL_TOOLS: readonly ModelTool[] = [
  {
    name: "read",
    description: "Read a text file, or list a directory. A path skill: lists the skills, and skill:<name> reads one.",
    parameters: {
      ...objectSchema,
      properties: {
        path: { type: "string", description: "File or directory path." },
        offset: { type: "number", description: "Lines to skip. The default is 0." },
        limit: { type: "number", description: "Maximum lines. The default is 2000." },
        description: purposeDescription,
      },
      required: ["path"],
    },
  },
  {
    name: "write",
    description: "Write a text file.",
    parameters: {
      ...objectSchema,
      properties: {
        path: { type: "string", description: "File path." },
        content: { type: "string", description: "UTF-8 text to write." },
        description: purposeDescription,
      },
      required: ["path", "content"],
    },
  },
  {
    name: "edit",
    description: "Replace one exact match in a text file.",
    parameters: {
      ...objectSchema,
      properties: {
        path: { type: "string", description: "File path." },
        old: { type: "string", description: "Exact text to replace. It must match once." },
        new: { type: "string", description: "Replacement text." },
        description: purposeDescription,
      },
      required: ["path", "old", "new"],
    },
  },
  {
    name: "search",
    description: "Find a literal string in a file or directory.",
    parameters: {
      ...objectSchema,
      properties: {
        query: { type: "string", description: "Literal text. Not a regular expression." },
        path: { type: "string", description: "File or directory. The default is the working folder." },
        description: purposeDescription,
      },
      required: ["query"],
    },
  },
  {
    name: "shell",
    description:
      "Run a shell command in the working folder. It ends on exit or is killed after 10 minutes. Work over 2 minutes or to watch (training, inference, evaluations, long builds) goes in a command Worker: `classify worker start --kind command`; do not detach background processes.",
    parameters: {
      ...objectSchema,
      properties: {
        command: { type: "string", description: "Command passed to /bin/sh." },
        description: purposeDescription,
      },
      required: ["command"],
    },
  },
];
