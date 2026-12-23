// PesaTrack Role-Based UI Authorization Helpers
//
// Pure functions (no React/JSX) so they can be imported by Vitest without
// triggering JSX parsing in .js test files.
// Mirrors the backend RBAC policy (owner > admin > member > viewer) without
// modifying any backend behavior.

export const ROLE_HIERARCHY = { owner: 4, admin: 3, member: 2, viewer: 1 };

/**
 * Resolve the authenticated user's ID from the user object.
 * Backend auth responses use `id`; some legacy or mock data may use `userId`.
 */
export function getUserId(user) {
  if (!user) return undefined;
  return user.id !== undefined ? user.id : user.userId;
}

/**
 * Whether the user may create financial records (transactions, budgets,
 * savings goals). Viewers are read-only; owner/admin/member may create.
 */
export function canCreate(user) {
  if (!user) return false;
  return (
    user.role === "owner" ||
    user.role === "admin" ||
    user.role === "member"
  );
}

/**
 * Whether the user may edit or delete a specific record.
 * - owner/admin: any record in their workspace
 * - member: only records they created (record.createdBy === user.id)
 * - viewer: never
 */
export function canModifyRecord(user, record) {
  if (!user || !record) return false;
  if (user.role === "owner" || user.role === "admin") return true;
  if (user.role === "member") {
    const userId = getUserId(user);
    return (
      userId !== undefined &&
      record.createdBy !== undefined &&
      record.createdBy === userId
    );
  }
  return false;
}

/**
 * Whether the user may contribute to a specific savings goal.
 * Same ownership rules as canModifyRecord.
 */
export function canContributeToGoal(user, goal) {
  return canModifyRecord(user, goal);
}
