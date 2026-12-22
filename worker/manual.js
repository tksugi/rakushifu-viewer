import { DurableObject } from 'cloudflare:workers';

// Only the authenticated viewer and a validated calendar month determine the object.
export async function manualStore(objects, viewer, q) {
  const key = JSON.stringify([viewer.genre_id, viewer.store_id, viewer.staff_id,
    viewer.account_id, q.year, q.month]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return objects.ManualShiftObject.getByName(btoa(String.fromCharCode(...new Uint8Array(digest))));
}

function minutes(text) {
  if (typeof text !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) return NaN;
  return Number(text.slice(0, 2)) * 60 + Number(text.slice(3));
}

export function validate(input) {
  const start = minutes(input.start);
  let end = minutes(input.end);
  if (end < start) end += 1440;
  if (!(end > start) || !Array.isArray(input.rests) || input.rests.length > 12) return null;
  const rests = [];
  let worked = end - start;
  for (const pair of input.rests) {
    if (!Array.isArray(pair) || pair.length !== 2) return null;
    let [a, b] = pair.map(minutes);
    if (a < start) a += 1440;
    if (b < a) b += 1440;
    if (!(start <= a && a < b && b <= end)) return null;
    if (rests.some(([x, y]) => x < b && a < y)) return null;
    worked -= b - a;
    rests.push([a, b]);
  }
  if (!worked) return null;
  return { start, end, rests: rests.sort((a,b) => a[0]-b[0]), version: crypto.randomUUID() };
}

export class ManualShiftObject extends DurableObject {
  async read() {
    return Object.fromEntries(await this.ctx.storage.list());
  }
  async change(day, expected, value) {
    return this.ctx.storage.transaction(async tx => {
      const old = await tx.get(day);
      if ((old?.version ?? null) !== expected || (!old && !value)) return false;
      if (value) await tx.put(day, value);
      else await tx.delete(day);
      return true;
    });
  }
}
