import { describe, it, expect, vi } from 'vitest';
import { FlowController, HIGH_WATERMARK, LOW_WATERMARK } from './flowControl';

function make() {
  const pause = vi.fn();
  const resume = vi.fn();
  return { flow: new FlowController(pause, resume), pause, resume };
}

describe('FlowController', () => {
  it('pauses once when too much output is unacknowledged', () => {
    const { flow, pause } = make();
    flow.sent(HIGH_WATERMARK);
    expect(pause).not.toHaveBeenCalled();
    flow.sent(1);
    flow.sent(1000);
    expect(pause).toHaveBeenCalledTimes(1);
    expect(flow.isPaused).toBe(true);
  });

  it('resumes only after acks bring it below the low watermark', () => {
    const { flow, resume } = make();
    flow.sent(HIGH_WATERMARK + 1);
    flow.acked(HIGH_WATERMARK + 1 - LOW_WATERMARK);
    expect(resume).not.toHaveBeenCalled();
    flow.acked(1);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(flow.isPaused).toBe(false);
  });

  it('resumes on reset, so a detached session keeps draining into its headless screen', () => {
    const { flow, resume } = make();
    flow.sent(HIGH_WATERMARK + 1);
    flow.reset();
    expect(resume).toHaveBeenCalledTimes(1);
    flow.sent(HIGH_WATERMARK);
    expect(flow.isPaused).toBe(false);
  });

  it('ignores over-acking rather than going negative', () => {
    const { flow, pause } = make();
    flow.acked(10_000);
    flow.sent(HIGH_WATERMARK + 1);
    expect(pause).toHaveBeenCalledTimes(1);
  });
});
