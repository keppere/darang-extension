import { isRecord } from '@shared/utils/guards';
import type {
  MockExample,
  MockParameter,
  MockRoute,
  MockSettings,
  MockStart
} from '@ext/http/shared/mock/mock.types';
import {
  delayProblem,
  isServedStatus,
  MAX_MOCK_CHARACTERS,
  MAX_MOCK_EXAMPLES,
  MAX_MOCK_PARAMETERS,
  MAX_MOCK_ROUTES,
  portProblem
} from '@ext/http/shared/mock/mockLimits';

/** What the window asks for, checked and copied field by field. Throws an error the user can read. */
class MockReader {
  private characters = 0;

  settings(value: unknown): MockSettings {
    if (!isRecord(value) || typeof value.delayMs !== 'number') throw unreadable();
    const problem = delayProblem(value.delayMs);
    if (problem) throw new Error(problem);
    if (Array.isArray(value.routes) && value.routes.length > MAX_MOCK_ROUTES) {
      throw new Error(
        `A mock server answers ${MAX_MOCK_ROUTES.toLocaleString('en')} requests at most.`
      );
    }
    return {
      routes: this.list(value.routes, MAX_MOCK_ROUTES, route => this.route(route)),
      delayMs: value.delayMs,
      allowsWebPages: value.allowsWebPages === true
    };
  }

  private route(value: Record<string, unknown>): MockRoute {
    const route = {
      requestId: this.text(value.requestId),
      method: this.text(value.method),
      path: this.text(value.path),
      query: this.parameters(value.query),
      examples: this.list(value.examples, MAX_MOCK_EXAMPLES, example => this.example(example)),
      exampleId: value.exampleId === undefined ? undefined : this.text(value.exampleId)
    };
    if (route.examples.length === 0 || !route.path.startsWith('/')) throw unreadable();
    return route;
  }

  private example(value: Record<string, unknown>): MockExample {
    const { status } = value;
    if (typeof status !== 'number' || !isServedStatus(status)) throw unreadable();
    return {
      id: this.text(value.id),
      name: this.text(value.name),
      status,
      statusText: this.text(value.statusText),
      headers: this.parameters(value.headers),
      body: value.body === undefined ? undefined : this.text(value.body)
    };
  }

  private parameters(value: unknown): MockParameter[] {
    return this.list(value, MAX_MOCK_PARAMETERS, entry => ({
      name: this.text(entry.name),
      value: this.text(entry.value)
    }));
  }

  private list<T>(
    value: unknown,
    maxLength: number,
    read: (entry: Record<string, unknown>) => T
  ): T[] {
    if (!Array.isArray(value) || value.length > maxLength) throw unreadable();
    return value.map(entry => {
      if (!isRecord(entry)) throw unreadable();
      return read(entry);
    });
  }

  private text(value: unknown): string {
    if (typeof value !== 'string') throw unreadable();
    this.characters += value.length;
    if (this.characters > MAX_MOCK_CHARACTERS) {
      throw new Error('The examples of this collection are too large for a mock server.');
    }
    return value;
  }
}

const unreadable = (): Error => new Error('The mock server was given something it cannot read.');

export function readCollectionId(value: unknown): string {
  const id = isRecord(value) ? value.collectionId : undefined;
  if (typeof id !== 'string' || id === '' || id.length > 200) throw unreadable();
  return id;
}

export function readMockSettings(value: unknown): MockSettings {
  return new MockReader().settings(value);
}

export function readMockStart(value: unknown): MockStart {
  const collectionId = readCollectionId(value);
  const port = isRecord(value) ? value.port : undefined;
  if (port !== undefined) {
    const problem = typeof port === 'number' ? portProblem(port) : 'The port is not a number.';
    if (problem) throw new Error(problem);
  }
  return {
    ...readMockSettings(value),
    collectionId,
    port: typeof port === 'number' ? port : undefined
  };
}
