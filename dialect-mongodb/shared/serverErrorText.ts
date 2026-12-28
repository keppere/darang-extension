// ──────────────────────────────────────────────
// serverErrorText.ts: a server's error as the window may show it. The server repeats the command it refused, with the session,
// the signature of the cluster's clock and the values of the user, and it can repeat a value of any length.
// ──────────────────────────────────────────────

import { redactMongoUris } from './mongoRedactor';

/** Longer than any reason of the server without the values in it. */
const MAX_LENGTH = 500;
const MAX_PARTS = 3;
const CAUSED_BY = ' :: caused by :: ';

const REFUSED_RE = /not authorized on (\S+) to execute command \{ "?(\w+)([\s\S]*)$/;
const WRITING_STAGE_RE = /\$(?:out|merge)"?:/;
const UNPLANNED_RE =
  /^error (?:processing|enumerating plans for) query: [\s\S]* planner returned error :: caused by :: /;
const BUILD_RE =
  /^Index build failed: [\da-f-]{36}: Collection [\s\S]*? \( [\da-f-]{36} \) :: caused by :: /;
const SCAN_RE = /collection scan stopped\. totalRecords[\s\S]*? :: caused by :: /;

/** Common mistakes, which the server words by its own insides. A collection's name can hold dots, a database's cannot. */
const PLAIN_TEXTS: readonly (readonly [RegExp, string])[] = [
  [/^ns (?:not found:?|does not exist:?) [^.\s]+\.([\s\S]+)$/, 'There is no collection "$1".'],
  [
    /^[\s\S]* :: caused by :: Collection \[[^.\]]+\.([\s\S]+)\] not found\.$/,
    'There is no collection "$1".'
  ],
  [/^index not found with name \[([\s\S]*)\]$/, 'There is no index "$1".'],
  [/^cannot find index ([\s\S]*) for ns [\s\S]*$/, 'There is no index "$1".'],
  [/^No index with name ([\s\S]*) exists in namespace [\s\S]*$/, 'There is no index "$1".'],
  [
    /^references non-existent analyzers: ([\s\S]*)$/,
    'The definition names an analyzer that does not exist: $1.'
  ],
  [/ must be within bounds \[(\d+)\.\.(\d+)\]$/, ' must be from $1 to $2.'],
  [/ must be a integer$/, ' must be a whole number.'],
  [
    /\bhint provided does not correspond to an existing index$/,
    'the collection has no index like the one in its hint.'
  ],
  [
    /^Index already exists with a different name: ([\s\S]*)$/,
    'The same index is there already, with the name "$1".'
  ],
  [
    /^An existing index has the same name as the requested index\.[\s\S]* name: "([^"]*)"[\s\S]*$/,
    'The name "$1" is taken by an index with other keys or options.'
  ],
  [
    /^An equivalent index already exists [\s\S]* existing index: [\s\S]*_fts: "text"[\s\S]* name: "([^"]*)"[\s\S]*$/,
    'A collection can have one text index, and this one has "$1". One text index can cover several fields.'
  ],
  [
    /^An equivalent index already exists [\s\S]* existing index: [\s\S]* name: "([^"]*)"[\s\S]*$/,
    'An index with the same keys and other options is there already: "$1".'
  ],
  [
    /(?:Can't|Could not) extract geo keys[\s\S]*$/,
    'a document has something else than a place in the field. A place is GeoJSON or a pair of coordinates.'
  ],
  [/"userCommand\.(?:indexes\[\d+\]\.)?/, '"']
];
const BUILD_DUPLICATE_RE = /^The index was not built: E11000 [\s\S]*? dup key: ([\s\S]*)$/;

/** Only a command has these. */
const COMMAND_RE = /\blsid"?: |\$clusterTime\b|\bsignature"?: \{/;

const READS: ReadonlySet<string> = new Set(['find', 'count', 'distinct', 'listCollections']);
const WRITES: ReadonlySet<string> = new Set([
  'insert',
  'update',
  'delete',
  'findAndModify',
  'bulkWrite',
  'create',
  'drop',
  'createIndexes',
  'dropIndexes',
  'renameCollection'
]);

/** The smallest of the built-in roles that allows a command, where one is known. */
function roleFor(command: string, rest: string): string | undefined {
  if (command === 'collMod') return 'dbAdmin';
  if (command === 'aggregate') return WRITING_STAGE_RE.test(rest) ? 'readWrite' : undefined;
  if (WRITES.has(command)) return 'readWrite';
  return READS.has(command) ? 'read' : undefined;
}

function refusedText(_all: string, database: string, command: string, rest: string): string {
  const role = roleFor(command, rest);
  const such = role ? `, such as ${role}` : '';
  return `Your user may not run ${command} on the database "${database}". It needs a role that allows it${such}.`;
}

/** From the first brace to the last: a value inside may hold braces of its own. */
function withoutCommand(text: string): string {
  if (!COMMAND_RE.test(text)) return text;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0) return text.slice(0, text.search(COMMAND_RE)).trimEnd();
  return `${text.slice(0, start)}{ … }${end > start ? text.slice(end + 1) : ''}`;
}

/** What it is about comes first in each part, and the reason itself is the last part. */
function shortened(text: string): string {
  if (text.length <= MAX_LENGTH) return text;
  const parts = text.split(CAUSED_BY);
  const shown = parts.length > MAX_PARTS ? [parts[0], ...parts.slice(1 - MAX_PARTS)] : parts;
  const each = Math.floor(MAX_LENGTH / shown.length);
  return shown
    .map(part => (part.length > each ? `${part.slice(0, each).trimEnd()} …` : part))
    .join(CAUSED_BY);
}

export function serverErrorText(message: string): string {
  const text = redactMongoUris(message)
    .replace(REFUSED_RE, refusedText)
    .replace(UNPLANNED_RE, 'The server could not plan this query: ')
    .replace(BUILD_RE, 'The index was not built: ')
    .replace(SCAN_RE, '')
    .replace(
      BUILD_DUPLICATE_RE,
      'The index was not built: several documents have the same value, $1'
    );
  const plain = PLAIN_TEXTS.reduce((said, [pattern, words]) => said.replace(pattern, words), text);
  return shortened(withoutCommand(plain));
}
