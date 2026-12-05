'use strict';

const { registerWorkflowRoutes } = require('./api/workflow.routes');
const workflowService = require('./application/workflow.service');
const workflowEngine = require('./domain/engine');
const workflowConditionEngine = require('./domain/conditionEngine');

module.exports = {
  registerWorkflowRoutes,
  workflowService,
  workflowEngine,
  workflowConditionEngine,
  assertRecordTransitionAuthorized: workflowService.assertRecordTransitionAuthorized,
  registerActionHandler: workflowService.registerActionHandler
};
