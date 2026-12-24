const stub = process.env.CLASSIFY_STUB_PLATFORM;
if (stub === "darwin" || stub === "linux" || stub === "win32") {
  Object.defineProperty(process, "platform", {
    value: stub,
    configurable: true,
    enumerable: true,
    writable: false,
  });
}
