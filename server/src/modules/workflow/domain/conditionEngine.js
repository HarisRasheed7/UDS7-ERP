'use strict';

const { ERROR_CODES } = require('@platform/shared');
const { BusinessRuleError } = require('../../../utils/errors');

const FORBIDDEN_PATH_SEGMENTS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  '$',
  'process',
  'require',
  'globalThis'
]);

const FORBIDDEN_PATTERN_RE =
  /(?:eval\s*\(|new\s+Function\s*\(|<\s*script|javascript:|process\.|require\s*\(|\$\{)/i;

const MAX_AST_DEPTH = 12;

/**
 * Resolves a safe dot-notation field path against workflow context data without
 * accessing prototype chains or executing dynamic expressions.
 *
 * @param {object} context
 * @param {string} fieldPath
 * @returns {unknown}
 */
function resolveSafeFieldPath(context, fieldPath) {
  if (!fieldPath || typeof fieldPath !== 'string') {
    return undefined;
  }

  const segments = fieldPath.split('.');
  let current = context;

  for (const segment of segments) {
    if (FORBIDDEN_PATH_SEGMENTS.has(segment)) {
      throw new BusinessRuleError(
        `Unsafe field path segment "${segment}" is forbidden in workflow conditions.`,
        ERROR_CODES.BUSINESS_RULE_VIOLATION
      );
    }
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }
    if (!Object.prototype.hasOwnProperty.call(current, segment)) {
      return undefined;
    }
    current = current[segment];
  }

  return current;
}

/**
 * Validates that a declarative workflow condition AST contains no dangerous identifiers,
 * excessive recursion depth, or embedded script strings.
 *
 * @param {unknown} node
 * @param {number} [depth]
 * @returns {true}
 */
function validateConditionTree(node, depth = 0) {
  if (node === null || node === undefined) {
    return true;
  }
  if (depth > MAX_AST_DEPTH) {
    throw new BusinessRuleError(
      'Workflow condition nesting exceeds maximum allowed depth.',
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }
  if (typeof node !== 'object' || Array.isArray(node)) {
    throw new BusinessRuleError(
      'Workflow condition node must be a declarative JSON object.',
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }

  if (typeof node.combinator === 'string') {
    const combinator = node.combinator.toUpperCase();
    if (!['AND', 'OR', 'NOT'].includes(combinator)) {
      throw new BusinessRuleError(
        `Unsupported condition combinator "${node.combinator}".`,
        ERROR_CODES.BUSINESS_RULE_VIOLATION
      );
    }
    if (!Array.isArray(node.rules) || node.rules.length === 0) {
      throw new BusinessRuleError(
        `Condition combinator "${combinator}" requires a non-empty rules array.`,
        ERROR_CODES.BUSINESS_RULE_VIOLATION
      );
    }
    for (const child of node.rules) {
      validateConditionTree(child, depth + 1);
    }
    return true;
  }

  if (typeof node.field !== 'string' || typeof node.operator !== 'string') {
    throw new BusinessRuleError(
      'Condition predicate must define field and operator.',
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }

  for (const segment of node.field.split('.')) {
    if (FORBIDDEN_PATH_SEGMENTS.has(segment)) {
      throw new BusinessRuleError(
        `Forbidden identifier "${segment}" rejected in workflow condition.`,
        ERROR_CODES.BUSINESS_RULE_VIOLATION
      );
    }
  }

  const serializedValues = JSON.stringify({ value: node.value, valueTo: node.valueTo });
  if (serializedValues && FORBIDDEN_PATTERN_RE.test(serializedValues)) {
    throw new BusinessRuleError(
      'Unsafe script pattern rejected inside workflow condition value.',
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }

  if (node.operator === 'BETWEEN' && (node.value === undefined || node.valueTo === undefined)) {
    throw new BusinessRuleError(
      'BETWEEN condition requires both value and valueTo bounds.',
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }

  return true;
}

function toComparableNumber(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '' && !Number.isNaN(Number(val))) {
    return Number(val);
  }
  return null;
}

function evaluateLeafCondition(node, context) {
  const actual = resolveSafeFieldPath(context, node.field);
  const op = String(node.operator).toUpperCase();
  const expected = node.value;

  switch (op) {
    case 'IS_NULL':
      return actual === null || actual === undefined || actual === '';
    case 'IS_NOT_NULL':
      return actual !== null && actual !== undefined && actual !== '';
    case '=':
      return actual === expected || String(actual ?? '') === String(expected ?? '');
    case '!=':
      return actual !== expected && String(actual ?? '') !== String(expected ?? '');
    case '>':
    case '<':
    case '>=':
    case '<=': {
      const left = toComparableNumber(actual);
      const right = toComparableNumber(expected);
      if (left !== null && right !== null) {
        if (op === '>') return left > right;
        if (op === '<') return left < right;
        if (op === '>=') return left >= right;
        return left <= right;
      }
      if (actual === null || actual === undefined || expected === null || expected === undefined) {
        return false;
      }
      const leftStr = String(actual);
      const rightStr = String(expected);
      if (op === '>') return leftStr > rightStr;
      if (op === '<') return leftStr < rightStr;
      if (op === '>=') return leftStr >= rightStr;
      return leftStr <= rightStr;
    }
    case 'BETWEEN': {
      const left = toComparableNumber(actual);
      const low = toComparableNumber(expected);
      const high = toComparableNumber(node.valueTo);
      if (left !== null && low !== null && high !== null) {
        return left >= low && left <= high;
      }
      if (actual === null || actual === undefined) return false;
      return String(actual) >= String(expected) && String(actual) <= String(node.valueTo);
    }
    case 'IN': {
      const list = Array.isArray(expected) ? expected : [];
      return list.some((item) => item === actual || String(item) === String(actual ?? ''));
    }
    case 'NOT_IN': {
      const list = Array.isArray(expected) ? expected : [];
      return !list.some((item) => item === actual || String(item) === String(actual ?? ''));
    }
    case 'CONTAINS': {
      if (Array.isArray(actual)) {
        return actual.includes(expected);
      }
      return (
        typeof actual === 'string' &&
        actual.toLowerCase().includes(String(expected || '').toLowerCase())
      );
    }
    case 'NOT_CONTAINS': {
      if (Array.isArray(actual)) {
        return !actual.includes(expected);
      }
      return (
        typeof actual === 'string' &&
        !actual.toLowerCase().includes(String(expected || '').toLowerCase())
      );
    }
    case 'STARTS_WITH':
      return (
        typeof actual === 'string' &&
        actual.toLowerCase().startsWith(String(expected || '').toLowerCase())
      );
    case 'ENDS_WITH':
      return (
        typeof actual === 'string' &&
        actual.toLowerCase().endsWith(String(expected || '').toLowerCase())
      );
    default:
      throw new BusinessRuleError(
        `Unsupported workflow condition operator "${op}".`,
        ERROR_CODES.BUSINESS_RULE_VIOLATION
      );
  }
}

/**
 * Evaluates a declarative condition AST deterministically without code execution.
 * Empty/null conditions evaluate to `true`.
 *
 * @param {unknown} node
 * @param {object} context
 * @param {number} [depth]
 * @returns {boolean}
 */
function evaluateConditionTree(node, context = {}, depth = 0) {
  if (node === null || node === undefined) {
    return true;
  }
  validateConditionTree(node, depth);

  if (typeof node.combinator === 'string') {
    const combinator = node.combinator.toUpperCase();
    if (combinator === 'AND') {
      return node.rules.every((rule) => evaluateConditionTree(rule, context, depth + 1));
    }
    if (combinator === 'OR') {
      return node.rules.some((rule) => evaluateConditionTree(rule, context, depth + 1));
    }
    if (combinator === 'NOT') {
      return !node.rules.some((rule) => evaluateConditionTree(rule, context, depth + 1));
    }
  }

  return evaluateLeafCondition(node, context);
}

/**
 * Validates integrity of workflow states, transitions, and approval rules before save/publish.
 * @param {object} spec
 */
function validateWorkflowVersionSpec(spec) {
  const states = Array.isArray(spec.states) ? spec.states : [];
  const transitions = Array.isArray(spec.transitions) ? spec.transitions : [];
  const approvalRules = Array.isArray(spec.approvalRules) ? spec.approvalRules : [];

  const stateKeys = new Set();
  for (const state of states) {
    const key = String(state.key || '').toUpperCase();
    if (!key || stateKeys.has(key)) {
      throw new BusinessRuleError(
        `Duplicate or empty workflow state key "${state.key}".`,
        ERROR_CODES.BUSINESS_RULE_VIOLATION
      );
    }
    stateKeys.add(key);
  }

  const initialState = String(spec.initialState || '').toUpperCase();
  if (!stateKeys.has(initialState)) {
    throw new BusinessRuleError(
      `Initial state "${initialState}" must be declared in workflow states.`,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }

  const ruleMap = new Map();
  for (const rule of approvalRules) {
    const ruleKey = String(rule.ruleKey || '').toLowerCase();
    if (!ruleKey || ruleMap.has(ruleKey)) {
      throw new BusinessRuleError(
        `Duplicate or invalid approval rule key "${rule.ruleKey}".`,
        ERROR_CODES.BUSINESS_RULE_VIOLATION
      );
    }
    if (
      rule.minAmount !== null &&
      rule.minAmount !== undefined &&
      rule.maxAmount !== null &&
      rule.maxAmount !== undefined &&
      Number(rule.minAmount) > Number(rule.maxAmount)
    ) {
      throw new BusinessRuleError(
        `Approval rule "${ruleKey}" minAmount cannot exceed maxAmount.`,
        ERROR_CODES.BUSINESS_RULE_VIOLATION
      );
    }
    for (const targetState of [
      rule.approvedNextState,
      rule.rejectedNextState,
      rule.returnedNextState
    ]) {
      const norm = String(targetState || '').toUpperCase();
      if (!stateKeys.has(norm)) {
        throw new BusinessRuleError(
          `Approval rule "${ruleKey}" target state "${norm}" is not defined in workflow states.`,
          ERROR_CODES.BUSINESS_RULE_VIOLATION
        );
      }
    }
    validateConditionTree(rule.condition);
    validateConditionTree(rule.autoApproveCondition);

    const stepKeys = new Set();
    for (const step of rule.steps || []) {
      if (stepKeys.has(step.stepKey)) {
        throw new BusinessRuleError(
          `Duplicate stepKey "${step.stepKey}" in approval rule "${ruleKey}".`,
          ERROR_CODES.BUSINESS_RULE_VIOLATION
        );
      }
      stepKeys.add(step.stepKey);

      if (step.assignmentType === 'USER' && !step.userId) {
        throw new BusinessRuleError(
          `Approval step "${step.stepKey}" with assignmentType USER requires userId.`,
          ERROR_CODES.BUSINESS_RULE_VIOLATION
        );
      }
      if (
        (step.assignmentType === 'ROLE' || step.assignmentType === 'MANAGER_CHAIN') &&
        !step.roleCode
      ) {
        throw new BusinessRuleError(
          `Approval step "${step.stepKey}" requires roleCode for ${step.assignmentType} assignment.`,
          ERROR_CODES.BUSINESS_RULE_VIOLATION
        );
      }
      if (step.assignmentType === 'DYNAMIC_PATH' && !step.dynamicPath) {
        throw new BusinessRuleError(
          `Approval step "${step.stepKey}" with DYNAMIC_PATH assignment requires dynamicPath.`,
          ERROR_CODES.BUSINESS_RULE_VIOLATION
        );
      }
    }

    ruleMap.set(ruleKey, rule);
  }

  const transitionKeys = new Set();
  for (const tr of transitions) {
    const tKey = String(tr.key || '').toLowerCase();
    if (!tKey || transitionKeys.has(tKey)) {
      throw new BusinessRuleError(
        `Duplicate or empty transition key "${tr.key}".`,
        ERROR_CODES.BUSINESS_RULE_VIOLATION
      );
    }
    transitionKeys.add(tKey);

    if (
      !stateKeys.has(String(tr.fromState).toUpperCase()) ||
      !stateKeys.has(String(tr.toState).toUpperCase())
    ) {
      throw new BusinessRuleError(
        `Transition "${tKey}" references undefined fromState/toState.`,
        ERROR_CODES.BUSINESS_RULE_VIOLATION
      );
    }
    if (tr.requiresApproval && !tr.approvalRuleKey) {
      throw new BusinessRuleError(
        `Approval-gated transition "${tKey}" must specify approvalRuleKey.`,
        ERROR_CODES.BUSINESS_RULE_VIOLATION
      );
    }
    if (tr.approvalRuleKey && !ruleMap.has(String(tr.approvalRuleKey).toLowerCase())) {
      throw new BusinessRuleError(
        `Transition "${tKey}" references unknown approvalRuleKey "${tr.approvalRuleKey}".`,
        ERROR_CODES.BUSINESS_RULE_VIOLATION
      );
    }
    validateConditionTree(tr.condition);
  }

  return true;
}

module.exports = {
  resolveSafeFieldPath,
  validateConditionTree,
  evaluateConditionTree,
  validateWorkflowVersionSpec
};
