import http from "node:http";

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  raw += chunk;
});
process.stdin.on("end", () => {
  const req = http.request(
    {
      hostname: "127.0.0.1",
      port: 47100,
      path: "/call",
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(raw),
      },
    },
    (res) => {
      res.pipe(process.stdout);
      res.on("end", () => {
        process.exit(res.statusCode === 200 ? 0 : 1);
      });
    },
  );
  req.on("error", () => {
    process.exit(1);
  });
  req.end(raw);
});
