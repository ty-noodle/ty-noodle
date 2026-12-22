import "server-only";

import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { hasSupabaseEnv } from "@/lib/supabase/env";
import { isValidAgentToken } from "@/lib/auth/agent-api-token";

export type AgentApiContext = {
  displayName: string;
  organizationId: string;
  userId: string;
};

type AgentAuthResult =
  | { ok: true; context: AgentApiContext }
  | { ok: false; status: 401 | 500; error: string };

type OrganizationRow = {
  id: string;
  is_active: boolean;
  slug: string;
};

type AdminUserRow = {
  display_name: string;
  id: string;
  is_active: boolean;
  role: "admin" | "member" | "warehouse";
};

/**
 * Authenticates an Agent API request via Bearer token and resolves the
 * target organization and active admin actor for audit columns.
 */
export async function requireAgentApiContext(request: Request): Promise<AgentAuthResult> {
  const configuredToken = process.env.AGENT_API_TOKEN;
  if (!configuredToken?.trim()) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  if (!isValidAgentToken(request.headers.get("authorization"), configuredToken)) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  if (!hasSupabaseEnv()) {
    return { ok: false, status: 500, error: "ยังไม่ได้ตั้งค่าการเชื่อมต่อ Supabase" };
  }

  const admin = getSupabaseAdmin();
  const preferredSlug =
    process.env.AGENT_ORGANIZATION_SLUG?.trim() ||
    process.env.SEED_ORGANIZATION_SLUG?.trim() ||
    null;

  let orgQuery = admin
    .from("organizations")
    .select("id, slug, is_active")
    .eq("is_active", true);

  if (preferredSlug) {
    orgQuery = orgQuery.eq("slug", preferredSlug);
  }

  const { data: organizations, error: orgError } = await orgQuery;
  if (orgError) {
    console.error("[agent-api:organization]", orgError);
    return { ok: false, status: 500, error: "ไม่สามารถโหลดข้อมูลองค์กรได้" };
  }

  const orgList = (organizations ?? []) as OrganizationRow[];
  if (orgList.length === 0) {
    return { ok: false, status: 500, error: "ไม่พบองค์กรที่ใช้งานอยู่สำหรับ Agent API" };
  }
  if (orgList.length > 1) {
    return {
      ok: false,
      status: 500,
      error: "พบหลายองค์กร กรุณาตั้งค่า AGENT_ORGANIZATION_SLUG",
    };
  }

  const organizationId = orgList[0].id;
  const preferredUserId = process.env.AGENT_USER_ID?.trim() || null;

  let userQuery = admin
    .from("app_users")
    .select("id, display_name, role, is_active")
    .eq("organization_id", organizationId)
    .eq("is_active", true);

  if (preferredUserId) {
    userQuery = userQuery.eq("id", preferredUserId);
  } else {
    userQuery = userQuery.eq("role", "admin").order("created_at", { ascending: true }).limit(1);
  }

  const { data: users, error: userError } = await userQuery;
  if (userError) {
    console.error("[agent-api:user]", userError);
    return { ok: false, status: 500, error: "ไม่สามารถโหลดข้อมูลผู้ดูแลระบบได้" };
  }

  const actor = ((users ?? []) as AdminUserRow[])[0];
  if (!actor) {
    return {
      ok: false,
      status: 500,
      error: "ไม่พบผู้ใช้สำหรับบันทึกออเดอร์ผ่าน Agent API",
    };
  }

  return {
    ok: true,
    context: {
      displayName: actor.display_name,
      organizationId,
      userId: actor.id,
    },
  };
}
