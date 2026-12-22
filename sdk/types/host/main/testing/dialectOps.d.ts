import { C as CallDialectOp, a as CloseDialectStream, O as OpenDialectStream } from '../../../chunks/dialectStreams-CG5CAM4S.js';
import '@host/shared/dialects';
import 'electron';
import '@shared/types/ipc.events';

/** `ctx.dialects.callOp` for a test whose extension calls no dialect op: any call is a test bug. */
declare const unusedCallOp: CallDialectOp;
/** `ctx.dialects.openStream` for a test whose extension opens no dialect stream: any call is a test bug. */
declare const unusedOpenStream: OpenDialectStream;
/** `ctx.dialects.closeStream` for a test whose extension closes no dialect stream: any call is a test bug. */
declare const unusedCloseStream: CloseDialectStream;

export { unusedCallOp, unusedCloseStream, unusedOpenStream };
