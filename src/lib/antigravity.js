'use strict';

const registry = require('../providers/ls-daemon-registry');

module.exports = {
  isLoopbackLsAddress: registry.isLoopbackLsAddress,
  discoverAllLiveDaemons: registry.discoverAllLiveDaemons,
  discoverLiveDaemon: registry.discoverLiveDaemon,
  resolveVerifiedConnection: registry.resolveVerifiedConnection,
  invalidateDaemonCache: registry.invalidateDaemonCache,
  resolveAgyCliExe: registry.resolveAgyCliExe,
  getLsInfo: registry.getLsInfo,
  callLs: registry.callLs,
  callCascadeRpc: registry.callCascadeRpc,
  ping: registry.ping,
  createConversation: registry.createConversation,
  sendToExistingConversation: registry.sendToExistingConversation,
  dispatchPromptToChat: registry.dispatchPromptToChat,
  getRunState: registry.getRunState,
  // v1.0.0 multi-daemon registry exports
  probeDaemonUserStatus: registry.probeDaemonUserStatus,
  listActiveDaemonsWithIdentity: registry.listActiveDaemonsWithIdentity,
  findDaemonByEmail: registry.findDaemonByEmail,
  waitForDaemonByEmail: registry.waitForDaemonByEmail,
  dispatchToDaemon: registry.dispatchToDaemon,
};
