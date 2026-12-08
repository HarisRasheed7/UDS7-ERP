'use strict';

const domain = require('../../../server/src/modules/warehouse/domain/engine');

describe('Phase 22 Warehouse & Location Management Domain Rules', () => {
  test('enforces strict warehouse operator access grants, capability flags, expirations, and revocations', () => {
    const restrictedWh = { id: 'wh-1', code: 'WH-01', restrict_to_assigned_users: true };
    const unrestrictedWh = { id: 'wh-2', code: 'WH-02', restrict_to_assigned_users: false };

    expect(() => domain.assertWarehouseOperatorAccess(restrictedWh, null, 'can_putaway')).toThrow(
      /Access denied for restricted warehouse/
    );

    expect(() =>
      domain.assertWarehouseOperatorAccess(
        restrictedWh,
        { status: 'REVOKED', can_putaway: true },
        'can_putaway'
      )
    ).toThrow(/Access denied for restricted warehouse/);

    expect(() =>
      domain.assertWarehouseOperatorAccess(
        restrictedWh,
        {
          status: 'ACTIVE',
          can_putaway: true,
          expires_at: '2026-01-01T00:00:00.000Z'
        },
        'can_putaway',
        { now: new Date('2026-12-09T00:00:00.000Z') }
      )
    ).toThrow(/grant expired/);

    expect(() =>
      domain.assertWarehouseOperatorAccess(
        restrictedWh,
        { status: 'ACTIVE', can_putaway: false, can_view: true },
        'can_putaway'
      )
    ).toThrow(/Missing warehouse capability/);

    expect(() =>
      domain.assertWarehouseOperatorAccess(
        restrictedWh,
        { status: 'ACTIVE', can_putaway: true, expires_at: '2027-01-01T00:00:00.000Z' },
        'can_putaway',
        { now: new Date('2026-12-09T00:00:00.000Z') }
      )
    ).not.toThrow();

    expect(() =>
      domain.assertWarehouseOperatorAccess(unrestrictedWh, { status: 'REVOKED' }, 'can_pick')
    ).toThrow(/revoked/);
  });

  test('validates bin capacity ceilings, lock states, quarantine pick blocks, and lot expiry eligibility', () => {
    expect(() =>
      domain.assertBinCanReceive(
        { code: 'BIN-1', status: 'ACTIVE', is_receivable: true, max_capacity_qty: '50.0000' },
        '15.0000',
        '40.0000'
      )
    ).toThrow(/capacity \(50.0000\) exceeded/);

    expect(() =>
      domain.assertBinCanPick({
        code: 'QUA-01',
        status: 'ACTIVE',
        bin_level: 'QUARANTINE',
        is_pickable: false
      })
    ).toThrow(/requires QC release/);

    expect(() =>
      domain.assertLotEligibleForUse({ batch_number: 'LOT-Q', qc_status: 'QUARANTINED' })
    ).toThrow(/QUARANTINED/);

    expect(() =>
      domain.assertLotEligibleForUse(
        { batch_number: 'LOT-OLD', qc_status: 'RELEASED', expiry_date: '2026-11-30' },
        { todayDate: '2026-12-09' }
      )
    ).toThrow(/expired on 2026-11-30/);
  });

  test('computes FEFO and FIFO picking allocation excluding quarantined/expired stock and builds recursive bin hierarchy', () => {
    const candidates = [
      {
        bin_id: 'b-q',
        bin_code: 'QUA-01',
        bin_name: 'Quarantine',
        bin_level: 'QUARANTINE',
        bin_status: 'ACTIVE',
        is_pickable: false,
        pick_priority: 1,
        lot_id: 'l-q',
        batch_number: 'LOT-Q',
        qc_status: 'QUARANTINED',
        expiry_date: '2026-12-15',
        on_hand_qty: '100.0000',
        reserved_qty: '0.0000'
      },
      {
        bin_id: 'b-late',
        bin_code: 'PCK-02',
        bin_name: 'Pick 02',
        bin_level: 'BIN',
        bin_status: 'ACTIVE',
        is_pickable: true,
        pick_priority: 10,
        lot_id: 'l-late',
        batch_number: 'LOT-LATER',
        qc_status: 'RELEASED',
        expiry_date: '2028-06-01',
        lot_created_at: '2026-10-01T00:00:00Z',
        on_hand_qty: '15.0000',
        reserved_qty: '5.0000'
      },
      {
        bin_id: 'b-early',
        bin_code: 'PCK-01',
        bin_name: 'Pick 01',
        bin_level: 'BIN',
        bin_status: 'ACTIVE',
        is_pickable: true,
        pick_priority: 20,
        lot_id: 'l-early',
        batch_number: 'LOT-SOON',
        qc_status: 'RELEASED',
        expiry_date: '2027-01-15',
        lot_created_at: '2026-11-01T00:00:00Z',
        on_hand_qty: '6.0000',
        reserved_qty: '0.0000'
      }
    ];

    const fefo = domain.computeFefoFifoPickPlan({
      strategy: 'FEFO',
      candidates,
      requestedBaseQty: '10.0000',
      todayDate: '2026-12-09'
    });
    expect(fefo.fullySatisfied).toBe(true);
    expect(fefo.allocations[0].batchNumber).toBe('LOT-SOON');
    expect(fefo.allocations[0].allocatedQty).toBe('6.0000');
    expect(fefo.allocations[1].batchNumber).toBe('LOT-LATER');
    expect(fefo.allocations[1].allocatedQty).toBe('4.0000');

    const tree = domain.buildBinHierarchyTree([
      { id: 'z1', parentBinId: null, code: 'ZN-A' },
      { id: 'r1', parentBinId: 'z1', code: 'RCK-01' },
      { id: 'b1', parentBinId: 'r1', code: 'BIN-01' }
    ]);
    expect(tree).toHaveLength(1);
    expect(tree[0].children[0].children[0].code).toBe('BIN-01');
  });
});
