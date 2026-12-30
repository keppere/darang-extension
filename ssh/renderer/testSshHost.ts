import type { ConnectionTestResult, TestStep } from '@shared/types/connectionTest.types';
import type {
  SshHostConfig,
  SshPortMessage,
  SshPrompt,
  SshPromptAnswer
} from '@ext/ssh/shared/types';
import { claimSessionPort, sshApi } from './ssh.api';
import { useSshStore } from './ssh.store';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('ssh-test');

const STEPS = [
  { id: 'reach', label: 'Reach host' },
  { id: 'hostkey', label: 'Host key' },
  { id: 'login', label: 'Log in' }
] as const;

function stepsUpTo(failed: (typeof STEPS)[number]['id'] | 'none'): TestStep[] {
  const at = failed === 'none' ? STEPS.length : STEPS.findIndex(s => s.id === failed);
  return STEPS.map((s, i) => ({ ...s, state: i < at ? 'ok' : i === at ? 'failed' : 'skipped' }));
}

/**
 * Connect and log in with an unsaved host config, then disconnect — the
 * connection dialog's Test button.
 *
 * It goes through the same host-key and login prompts as a real session (so
 * testing a new host is also when its key gets trusted), answered by `ask`.
 * The steps come from the statuses the session reports: `authenticating`
 * means the host was reached and its key accepted.
 */
export async function testSshHost(
  config: SshHostConfig,
  ask: (prompt: SshPrompt) => Promise<SshPromptAnswer>
): Promise<ConnectionTestResult> {
  const started = Date.now();
  const { sessionId } = await sshApi.test(config);
  const port = await claimSessionPort(sessionId);
  return new Promise(resolve => {
    let settled = false;
    let authenticating = false;
    let keyRejected = false;
    let keyPrompted = false;
    const finish = (result: ConnectionTestResult) => {
      if (settled) return;
      settled = true;
      port.close();
      // The worker ends a test on its own once logged in; this also covers a
      // failed or abandoned one. Closing an ended session is a no-op.
      void bestEffort(useSshStore.getState().closeSession(sessionId), 'close test session', log);
      resolve(result);
    };
    const fail = (error: string) =>
      finish({
        success: false,
        error,
        steps: stepsUpTo(
          authenticating ? 'login' : keyRejected || keyPrompted ? 'hostkey' : 'reach'
        )
      });
    port.onmessage = event => {
      const msg = event.data as SshPortMessage;
      if (msg.t === 'status') {
        const { status } = msg;
        if (status.state === 'authenticating') authenticating = true;
        else if (status.state === 'ready') {
          finish({ success: true, steps: stepsUpTo('none'), latencyMs: Date.now() - started });
        } else if (status.state === 'error') fail(status.message);
        else if (status.state === 'closed') fail(status.reason ?? 'The connection closed.');
      } else if (msg.t === 'prompt') {
        const hostKey =
          msg.prompt.kind === 'hostkey-unknown' || msg.prompt.kind === 'hostkey-mismatch';
        if (hostKey) keyPrompted = true;
        void ask(msg.prompt).then(answer => {
          if (answer.kind === 'hostkey' && answer.decision === 'reject') keyRejected = true;
          else if (hostKey) keyPrompted = false;
          port.postMessage({ t: 'prompt-answer', promptId: msg.promptId, answer });
        });
      }
    };
  });
}
