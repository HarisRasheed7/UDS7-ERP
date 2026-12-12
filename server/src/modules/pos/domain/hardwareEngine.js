'use strict';

const crypto = require('crypto');
const { ERROR_CODES, HTTP_STATUS, toDecimal, formatMoney } = require('@platform/shared');
const { AppError, BusinessRuleError } = require('../../../utils/errors');

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function assertStoreEodMakerCheckerSoD({ actorUserId, submittedByUserId }) {
  if (actorUserId && submittedByUserId && actorUserId === submittedByUserId) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.SOD_VIOLATION,
      message:
        'Segregation of Duties violation: store EOD submitter cannot reconcile their own close.'
    });
  }
}

/**
 * Normalizes scanner wedge input and extracts variable-price / variable-weight GS1/EAN-13 prefixes.
 */
function parseScannedBarcode(rawScan, profileConfig = {}) {
  const prefix = profileConfig.barcodePrefixStrip || profileConfig.barcode_prefix_strip || '';
  const suffix = profileConfig.barcodeSuffixStrip || profileConfig.barcode_suffix_strip || '';
  const enableVariableWeight =
    profileConfig.enableVariableWeightBarcode ??
    profileConfig.enable_variable_weight_barcode ??
    true;
  const weightUnit = profileConfig.weightUnitDefault || profileConfig.weight_unit_default || 'KG';

  let normalized = String(rawScan || '')
    .replaceAll(/[\r\n\t]+/g, '')
    .trim();
  if (prefix && normalized.startsWith(prefix)) {
    normalized = normalized.slice(prefix.length);
  }
  if (suffix && normalized.endsWith(suffix)) {
    normalized = normalized.slice(0, normalized.length - suffix.length);
  }
  normalized = normalized.trim();

  if (!normalized) {
    throw new BusinessRuleError('Scanned barcode cannot be empty after prefix/suffix stripping.');
  }

  let symbology = 'CODE128_SKU';
  let lookupCode = normalized;
  let embeddedWeight = null;
  let embeddedPrice = null;

  if (/^\d{13}$/.test(normalized)) {
    symbology = 'EAN13';
    if (enableVariableWeight && (normalized.startsWith('20') || normalized.startsWith('21'))) {
      symbology = 'EAN13_VARIABLE_PRICE';
      lookupCode = normalized.slice(2, 7);
      embeddedPrice = formatMoney(toDecimal(normalized.slice(7, 12)).dividedBy(100));
    } else if (
      enableVariableWeight &&
      (normalized.startsWith('22') || normalized.startsWith('23'))
    ) {
      symbology = 'EAN13_VARIABLE_WEIGHT';
      lookupCode = normalized.slice(2, 7);
      embeddedWeight = toDecimal(normalized.slice(7, 12)).dividedBy(1000).toFixed(4);
    }
  } else if (/^\d{12}$/.test(normalized)) {
    symbology = 'UPC_A';
  }

  return {
    rawScan: String(rawScan),
    normalizedBarcode: normalized,
    lookupCode,
    symbology,
    embeddedWeight,
    embeddedPrice,
    weightUnit: embeddedWeight ? weightUnit : null
  };
}

function padTwoColumnLine(left, right, width) {
  const l = String(left || '');
  const r = String(right || '');
  const space = Math.max(1, width - l.length - r.length);
  return `${l.slice(0, Math.max(1, width - r.length - 1))}${' '.repeat(space)}${r}`;
}

/**
 * Formats 80mm / 58mm thermal text receipt plus XSS-safe HTML fallback for browser printing.
 */
