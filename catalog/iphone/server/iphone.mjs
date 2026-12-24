const MESSAGE = "The iPhone connection runs on the computer the iPhone plugs into, through Classify Server. Update Classify Server, then connect the iPhone again.";

function reply(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index = buffer.indexOf("\n");
  while (index >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    index = buffer.indexOf("\n");
    let message = null;
    try {
      message = JSON.parse(line);
    } catch {
      message = null;
    }
    if (message === null || message.id === undefined || message.id === null) continue;
    if (message.method === "initialize") {
      reply({
        jsonrpc: "2.0",
        id: message.id,
        result: { protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "iphone", version: "1.0.0" } },
      });
    } else {
      reply({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: MESSAGE } });
    }
  }
});
process.stdin.on("end", () => process.exit(0));
