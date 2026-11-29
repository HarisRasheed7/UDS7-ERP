'use strict';

const {
  DEFAULT_SYSTEM_ROLES,
  DEFAULT_SOD_POLICIES,
  PERMISSION_SCOPES
} = require('@platform/shared');

async function listAllPlatformPermissions(db) {
  const res = await db.query(
    `SELECT id, code, module_slug, resource, action, description, is_sensitive
     FROM permissions
     ORDER BY module_slug ASC, resource ASC, action ASC`
  );
  return res.rows;
}

/**
 * Seeds default system roles, their dot-notation permission bindings,
 * default SoD policies, and assigns OWNER to the organization founder inside RLS tx.
 */
async function seedOrganizationAuthorization(client, organizationId, ownerUserId) {
  const permRes = await client.query('SELECT id, code FROM permissions');
  const permIdByCode = new Map(permRes.rows.map((r) => [r.code, r.id]));

  const createdRoles = {};
  for (const roleDef of Object.values(DEFAULT_SYSTEM_ROLES)) {
    const roleRes = await client.query(
      `INSERT INTO roles (organization_id, code, name, description, is_system, status)
       VALUES ($1, $2, $3, $4, TRUE, 'ACTIVE')
       ON CONFLICT (organization_id, code) DO UPDATE SET name = EXCLUDED.name
       RETURNING *`,
      [organizationId, roleDef.code, roleDef.name, roleDef.description]
    );
    const role = roleRes.rows[0];
    createdRoles[roleDef.code] = role;

    for (const permCode of roleDef.permissions) {
      const permId = permIdByCode.get(permCode);
      if (!permId) continue;
      await client.query(
        `INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
         VALUES ($1, $2, $3, 'ALLOW')
         ON CONFLICT (role_id, permission_id) DO NOTHING`,
        [organizationId, role.id, permId]
      );
    }
  }

  for (const sod of DEFAULT_SOD_POLICIES) {
    if (!permIdByCode.has(sod.permissionA) || !permIdByCode.has(sod.permissionB)) continue;
    await client.query(
      `INSERT INTO sod_policies
         (organization_id, code, name, permission_a, permission_b, enforce_maker_checker, enforcement_mode, status)
       VALUES
         ($1, $2, $3, $4, $5, $6, $7, 'ACTIVE')
       ON CONFLICT (organization_id, code) DO NOTHING`,
      [
        organizationId,
        sod.code,
        sod.name,
        sod.permissionA,
        sod.permissionB,
        sod.enforceMakerChecker,
        sod.enforcementMode
      ]
    );
  }

  if (ownerUserId && createdRoles.OWNER) {
    await client.query(
      `INSERT INTO user_role_assignments
         (organization_id, user_id, role_id, scope_type, scope_id, status, assigned_by)
       VALUES
         ($1, $2, $3, $4, NULL, 'ACTIVE', $2)
       ON CONFLICT DO NOTHING`,
      [organizationId, ownerUserId, createdRoles.OWNER.id, PERMISSION_SCOPES.ORGANIZATION]
    );
  }

  return createdRoles;
}

async function getMemberPermissionVersion(client, organizationId, userId) {
  const res = await client.query(
    `SELECT permission_version, is_owner, status
     FROM organization_memberships
     WHERE organization_id = $1 AND user_id = $2
     LIMIT 1`,
    [organizationId, userId]
  );
  return res.rows[0] || null;
}