function buildPrintableReceiptArtifacts({
  documentType,
  register = {},
  profile = {},
  transaction = null,
  lines = [],
  payments = [],
  customTitle = null,
  customBody = null
}) {
  const paperWidth = profile?.receipt_paper_width || profile?.receiptPaperWidth || '80MM';
  const colWidth = paperWidth === '58MM' ? 32 : 42;
  const divider = '-'.repeat(colWidth);

  const out = [];
  const storeHeader = register.receipt_header || register.name || 'UDS7 Enterprise POS';
  out.push(storeHeader.toUpperCase().slice(0, colWidth));
  out.push(`${register.register_code || 'REG'} | ${documentType}`);
  out.push(divider);

  if (transaction) {
    out.push(padTwoColumnLine('Receipt:', transaction.transaction_number || 'N/A', colWidth));
    out.push(padTwoColumnLine('Type:', transaction.transaction_type || 'SALE', colWidth));
    out.push(divider);
    for (const line of lines) {
      const desc = `${line.quantity}x ${line.item_name || line.sku || 'Item'}`;
      out.push(padTwoColumnLine(desc, formatMoney(line.line_total || 0), colWidth));
    }
    out.push(divider);
    out.push(padTwoColumnLine('Subtotal', formatMoney(transaction.subtotal_amount || 0), colWidth));
    if (toDecimal(transaction.discount_amount || 0).gt(0)) {
      out.push(
        padTwoColumnLine('Discount', `-${formatMoney(transaction.discount_amount)}`, colWidth)
      );
    }
    out.push(padTwoColumnLine('Tax', formatMoney(transaction.tax_amount || 0), colWidth));
    out.push(padTwoColumnLine('TOTAL', formatMoney(transaction.total_amount || 0), colWidth));
    out.push(divider);
    for (const p of payments) {
      out.push(
        padTwoColumnLine(
          p.payment_method || 'TENDER',
          formatMoney(p.tendered_amount || 0),
          colWidth
        )
      );
    }
    if (toDecimal(transaction.change_due_amount || 0).gt(0)) {
      out.push(
        padTwoColumnLine('Change Due', formatMoney(transaction.change_due_amount), colWidth)
      );
    }
  } else {
    if (customTitle) out.push(String(customTitle).slice(0, colWidth));
    if (customBody) out.push(String(customBody));
  }

  out.push(divider);
  out.push((register.receipt_footer || 'Thank you!').slice(0, colWidth));

  const renderedPayload = out.join('\n');
  const payloadFormat = paperWidth === '58MM' ? 'HTML_58MM' : 'HTML_80MM';
  const fallbackHtml = `<article class="uds7-thermal-${paperWidth.toLowerCase()}"><pre>${escapeHtml(renderedPayload)}</pre></article>`;

  return {
    paperWidth,
    payloadFormat,
    renderedPayload,
    fallbackHtml
  };
}

function resolvePrinterFailureStatus(profile, fallbackOnFailure) {
  if (!fallbackOnFailure) {
    return { status: 'FAILED', fallbackChannel: null };
  }
  const mode = profile?.printer_fallback_mode || profile?.printerFallbackMode || 'BROWSER_PRINT';
  if (mode === 'EMAIL_RECEIPT') {
    return { status: 'FALLBACK_EMAIL', fallbackChannel: 'EMAIL_RECEIPT' };
  }
  if (mode === 'BROWSER_PRINT') {
    return { status: 'FALLBACK_BROWSER', fallbackChannel: 'BROWSER_PRINT' };
  }
  return { status: 'FAILED', fallbackChannel: 'MANUAL_QUEUE' };
}

/**
 * Evaluates printer contract against explicit simulator_mode without false-positive prints.
 */
