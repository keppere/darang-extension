import {
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject
} from 'react';
import { withPickedFile, type BodyDrafts } from '@ext/http/shared/bodyKinds';
import type {
  HttpCapture,
  HttpCheck,
  HttpCollection,
  HttpRequestItem,
  HttpRequestTemplate,
  HttpSocket
} from '@ext/http/shared/collection.types';
import {
  editDocs,
  editRequest,
  editRequestItem,
  editScript,
  findRequest,
  renameItem
} from '@ext/http/shared/collectionEdits';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import type { HttpLiveChange } from '@ext/http/shared/live.types';
import { scriptTextsOf } from '@ext/http/shared/scripts/scriptTexts';
import { socketUrl, withSocketOfUrl } from '@ext/http/shared/socketRequest';
import type { HttpPreview, RequestProblem } from '@ext/http/shared/send.types';
import { importedScriptsOf } from '@ext/http/shared/transfer/importedScripts';
import { Badge, Tab, Tabs } from '@host/renderer/ui';
import { editCollection, useCollectionsStore } from '../collections/collections.store';
import { useItemEnvironment } from '../collections/itemEnvironments';
import { useEnvironmentsStore } from '../environments.store';
import { MessagesSection } from '../live/MessagesSection';
import { ResponsePane } from '../response/ResponsePane';
import { SignInSection } from '../signIn/SignInSection';
import { AskPanel } from './AskPanel';
import { BodySection } from './BodySection';
import { CaptureSection } from './checks/CaptureSection';
import { ChecksSection } from './checks/ChecksSection';
import { useCaptured } from './checks/useCaptured';
import { isProduction } from './confirmChange';
import { DocsSection } from './DocsSection';
import { EnvironmentNote } from './EnvironmentNote';
import { EnvironmentSection } from './EnvironmentSection';
import { ExamplesSection } from './examples/ExamplesSection';
import { HeadersSection } from './HeadersSection';
import { NameField } from './NameField';
import { ParamsSection } from './ParamsSection';
import { problemsIn, sectionOf, type SectionId } from './problemPlaces';
import { RequestBar } from './RequestBar';
import { ScriptsSection } from './scripts/ScriptsSection';
import {
  answerSend,
  cancelSend,
  lastResult,
  stopLive,
  useRequestSend,
  type RequestRef
} from './sends.store';
import { sendRequest, type SendOptions } from './sendRequest';
import { SettingsSection } from './SettingsSection';
import { SplitView } from './SplitView';
import { explained, type UnsavedUrl } from './UrlField';
import { usePreview } from './usePreview';
import { variableHints, type VariableHint } from './variableMarks';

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

const sectionsOf = ({ socket }: HttpRequestTemplate) =>
  SECTIONS.filter(({ id }) => !(socket ? OF_REPLY : OF_SOCKET).has(id));

/** Of one that is no WebSocket. */
const firstSection = ({ body }: HttpRequestTemplate): SectionId => (body ? 'body' : 'params');

const NO_PROBLEMS: readonly RequestProblem[] = [];

const isSection = (value: string): value is SectionId => SECTIONS.some(({ id }) => id === value);

const isOn = (entry: HttpCheck | HttpCapture): boolean =>
  entry.kind === 'unsupported' || entry.enabled !== false;

