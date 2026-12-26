import type {
  HttpCapture,
  HttpCheck,
  HttpRequestItem,
  HttpRequestTemplate
} from '@ext/http/shared/collection.types';
import { scriptTextsOf } from '@ext/http/shared/scripts/scriptTexts';
import type { SectionId } from './problemPlaces';

const SECTIONS: { id: SectionId; label: string }[] = [
  { id: 'messages', label: 'Messages' },
  { id: 'params', label: 'Params' },
  { id: 'headers', label: 'Headers' },
  { id: 'body', label: 'Body' },
  { id: 'sign-in', label: 'Sign-in' },
  { id: 'environment', label: 'Environment' },
  { id: 'checks', label: 'Checks' },
  { id: 'captures', label: 'Capture' },
  { id: 'scripts', label: 'Scripts' },
  { id: 'examples', label: 'Examples' },
  { id: 'settings', label: 'Settings' },
  { id: 'docs', label: 'Notes' }
];

/** What a WebSocket has, and what only the others have. */
const OF_SOCKET: ReadonlySet<SectionId> = new Set(['messages']);
const OF_REPLY: ReadonlySet<SectionId> = new Set(['body', 'checks', 'captures', 'examples']);

export const sectionsOf = ({ socket }: HttpRequestTemplate) =>
  SECTIONS.filter(({ id }) => !(socket ? OF_REPLY : OF_SOCKET).has(id));

/** Of one that is no WebSocket. */
export const firstSection = ({ body }: HttpRequestTemplate): SectionId =>
  body ? 'body' : 'params';

export const isSection = (value: string): value is SectionId =>
  SECTIONS.some(({ id }) => id === value);

const isOn = (entry: HttpCheck | HttpCapture): boolean =>
  entry.kind === 'unsupported' || entry.enabled !== false;

/** How much a section holds, for its tab. */
export function countIn(
  section: SectionId,
  {
    request,
    docs,
    checks = [],
    captures = [],
    scripts,
    examples = [],
    environment
  }: HttpRequestItem
): number {
  switch (section) {
    case 'params':
      return request.params.filter(({ enabled }) => enabled !== false).length;
    case 'headers':
      return request.headers.filter(({ enabled }) => enabled !== false).length;
    case 'body':
      return request.body ? 1 : 0;
    case 'messages':
      return request.socket?.messages?.length ?? 0;
    case 'checks':
      return checks.filter(isOn).length;
    case 'captures':
      return captures.filter(isOn).length;
    case 'scripts':
      return scriptTextsOf(request.socket ? { before: scripts?.before } : scripts).length;
    case 'examples':
      return examples.length;
    case 'environment':
      return (environment?.values ?? []).filter(({ enabled }) => enabled !== false).length;
    case 'docs':
      return docs ? 1 : 0;
    case 'sign-in':
    case 'settings':
      return 0;
    default:
      return section satisfies never;
  }
}
