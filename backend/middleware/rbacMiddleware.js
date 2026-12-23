// PesaTrack Role-Based Access Control Middleware
//
// Role hierarchy: owner (4) > admin (3) > member (2) > viewer (1)
//
// Usage in routes:
//   router.get("/", requireRole("member"), requireWorkspaceAccess(), handler);
//   router.put("/:id", requireRole("member"), requireWorkspaceAccess(), handler);

const ROLES = ["owner", "admin", "member", "viewer"];
const ROLE_HIERARCHY = { owner: 4, admin: 3, member: 2, viewer: 1 };

/**
 * Middleware factory: requires the authenticated user to have at least the given role.
 * Allowed roles (in ascending order): viewer, member, admin, owner.
 */
function requireRole(minRole) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: "Authentication required",
      });
    }
    if (!req.user.role || !ROLES.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: "No role assigned to user",
      });
    }
    if (ROLE_HIERARCHY[req.user.role] < ROLE_HIERARCHY[minRole]) {
      return res.status(403).json({
        success: false,
        message: "Insufficient permissions for this action",
      });
    }
    next();
  };
}

/**
 * Middleware: requires the authenticated user to belong to a workspace.
 */
function requireWorkspaceAccess() {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: "Authentication required",
      });
    }
    if (!req.user.workspaceId) {
      return res.status(403).json({
        success: false,
        message: "User is not assigned to a workspace",
      });
    }
    next();
  };
}

/**
 * Check whether a user can access a specific record.
 * - owner/admin: any record in their workspace
 * - member/viewer: only records they created (createdBy === userId)
 */
function canAccessRecord(record, user) {
  if (!record || !user) return false;
  if (record.workspaceId !== user.workspaceId) return false;
  if (user.role === "owner" || user.role === "admin") return true;
  return record.createdBy === user.userId;
}

module.exports = { ROLES, ROLE_HIERARCHY, requireRole, requireWorkspaceAccess, canAccessRecord };
