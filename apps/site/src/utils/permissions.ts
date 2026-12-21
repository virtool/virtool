import type { Permission } from "@virtool/contracts/permissions";

/** A permission as the API documentation describes it. */
export type PermissionDoc = {
  description: string;
  endpoints: string[];
};

// Typed as a full record so that a permission added to contracts fails the
// site typecheck until it is documented.
export const PERMISSION_DOCS: Record<Permission, PermissionDoc> = {
  create_ref: { description: "Create references.", endpoints: [] },
  create_sample: {
    description: "Create samples.",
    endpoints: ["POST /api/v1/samples"],
  },
  modify_hmm: { description: "Install and manage HMM data.", endpoints: [] },
  modify_subtraction: {
    description: "Create, edit, and delete subtractions.",
    endpoints: [],
  },
  remove_file: { description: "Delete uploaded files.", endpoints: [] },
  upload_file: {
    description: "Upload files.",
    endpoints: [
      "POST /api/v1/uploads",
      "POST /api/v1/uploads/{uploadId}/finalize",
      "DELETE /api/v1/uploads/{uploadId}",
    ],
  },
};

export const AUTHORIZATION_PAGE = "/docs/api/access";

export function getPermissionAnchor(name: Permission): string {
  return `permission-${name}`;
}