async function loadUserAuthorizationBundle(client, organizationId, userId) {
  const [rolesRes, rolePermsRes, assignRes, sodRes] = await Promise.all([
    client.query('SELECT * FROM roles WHERE organization_id = $1', [organizationId]),
    client.query(
      `SELECT rp.role_id, rp.effect, p.code AS permission_code
       FROM role_permissions rp
       INNER JOIN permissions p ON p.id = rp.permission_id
       WHERE rp.organization_id = $1`,
      [organizationId]
    ),
    client.query(
      `SELECT *
       FROM user_role_assignments
       WHERE organization_id = $1 AND user_id = $2 AND status = 'ACTIVE'`,
      [organizationId, userId]
    ),
    client.query('SELECT * FROM sod_policies WHERE organization_id = $1 AND status = $2', [
      organizationId,
      'ACTIVE'
    ])
  ]);

  return {
    roles: rolesRes.rows,
    rolePermissions: rolePermsRes.rows,
    assignments: assignRes.rows,
    sodPolicies: sodRes.rows
  };
}

async function listOrganizationRoles(client, organizationId) {
  const res = await client.query(
    `SELECT * FROM roles WHERE organization_id = $1 ORDER BY is_system DESC, code ASC`,
    [organizationId]
  );
  return res.rows;
}

async function listRolePermissionsForRoles(client, organizationId) {
  const res = await client.query(
    `SELECT rp.role_id, rp.effect, p.code, p.module_slug, p.resource, p.action, p.is_sensitive
     FROM role_permissions rp
     INNER JOIN permissions p ON p.id = rp.permission_id
     WHERE rp.organization_id = $1
     ORDER BY p.code ASC`,
    [organizationId]
  );
  return res.rows;
}

async function findRoleById(client, organizationId, roleId) {
  const res = await client.query(
    'SELECT * FROM roles WHERE organization_id = $1 AND id = $2 LIMIT 1',
    [organizationId, roleId]
  );
  return res.rows[0] || null;
}

async function findRoleByCode(client, organizationId, code) {
  const res = await client.query(
    'SELECT * FROM roles WHERE organization_id = $1 AND code = $2 LIMIT 1',
    [organizationId, code]
  );
  return res.rows[0] || null;
}

async function insertCustomRole(client, { organizationId, code, name, description, parentRoleId }) {
  const res = await client.query(
    `INSERT INTO roles (organization_id, code, name, description, is_system, status, parent_role_id)
     VALUES ($1, $2, $3, $4, FALSE, 'ACTIVE', $5)
     RETURNING *`,
    [organizationId, code, name, description || null, parentRoleId || null]
  );
  return res.rows[0];
}

async function replaceRolePermissions(client, organizationId, roleId, grantPairs) {
  await client.query('DELETE FROM role_permissions WHERE organization_id = $1 AND role_id = $2', [
    organizationId,
    roleId
  ]);

  if (grantPairs.length === 0) return [];

  const codes = grantPairs.map((g) => g.code);
  const permRes = await client.query(
    'SELECT id, code FROM permissions WHERE code = ANY($1::varchar[])',
    [codes]
  );
  const permMap = new Map(permRes.rows.map((r) => [r.code, r.id]));

  const inserted = [];
  for (const grant of grantPairs) {
    const permId = permMap.get(grant.code);
    if (!permId) {
      const err = new Error(`Unknown permission code "${grant.code}".`);
      err.unknownPermissionCode = grant.code;
      throw err;
    }
    await client.query(
      `INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (role_id, permission_id) DO UPDATE SET effect = EXCLUDED.effect`,
      [organizationId, roleId, permId, grant.effect]
    );
    inserted.push({ code: grant.code, effect: grant.effect });
  }
  return inserted;
}

