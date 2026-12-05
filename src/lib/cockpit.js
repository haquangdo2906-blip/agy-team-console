'use strict';

const cockpitWsClient = require('../providers/cockpit-ws-client');
const codexManager = require('../providers/codex-manager');

module.exports = {
  resolveCockpitDir: cockpitWsClient.resolveCockpitDir,
  resolveCockpitToolsExe: cockpitWsClient.resolveCockpitToolsExe,
  readServerConfig: cockpitWsClient.readServerConfig,
  readCurrentAccountJsonMeta: cockpitWsClient.readCurrentAccountJsonMeta,
  getAutomationStatus: cockpitWsClient.getAutomationStatus,
  hasAutomationReady: cockpitWsClient.hasAutomationReady,
  callCockpitWs: cockpitWsClient.callCockpitWs,
  getAccounts: cockpitWsClient.getAccounts,
  getLiveCockpitAccounts: cockpitWsClient.getLiveCockpitAccounts,
  getAccountsWithTokens: cockpitWsClient.getAccountsWithTokens,
  switchAccount: cockpitWsClient.switchAccount,
  switchCockpitAccount: cockpitWsClient.switchCockpitAccount,
  sendAutomation: cockpitWsClient.sendAutomation,
  PersistentCockpitWsClient: cockpitWsClient.PersistentCockpitWsClient,
  switchCodexAuthFromProfile: codexManager.switchCodexAuthFromProfile,
  switchCodexAuthAsync: codexManager.switchCodexAuthAsync,
  ensureSharedCodexAssets: codexManager.ensureSharedCodexAssets,
  extractCodexAuthSafeMeta: codexManager.extractCodexAuthSafeMeta,
};
