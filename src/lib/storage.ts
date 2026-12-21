import { promises as fs } from "node:fs";
import path from "node:path";

export interface StorageAdapter {
  readJson<T>(key: string, fallback: T): Promise<T>;
  writeJson<T>(key: string, data: T): Promise<void>;
}

export class LocalFileStorageAdapter implements StorageAdapter {
  private readonly baseDir: string;

  constructor(baseDir = path.join(process.cwd(), "data")) {
    this.baseDir = baseDir;
  }

  private getFilePath(key: string): string {
    return path.join(this.baseDir, `${key}.json`);
  }

  async readJson<T>(key: string, fallback: T): Promise<T> {
    const filePath = this.getFilePath(key);
    try {
      const raw = await fs.readFile(filePath, "utf8");
      return JSON.parse(raw) as T;
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") {
        return fallback;
      }
      throw error;
    }
  }

  async writeJson<T>(key: string, data: T): Promise<void> {
    await fs.mkdir(this.baseDir, { recursive: true });
    const filePath = this.getFilePath(key);
    const tmpPath = `${filePath}.${Date.now()}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), "utf8");
    await fs.rename(tmpPath, filePath);
  }
}

export const storage: StorageAdapter = new LocalFileStorageAdapter();