/** How much a section holds, for its tab. */
function countIn(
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

interface SectionTabsProps {
  section: SectionId;
  onChoose: (section: SectionId) => void;
  item: HttpRequestItem;
  problems: readonly RequestProblem[];
}

function SectionTabs({ section, onChoose, item, problems }: SectionTabsProps) {
  const hasImported = importedScriptsOf(item).length > 0;
  return (
    <Tabs value={section} onChange={value => isSection(value) && onChoose(value)}>
      {sectionsOf(item.request).map(({ id, label }) => {
        const count = countIn(id, item);
        const hasProblem = problems.some(problem => sectionOf(problem) === id);
        return (
          <Tab key={id} value={id} className="px-2.5! whitespace-nowrap">
            {label}
            {count > 0 && <span className="text-text-muted ml-1 text-xs">{count}</span>}
            {id === 'scripts' && hasImported && (
              <span
                className="text-text-muted ml-1"
                role="img"
                aria-label="Has scripts from an import, which do not run"
                title="Has scripts from an import, which do not run"
              >
                •
              </span>
            )}
            {hasProblem && (
              <span
                className="text-error ml-1"
                role="img"
                aria-label="Something here cannot be sent"
                title="Something here cannot be sent"
              >
                •
              </span>
            )}
          </Tab>
        );
      })}
    </Tabs>
  );
}

interface PreviewLinesProps {
  preview: Extract<HttpPreview, { ok: true }>;
  hasTemplate: boolean;
  isSocket: boolean;
}

/** Under the URL: what it becomes, and which captured values the request uses. */
function PreviewLines({ preview: { url, captured }, hasTemplate, isSocket }: PreviewLinesProps) {
  const shownUrl = isSocket ? socketUrl(url) : url;
  return (
    <>
      {hasTemplate && (
        <p
          className="text-text-muted truncate px-1.5 font-mono text-xs"
          title={shownUrl}
          data-testid="http-request-preview"
        >
          {shownUrl}
        </p>
      )}
      {captured.length > 0 && (
        <p className="text-text-muted truncate px-1.5 text-xs" data-testid="http-request-captured">
          Uses values captured from replies:{' '}
          <span className="font-mono">{captured.map(name => `{{${name}}}`).join(', ')}</span>
        </p>
      )}
    </>
  );
}

/** The changes a user makes to a request. */
function useRequestEdits({ collectionId, requestId }: RequestRef) {
  /** What it had as a WebSocket, for when it is one again. */
  const socketDraft = useRef<HttpSocket>({});
  const change = (patch: Partial<HttpRequestTemplate>) => {
    editCollection(collectionId, current =>
      editRequest(current, requestId, before => {
        if (before.socket && 'socket' in patch) socketDraft.current = before.socket;
        return { ...before, ...withSocketOfUrl(patch, before, socketDraft.current) };
      })
    );
  };
  const editSocket = (edit: (socket: HttpSocket) => HttpSocket) =>
    editCollection(collectionId, current =>
      editRequest(current, requestId, before =>
        // An editor can report its text once more after a method was chosen.
        before.socket ? { ...before, socket: edit(before.socket) } : before
      )
    );
  const changeItem = (patch: Pick<HttpRequestItem, 'checks'> | Pick<HttpRequestItem, 'captures'>) =>
    editCollection(collectionId, current =>
      editRequestItem(current, requestId, before => ({ ...before, ...patch }))
    );
  const chooseSocket = () => change({ socket: socketDraft.current });
  return { change, chooseSocket, editSocket, changeItem };
}

interface SectionViewProps {
  section: SectionId;
  collectionId: string;
  collection: HttpCollection;
  item: HttpRequestItem;
  environmentId: string | undefined;
  environment: HttpEnvironmentSummary | undefined;
  captured: ReturnType<typeof useCaptured>;
  /** The open connection. */
  live: HttpLiveChange | undefined;
  hintOf: VariableHint;
  /** Those of this section. */
  problems: ReturnType<typeof problemsIn>;
  edits: ReturnType<typeof useRequestEdits>;
  bodyDrafts: RefObject<BodyDrafts>;
  onSend: () => void;
}

function SectionView({
  section,
  collectionId,
  collection,
  item,
  environmentId,
  environment,
  captured,
  live,
  hintOf,
  problems,
  edits,
  bodyDrafts,
  onSend
}: SectionViewProps) {
  const { request, id: requestId } = item;
  const { socket } = request;
  const { change, changeItem, editSocket } = edits;
  const views: Record<SectionId, () => ReactNode> = {
    params: () => (
      <ParamsSection request={request} onChange={change} hintOf={hintOf} problems={problems} />
    ),
    headers: () => (
      <HeadersSection
        requestRef={{ collectionId, requestId }}
        headers={request.headers}
        hintOf={hintOf}
        problems={problems}
      />
    ),
    body: () => (
      <BodySection
        requestId={requestId}
        body={request.body}
        draftsRef={bodyDrafts}
        onChange={body => change({ body })}
        onPickFile={(path, partId) =>
          editCollection(collectionId, current =>
            editRequest(current, requestId, before => ({
              ...before,
              body: withPickedFile(before.body, path, partId)
            }))
          )
        }
        hintOf={hintOf}
        problems={problems}
        onSend={onSend}
      />
    ),
    messages: () => (
      <MessagesSection
        socket={socket ?? {}}
        onEdit={editSocket}
        // The event stream of the request it was before is still open.
        live={live?.kind === 'socket' ? live : undefined}
        hintOf={hintOf}
        onConnect={onSend}
      />
    ),
    'sign-in': () => (
      <SignInSection
        place={{ collectionId, itemId: requestId }}
        collection={collection}
        environmentId={environmentId}
        problem={problems.get(undefined)}
      />
    ),
    environment: () => (
      <EnvironmentSection
        requestRef={{ collectionId, requestId }}
        collection={collection}
        values={item.environment?.values ?? []}
        environment={environment}
        hintOf={hintOf}
        problems={problems}
      />
    ),
    checks: () => (
      <ChecksSection
        checks={item.checks ?? []}
        onChange={checks => changeItem({ checks })}
        hintOf={hintOf}
      />
    ),
    captures: () => (
      <CaptureSection
        captures={item.captures ?? []}
        onChange={captures => changeItem({ captures })}
        environment={environment}
        collectionVariables={collection.variables}
        values={item.environment?.values}
        captured={captured}
      />
    ),
    scripts: () => (
      <ScriptsSection
        requestId={requestId}
        requestName={item.name}
        scripts={item.scripts}
        imported={importedScriptsOf(item)}
        isSocket={socket !== undefined}
        onChange={(phase, text) =>
          editCollection(collectionId, now => editScript(now, requestId, phase, text))
        }
        onSend={onSend}
      />
    ),
    examples: () => (
      <ExamplesSection requestRef={{ collectionId, requestId }} examples={item.examples ?? []} />
    ),
    settings: () => (
      <SettingsSection
        settings={request.settings}
        onChange={settings => change({ settings })}
        protocols={
          socket && {
            value: socket.protocols ?? [],
            onChange: protocols => editSocket(now => ({ ...now, protocols })),
            problem: problems.get(undefined)
          }
        }
      />
    ),
    docs: () => (
      <DocsSection
        docs={item.docs}
        onChange={docs => editCollection(collectionId, now => editDocs(now, requestId, docs))}
      />
    )
  };
  return views[section]();
}

interface RequestEditorProps extends RequestRef {
  collection: HttpCollection;
  item: HttpRequestItem;
}

function RequestEditor({ collectionId, requestId, collection, item }: RequestEditorProps) {
  const requestRef = { collectionId, requestId };
  const { running, ended } = useRequestSend(requestRef);
  const chosenEnvironment = useItemEnvironment(collectionId, requestId);
  const { environmentId, values } = chosenEnvironment;
  const environment = useEnvironmentsStore(s => s.environments.find(e => e.id === environmentId));
  const captured = useCaptured(environmentId);
  const preview = usePreview(requestRef, collection, chosenEnvironment, captured);
  const [chosen, setChosen] = useState<{ section: SectionId; isSocket: boolean }>();
  const [unsavedUrl, setUnsavedUrl] = useState<UnsavedUrl>();
  const bodyDrafts = useRef<BodyDrafts>({});
  const hintOf = useMemo(
    () => variableHints(environment, collection.variables, captured, values),
    [environment, collection.variables, captured, values]
  );
  const problems = preview?.ok === false ? preview.problems : NO_PROBLEMS;
  const { request } = item;
  const { socket } = request;
  const isSocket = socket !== undefined;
  const [initial] = useState(() => firstSection(request));
  // The sections of the one say nothing about the other.
  const section = chosen?.isSocket === isSocket ? chosen.section : isSocket ? 'messages' : initial;
  const setSection = (next: SectionId) => setChosen({ section: next, isSocket });
  const live = running?.live;
  const edits = useRequestEdits(requestRef);
  const isUntouched = request.url === '' && ended?.result.kind !== 'problems';

  const send = async (options?: SendOptions) => {
    if (unsavedUrl) {
      setUnsavedUrl(explained(unsavedUrl));
      return;
    }
    const before = lastResult(requestRef);
    await sendRequest(requestRef, options);
    const result = lastResult(requestRef);
    if (result === before || result?.kind !== 'problems') return;
    const place = sectionOf(result.problems[0]);
    if (place !== 'url') setSection(place);
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.defaultPrevented)
      return;
    event.preventDefault();
    // As in the request bar, an open connection is stopped first.
    if (!live) void send();
  };

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      data-testid="http-request-pane"
      onKeyDown={handleKeyDown}
    >
      <div className="@container flex shrink-0 flex-col gap-1 p-3 pb-1">
        <div className="flex items-center gap-2">
          <NameField
            label="Request name"
            name={item.name}
            onRename={name =>
              editCollection(collectionId, current => renameItem(current, requestId, name))
            }
          />
          {isProduction(environment) && <Badge variant="error">Production</Badge>}
        </div>
        <RequestBar
          requestRef={requestRef}
          request={request}
          environment={environment}
          onChange={edits.change}
          onChooseSocket={edits.chooseSocket}
          unsavedUrl={unsavedUrl}
          onUnsavedUrlChange={setUnsavedUrl}
          hintOf={hintOf}
          problem={isUntouched ? undefined : problemsIn(problems, 'url').get(undefined)}
          isRunning={running !== undefined}
          stopLabel={live && (live.kind === 'socket' ? 'Disconnect' : 'Stop')}
          onStop={() => stopLive(requestRef)}
          onSignInTaken={() => setSection('sign-in')}
          onSend={() => void send()}
          onCancel={() => cancelSend(requestRef)}
        />
        <EnvironmentNote chosen={chosenEnvironment} />
        {preview?.ok && (
          <PreviewLines
            preview={preview}
            hasTemplate={request.url.includes('{{')}
            isSocket={request.socket !== undefined}
          />
        )}
      </div>
      <SplitView
        label="Resize the request and its reply"
        top={
          <>
            <div className="shrink-0 overflow-x-auto">
              <SectionTabs
                section={section}
                onChoose={setSection}
                item={item}
                problems={problems}
              />
            </div>
            <div
              className="@container flex min-h-0 flex-1 flex-col overflow-auto p-3"
              data-testid={`http-section-${section}`}
            >
              <SectionView
                section={section}
                collectionId={collectionId}
                collection={collection}
                item={item}
                environmentId={environmentId}
                environment={environment}
                captured={captured}
                live={live}
                hintOf={hintOf}
                problems={problemsIn(problems, section)}
                edits={edits}
                bodyDrafts={bodyDrafts}
                onSend={() => void send()}
              />
            </div>
          </>
        }
        bottom={
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-3">
            {running?.ask && (
              <AskPanel
                key={running.ask.origin}
                ask={running.ask}
                onAnswer={answer => void answerSend(requestRef, answer)}
              />
            )}
            <ResponsePane
              requestRef={requestRef}
              isSocket={socket !== undefined}
              onSend={() => void send()}
              onDownload={() => void send({ isDownload: true })}
            />
          </div>
        }
      />
    </div>
  );
}

/** One request of a collection. It reads and edits through the store, so every tab that shows the request is in step. */
export function RequestPane({ collectionId, requestId }: RequestRef) {
  const collection = useCollectionsStore(s => s.open[collectionId]?.collection);
  const item = collection && findRequest(collection, requestId);
  if (!item) {
    return (
      <div className="text-text-muted p-6 text-center text-xs" data-testid="http-request-gone">
        This request is no longer in the collection.
      </div>
    );
  }
  return (
    <RequestEditor
      key={`${collectionId}/${requestId}`}
      collectionId={collectionId}
      requestId={requestId}
      collection={collection}
      item={item}
    />
  );
}
