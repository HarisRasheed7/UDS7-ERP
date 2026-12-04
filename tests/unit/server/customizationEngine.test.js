'use strict';

describe('Phase 16 Custom Fields, Formula Sandbox, Permission Visibility & Schema Evolution', () => {
  let sandbox;
  let validation;

  beforeAll(async () => {
    sandbox = await import('../../../server/src/modules/customization/domain/sandbox.js');
    validation = await import('../../../server/src/modules/customization/domain/validation.js');
  });

  it('evaluates deterministic formulas safely and rejects all code/prototype injection patterns', () => {
    expect(
      sandbox.evaluateSafeFormula('ROUND((sellingPrice - standardCost) * 1.15, 2)', {
        sellingPrice: 120,
        standardCost: 80
      })
    ).toBe(46);
    expect(sandbox.evaluateSafeFormula('CONCAT("TIER-", tier)', { tier: 'GOLD' })).toBe(
      'TIER-GOLD'
    );
    expect(sandbox.evaluateSafeFormula('ABS(COALESCE(adj, -12.5))', {})).toBe(12.5);
    expect(sandbox.evaluateSafeFormula('sellingPrice / 0', { sellingPrice: 100 })).toBeNull();

    for (const unsafeExpr of [
      'eval("1+1")',
      'process.exit(1)',
      'require("fs")',
      'new Function("return 1")()',
      '<script>alert(1)</script>',
      'a.__proto__',
      'constructor',
      'x = 1; y = 2',
      'javascript:alert(1)',
      'alert(1)'
    ]) {
      expect(() => sandbox.validateFormulaExpression(unsafeExpr)).toThrow();
    }
  });

  it('validates custom field value types, bounds, URLs, selects, and formula write protection', () => {
    const emailDef = {
      field_key: 'compliance_email',
      label: 'Compliance Email',
      field_type: 'EMAIL',
      is_required: true,
      validation_rules: {}
    };
    expect(validation.validateAndNormalizeFieldValue(emailDef, 'Compliance@Acme.com')).toBe(
      'compliance@acme.com'
    );
    expect(() => validation.validateAndNormalizeFieldValue(emailDef, '')).toThrow(/required/i);
    expect(() => validation.validateAndNormalizeFieldValue(emailDef, 'not-an-email')).toThrow();

    const urlDef = {
      field_key: 'spec_url',
      label: 'Specification Link',
      field_type: 'URL',
      is_required: false,
      validation_rules: {}
    };
    expect(() => validation.validateAndNormalizeFieldValue(urlDef, 'javascript:alert(1)')).toThrow(
      /unsafe protocols rejected/i
    );
    expect(
      validation.validateAndNormalizeFieldValue(urlDef, 'https://docs.example.com/v1.pdf')
    ).toBe('https://docs.example.com/v1.pdf');

    const selectDef = {
      field_key: 'risk_tier',
      label: 'Risk Tier',
      field_type: 'SELECT',
      options: [
        { value: 'LOW', label: 'Low' },
        { value: 'HIGH', label: 'High' }
      ]
    };
    expect(validation.validateAndNormalizeFieldValue(selectDef, 'HIGH')).toBe('HIGH');
    expect(() => validation.validateAndNormalizeFieldValue(selectDef, 'UNKNOWN')).toThrow();

    const formulaDef = {
      field_key: 'margin_pct',
      label: 'Margin %',
      field_type: 'FORMULA',
      formula_expression: 'sellingPrice - standardCost'
    };
    expect(() => validation.validateAndNormalizeFieldValue(formulaDef, 99)).toThrow(/derived/i);
  });

  it('enforces field visibility permissions, schema evolution safety, and CSV injection sanitization', () => {
    const definitions = [
      {
        id: 'f1',
        field_key: 'public_note',
        label: 'Public Note',
        field_type: 'TEXT',
        status: 'ACTIVE',
        sort_order: 10
      },
      {
        id: 'f2',
        field_key: 'internal_margin_note',
        label: 'Internal Margin Note',
        field_type: 'TEXT',
        status: 'ACTIVE',
        view_permission: 'products.cost.view',
        sort_order: 20
      }
    ];
    const valueRows = [
      { field_key: 'public_note', value_json: 'Handle carefully' },
      { field_key: 'internal_margin_note', value_json: '42% supplier rebate' }
    ];

    const restricted = validation.resolveVisibleEntityCustomFields({
      definitions,
      valueRows,
      accessContext: { permissionSet: new Set(['customization.fields.view']) }
    });
    expect(restricted.values.public_note).toBe('Handle carefully');
    expect('internal_margin_note' in restricted.values).toBe(false);

    const authorized = validation.resolveVisibleEntityCustomFields({
      definitions,
      valueRows,
      accessContext: { permissionSet: new Set(['customization.fields.view', 'products.cost.view']) }
    });
    expect(authorized.values.internal_margin_note).toBe('42% supplier rebate');

    // Incompatible schema evolution blocked when saved values exist
    expect(() =>
      validation.validateFieldDefinitionEvolution(
        { field_key: 'warranty_years', field_type: 'DECIMAL' },
        { fieldType: 'BOOLEAN' },
        true
      )
    ).toThrow(/incompatible type/i);
    // Compatible widening allowed
    expect(() =>
      validation.validateFieldDefinitionEvolution(
        { field_key: 'qty_limit', field_type: 'INTEGER' },
        { fieldType: 'DECIMAL' },
        true
      )
    ).not.toThrow();

    // CSV formula injection escaping
    expect(validation.sanitizeCsvCell('=CMD|"/C calc"!A0')).toBe('"\'=CMD|""/C calc""!A0"');
    expect(validation.sanitizeCsvCell('+SUM(A1:A2)')).toBe("'+SUM(A1:A2)");
    expect(validation.sanitizeCsvCell('Clean Value')).toBe('Clean Value');
  });
});
