// Bounded, per-process protection in addition to the per-account email cooldown.
// For multiple API instances use a shared limiter at the reverse proxy.
const windows = new Map();
function rateLimitAuth(action, maximum, now = Date.now) {
  return (req, res, next) => {
    const time = now();
    if (windows.size >= 10000) {
      for (const [key, value] of windows)
        if (value.until <= time) windows.delete(key);
    }
    const key = `${action}:${req.user?.id || req.ip}`;
    let slot = windows.get(key);
    if (!slot || slot.until <= time) {
      if (windows.size >= 10000) {
        res.set('Retry-After', '900');
        return res
          .status(429)
          .json({
            success: false,
            retry_after_seconds: 900,
            message: 'Vui lòng thử lại sau khoảng 15 phút.',
          });
      }
      slot = { count: 0, until: time + 15 * 60 * 1000 };
      windows.set(key, slot);
    }
    if (++slot.count > maximum) {
      const seconds = Math.ceil((slot.until - time) / 1000);
      res.set('Retry-After', String(seconds));
      return res
        .status(429)
        .json({
          success: false,
          retry_after_seconds: seconds,
          message:
            'Bạn đã thử quá nhiều lần. Vui lòng thử lại sau khoảng ' +
            Math.ceil(seconds / 60) +
            ' phút.',
        });
    }
    next();
  };
}
module.exports = { rateLimitAuth };