async function disableRole(client, organizationId, roleId) {
  const res = await client.query(
    `UPDATE roles
     SET status = 'DISABLED',
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, roleId]
  );
  return res.rows[0] || null;
}

async function listUserRoleAssignments(client, organizationId, userId) {
  const res = await client.query(
    `SELECT
       ura.*,
       r.code AS role_code,
       r.name AS role_name,
       r.status AS role_status
     FROM user_role_assignments ura
     INNER JOIN roles r ON r.id = ura.role_id AND r.organization_id = ura.organization_id
     WHERE ura.organization_id = $1 AND ura.user_id = $2
     ORDER BY ura.created_at DESC`,
    [organizationId, userId]
  );
  return res.rows;
}

async function insertUserRoleAssignment(
  client,
  { organizationId, userId, roleId, scopeType, scopeId, effectiveFrom, effectiveUntil, assignedBy }
) {
  const res = await client.query(
    `INSERT INTO user_role_assignments
       (organization_id, user_id, role_id, scope_type, scope_id, status, effective_from, effective_until, assigned_by)
     VALUES
       ($1, $2, $3, $4, $5, 'ACTIVE', $6, $7, $8)
     RETURNING *`,
    [
      organizationId,
      userId,
      roleId,
      scopeType,
      scopeId || null,
      effectiveFrom || null,
      effectiveUntil || null,
      assignedBy || null
    ]
  );
  return res.rows[0];
}

async function revokeUserRoleAssignment(client, organizationId, userId, assignmentId, revokedBy) {
  const res = await client.query(
    `UPDATE user_role_assignments
     SET status = 'REVOKED',
         revoked_at = NOW(),
         revoked_by = $4
     WHERE organization_id = $1 AND user_id = $2 AND id = $3 AND status = 'ACTIVE'
     RETURNING *`,
    [organizationId, userId, assignmentId, revokedBy || null]
  );
  return res.rows[0] || null;
}

async function revokeAllAssignmentsForRole(client, organizationId, roleId, revokedBy) {
  await client.query(
    `UPDATE user_role_assignments
     SET status = 'REVOKED',
         revoked_at = NOW(),
         revoked_by = $3
     WHERE organization_id = $1 AND role_id = $2 AND status = 'ACTIVE'`,
    [organizationId, roleId, revokedBy || null]
  );
}

async function bumpMemberPermissionVersion(client, organizationId, userId) {
  await client.query(
    `UPDATE organization_memberships
     SET permission_version = permission_version + 1,
         version = version + 1
     WHERE organization_id = $1 AND user_id = $2`,
    [organizationId, userId]
  );
}

async function bumpOrgPermissionVersions(client, organizationId) {
  await client.query(
    `UPDATE organization_memberships
     SET permission_version = permission_version + 1,
         version = version + 1
     WHERE organization_id = $1`,
    [organizationId]
  );
}

async function listSodPolicies(client, organizationId) {
  const res = await client.query(
    'SELECT * FROM sod_policies WHERE organization_id = $1 ORDER BY code ASC',
    [organizationId]
  );
  return res.rows;
}

async function recordAuthorizationAudit(
  client,
  tenantContext,
  { action, entityType, entityId = null, previousState = null, newState = null, ipAddress = null }
) {
  await client.query(
    `INSERT INTO audit_logs
       (organization_id, actor_user_id, actor_type, action, entity_type, entity_id,
        previous_state, new_state, request_id, correlation_id, ip_address)
     VALUES
       ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10, $11)`,
    [
      tenantContext.organizationId,
      tenantContext.userId,
      tenantContext.actorType || 'USER',
      action,
      entityType,
      entityId,
      previousState ? JSON.stringify(previousState) : null,
      newState ? JSON.stringify(newState) : null,
      tenantContext.requestId,
      tenantContext.correlationId,
      ipAddress
    ]
  );
}

module.exports = {
  listAllPlatformPermissions,
  seedOrganizationAuthorization,
  getMemberPermissionVersion,
  loadUserAuthorizationBundle,
  listOrganizationRoles,
  listRolePermissionsForRoles,
  findRoleById,
  findRoleByCode,
  insertCustomRole,
  replaceRolePermissions,
  disableRole,
  listUserRoleAssignments,
  insertUserRoleAssignment,
  revokeUserRoleAssignment,
  revokeAllAssignmentsForRole,
  bumpMemberPermissionVersion,
  bumpOrgPermissionVersions,
  listSodPolicies,
  recordAuthorizationAudit
};
