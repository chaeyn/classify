import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { createRosterCache, ROSTER_CACHE_DIR, type RosterCacheStorage } from './rosterCache';

function cacheDirectory(): Directory {
  return new Directory(Paths.cache, ROSTER_CACHE_DIR);
}

const storage: RosterCacheStorage = {
  async read(name) {
    try {
      const file = new File(cacheDirectory(), name);
      if (!file.exists) return null;
      return await file.text();
    } catch {
      return null;
    }
  },

  async write(name, text) {
    let temp: File | null = null;
    try {
      const directory = cacheDirectory();
      if (!directory.exists) directory.create({ intermediates: true, idempotent: true });
      temp = new File(
        directory,
        `.${name}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}.tmp`,
      );
      await temp.write(text);
      const target = new File(directory, name);
      await temp.move(target, { overwrite: true });
      temp = null;
    } catch {
      try {
        if (temp?.exists) temp.delete();
      } catch {}
    }
  },

  async remove(name) {
    try {
      const file = new File(cacheDirectory(), name);
      if (file.exists) file.delete();
    } catch {}
  },

  async clear() {
    try {
      const directory = cacheDirectory();
      if (directory.exists) directory.delete();
    } catch {}
  },
};

export const rosterCache = createRosterCache({
  storage,
  digest: (text) => digestStringAsync(CryptoDigestAlgorithm.SHA256, text),
});
