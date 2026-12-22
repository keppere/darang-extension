/** Messages from main to the pty-worker. */
type PtyWorkerRequest = {
    type: 'spawn';
    id: string;
    file: string;
    args: string[];
    cwd: string;
    env: Record<string, string>;
    cols: number;
    rows: number;
} | {
    type: 'write';
    id: string;
    data: string;
} | {
    type: 'resize';
    id: string;
    cols: number;
    rows: number;
} | {
    type: 'kill';
    id: string;
} | {
    type: 'pause';
    id: string;
} | {
    type: 'resume';
    id: string;
};
/** Messages from the pty-worker to main. */
type PtyWorkerMessage = {
    type: 'spawned';
    id: string;
} | {
    type: 'error';
    id: string;
    message: string;
} | {
    type: 'data';
    id: string;
    data: string;
} | {
    type: 'exit';
    id: string;
    exitCode: number;
    signal?: number | string;
};

type PtyEventListener = (msg: PtyWorkerMessage) => void;
interface PtyWorkerProcess {
    postMessage(msg: PtyWorkerRequest): void;
    /** The message itself: a utility process hands the parent what the child posted, with no event wrapper. */
    on(event: 'message', listener: (message: PtyWorkerMessage) => void): void;
    on(event: 'exit', listener: (code: number | null, signal: string | null) => void): void;
    /** Ends the process (a utility process has it; a test double may not). */
    kill?(): unknown;
}
type PtyFork = () => PtyWorkerProcess;
/**
 * Forks the pty-worker lazily through an injectable `fork` and routes its events.
 * When the worker exits unexpectedly, every live terminal gets an exit(-1) event and the
 * worker is respawned on the next spawn request.
 */
declare function createPtyHost(fork?: PtyFork): {
    /**
     * Sends a spawn request to the worker and registers a listener for events on this id.
     * The listener receives spawned/error/data/exit messages for this terminal only.
     */
    spawn(req: Extract<PtyWorkerRequest, {
        type: "spawn";
    }>, listener: PtyEventListener): void;
    send(msg: PtyWorkerRequest): void;
    removeListener(id: string): void;
    /** Terminates the worker process entirely (called on app quit). */
    kill(): void;
};
type PtyHost = ReturnType<typeof createPtyHost>;

export { createPtyHost };
export type { PtyHost, PtyWorkerMessage, PtyWorkerRequest };
