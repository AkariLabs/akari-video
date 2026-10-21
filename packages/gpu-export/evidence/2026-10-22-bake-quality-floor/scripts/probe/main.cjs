const { app, BrowserWindow } = require("electron");
const path = require("node:path");

app.commandLine.appendSwitch("disable-gpu-sandbox");
app.whenReady().then(async () => {
  const window = new BrowserWindow({
    show: false,
    width: 320,
    height: 200,
    webPreferences: { nodeIntegration: false, contextIsolation: true, backgroundThrottling: false },
  });
  window.webContents.on("console-message", (event) => {
    if (event?.message) process.stderr.write(`[renderer] ${event.message}\n`);
  });
  try {
    await window.loadFile(path.join(__dirname, "index.html"));
    const result = await window.webContents.executeJavaScript("window.__probe()", true);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    app.exit(0);
  } catch (error) {
    process.stderr.write(`probe failed: ${error?.stack ?? error}\n`);
    app.exit(2);
  }
});
