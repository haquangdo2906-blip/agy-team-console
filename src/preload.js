'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('api', {
  statusAll: invoke('status:all'),
  loadModels: invoke('models:load'),
  refreshModelsPrompt: invoke('models:refreshPrompt'),
  refreshModelsLive: invoke('models:refreshLive'),
  listTasks: invoke('tasks:list'),
  saveTask: invoke('tasks:save'),
  deleteTask: invoke('tasks:delete'),
  validateTask: invoke('tasks:validate'),
  taskPrompt: invoke('tasks:prompt'),
  chooseProject: invoke('project:choose'),
  copy: invoke('clipboard:write'),
  agInfo: invoke('ag:info'),
  agCreate: invoke('ag:create'),
  agRunState: invoke('ag:runState'),
  swarmBoard: invoke('swarm:board'),
  swarmMembers: invoke('swarm:members'),
  swarmSessions: invoke('swarm:sessions'),
  loginChatGPT: invoke('acct:loginChatGPT'),
  loginCodex: invoke('acct:loginCodex'),
  openAntigravity: invoke('acct:openAntigravity'),
  chatgptAction: invoke('acct:chatgptAction'),
  addProvider: invoke('acct:addProvider'),
  presets: invoke('acct:presets'),
  loginGitHub: invoke('acct:loginGitHub'),
  surfaceLogin: invoke('acct:surfaceLogin'),
  officeStatus: invoke('office:status'),
  officeStart: invoke('office:start'),
  officeStop: invoke('office:stop'),
  officeShow: invoke('office:show'),
  officeHide: invoke('office:hide'),
  officeReload: invoke('office:reload'),
  officeOpenExternal: invoke('office:openExternal'),
  officeCopyPassword: invoke('office:copyPassword'),
  officeChooseFloor: invoke('office:chooseFloor'),
});
