'use strict';

const planner = require('../orchestrator/execution-planner');
const builder = require('../orchestrator/prompt-builder');

module.exports = {
  canUsePrimarySwarmWindow: planner.canUsePrimarySwarmWindow,
  planTaskAgExecution: planner.planTaskAgExecution,
  launchMechanismForNick: planner.launchMechanismForNick,
  shouldPushTaskToPrimaryChat: planner.shouldPushTaskToPrimaryChat,
  pickPrimarySwarmModel: planner.pickPrimarySwarmModel,
  findNick: planner.findNick,
  nickMatchesId: planner.nickMatchesId,
  buildNickLookupMap: planner.buildNickLookupMap,
  buildTaskPrompt: builder.buildTaskPrompt,
  buildSecondaryAgPrompt: builder.buildSecondaryAgPrompt,
  buildPrimaryDispatchPlan: builder.buildPrimaryDispatchPlan,
  buildSecondaryDispatches: builder.buildSecondaryDispatches,
  buildRefreshModelsPrompt: builder.buildRefreshModelsPrompt,
};
