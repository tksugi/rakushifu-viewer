import { DurableObject } from 'cloudflare:workers';
import japan from '@holiday-jp/holiday_jp';

export async function wageStore(objects, viewer) {
  const key = JSON.stringify([viewer.account_id, viewer.staff_id]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return objects.WageObject.getByName(btoa(String.fromCharCode(...new Uint8Array(digest))));
}

export class WageObject extends DurableObject {
  async read() {
    return await this.ctx.storage.get('rates') ?? { version: null, rates: [] };
  }

  async save(version, rates) {
    return this.ctx.storage.transaction(async tx => {
      const current = await tx.get('rates');
      if ((current?.version ?? null) !== version) return null;
      const next = { version: crypto.randomUUID(), rates };
      await tx.put('rates', next);
      return next;
    });
  }
}

const within = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;

// The base rate comes first. Strictly increasing ISO dates also rule out duplicates.
export function validRates(rates) {
  return Array.isArray(rates) && rates.length > 0 && rates.every((rate, i) => {
    if (!rate || Object.keys(rate).length !== 4) return false;
    const { start, wage, bonus, holiday } = rate;
    if (i === 0) {
      if (start !== null) return false;
    } else if (typeof start !== 'string' || !/^(?!0000)\d{4}-(0[1-9]|1[0-2])-01$/.test(start)
      || (i > 1 && start <= rates[i-1].start)) return false;
    if (!within(wage, 100000) || !within(bonus, 500)) return false;
    return holiday === null || (holiday && Object.keys(holiday).length === 3
      && within(holiday.amount, 100000) && typeof holiday.public === 'boolean'
      && Array.isArray(holiday.days) && holiday.days.every(day => within(day, 6))
      && new Set(holiday.days).size === holiday.days.length
      && (holiday.days.length > 0 || holiday.public));
  });
}

export function applyRate(q, rates) {
  const prefix = String(q.year).padStart(4, '0') + '-' + String(q.month).padStart(2, '0') + '-';
  const rate = rates.findLast(r => !r.start || r.start <= prefix + '01');
  q.hourly_wage = rate?.wage ?? 0;
  q.night_bonus_percent = rate?.bonus ?? 25;
  q.rate = rate ?? null;
  q.holidays = [];
  if (rate?.holiday?.public) {
    for (let d = 1; d <= 31; d++) {
      if (japan.isHoliday(prefix + String(d).padStart(2, '0'))) q.holidays.push(d);
    }
  }
}
