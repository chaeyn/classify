import type { Connector } from "@chaeyn/classify-protocol";
import { describe, expect, it } from "vitest";
import { GOOGLE_BODY_LIMIT, readableGoogleResult } from "./google-mail.js";

const STYLED = [
  "<html><head><style>p { font-family: Batang; }</style><script>track()</script></head><body>",
  '<p class="HStyle0"><span style="font-family:\'Batang\';font-size:10pt;">Dear</span>',
  '<span style="font-family:\'Batang\';font-size:10pt;"> members,</span></p>',
  '<p><span style="font-size:10pt;">The&nbsp;meeting&nbsp;moves&nbsp;to&nbsp;</span><span>Room&#160;3 &amp; starts at 10:00.</span></p>',
  "<table><tr><td>Place</td><td>Hall&#x20;B</td></tr></table>",
  "<div>Thanks<br>Office</div></body></html>",
].join("\n");

function connector(url: string): Connector {
  return { target: { transport: "http", url } } as unknown as Connector;
}

const GMAIL_MCP = connector("https://gmailmcp.googleapis.com/mcp/v1self");
const GATEWAY = connector("https://google.maru.chaeyn.com/mcp/gmail");

function asText(value: unknown): { content: { type: "text"; text: string }[] } {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function textOf(result: unknown): Record<string, unknown> {
  const content = (result as { content: { text: string }[] }).content[0];
  if (content === undefined) throw new Error("no content");
  return JSON.parse(content.text) as Record<string, unknown>;
}

describe("readable Google mail results", () => {
  it("turns an HTML body of a Google MCP message into plain text and drops the HTML", () => {
    const result = readableGoogleResult(
      GMAIL_MCP,
      asText({ id: "m-1", subject: "Meeting moved", sender: "person@example.com", plaintextBody: "", htmlBody: STYLED }),
    );
    const message = textOf(result);
    expect(message["htmlBody"]).toBeUndefined();
    expect(message["plaintextBody"]).toBe(
      ["Dear members,", "", "The meeting moves to Room 3 & starts at 10:00.", "", "Place Hall B", "", "Thanks", "Office"].join("\n"),
    );
    expect(JSON.stringify(message)).not.toMatch(/font-family|<span|track\(\)/);
  });

  it("decodes a raw base64url multipart message with a non-UTF-8 part and lists its attachment", () => {
    const mime = [
      "From: Test Person <person@example.com>",
      "To: team@example.com",
      "Subject: =?UTF-8?B?7J287KCVIOuzgOqyvQ==?=",
      "Date: Mon, 30 Nov 2026 09:00:00 +0900",
      "Received: from relay.example.com",
      'Content-Type: multipart/mixed; boundary="outer"',
      "",
      "--outer",
      'Content-Type: multipart/alternative; boundary="inner"',
      "",
      "--inner",
      "Content-Type: text/plain; charset=EUC-KR",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "=C8=B8=C0=C7=B4=C2 3=BD=C3=B7=CE =BF=C5=B0=DC=BF=E4.",
      "--inner",
      "Content-Type: text/html; charset=UTF-8",
      "",
      "<p>html copy</p>",
      "--inner--",
      "--outer",
      'Content-Type: application/pdf; name="agenda.pdf"',
      "Content-Disposition: attachment; filename=\"agenda.pdf\"",
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from("%PDF-1.4 synthetic").toString("base64"),
      "--outer--",
      "",
    ].join("\r\n");
    const raw = Buffer.from(mime, "latin1").toString("base64url");
    const message = textOf(readableGoogleResult(GMAIL_MCP, asText({ id: "m-2", raw })));
    expect(message).toMatchObject({
      id: "m-2",
      subject: "일정 변경",
      sender: "Test Person <person@example.com>",
      to: "team@example.com",
      plaintextBody: "회의는 3시로 옮겨요.",
      attachments: [{ name: "agenda.pdf", size: 18, type: "application/pdf" }],
    });
    expect(message["raw"]).toBeUndefined();
    expect(JSON.stringify(message)).not.toContain("relay.example.com");
  });

  it("reads a raw Gmail API message from the gateway and keeps only the named headers", () => {
    const html = Buffer.from(STYLED).toString("base64url");
    const result = readableGoogleResult(
      GATEWAY,
      asText({
        id: "m-3",
        threadId: "t-3",
        payload: {
          mimeType: "multipart/alternative",
          headers: [
            { name: "Subject", value: "Notice" },
            { name: "From", value: "person@example.com" },
            { name: "DKIM-Signature", value: "v=1" },
          ],
          parts: [{ mimeType: "text/html", headers: [{ name: "Content-Type", value: "text/html; charset=utf-8" }], body: { size: 1, data: html } }],
        },
      }),
    );
    const message = textOf(result);
    expect(Object.keys(message).sort()).toEqual(["attachments", "body", "from", "id", "subject", "threadId"]);
    expect(message["body"]).toContain("The meeting moves to Room 3 & starts at 10:00.");
  });

  it("cuts a body longer than the limit and says how much remains", () => {
    const long = "word ".repeat(GOOGLE_BODY_LIMIT);
    const message = textOf(readableGoogleResult(GMAIL_MCP, asText({ id: "m-4", plaintextBody: long })));
    const body = message["plaintextBody"] as string;
    expect(body).toHaveLength(GOOGLE_BODY_LIMIT);
    expect(message["bodyCut"]).toContain(`${String(long.trim().length - GOOGLE_BODY_LIMIT)} characters remain`);
  });

  it("normalises structured content and messages inside a thread, and leaves other servers alone", () => {
    const thread = { id: "t-5", messages: [{ id: "m-5", htmlBody: "<p>One&amp;two</p>" }] };
    const result = readableGoogleResult(GMAIL_MCP, { ...asText(thread), structuredContent: thread }) as {
      structuredContent: { messages: Record<string, unknown>[] };
    };
    expect(result.structuredContent.messages[0]).toEqual({ id: "m-5", plaintextBody: "One&two" });
    expect(textOf(result)).toEqual({ id: "t-5", messages: [{ id: "m-5", plaintextBody: "One&two" }] });
    const other = asText({ htmlBody: "<p>kept</p>" });
    expect(readableGoogleResult(connector("https://notes.example.com/mcp"), other)).toBe(other);
    const plain = asText({ id: "e-1", summary: "Standup" });
    expect(readableGoogleResult(GMAIL_MCP, plain)).toEqual(plain);
  });
});
