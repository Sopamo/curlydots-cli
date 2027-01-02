import { isCertainSlot, isKnownSlot, type Slot, type SlotKind } from './slots';

export type SlotTrust = 'trusted' | 'unknown' | 'rejected';

interface Count {
  texts: Set<string>;
  keys: Set<string>;
}

/** Enough different strings to judge a position. */
const MAX_TRACKED_TEXTS = 20_000;

/**
 * Learns from a project which code positions hold translation keys. In a project where 200 of 210
 * strings passed to `say(...)` are keys, `say('apply')` is a usage of the key `apply`, while
 * `addEventListener('close')` is not a usage of `close`.
 */
export class SlotStatistics {
  private readonly counts = new Map<string, Count>();

  constructor(private readonly knownKeyCount: number) {}

  observe(slot: Slot, text: string, isKey: boolean): void {
    this.count(`${slot.kind}:${slot.name}`, text, isKey);
    if (slot.qualifiedName) this.count(`${slot.kind}:${slot.qualifiedName}`, text, isKey);
  }

  private count(id: string, text: string, isKey: boolean): void {
    let count = this.counts.get(id);
    if (!count) {
      count = { texts: new Set(), keys: new Set() };
      this.counts.set(id, count);
    }
    if (count.texts.size < MAX_TRACKED_TEXTS) count.texts.add(text);
    if (isKey) count.keys.add(text);
  }

  getTrust(slot: Slot): SlotTrust {
    const trust = this.judge(slot);
    if (trust === 'trusted' || !slot.qualifiedName) return trust;
    const qualified = this.judge({ ...slot, name: slot.qualifiedName });
    return qualified === 'trusted' ? qualified : trust;
  }

  /** A good part of the strings in this position are keys, but not enough to trust all of them. */
  isPlausible(slot: Slot): boolean {
    const count = this.counts.get(`${slot.kind}:${slot.name}`);
    return !!count && count.keys.size >= 10 && count.keys.size >= count.texts.size * 0.4;
  }

  /** Texts in positions that usually hold keys, although no key has this spelling. */
  *getUnknownTexts(): Generator<{ isKnownSlot: boolean; unknown: string[] }> {
    for (const [id, { texts, keys }] of this.counts) {
      const colon = id.indexOf(':');
      const slot: Slot = { kind: id.slice(0, colon) as SlotKind, name: id.slice(colon + 1) };
      yield {
        isKnownSlot: isKnownSlot(slot),
        unknown: [...texts].filter((text) => !keys.has(text)),
      };
    }
  }

  private judge(slot: Slot): SlotTrust {
    if (isCertainSlot(slot)) return 'trusted';
    const count = this.counts.get(`${slot.kind}:${slot.name}`);
    if (!count || slot.name === '') return 'unknown';
    const keys = count.keys.size;
    const share = keys / Math.max(count.texts.size, keys);

    if (isKnownSlot(slot)) {
      // Members are common names, so even the usual receivers need some proof.
      if (slot.kind === 'member') return share >= 0.5 ? 'trusted' : 'rejected';
      return share >= 0.2 || count.texts.size < 5 ? 'trusted' : 'unknown';
    }
    if (slot.kind === 'member') {
      // Two matching segments are hardly a coincidence: `language.menu.open`.
      if (slot.name.endsWith('.*')) return keys >= 10 && share >= 0.5 ? 'trusted' : 'rejected';
      // Enums share many words with a catalog: `LibraryTab.Movies`, `ItemKind.Episode`.
      return keys >= 20 && share >= 0.9 ? 'trusted' : 'rejected';
    }
    if (slot.kind === 'scope') return keys >= 2 && share >= 0.5 ? 'trusted' : 'rejected';
    const isProperty = slot.kind === 'property';
    if (keys >= 5 && share >= (isProperty ? 0.8 : 0.6)) return 'trusted';
    if (isProperty && keys >= 10 && share >= 0.65) return 'trusted';
    // When only some of the catalogs are known, even a translation function gets many unknown
    // strings. It still covers a good part of the known keys.
    if (keys >= 30 && keys >= this.knownKeyCount * 0.1 && share >= 0.3) return 'trusted';
    if (slot.kind === 'placeholder' || slot.kind === 'text') {
      return 'rejected';
    }
    return count.texts.size >= 8 && share < 0.2 ? 'rejected' : 'unknown';
  }
}
