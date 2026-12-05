'use strict';

const launcher = require('../providers/surface-launcher');

module.exports = {
  PRESETS: launcher.PRESETS,
  VERIFY_GOOGLE_URL: launcher.VERIFY_GOOGLE_URL,
  cleanDesktopLaunchEnv: launcher.cleanDesktopLaunchEnv,
  bringWindowToFrontWin32: launcher.bringWindowToFrontWin32,
  bringAgToFront: launcher.bringAgToFront,
  openConsole: launcher.openConsole,
  loginChatGPT: launcher.loginChatGPT,
  loginCodex: launcher.loginCodex,
  loginGitHub: launcher.loginGitHub,
  openAgIde: launcher.openAgIde,
  openAgAgent: launcher.openAgAgent,
  openAgCli: launcher.openAgCli,
  openAntigravity: launcher.openAntigravity,
  openAgentApp: launcher.openAgentApp,
  openIsolatedAntigravity: launcher.openIsolatedAntigravity,
  openNickWindow: launcher.openNickWindow,
  resolveAgIdeExe: launcher.resolveAgIdeExe,
  resolveAgAgentExe: launcher.resolveAgAgentExe,
  resolveAgCliExe: launcher.resolveAgCliExe,
  resolveAntigravityExe: launcher.resolveAntigravityExe,
  resolveCockpitToolsExe: launcher.resolveCockpitToolsExe,
  openCockpitTools: launcher.openCockpitTools,
  verifyNickWeb: launcher.verifyNickWeb,
  resolveProfileDir: launcher.resolveProfileDir,
  chatgptAction: launcher.chatgptAction,
  addApiProvider: launcher.addApiProvider,
  surfaceLogin: launcher.surfaceLogin,
  loginNick: launcher.loginNick,
};
