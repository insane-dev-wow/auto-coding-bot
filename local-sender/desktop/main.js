/*
 * Electron operator shell.
 * Starts the shared ui-server (same as `node ui-server.js`) and opens it in a window.
 * Web users keep using the browser against the same server.
 */
const path = require("path");
const { app, BrowserWindow, shell } = require("electron");
const { PORTS } = require("@remote-typist/core");
const { startUiServer, stopUiServer } = require("../ui-server");

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {string | null} */
let uiUrl = null;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

async function createWindow() {
  const started = await startUiServer({
    port: Number(process.env.UI_PORT || PORTS.operatorUi),
  });
  uiUrl = started.url;

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 640,
    title: "Black Rabbit",
    backgroundColor: "#0f1419",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(uiUrl);
}

app.whenReady().then(async () => {
  try {
    await createWindow();
  } catch (err) {
    console.error("Failed to start Black Rabbit desktop:", err);
    app.exit(1);
  }

  app.on("activate", async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      try {
        await createWindow();
      } catch (err) {
        console.error(err);
      }
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  // Fire-and-forget; app exit should not hang on a stuck close.
  stopUiServer().catch(() => {});
});
