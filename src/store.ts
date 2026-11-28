// Minimal durable JSON store (one file per collection). Swappable for Postgres/Prisma.
import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from "node:fs";
import { join } from "node:path";

export const DATA_DIR = process.env.DEVFLOW_DATA_DIR ?? join(process.cwd(), "data");

export class Collection<T extends { id: string }> {
  private items = new Map<string, T>();
  private file: string;

  constructor(name: string) {
    mkdirSync(DATA_DIR, { recursive: true });
    this.file = join(DATA_DIR, `${name}.json`);
    if (existsSync(this.file)) {
      for (const item of JSON.parse(readFileSync(this.file, "utf8")) as T[]) this.items.set(item.id, item);
    }
  }
  all(): T[] {
    return [...this.items.values()];
  }
  get(id: string): T | undefined {
    return this.items.get(id);
  }
  put(item: T): T {
    this.items.set(item.id, item);
    this.flush();
    return item;
  }
  delete(id: string): boolean {
    const ok = this.items.delete(id);
    if (ok) this.flush();
    return ok;
  }
  private flush() {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.all(), null, 2));
    renameSync(tmp, this.file); // atomic replace
  }
}

export const newId = (prefix: string) =>
  `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
