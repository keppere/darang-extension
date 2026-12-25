import { C as CallDialectOp, a as CloseDialectStream, O as OpenDialectStream, S as StartDialectJob } from '../../../chunks/dialectStreams-8puBaKq1.js';
import '@host/shared/dialects';
import 'electron';
import '@shared/types/ipc.events';

/** `ctx.dialects.callOp` for a test whose extension calls no dialect op: any call is a test bug. */
declare const unusedCallOp: CallDialectOp;
/** `ctx.dialects.openStream` for a test whose extension opens no dialect stream: any call is a test bug. */
declare const unusedOpenStream: OpenDialectStream;
/** `ctx.dialects.startJob` for a test whose extension starts no job: any call is a test bug. */
declare const unusedStartJob: StartDialectJob;
/** `ctx.dialects.closeStream` for a test whose extension closes no dialect stream: any call is a test bug. */
declare const unusedCloseStream: CloseDialectStream;

export { unusedCallOp, unusedCloseStream, unusedOpenStream, unusedStartJob };
