/*
 * Preload bridge for the desktop shell.
 * Keep this minimal: the shared web UI talks to ui-server over HTTP.
 * Desktop-only helpers can be exposed here later (tray, settings path, etc.).
 */
const { contextBridge } = require("electron");

contextBridge.exposeInMainWorld("remoteTypistDesktop", {
  platform: process.platform,
  isDesktop: true,
});