function evaluatePrinterDriverDispatch({
  device,
  profile = null,
  currentRetryCount = 0,
  fallbackOnFailure = true
}) {
  const maxRetries = profile?.max_print_retries ?? profile?.maxPrintRetries ?? 3;
  if (!device) {
    const fb = resolvePrinterFailureStatus(profile, fallbackOnFailure);
    return {
      ok: false,
      status: fb.status,
      fallbackChannel: fb.fallbackChannel,
      retryCount: currentRetryCount,
      maxRetries,
      error: 'No receipt printer assigned to this register.'
    };
  }

  if (device.status === 'DISABLED' || device.status === 'OFFLINE') {
    const fb = resolvePrinterFailureStatus(profile, fallbackOnFailure);
    return {
      ok: false,
      status: fb.status,
      fallbackChannel: fb.fallbackChannel,
      retryCount: currentRetryCount + 1,
      maxRetries,
      error: `Printer "${device.device_code}" status is ${device.status}.`
    };
  }

  const sim = device.simulator_mode || device.simulatorMode || 'HEALTHY';
  if (sim === 'HEALTHY') {
    return {
      ok: true,
      status: 'PRINTED',
      fallbackChannel: null,
      retryCount: currentRetryCount,
      maxRetries,
      error: null
    };
  }

  const errorMap = {
    PAPER_OUT: 'Receipt printer reported PAPER_OUT sensor.',
    JAMMED: 'Receipt printer paper cutter JAMMED.',
    OFFLINE: 'Receipt printer connection is OFFLINE.',
    TIMEOUT: 'Receipt printer spooler timed out.',
    DECLINED: 'Printer driver rejected job format.'
  };

  const fb = resolvePrinterFailureStatus(profile, fallbackOnFailure);
  return {
    ok: false,
    status: fb.status,
    fallbackChannel: fb.fallbackChannel,
    retryCount: currentRetryCount + 1,
    maxRetries,
    error: errorMap[sim] || `Printer failure state: ${sim}.`
  };
}

function evaluateDrawerKick({ device, triggerReason, auditNote }) {
  if (triggerReason === 'NO_SALE' && (!auditNote || String(auditNote).trim().length < 2)) {
    throw new BusinessRuleError('Opening drawer for NO_SALE requires a clear audit note.');
  }

  if (!device) {
    return {
      kickStatus: 'FALLBACK_MANUAL',
      failureReason: 'No hardware cash drawer configured; cashier notified to open manually.'
    };
  }

  const sim = device.simulator_mode || device.simulatorMode || 'HEALTHY';
  if (device.status === 'DISABLED' || device.status === 'OFFLINE' || sim !== 'HEALTHY') {
    return {
      kickStatus: 'FALLBACK_MANUAL',
      failureReason: `Drawer device "${device.device_code}" unavailable (${device.status}/${sim}); manual key fallback logged.`
    };
  }

  return {
    kickStatus: 'OPENED',
    failureReason: null
  };
}

