interface BitmapCacheEntry {
  key: string;
  blob: Blob;
  promise: Promise<ImageBitmap>;
  bitmap?: ImageBitmap;
  refs: number;
  evicted: boolean;
  settled: boolean;
}

const MAX_CACHED_BITMAPS = 96;
const entries = new Map<string, BitmapCacheEntry>();

function closeEntry(entry: BitmapCacheEntry) {
  if (entry.bitmap) {
    entry.bitmap.close();
    entry.bitmap = undefined;
  }
}

function evictIfNeeded() {
  while (entries.size > MAX_CACHED_BITMAPS) {
    const oldestKey = entries.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = entries.get(oldestKey);
    entries.delete(oldestKey);
    if (!oldest) continue;
    oldest.evicted = true;
    if (oldest.refs === 0) {
      if (oldest.settled) closeEntry(oldest);
    }
  }
}

function createEntry(key: string, blob: Blob): BitmapCacheEntry {
  const entry: BitmapCacheEntry = {
    key,
    blob,
    promise: createImageBitmap(blob),
    refs: 0,
    evicted: false,
    settled: false,
  };
  entry.promise = entry.promise.then(
    (bitmap) => {
      entry.settled = true;
      if (entry.evicted && entry.refs === 0) {
        bitmap.close();
        entry.bitmap = undefined;
        if (entries.get(key) === entry) entries.delete(key);
        return bitmap;
      }
      entry.bitmap = bitmap;
      return bitmap;
    },
    (error) => {
      entry.settled = true;
      if (entries.get(key) === entry) entries.delete(key);
      throw error;
    },
  );
  entries.set(key, entry);
  evictIfNeeded();
  return entry;
}

export class AttachmentBitmapLease {
  private released = false;

  constructor(private readonly entry: BitmapCacheEntry) {
    this.entry.refs += 1;
  }

  get bitmap(): ImageBitmap | undefined {
    return this.entry.bitmap;
  }

  get promise(): Promise<ImageBitmap> {
    return this.entry.promise;
  }

  release(): void {
    if (this.released) return;
    this.released = true;
    this.entry.refs -= 1;
    if (this.entry.refs <= 0 && this.entry.evicted && this.entry.settled) {
      closeEntry(this.entry);
      if (entries.get(this.entry.key) === this.entry) entries.delete(this.entry.key);
    }
  }
}

export function acquireAttachmentBitmap(attachmentId: string, blob: Blob): AttachmentBitmapLease {
  const key = attachmentId || `blob:${blob.size}`;
  let entry = entries.get(key);
  if (entry && entry.blob !== blob) {
    if (entry.refs === 0 && entry.settled) closeEntry(entry);
    else entry.evicted = true;
    entries.delete(key);
    entry = undefined;
  }
  if (!entry) {
    entry = createEntry(key, blob);
  } else {
    entries.delete(key);
    entries.set(key, entry);
  }
  return new AttachmentBitmapLease(entry);
}

export function clearAttachmentBitmapCache(): void {
  for (const entry of entries.values()) {
    entry.evicted = true;
    if (entry.refs === 0 && entry.settled) closeEntry(entry);
  }
  entries.clear();
}
