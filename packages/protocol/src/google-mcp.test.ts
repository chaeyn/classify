import { describe, expect, it } from "vitest";
import {
  GOOGLE_GATEWAY_PLACEHOLDER,
  GOOGLE_MCP_ENABLED,
  gatewayResource,
  googleMcpEnabled,
  parseGatewayUrl,
  placeholderProduct,
} from "./google-mcp.js";

describe("googleMcpEnabled", () => {
  it("is off in this release", () => {
    expect(GOOGLE_MCP_ENABLED).toBe(false);
    expect(googleMcpEnabled({})).toBe(false);
    expect(googleMcpEnabled({ MARU_GOOGLE_MCP: "0" })).toBe(false);
  });

  it("turns on with MARU_GOOGLE_MCP=1", () => {
    expect(googleMcpEnabled({ MARU_GOOGLE_MCP: "1" })).toBe(true);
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
    const origin = "https://google.maru.example.com";
    for (const typed of [
      "google.maru.example.com",
      " Google.Maru.Example.com/ ",
      `${origin}/mcp`,
      `${origin}/mcp/`,
      `${origin}/mcp/calendar`,
      `${origin}/mcp/drive/`,
      "google.maru.example.com/mcp",
      "google.maru.example.com:8443/mcp/gmail",
    ]) {
      expect(parseGatewayUrl(typed)).toBe(typed.includes(":8443") ? `${origin}:8443` : origin);
    }
    expect(parseGatewayUrl("localhost:8787")).toBe("https://localhost:8787");
    expect(parseGatewayUrl("http://localhost:8787/mcp")).toBe("http://localhost:8787");
  });

  it("still refuses what is not a gateway address", () => {
    for (const bad of [
      "http://google.maru.example.com",
      "http://google.maru.example.com/mcp",
      "https://google.maru.example.com/mcp/photos",
      "https://google.maru.example.com/mcp/gmail/extra",
      "google.maru.example.com/other",
      "google.maru.example.com?next=1",
      "google.maru.example.com#top",
      "user:pass@google.maru.example.com",
      "https://user@google.maru.example.com/mcp",
      "google.maru.example.com/mcp?x=1",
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
