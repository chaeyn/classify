import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { UsageError } from "../daemon/errors.js";
import { DOC_TEXT_LIMIT, DocTextError, documentText } from "../doc-text/index.js";
import type { CliResult } from "./run.js";

export interface DocArgs {
  readonly action: "text";
  readonly file: string;
}

export const DOC_USAGE = `  doc text <file>                      print the text of an HWP, HWPX, PDF, DOCX, XLSX, or PPTX file
`;

const USAGE = "usage: classify doc text <file>";

export function parseDocArgs(argv: readonly string[]): DocArgs {
  const [action, file, ...rest] = argv;
  if (action !== "text" || file === undefined || file.length === 0 || rest.length > 0) throw new UsageError(USAGE);
  return { action, file };
}

export async function runDoc(args: DocArgs, cwd: string): Promise<CliResult> {
  const path = resolve(cwd, args.file);
  try {
    const info = await stat(path);
    if (!info.isFile()) return failed(`${args.file} is not a file`);
    if (info.size > DOC_TEXT_LIMIT) return failed(`${args.file} is larger than 100 MB`);
    const { text } = documentText(await readFile(path));
    return { exitCode: 0, stdout: text.length > 0 ? `${text}\n` : "", stderr: "" };
  } catch (error) {
    if (error instanceof DocTextError) return failed(`${args.file}: ${error.message}`);
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return failed(`${args.file} does not exist`);
    if (code === "EACCES") return failed(`${args.file} cannot be read`);
    return failed(`${args.file}: the text could not be read`);
  }
}

function failed(message: string): CliResult {
  return { exitCode: 1, stdout: "", stderr: `classify: ${message}\n` };
}
