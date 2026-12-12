'use strict';

const domain = require('../../../server/src/modules/pos/domain/hardwareEngine');

describe('Phase 27 POS Hardware & Operational Extensions Domain Engine', () => {
  test('parses scanner prefix/suffix, UPC-A, EAN-13 variable price & variable weight barcodes', () => {
    const stripped = domain.parseScannedBarcode(']C1SKU-1001~', {
      barcodePrefixStrip: ']C1',
      barcodeSuffixStrip: '~'
    });
    expect(stripped.normalizedBarcode).toBe('SKU-1001');
    expect(stripped.lookupCode).toBe('SKU-1001');
    expect(stripped.symbology).toBe('CODE128_SKU');

    const varPrice = domain.parseScannedBarcode('2000123015990', {
      enableVariableWeightBarcode: true
    });
    expect(varPrice.symbology).toBe('EAN13_VARIABLE_PRICE');
    expect(varPrice.lookupCode).toBe('00123');
    expect(varPrice.embeddedPrice).toBe('15.9900');

    const varWeight = domain.parseScannedBarcode('2200456015009', {
      enableVariableWeightBarcode: true,
      weightUnitDefault: 'KG'
    });
    expect(varWeight.symbology).toBe('EAN13_VARIABLE_WEIGHT');
    expect(varWeight.lookupCode).toBe('00456');
    expect(varWeight.embeddedWeight).toBe('1.5000');
    expect(varWeight.weightUnit).toBe('KG');

    expect(() =>
      domain.parseScannedBarcode(']C1~', { barcodePrefixStrip: ']C1', barcodeSuffixStrip: '~' })
    ).toThrow(/empty/);
  });

  test('formats 80mm/58mm printable thermal receipt and escapes HTML fallback safely', () => {
    const artifacts = domain.buildPrintableReceiptArtifacts({
      documentType: 'SALE_RECEIPT',
      register: { register_code: 'REG-01', receipt_header: '<UDS7 Store>' },
      profile: { receipt_paper_width: '58MM' },
      transaction: {
        transaction_number: 'POS-000001',
        transaction_type: 'SALE',
        subtotal_amount: '50.0000',
        discount_amount: '5.0000',
        tax_amount: '4.5000',
        total_amount: '49.5000',
        change_due_amount: '0.5000'
      },
      lines: [{ quantity: '1', item_name: 'Espresso <Bag>', line_total: '50.0000' }],
      payments: [{ payment_method: 'CASH', tendered_amount: '50.0000' }]
    });

    expect(artifacts.payloadFormat).toBe('HTML_58MM');
    expect(artifacts.renderedPayload).toContain('POS-000001');
    expect(artifacts.fallbackHtml).toContain('&lt;UDS7 STORE&gt;');
    expect(artifacts.fallbackHtml).not.toContain('<Bag>');
  });

  test('evaluates printer driver success, PAPER_OUT/OFFLINE fallback, and drawer kick rules', () => {
    const okPrint = domain.evaluatePrinterDriverDispatch({
      device: { device_code: 'PRT-1', status: 'ONLINE', simulator_mode: 'HEALTHY' },
      profile: { printer_fallback_mode: 'BROWSER_PRINT', max_print_retries: 3 }
    });
    expect(okPrint.ok).toBe(true);
    expect(okPrint.status).toBe('PRINTED');

    const paperOut = domain.evaluatePrinterDriverDispatch({
      device: { device_code: 'PRT-1', status: 'ONLINE', simulator_mode: 'PAPER_OUT' },
      profile: { printer_fallback_mode: 'EMAIL_RECEIPT', max_print_retries: 3 },
      fallbackOnFailure: true
    });
    expect(paperOut.ok).toBe(false);
    expect(paperOut.status).toBe('FALLBACK_EMAIL');
    expect(paperOut.error).toMatch(/PAPER_OUT/);

    expect(() =>
      domain.evaluateDrawerKick({
        device: { device_code: 'DRW-1', status: 'ONLINE', simulator_mode: 'HEALTHY' },
        triggerReason: 'NO_SALE',
        auditNote: ''
      })
    ).toThrow(/audit note/);

    const fallbackKick = domain.evaluateDrawerKick({
      device: { device_code: 'DRW-1', status: 'OFFLINE', simulator_mode: 'OFFLINE' },
      triggerReason: 'NO_SALE',
      auditNote: 'Coin change swap'
    });
    expect(fallbackKick.kickStatus).toBe('FALLBACK_MANUAL');
  });

  test('evaluates payment terminal contracts and store-wide multi-register EOD math & SoD', () => {
    const approved = domain.evaluatePaymentTerminalIntent({
      device: { device_code: 'TRM-1', status: 'ONLINE', simulator_mode: 'HEALTHY' },
      requestedAmount: '75.5000'
    });
    expect(approved.status).toBe('APPROVED');
    expect(approved.approvedAmount).toBe('75.5000');
    expect(approved.cardLast4).toBe('4242');

    const declined = domain.evaluatePaymentTerminalIntent({
      device: { device_code: 'TRM-1', status: 'ONLINE', simulator_mode: 'DECLINED' },
      requestedAmount: '75.5000'
    });
    expect(declined.status).toBe('DECLINED');
    expect(declined.approvedAmount).toBe('0.0000');

    expect(() =>
      domain.computeStoreDayCloseSummary({
        sessions: [{ id: 's1', register_id: 'r1', status: 'OPEN' }],
        countedCashTotal: '100.0000'
      })
    ).toThrow(/remain OPEN/);

    const eod = domain.computeStoreDayCloseSummary({
      sessions: [
        {
          id: 's1',
          register_id: 'r1',
          status: 'CLOSED',
          total_sales_gross: '200.0000',
          total_refunds_gross: '10.0000',
          expected_cash_amount: '120.0000'
        },
        {
          id: 's2',
          register_id: 'r2',
          status: 'RECONCILED',
          total_sales_gross: '150.0000',
          total_refunds_gross: '0.0000',
          expected_cash_amount: '80.0000'
        }
      ],
      payments: [
        { payment_method: 'CASH', net_settled_amount: '150.0000' },
        { payment_method: 'CARD_TERMINAL', net_settled_amount: '190.0000' }
      ],
      countedCashTotal: '198.0000'
    });
    expect(eod.registerCount).toBe(2);
    expect(eod.sessionCount).toBe(2);
    expect(eod.totalSalesGross).toBe('350.0000');
    expect(eod.expectedCashTotal).toBe('200.0000');
    expect(eod.varianceTotal).toBe('-2.0000');
    expect(eod.tenderBreakdown.CARD_TERMINAL).toBe('190.0000');

    expect(() =>
      domain.assertStoreEodMakerCheckerSoD({ actorUserId: 'u1', submittedByUserId: 'u1' })
    ).toThrow(/Segregation of Duties/);
  });
});
