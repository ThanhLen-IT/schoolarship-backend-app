// Database polling is shared on the server; Android receives pushed events.
// The notifications table remains authoritative when a client is disconnected.
function createNotificationDelivery({
  db,
  publish,
  onError = () => {},
  intervalMs = 1000,
}) {
  let timer,
    running = false;
  async function tick() {
    if (running) return;
    running = true;
    let c;
    try {
      c = await db.connect();
      await c.query('BEGIN');
      const { rows } =
        await c.query(`SELECT n.*,u.is_active AS owner_active FROM notification_events e
    JOIN notifications n ON n.id=e.notification_id JOIN users u ON u.id=n.user_id
    ORDER BY e.notification_id LIMIT 50 FOR UPDATE OF e SKIP LOCKED`);
      for (const n of rows) {
        if (n.owner_active && !n.is_read) await publish(n, c);
        await c.query(
          'DELETE FROM notification_events WHERE notification_id=$1',
          [n.id],
        );
      }
      await c.query('COMMIT');
    } catch (e) {
      if (c) await c.query('ROLLBACK').catch(() => {});
      onError(e);
    } finally {
      c?.release();
      running = false;
    }
  }
  return {
    tick,
    start() {
      if (!timer) {
        timer = setInterval(tick, intervalMs);
        timer.unref();
        tick();
      }
    },
    stop() {
      clearInterval(timer);
      timer = null;
    },
  };
}
module.exports = { createNotificationDelivery };
