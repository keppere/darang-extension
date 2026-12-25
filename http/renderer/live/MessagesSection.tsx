import { useDeferredValue, useMemo, useRef, useState } from 'react';
import { Plus, Send, Trash2 } from 'lucide-react';
import type { HttpSocket } from '@ext/http/shared/collection.types';
import { fillProblemText } from '@ext/http/shared/fillProblemText';
import { holdsTypedCredential } from '@ext/http/shared/historyTemplate';
import type { HttpLiveChange } from '@ext/http/shared/live.types';
import type { HttpAsk } from '@ext/http/shared/send.types';
import { Button, Select } from '@host/renderer/ui';
import { errorMessage } from '@shared/utils/errors';
import { useEnvironmentsStore } from '../environments.store';
import { httpApi } from '../http.api';
import { AskPanel } from '../request/AskPanel';
import { LazyTextBox } from '../request/LazyTextBox';
import { NameField } from '../request/NameField';
import { markVariables, type VariableHint } from '../request/variableMarks';
import { addMessage, editMessage, removeMessage } from './messageEdits';

interface SendState {
  isSending?: boolean;
  problem?: { message: string; liveId: string };
  /** Nothing is sent until this is answered. It is about this text and this connection, and no other. */
  question?: { ask: HttpAsk; text: string; liveId: string };
}

interface Agreement {
  allowedSecrets: string[];
  shouldRemember?: boolean;
}

/** Sends messages over an open connection, and holds what came of the last one. */
function useMessageSender() {
  const [state, setState] = useState<SendState>({});
  const latest = useRef(0);
  const settle = (next: SendState) => {
    latest.current += 1;
    setState(next);
  };
  const send = async (liveId: string, text: string, agreed?: Agreement) => {
    settle({ isSending: true });
    const own = latest.current;
    let result: SendState = {};
    try {
      const sent = await httpApi.sendLive({ liveId, text, ...agreed });
      if (sent.kind === 'ask') result = { question: { ask: sent.ask, text, liveId } };
      else if (sent.kind === 'problems') {
        const message = sent.problems.map(fillProblemText).join(' ');
        result = { problem: { message, liveId } };
      }
    } catch (err) {
      result = { problem: { message: errorMessage(err), liveId } };
    }
    if (latest.current === own) settle(result);
    // It now lists one more address.
    if (agreed?.shouldRemember) await useEnvironmentsStore.getState().load();
  };
  return { ...state, send, dismiss: () => settle({}) };
}

export interface MessagesSectionProps {
  socket: HttpSocket;
  onEdit: (edit: (socket: HttpSocket) => HttpSocket) => void;
  /** The open connection. */
  live: HttpLiveChange | undefined;
  hintOf: VariableHint;
  /** While there is no connection, Ctrl+Enter opens one. */
  onConnect: () => void;
}

/** What to send over a WebSocket: any number of messages, which are saved with the request. */
export function MessagesSection({ socket, onEdit, live, hintOf, onConnect }: MessagesSectionProps) {
  const { messages = [] } = socket;
  const [chosenId, setChosenId] = useState<string>();
  const [draftId, setDraftId] = useState(() => crypto.randomUUID());
  const { isSending, problem, question, send, dismiss } = useMessageSender();
  const chosen = messages.find(({ id }) => id === chosenId) ?? messages.at(0);
  const { id, name, text } = chosen ?? { id: draftId, name: 'Message 1', text: '' };
  const findMarks = useMemo(() => (all: string) => markVariables(all, hintOf), [hintOf]);
  const shownText = useDeferredValue(text);
  const holdsCredential = useMemo(
    () => holdsTypedCredential({ kind: 'text', text: shownText }),
    [shownText]
  );
  const sendNow = () => {
    if (!live) onConnect();
    else if (!isSending) void send(live.liveId, text);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {messages.length > 1 && (
          <div className="w-44">
            <Select
              size="sm"
              aria-label="Saved message"
              value={id}
              options={messages.map(message => ({ value: message.id, label: message.name }))}
              onChange={event => {
                dismiss();
                setChosenId(event.target.value);
              }}
            />
          </div>
        )}
        <div className="w-44">
          <NameField
            key={id}
            label="Name of the message"
            name={name}
            onRename={next => onEdit(now => editMessage(now, id, { name: next.trim() || name }))}
          />
        </div>
        <Button
          size="sm"
          variant="ghost"
          icon={<Plus size={13} />}
          onClick={() => {
            const next = crypto.randomUUID();
            onEdit(now => addMessage(now, next));
            setChosenId(next);
          }}
        >
          New message
        </Button>
        {chosen && (
          <Button
            variant="icon"
            size="sm"
            title={`Delete ${name}`}
            aria-label={`Delete ${name}`}
            onClick={() => {
              onEdit(now => removeMessage(now, id));
              // The next one is another, even where this was the only one.
              setDraftId(crypto.randomUUID());
            }}
          >
            <Trash2 size={13} />
          </Button>
        )}
        <Button
          className="ml-auto"
          size="sm"
          variant={live ? 'primary' : 'secondary'}
          icon={<Send size={13} />}
          disabled={!live || isSending}
          title={live ? 'Send this message (Ctrl+Enter)' : 'Connect first'}
          data-testid="http-message-send"
          onClick={sendNow}
        >
          Send message
        </Button>
      </div>
      {question && question.text === text && live?.liveId === question.liveId && (
        <AskPanel
          ask={question.ask}
          isMessage
          onAnswer={({ isAllowed, shouldRemember }) => {
            if (!isAllowed) dismiss();
            else {
              void send(question.liveId, question.text, {
                allowedSecrets: question.ask.secrets,
                shouldRemember
              });
            }
          }}
        />
      )}
      {problem && (!live || live.liveId === problem.liveId) && (
        <p role="alert" className="text-error shrink-0 text-xs">
          Not sent: {problem.message}
        </p>
      )}
      <LazyTextBox
        key={id}
        label="Message"
        language={/^\s*[[{]/.test(text) ? 'json' : 'plaintext'}
        value={text}
        onChange={next => {
          // The editor also reports the text it was given.
          if (next !== text) onEdit(now => editMessage(now, id, { text: next }));
        }}
        findMarks={findMarks}
        onSubmit={sendNow}
        exposeAs="e2eHttpMessage"
      />
      {holdsCredential && (
        <p role="status" className="text-warning-text shrink-0 text-xs">
          This message holds what looks like a credential, and it is saved in the collection as
          plain text. Keep it as a secret of the environment, and write {'{{its name}}'} here.
        </p>
      )}
    </div>
  );
}
