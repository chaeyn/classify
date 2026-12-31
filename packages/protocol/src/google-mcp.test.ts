import { describe, expect, it } from "vitest";
import {
  GOOGLE_GATEWAY_PLACEHOLDER,
  GOOGLE_MCP_CONNECTORS,
  GOOGLE_MCP_ENABLED,
  gatewayResource,
  googleMcpEnabled,
  parseGatewayUrl,
  placeholderProduct,
} from "./google-mcp.js";

describe("googleMcpEnabled", () => {
  it("is on in this release and turns off only with CLASSIFY_GOOGLE_MCP=0", () => {
    expect(GOOGLE_MCP_ENABLED).toBe(true);
    expect(googleMcpEnabled({})).toBe(true);
    expect(googleMcpEnabled({ CLASSIFY_GOOGLE_MCP: "1" })).toBe(true);
    expect(googleMcpEnabled({ CLASSIFY_GOOGLE_MCP: "0" })).toBe(false);
  });

  it("names the Google MCP connectors of all six products", () => {
    expect([...GOOGLE_MCP_CONNECTORS].sort()).toEqual([
      "calendar-mcp",
      "docs-mcp",
      "drive-mcp",
      "gmail-mcp",
      "sheets-mcp",
      "slides-mcp",
    ]);
  });
});

describe("Google gateway URLs", () => {
  it("reads a gateway origin and refuses anything else", () => {
    expect(parseGatewayUrl("https://gateway.example.com")).toBe("https://gateway.example.com");
    expect(parseGatewayUrl(" https://gateway.example.com/ ")).toBe("https://gateway.example.com");
    expect(parseGatewayUrl("https://gateway.example.com/mcp/gmail")).toBe("https://gateway.example.com");
    expect(parseGatewayUrl("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787");
    for (const bad of [
      "",
      "http://gateway.example.com",
      "https://gateway.example.com/other",
      "https://gateway.example.com/?next=1",
      "https://user@gateway.example.com",
      "ftp://gateway.example.com",
      "https://gateway.invalid",
      "https://gateway.example.com:99999/x",
      "https://gateway..example.com",
    ]) {
      expect(parseGatewayUrl(bad)).toBeNull();
    }
  });

  it("reads a bare host and the /mcp address of any product", () => {
    const origin = "https://google.classify.example.com";
    for (const typed of [
      "google.classify.example.com",
      " Google.Classify.Example.com/ ",
      `${origin}/mcp`,
      `${origin}/mcp/`,
      `${origin}/mcp/calendar`,
      `${origin}/mcp/drive/`,
      "google.classify.example.com/mcp",
      "google.classify.example.com:8443/mcp/gmail",
    ]) {
      expect(parseGatewayUrl(typed)).toBe(typed.includes(":8443") ? `${origin}:8443` : origin);
    }
    expect(parseGatewayUrl("localhost:8787")).toBe("https://localhost:8787");
    expect(parseGatewayUrl("http://localhost:8787/mcp")).toBe("http://localhost:8787");
  });

  it("still refuses what is not a gateway address", () => {
    for (const bad of [
      "http://google.classify.example.com",
      "http://google.classify.example.com/mcp",
      "https://google.classify.example.com/mcp/photos",
      "https://google.classify.example.com/mcp/gmail/extra",
      "google.classify.example.com/other",
      "google.classify.example.com?next=1",
      "google.classify.example.com#top",
      "user:pass@google.classify.example.com",
      "https://user@google.classify.example.com/mcp",
      "google.classify.example.com/mcp?x=1",
      "gateway.invalid",
      "two words.example.com",
    ]) {
      expect(parseGatewayUrl(bad)).toBeNull();
    }
  });

  it("names the product of a placeholder connector", () => {
    expect(placeholderProduct(`${GOOGLE_GATEWAY_PLACEHOLDER}/mcp/drive`)).toBe("drive");
    expect(placeholderProduct("https://gateway.example.com/mcp/drive")).toBeNull();
    expect(placeholderProduct(`${GOOGLE_GATEWAY_PLACEHOLDER}/mcp/photos`)).toBeNull();
    expect(gatewayResource("https://gateway.example.com", "calendar")).toBe("https://gateway.example.com/mcp/calendar");
  });
});
