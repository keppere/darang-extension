import type { RunRows } from '@ext/http/shared/run/run.types';

/** One per tab that prepares a run. */
const MAX_KEPT = 5;

/** The rows that wait for a run, by id. Where they came from makes no difference here. */
export class KeptRows {
  private readonly kept = new Map<string, RunRows>();

  keep(dataId: string, rows: RunRows): void {
    this.kept.set(dataId, rows);
    for (const id of this.kept.keys()) {
      if (this.kept.size <= MAX_KEPT) break;
      this.kept.delete(id);
    }
  }

  get(dataId: string): RunRows {
    const rows = this.kept.get(dataId);
    if (!rows) throw new Error('The data is no longer there. Choose the file again.');
    return rows;
  }

  forget(dataId: string): void {
    this.kept.delete(dataId);
  }

  clear(): void {
    this.kept.clear();
  }
}