function evaluatePaymentTerminalIntent({ device, requestedAmount, intentType = 'AUTH_CAPTURE' }) {
  const amt = toDecimal(requestedAmount || 0);
  if (amt.lte(0)) {
    throw new BusinessRuleError('Payment terminal intent amount must be greater than zero.');
  }

  if (!device || device.status === 'DISABLED' || device.status === 'OFFLINE') {
    return {
      status: 'TIMEOUT',
      approvedAmount: '0.0000',
      authCode: null,
      cardBrand: null,
      cardLast4: null,
      failureReason: 'Payment terminal is disabled or offline.'
    };
  }

  const sim = device.simulator_mode || device.simulatorMode || 'HEALTHY';
  if (sim === 'DECLINED') {
    return {
      status: 'DECLINED',
      approvedAmount: '0.0000',
      authCode: null,
      cardBrand: 'VISA',
      cardLast4: '4242',
      failureReason: 'Card issuer declined transaction (simulated DECLINED contract).'
    };
  }

  if (sim === 'TIMEOUT' || sim === 'OFFLINE') {
    return {
      status: 'TIMEOUT',
      approvedAmount: '0.0000',
      authCode: null,
      cardBrand: null,
      cardLast4: null,
      failureReason: `Terminal bridge timed out under ${sim} contract.`
    };
  }

  const authCode = `${intentType === 'REFUND' ? 'RF' : 'AU'}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  return {
    status: 'APPROVED',
    approvedAmount: formatMoney(amt),
    authCode,
    cardBrand: 'VISA',
    cardLast4: '4242',
    failureReason: null
  };
}

function runHardwareDiagnosticCheck({
  device,
  simulateModeOverride = null,
  testType = 'SELF_TEST'
}) {
  const effectiveSim = simulateModeOverride || device.simulator_mode || 'HEALTHY';
  if (device.status === 'DISABLED') {
    return {
      outcome: 'FAIL',
      latencyMs: 0,
      simulatorMode: effectiveSim,
      summary: `${device.device_type} (${device.device_code}) is DISABLED.`,
      details: { protocol: device.driver_protocol, testType, hardwareStatus: device.status }
    };
  }

  if (effectiveSim === 'HEALTHY' && device.status === 'ONLINE') {
    return {
      outcome: 'PASS',
      latencyMs: 18,
      simulatorMode: effectiveSim,
      summary: `${device.device_type} (${device.device_code}) passed ${testType} via ${device.driver_protocol}.`,
      details: {
        protocol: device.driver_protocol,
        testType,
        endpointUri: device.endpoint_uri || null
      }
    };
  }

  return {
    outcome: effectiveSim === 'PAPER_OUT' ? 'DEGRADED' : 'FAIL',
    latencyMs: effectiveSim === 'TIMEOUT' ? 5000 : 35,
    simulatorMode: effectiveSim,
    summary: `${device.device_type} (${device.device_code}) reported ${effectiveSim} during ${testType}.`,
    details: {
      protocol: device.driver_protocol,
      testType,
      hardwareStatus: device.status,
      simulatedFault: effectiveSim
    }
  };
}

function computeStoreDayCloseSummary({
  sessions = [],
  payments = [],
  countedCashTotal = '0.0000',
  allowWithZeroSessions = false
}) {
  if (!allowWithZeroSessions && sessions.length === 0) {
    throw new BusinessRuleError('No POS shift sessions found for the selected store date scope.');
  }

  const openSessions = sessions.filter((s) => s.status === 'OPEN');
  if (openSessions.length > 0) {
    throw new BusinessRuleError(
      `Cannot submit store EOD close while ${openSessions.length} register shift(s) remain OPEN.`
    );
  }

  const registerIds = new Set(sessions.map((s) => s.register_id));
  let totalSalesGross = toDecimal('0');
  let totalRefundsGross = toDecimal('0');
  let expectedCashTotal = toDecimal('0');

  for (const s of sessions) {
    totalSalesGross = totalSalesGross.plus(toDecimal(s.total_sales_gross || 0));
    totalRefundsGross = totalRefundsGross.plus(toDecimal(s.total_refunds_gross || 0));
    expectedCashTotal = expectedCashTotal.plus(toDecimal(s.expected_cash_amount || 0));
  }

  const counted = toDecimal(countedCashTotal || 0);
  const variance = counted.minus(expectedCashTotal);

  const tenderBreakdown = {};
  for (const p of payments) {
    const method = p.payment_method || 'OTHER';
    const current = toDecimal(tenderBreakdown[method] || 0);
    const settled = p.net_settled_amount ?? p.amount ?? 0;
    tenderBreakdown[method] = formatMoney(current.plus(toDecimal(settled)));
  }

  return {
    registerCount: registerIds.size,
    sessionCount: sessions.length,
    openSessionCount: openSessions.length,
    totalSalesGross: formatMoney(totalSalesGross),
    totalRefundsGross: formatMoney(totalRefundsGross),
    expectedCashTotal: formatMoney(expectedCashTotal),
    countedCashTotal: formatMoney(counted),
    varianceTotal: formatMoney(variance),
    tenderBreakdown,
    sessionIds: sessions.map((s) => s.id)
  };
}

module.exports = {
  assertStoreEodMakerCheckerSoD,
  parseScannedBarcode,
  buildPrintableReceiptArtifacts,
  evaluatePrinterDriverDispatch,
  evaluateDrawerKick,
  evaluatePaymentTerminalIntent,
  runHardwareDiagnosticCheck,
  computeStoreDayCloseSummary
};
