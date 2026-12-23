import { isPlainObject, type ToolEffect } from "@chaeyn/classify-protocol";

export interface DriveItem {
  readonly name: string;
  readonly folder: boolean;
  readonly items: number | null;
  readonly more: boolean;
}

type Change =
  | { readonly kind: "share"; readonly fileId: string; readonly type: string; readonly role: string; readonly who: string; readonly discoverable: boolean }
  | { readonly kind: "update"; readonly fileId: string; readonly role: string | null }
  | { readonly kind: "transfer"; readonly fileId: string; readonly who: string };

const CONSUMER_DOMAINS: ReadonlySet<string> = new Set(["gmail.com", "googlemail.com"]);

const ROLE_WORDS: Readonly<Record<string, string>> = {
  reader: "view",
  commenter: "comment on",
  writer: "edit",
  fileOrganizer: "organize",
  organizer: "manage",
};

const SHARE_ROLES: ReadonlySet<string> = new Set(["reader", "commenter"]);

export const DRIVE_FOLDER = "application/vnd.google-apps.folder";

export function driveCallEffect(tool: string, args: Readonly<Record<string, unknown>>): ToolEffect | null {
  if (tool === "drive_remove_permission") return "write";
  const change = changeOf(tool, args);
  if (change === null) return null;
  if (change.kind === "transfer") return "irreversible";
  if (change.kind === "update") return change.role === null || change.role === "reader" ? "write" : change.role === "commenter" ? "send" : "irreversible";
  return (change.type === "user" || change.type === "group") && SHARE_ROLES.has(change.role) ? "send" : "irreversible";
}

export function driveCallAsks(tool: string, args: Readonly<Record<string, unknown>>): boolean {
  const change = changeOf(tool, args);
  if (change === null) return false;
  return change.kind !== "update" || (change.role !== null && change.role !== "reader");
}

export function driveFileOf(tool: string, args: Readonly<Record<string, unknown>>): string | null {
  return changeOf(tool, args)?.fileId ?? null;
}

export function driveApprovalNote(
  tool: string,
  args: Readonly<Record<string, unknown>>,
  account: string | null,
  item: DriveItem | null,
): string | null {
  const change = changeOf(tool, args);
  if (change === null) return null;
  const target = itemText(change.fileId, item);
  if (change.kind === "transfer") {
    return `${change.who} becomes the owner of ${target}. You may lose the right to change or delete it. This reaches outside your account.`;
  }
  if (change.kind === "update") {
    if (change.role === null) return null;
    return `Permission ${textOf(args, "permission_id")} on ${target} changes to ${ROLE_WORDS[change.role] ?? change.role}. If it is a link or domain permission, this reaches outside your account.`;
  }
  const verb = ROLE_WORDS[change.role] ?? change.role;
  if (change.type === "anyone") {
    const who = change.discoverable ? "Anyone on the internet can find and" : "Anyone with the link can";
    return `${who} ${verb} ${target}. This is visible outside your account. Removing access later does not take back copies people already downloaded.`;
  }
  if (change.type === "domain") {
    return `Everyone at ${change.who} can ${verb} ${target}${change.discoverable ? " and find it in search" : ""}. This is visible outside your account. Removing access later does not take back copies people already downloaded.`;
  }
  const outside = outsideDomain(change.who, account) ? " This address is outside your domain." : "";
  return `${change.who} (${change.type}) can ${verb} ${target}.${outside}`;
}

export function driveItemOf(file: unknown, children: unknown): DriveItem | null {
  if (!isPlainObject(file) || typeof file["name"] !== "string") return null;
  const folder = file["mimeType"] === DRIVE_FOLDER;
  const listed = isPlainObject(children) && Array.isArray(children["files"]) ? children["files"].length : null;
  const more = isPlainObject(children) && typeof children["nextPageToken"] === "string";
  return { name: file["name"], folder, items: folder ? listed : null, more };
}

function itemText(fileId: string, item: DriveItem | null): string {
  if (item === null) return `the item ${fileId} (its name could not be read)`;
  const name = `"${item.name.replace(/\s+/g, " ").slice(0, 120)}"`;
  if (!item.folder) return `the file ${name}`;
  if (item.items === null) return `the folder ${name} and everything in it`;
  const count = `${String(item.items)}${item.more ? "+" : ""} ${item.items === 1 && !item.more ? "item" : "items"}`;
  return `the folder ${name} and everything in it (${count})`;
}

function outsideDomain(email: string, account: string | null): boolean {
  const theirs = domainOf(email);
  const ours = account === null ? null : domainOf(account);
  if (theirs === null || ours === null || CONSUMER_DOMAINS.has(ours)) return true;
  return theirs !== ours;
}

function domainOf(email: string): string | null {
  const at = email.lastIndexOf("@");
  return at < 0 ? null : email.slice(at + 1).trim().toLowerCase() || null;
}

function changeOf(tool: string, args: Readonly<Record<string, unknown>>): Change | null {
  const fileId = textOf(args, "file_id");
  if (tool === "drive_share_file") {
    const type = textOf(args, "type") || "user";
    const who = type === "domain" ? textOf(args, "domain") : type === "anyone" ? "anyone" : textOf(args, "email");
    return { kind: "share", fileId, type, role: textOf(args, "role") || "reader", who, discoverable: args["allow_discovery"] === true };
  }
  if (tool === "drive_update_permission") {
    const role = textOf(args, "role");
    return { kind: "update", fileId, role: role.length === 0 ? null : role };
  }
  if (tool === "drive_transfer_ownership") return { kind: "transfer", fileId, who: textOf(args, "email") };
  return null;
}

function textOf(args: Readonly<Record<string, unknown>>, name: string): string {
  const value = args[name];
  return typeof value === "string" ? value.trim() : "";
}
