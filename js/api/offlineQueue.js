/* =========================================================================
   Vintage Cool Ops — Field Offline Write Queue
   * Queues field sales & route debt payments locally when mobile data drops.
   * Deduplicates via client-generated UUIDs and auto-flushes on reconnect.
   ========================================================================= */

const QUEUE_KEY = 'vc_ops_offline_queue_v1';

export function getOfflineQueue() {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveQueue(items) {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(items));
  } catch {
    // storage full
  }
}

export function enqueueOfflineOp(op) {
  const q = getOfflineQueue();
  q.push({ ...op, queuedAt: Date.now() });
  saveQueue(q);
  return q.length;
}

export async function flushOfflineQueue(db) {
  const q = getOfflineQueue();
  if (!q.length || !db) return { flushed: 0, remaining: q.length };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { flushed: 0, remaining: q.length };
  }

  const remaining = [];
  let flushed = 0;

  for (const item of q) {
    try {
      if (item.kind === 'sale') {
        await db.upsert('day_sales', item.sale.id, item.sale);
        if (item.credit) {
          await db.upsert('credit_transactions', item.credit.id, item.credit);
        }
      } else if (item.kind === 'payment') {
        await db.upsert('customer_payments', item.payment.id, item.payment);
      } else if (item.kind === 'stock') {
        await db.upsert('stock_transactions', item.stock.id, item.stock);
      }
      flushed += 1;
    } catch (err) {
      // Keep failed item in queue so no field sale is ever lost
      remaining.push(item);
      if (err && (err.code === 'unavailable' || err instanceof TypeError)) {
        // Network still down — keep rest of queue intact
        const idx = q.indexOf(item);
        for (let j = idx + 1; j < q.length; j++) remaining.push(q[j]);
        break;
      }
    }
  }

  saveQueue(remaining);
  return { flushed, remaining: remaining.length };
}
