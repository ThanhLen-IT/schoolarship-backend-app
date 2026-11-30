// Bounded, per-process protection in addition to the per-account email cooldown.
// For multiple API instances use a shared limiter at the reverse proxy.
const windows = new Map();
function rateLimitAuth(action, maximum, now = Date.now) {
  return (req, res, next) => {
    const time = now();
    if (windows.size >= 10000) {
      for (const [key, value] of windows) if (value.until <= time) windows.delete(key);
    }
    const key = `${action}:${req.user?.id || req.ip}`;
    let slot = windows.get(key);
    if (!slot || slot.until <= time) {
      if (windows.size >= 10000) return res.status(429).json({ success: false, message: 'Vui lòng thử lại sau.' });
      slot = { count: 0, until: time + 15 * 60 * 1000 };
      windows.set(key, slot);
    }
    if (++slot.count > maximum) {
      res.set('Retry-After', String(Math.ceil((slot.until - time) / 1000)));
      return res.status(429).json({ success: false, message: 'Bạn đã thử quá nhiều lần. Vui lòng thử lại sau.' });
    }
    next();
  };
}
module.exports = { rateLimitAuth };
