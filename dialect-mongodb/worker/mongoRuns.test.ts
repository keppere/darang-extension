import { MongoServerError, type ClientSession } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import { MongoRuns, type MongoKillReply, type MongoRun, type MongoRunKiller } from './mongoRuns';

const TIMING = { retryMs: 5, giveUpMs: 60, closeMs: 40 };

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<T>((onDone, onFail) => {
    resolve = onDone;
    reject = onFail;
  });
  return { promise, resolve, reject };
}

const interrupted = () => new MongoServerError({ message: 'interrupted', code: 11601 });
const tick = () => new Promise(resolve => setTimeout(resolve, 1));

function setup(reply: () => Promise<MongoKillReply> = async () => 'killed') {
  const sessions: { id: object; serverSession: { isDirty: boolean }; hasEnded: boolean }[] = [];
  const startSession = () => {
    const session = {
      id: { id: sessions.length },
      serverSession: { isDirty: false },
      hasEnded: false,
      endSession: async () => {
        session.hasEnded = true;
      }
    };
    sessions.push(session);
    return session as unknown as ClientSession;
  };
  const killer = {
    killSession: vi.fn<MongoRunKiller['killSession']>(reply),
    killByComment: vi.fn<MongoRunKiller['killByComment']>(async () => {}),
    close: vi.fn(async () => {})
  };
  return { sessions, killer, runs: new MongoRuns({ startSession }, killer, TIMING) };
}

describe('MongoRuns', () => {
  it('gives every run a session and comment of its own, and a time limit', async () => {
    const { runs, sessions } = setup();
    const read = (run: MongoRun) => Promise.resolve(run.options());
    const first = await runs.run(read);
    const second = await runs.run(read, { maxTimeMs: 5 });
    expect(first.comment).toMatch(/^darang:[0-9a-f-]{36}$/);
    expect(second.comment).not.toBe(first.comment);
    expect([first.maxTimeMS, second.maxTimeMS]).toEqual([60_000, 5]);
    expect(first.session).not.toBe(second.session);
    await tick();
    expect(sessions.map(session => session.hasEnded)).toEqual([true, true]);
  });

  it('kills the session of a stopped run and reports it as stopped', async () => {
    const call = deferred<never>();
    const { runs, sessions, killer } = setup(async () => {
      call.reject(interrupted());
      return 'killed';
    });
    const abort = new AbortController();
    const result = runs.run(() => call.promise, { signal: abort.signal });
    abort.abort();
    await expect(result).rejects.toMatchObject({ code: 'MONGO_STOPPED' });
    expect(killer.killSession).toHaveBeenCalledExactlyOnceWith(sessions[0].id);
    expect(killer.killByComment).not.toHaveBeenCalled();
  });

  it('sends nothing for a run that has settled', async () => {
    const { runs, killer } = setup();
    const abort = new AbortController();
    await expect(runs.run(async () => 7, { signal: abort.signal })).resolves.toBe(7);
    abort.abort();
    await tick();
    expect(killer.killSession).not.toHaveBeenCalled();
  });

  it('keeps the session until a late kill is answered, though the result is out', async () => {
    const answer = deferred<MongoKillReply>();
    const call = deferred<string>();
    const { runs, sessions } = setup(() => answer.promise);
    const abort = new AbortController();
    const result = runs.run(() => call.promise, { signal: abort.signal });
    abort.abort();
    call.resolve('finished');
    await expect(result).resolves.toBe('finished');
    await tick();
    expect(sessions[0].hasEnded).toBe(false);
    answer.resolve('killed');
    await tick();
    expect(sessions[0]).toMatchObject({ hasEnded: true, serverSession: { isDirty: false } });
  });

  it('never reuses a session whose kill got no answer', async () => {
    const call = deferred<string>();
    const { runs, sessions } = setup(async () => {
      call.resolve('finished');
      return 'unanswered';
    });
    const abort = new AbortController();
    const result = runs.run(() => call.promise, { signal: abort.signal });
    abort.abort();
    await result;
    await tick();
    expect(sessions[0]).toMatchObject({ hasEnded: true, serverSession: { isDirty: true } });
  });

  it('falls back to the comment when the server refuses to kill sessions', async () => {
    const call = deferred<never>();
    const { runs, killer } = setup(async () => 'refused');
    killer.killByComment.mockImplementation(async () => call.reject(interrupted()));
    const abort = new AbortController();
    let comment = '';
    const result = runs.run(
      run => {
        comment = run.options().comment;
        return call.promise;
      },
      { signal: abort.signal }
    );
    await tick();
    abort.abort();
    await expect(result).rejects.toMatchObject({ code: 'MONGO_STOPPED' });
    expect(killer.killByComment).toHaveBeenCalledExactlyOnceWith(comment);
  });

  it('kills again when the first kill came before the command', async () => {
    const call = deferred<never>();
    let kills = 0;
    const { runs, killer } = setup(async () => {
      if (++kills === 3) call.reject(interrupted());
      return 'killed';
    });
    const abort = new AbortController();
    const result = runs.run(() => call.promise, { signal: abort.signal });
    abort.abort();
    await expect(result).rejects.toMatchObject({ code: 'MONGO_STOPPED' });
    expect(killer.killSession).toHaveBeenCalledTimes(3);
  });

  it('says so when the server does not confirm the stop, and keeps the session until the call settles', async () => {
    const call = deferred<string>();
    const { runs, sessions } = setup();
    const abort = new AbortController();
    const result = runs.run(() => call.promise, { signal: abort.signal });
    abort.abort();
    await expect(result).rejects.toMatchObject({ code: 'MONGO_STOP_UNCONFIRMED' });
    expect(sessions[0].hasEnded).toBe(false);
    call.resolve('late');
    await tick();
    expect(sessions[0].hasEnded).toBe(true);
  });

  it('sends no further command of a stopped run', async () => {
    const { runs } = setup();
    const abort = new AbortController();
    const sent: string[] = [];
    const result = runs.run(
      async run => {
        run.options();
        sent.push('first');
        abort.abort();
        await tick();
        run.options();
        sent.push('second');
      },
      { signal: abort.signal }
    );
    await expect(result).rejects.toMatchObject({ code: 'MONGO_STOPPED' });
    expect(sent).toEqual(['first']);
  });

  it('starts nothing for a signal that is already aborted, or once closed', async () => {
    const { runs, sessions } = setup();
    const work = vi.fn(async () => 1);
    await expect(runs.run(work, { signal: AbortSignal.abort() })).rejects.toThrow('Stopped.');
    await runs.close();
    await expect(runs.run(work)).rejects.toThrow('Stopped.');
    expect(work).not.toHaveBeenCalled();
    expect(sessions).toHaveLength(0);
  });

  it('stops what is running when it closes, but does not wait for ever', async () => {
    const { runs, killer } = setup();
    const call = deferred<never>();
    const result = runs.run(() => call.promise);
    await runs.close();
    expect(killer.killSession).toHaveBeenCalled();
    expect(killer.close).toHaveBeenCalledOnce();
    call.reject(interrupted());
    await expect(result).rejects.toMatchObject({ code: 'MONGO_STOPPED' });
  });

  it('passes on an error that has nothing to do with the stop', async () => {
    const { runs } = setup();
    const failure = new Error('socket closed');
    await expect(runs.run(() => Promise.reject(failure))).rejects.toBe(failure);
  });
});
