export function isRemoteLogin(env = process.env, platform = process.platform) {
  return Boolean(env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY)
    || (platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY);
}
