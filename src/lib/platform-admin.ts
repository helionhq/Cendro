export function parsePlatformAdminUserIds(configValue?: string | null) {
  return new Set((configValue ?? "").split(",").map((part) => part.trim()).filter(Boolean));
}

export function isPlatformAdmin(
  userId: string | null | undefined,
  configValue: string | null | undefined = process.env.PLATFORM_ADMIN_CLERK_USER_IDS,
) {
  const id = userId?.trim();
  return Boolean(id) && parsePlatformAdminUserIds(configValue).has(id!);
}
