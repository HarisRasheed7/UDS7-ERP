'use strict';

const { BusinessRuleError } = require('../../../utils/errors');

const FORBIDDEN_PATTERNS = [
  /<\s*script/i,
  /javascript:/i,
  /\beval\s*\(/i,
  /\bFunction\s*\(/,
  /\brequire\s*\(/,
  /\bimport\s*\(/,
  /\bprocess\b/,
  /\bglobalThis\b/,
  /\bwindow\b/,
  /\bdocument\b/,
  /__proto__/,
  /\bconstructor\b/,
  /\bprototype\b/,
  /=>/,
  /\$\{/,
  /;/,
  /=/
];

const WHITELISTED_FUNCTIONS = new Set(['ROUND', 'ABS', 'MIN', 'MAX', 'COALESCE', 'CONCAT']);

/**
 * Tokenizes a sandboxed formula expression strictly into numbers, safe strings, identifiers,
 * arithmetic operators, commas, and parentheses without using JS evaluation.
 */
function tokenizeFormula(expr) {
  if (typeof expr !== 'string' || !expr.trim()) {
    throw new BusinessRuleError('Formula expression cannot be empty.');
  }

  for (const pattern of FORBIDDEN_PATTERNS) {
    if (pattern.test(expr)) {
      throw new BusinessRuleError(
        'Formula expression contains forbidden syntax or code-injection tokens.'
      );
    }
  }

  const tokens = [];
  let i = 0;
  const len = expr.length;

  while (i < len) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(expr[i + 1] || ''))) {
      let numStr = '';
      let seenDot = false;
      while (i < len && (/[0-9]/.test(expr[i]) || (expr[i] === '.' && !seenDot))) {
        if (expr[i] === '.') seenDot = true;
        numStr += expr[i++];
      }
      tokens.push({ type: 'NUMBER', value: Number(numStr) });
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      let strVal = '';
      while (i < len && expr[i] !== quote) {
        if (expr[i] === '\\' && i + 1 < len) {
          i++;
        }
        strVal += expr[i++];
      }
      if (i >= len || expr[i] !== quote) {
        throw new BusinessRuleError('Unterminated string literal inside formula expression.');
      }
      i++;
      tokens.push({ type: 'STRING', value: strVal });
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      let ident = '';
      while (i < len && /[A-Za-z0-9_]/.test(expr[i])) {
        ident += expr[i++];
      }
      tokens.push({ type: 'IDENT', value: ident });
      continue;
    }

    if ('+-*/%(),'.includes(ch)) {
      tokens.push({ type: 'PUNCT', value: ch });
      i++;
      continue;
    }

    throw new BusinessRuleError(`Unsupported character "${ch}" in formula expression.`);
  }

  return tokens;
}

/**
 * Recursive-descent AST parser for deterministic, zero-eval expressions.
 */
function parseFormulaAst(expr) {
  const tokens = tokenizeFormula(expr);
  let pos = 0;

  function peek() {
    return tokens[pos] || null;
  }

  function consume(expectedValue = null) {
    const tok = tokens[pos];
    if (!tok) {
      throw new BusinessRuleError('Unexpected end of formula expression.');
    }
    if (expectedValue !== null && tok.value !== expectedValue) {
      throw new BusinessRuleError(`Expected "${expectedValue}" in formula near "${tok.value}".`);
    }
    pos++;
    return tok;
  }

  function parseExpression() {
    let left = parseTerm();
    while (peek() && peek().type === 'PUNCT' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const right = parseTerm();
      left = { kind: 'BINARY', op, left, right };
    }
    return left;
  }

  function parseTerm() {
    let left = parseUnary();
    while (
      peek() &&
      peek().type === 'PUNCT' &&
      (peek().value === '*' || peek().value === '/' || peek().value === '%')
    ) {
      const op = consume().value;
      const right = parseUnary();
      left = { kind: 'BINARY', op, left, right };
    }
    return left;
  }

  function parseUnary() {
    if (peek() && peek().type === 'PUNCT' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      return { kind: 'UNARY', op, operand: parseUnary() };
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const tok = peek();
    if (!tok) {
      throw new BusinessRuleError('Incomplete formula expression.');
    }

    if (tok.type === 'NUMBER') {
      consume();
      return { kind: 'LITERAL', value: tok.value };
    }

    if (tok.type === 'STRING') {
      consume();
      return { kind: 'LITERAL', value: tok.value };
    }

    if (tok.type === 'PUNCT' && tok.value === '(') {
      consume('(');
      const inner = parseExpression();
      consume(')');
      return inner;
    }

    if (tok.type === 'IDENT') {
      const name = consume().value;
      if (peek() && peek().type === 'PUNCT' && peek().value === '(') {
        const upperFn = name.toUpperCase();
        if (!WHITELISTED_FUNCTIONS.has(upperFn)) {
          throw new BusinessRuleError(
            `Function "${name}" is not permitted in formula expressions.`
          );
        }
        consume('(');
        const args = [];
        if (!(peek() && peek().type === 'PUNCT' && peek().value === ')')) {
          args.push(parseExpression());
          while (peek() && peek().type === 'PUNCT' && peek().value === ',') {
            consume(',');
            args.push(parseExpression());
          }
        }
        consume(')');
        return { kind: 'CALL', fn: upperFn, args };
      }

      if (name === '__proto__' || name === 'constructor' || name === 'prototype') {
        throw new BusinessRuleError(`Disallowed identifier "${name}" in formula expression.`);
      }
      return { kind: 'VAR', name };
    }

    throw new BusinessRuleError(`Unexpected token "${tok.value}" in formula expression.`);
  }

  const ast = parseExpression();
  if (pos < tokens.length) {
    throw new BusinessRuleError(`Unexpected trailing token "${tokens[pos].value}" in formula.`);
  }
  return ast;
}

function validateFormulaExpression(expr) {
  parseFormulaAst(expr);
  return true;
}

function evalAstNode(node, scope) {
  switch (node.kind) {
    case 'LITERAL':
      return node.value;
    case 'VAR': {
      if (scope && Object.hasOwn(scope, node.name)) {
        return scope[node.name];
      }
      return null;
    }
    case 'UNARY': {
      const val = Number(evalAstNode(node.operand, scope));
      if (!Number.isFinite(val)) return null;
      return node.op === '-' ? -val : val;
    }
    case 'BINARY': {
      const leftRaw = evalAstNode(node.left, scope);
      const rightRaw = evalAstNode(node.right, scope);
      if (node.op === '+' && (typeof leftRaw === 'string' || typeof rightRaw === 'string')) {
        return `${leftRaw ?? ''}${rightRaw ?? ''}`;
      }
      const left = Number(leftRaw ?? 0);
      const right = Number(rightRaw ?? 0);
      if (!Number.isFinite(left) || !Number.isFinite(right)) return null;
      if (node.op === '+') return left + right;
      if (node.op === '-') return left - right;
      if (node.op === '*') return left * right;
      if (node.op === '/') return right === 0 ? null : left / right;
      if (node.op === '%') return right === 0 ? null : left % right;
      return null;
    }
    case 'CALL': {
      const evaluatedArgs = node.args.map((arg) => evalAstNode(arg, scope));
      switch (node.fn) {
        case 'ROUND': {
          const val = Number(evaluatedArgs[0] ?? 0);
          const digits = Math.min(Math.max(Number(evaluatedArgs[1] ?? 0), 0), 6);
          if (!Number.isFinite(val)) return null;
          const factor = 10 ** digits;
          return Math.round(val * factor) / factor;
        }
        case 'ABS': {
          const val = Number(evaluatedArgs[0] ?? 0);
          return Number.isFinite(val) ? Math.abs(val) : null;
        }
        case 'MIN': {
          const nums = evaluatedArgs.map(Number).filter(Number.isFinite);
          return nums.length > 0 ? Math.min(...nums) : null;
        }
        case 'MAX': {
          const nums = evaluatedArgs.map(Number).filter(Number.isFinite);
          return nums.length > 0 ? Math.max(...nums) : null;
        }
        case 'COALESCE':
          return evaluatedArgs.find((v) => v !== null && v !== undefined && v !== '') ?? null;
        case 'CONCAT':
          return evaluatedArgs
            .map((v) => (v === null || v === undefined ? '' : String(v)))
            .join('');
        default:
          return null;
      }
    }
    default:
      return null;
  }
}

/**
 * Safely evaluates a validated formula expression against an isolated null-prototype lookup map.
 */
function evaluateSafeFormula(expr, contextValues = {}) {
  const ast = parseFormulaAst(expr);
  const isolatedScope = Object.create(null);
  if (contextValues && typeof contextValues === 'object') {
    for (const [k, v] of Object.entries(contextValues)) {
      if (k !== '__proto__' && k !== 'constructor' && k !== 'prototype') {
        isolatedScope[k] = v;
      }
    }
  }
  const raw = evalAstNode(ast, isolatedScope);
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? Number(raw.toFixed(4)) : null;
  }
  return raw;
}

module.exports = {
  WHITELISTED_FUNCTIONS,
  tokenizeFormula,
  parseFormulaAst,
  validateFormulaExpression,
  evaluateSafeFormula
};
