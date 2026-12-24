import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '@shared/utils/errors';

export interface Submit {
  readonly isRunning: boolean;
  readonly error?: string;
  /** The user asked for it once, so the problems of the form show. */
  readonly hasTried: boolean;
  /** `run` is false while the form has problems. */
  readonly submit: <T>(
    run: false | ((signal: AbortSignal) => Promise<T>),
    onDone: (result: T) => void
  ) => void;
  /** Stops what runs, or closes the dialog when nothing does. */
  readonly cancel: () => void;
}

/** What the button of a dialog runs. It is stopped on the server when the user stops it or the dialog goes. */
export function useSubmit(onClose: () => void): Submit {
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState<string>();
  const [hasTried, setHasTried] = useState(false);
  const running = useRef<AbortController>(undefined);
  useEffect(
    () => () => {
      running.current?.abort();
      running.current = undefined;
    },
    []
  );

  const start = async <T>(
    run: (signal: AbortSignal) => Promise<T>,
    onDone: (result: T) => void
  ): Promise<void> => {
    const controller = new AbortController();
    running.current = controller;
    setIsRunning(true);
    setError(undefined);
    try {
      const result = await run(controller.signal);
      // Also after a stop that came too late: the server did it.
      if (running.current === controller) onDone(result);
    } catch (err) {
      if (!controller.signal.aborted) setError(errorMessage(err));
    } finally {
      setIsRunning(false);
    }
  };

  return {
    isRunning,
    error,
    hasTried,
    submit: (run, onDone) => {
      setHasTried(true);
      if (run && !isRunning) void start(run, onDone);
    },
    cancel: () => {
      if (!isRunning) onClose();
      else running.current?.abort();
    }
  };
}
