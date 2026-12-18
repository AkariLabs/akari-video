export const LINUX_DISPLAY_ENV = "AKARI_EXPORT_LINUX_DISPLAY";

export function resolveLinuxDisplayMode({ platform, env = {} } = {}) {
  if (platform !== "linux") return "none";
  const mode = env[LINUX_DISPLAY_ENV];
  if (mode === "headless" || mode === "xvfb" || mode === "none") return mode;
  return env.DISPLAY || env.WAYLAND_DISPLAY ? "none" : "headless";
}
