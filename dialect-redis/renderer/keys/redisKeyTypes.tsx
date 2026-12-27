import {
  Activity,
  FileJson,
  Hash,
  List,
  Shapes,
  Trophy,
  Type,
  type LucideIcon
} from 'lucide-react';
import { REDIS_JSON_TYPE } from '@ext/dialect-redis/shared/redisModules';

interface RedisKeyTypeLook {
  readonly label: string;
  readonly Icon: LucideIcon;
  readonly className: string;
}

/** The types the Keys tab knows, by what `TYPE` answers, in the order its filter lists them. */
const LOOKS: Readonly<Record<string, RedisKeyTypeLook>> = {
  string: { label: 'string', Icon: Type, className: 'text-(--color-chart-1)' },
  hash: { label: 'hash', Icon: Hash, className: 'text-(--color-chart-2)' },
  list: { label: 'list', Icon: List, className: 'text-(--color-chart-3)' },
  set: { label: 'set', Icon: Shapes, className: 'text-(--color-chart-5)' },
  zset: { label: 'zset', Icon: Trophy, className: 'text-(--color-chart-4)' },
  stream: { label: 'stream', Icon: Activity, className: 'text-error' },
  [REDIS_JSON_TYPE]: { label: 'json', Icon: FileJson, className: 'text-warning' }
};

/** The filter's choice for every type (a select shows nothing for an empty value). */
export const EVERY_TYPE = 'every';

export const REDIS_TYPE_OPTIONS = [
  { value: EVERY_TYPE, label: 'All types' },
  ...Object.entries(LOOKS).map(([value, { label }]) => ({ value, label }))
];

/** What a type is called in the window: a module's type keeps the server's name. */
export function redisTypeLabel(type: string): string {
  return LOOKS[type]?.label ?? type;
}

export function RedisTypeIcon({ type, size = 14 }: { type: string; size?: number }) {
  const look = LOOKS[type];
  if (!look) return null;
  return <look.Icon size={size} className={look.className} aria-hidden="true" />;
}
