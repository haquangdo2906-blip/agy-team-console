'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

const bridgeApi = Object.freeze({
  appSnapshot: invoke('app:snapshot'),
  statusAll: invoke('status:all'),
  loadModels: invoke('models:load'),
  refreshModelsPrompt: invoke('models:refreshPrompt'),
  refreshModelsLive: invoke('models:refreshLive'),
  nickCatalog: invoke('nicks:catalog'),
  refreshNickQuota: invoke('nicks:refreshQuota'),
  saveNick: invoke('nicks:save'),
  deleteNick: invoke('nicks:delete'),
  loginNick: invoke('nicks:login'),
  activateNick: invoke('nicks:activate'),
  openNick: invoke('nicks:open'),
  listTasks: invoke('tasks:list'),
  saveTask: invoke('tasks:save'),
  deleteTask: invoke('tasks:delete'),
  validateTask: invoke('tasks:validate'),
  taskPrompt: invoke('tasks:prompt'),
  secondaryAgPrompt: invoke('tasks:secondaryAgPrompt'),
  prepareDispatch: invoke('tasks:prepareDispatch'),
  chooseProject: invoke('project:choose'),
  pickConversation: invoke('ag:pickConversation'),
  copy: invoke('clipboard:write'),
  agInfo: invoke('ag:info'),
  agConversations: invoke('ag:conversations'),
  agCreate: invoke('ag:create'),
  agDispatchChat: invoke('ag:dispatchChat'),
  agRunState: invoke('ag:runState'),
  swarmBoard: invoke('swarm:board'),
  swarmTranscript: invoke('swarm:transcript'),
  swarmMembers: invoke('swarm:members'),
  swarmSessions: invoke('swarm:sessions'),
  loginChatGPT: invoke('acct:loginChatGPT'),
  loginCodex: invoke('acct:loginCodex'),
  openAgIde: invoke('acct:openAgIde'),
  openAgAgent: invoke('acct:openAgAgent'),
  openAgCli: invoke('acct:openAgCli'),
  openAntigravity: invoke('acct:openAntigravity'),
  openCockpit: invoke('acct:openCockpit'),
  verifyNickWeb: invoke('acct:verifyWeb'),
  openAiStudioKeyPage: invoke('acct:openAiStudioKeyPage'),
  chatgptAction: invoke('acct:chatgptAction'),
  addProvider: invoke('acct:addProvider'),
  presets: invoke('acct:presets'),
  loginGitHub: invoke('acct:loginGitHub'),
  surfaceLogin: invoke('acct:surfaceLogin'),
  officeStatus: invoke('office:status'),
  officeSetMouseMode: invoke('office:setMouseMode'),
  officeSetLowLag: invoke('office:setLowLag'),
  officeStart: invoke('office:start'),
  officeStop: invoke('office:stop'),
  officeShow: invoke('office:show'),
  officeHide: invoke('office:hide'),
  officeReload: invoke('office:reload'),
  officeOpenExternal: invoke('office:openExternal'),
  officeCopyPassword: invoke('office:copyPassword'),
  officeChooseFloor: invoke('office:chooseFloor'),
  overlayStatus: invoke('overlay:status'),
  overlayToggle: invoke('overlay:toggle'),
  onOverlayChanged: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_e, st) => cb(st);
    ipcRenderer.on('overlay:changed', handler);
    return () => ipcRenderer.removeListener('overlay:changed', handler);
  },
  onStateEvent: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_e, evt) => cb(evt);
    ipcRenderer.on('state:event', handler);
    return () => ipcRenderer.removeListener('state:event', handler);
  },
});

contextBridge.exposeInMainWorld('api', bridgeApi);
contextBridge.exposeInMainWorld('agy', bridgeApi);
