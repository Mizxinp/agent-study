import type { Capture, Observations } from './observations';
import type { Event } from './trace';

const protocolHeaders = {
  'content-type': 'text/event-stream',
  'cache-control': 'no-cache',
  'x-vercel-ai-ui-message-stream': 'v1',
  'x-accel-buffering': 'no',
};

function assess(checks: Record<string, boolean | undefined>, errors: string[] = []) {
  const missing = Object.keys(checks).filter(key => checks[key] === undefined);
  const failed = Object.values(checks).includes(false);
  const conclusion = errors.length || missing.length ? '无法运行' : failed ? '不支持' : '支持';
  return { conclusion, checks: Object.fromEntries(Object.entries(checks).map(([key, value]) => [key, value ?? null])),
    ...(errors.length ? { errors } : {}) };
}

function value<T>(capture: Capture<T>): T | undefined {
  return 'value' in capture ? capture.value : undefined;
}

function errors(...captures: Capture<unknown>[]) {
  return captures.flatMap(capture => 'error' in capture ? [capture.error] : []);
}

function relative(events: Event[], zero: number) {
  return events.map(e => ({ ...e, ms: Number((e.ms - zero).toFixed(3)) }));
}

function before(first: Event | undefined, second: Event | undefined) {
  return first && second ? first.ms < second.ms : undefined;
}

export function evaluate(observations: Observations) {
  const { stream, headersDirect, headersHttp, tee, disconnectA, disconnectB } = observations;
  const timeline = value(stream);
  const findServer = (name: string) => timeline?.server.find(e => e.name === name);
  const chunks = timeline?.client.filter(e => e.name === 'chunk') ?? [];
  const firstChunk = chunks[0];
  const lastChunk = chunks.at(-1);
  const firstEnqueue = findServer('first-enqueue');
  const lastEnqueue = findServer('last-enqueue');
  const serverClose = findServer('body-close');
  const clientEof = timeline?.client.find(e => e.name === 'body-eof');
  const promiseStart = findServer('promise-start');
  const promiseEnd = findServer('promise-end');
  const callback = findServer('after-callback');
  const streamTiming = timeline && {
    zero: 'server first-enqueue',
    server: relative(timeline.server, firstEnqueue?.ms ?? timeline.server[0]?.ms ?? 0),
    client: relative(timeline.client, firstEnqueue?.ms ?? timeline.server[0]?.ms ?? 0),
  };

  const headerMatches = (capture: typeof headersDirect) => {
    const headers = value(capture);
    return headers && Object.entries(protocolHeaders).every(([name, expected]) => headers[name] === expected);
  };

  const teeEvents = value(tee);
  const teeEvent = (name: string) => teeEvents?.find(e => e.name === name);
  const consumerStart = teeEvent('consume-start');
  const consumerEnd = teeEvent('consume-end');

  const disconnect = (capture: typeof disconnectA) => {
    const timeline = value(capture);
    const seen = (name: string) => timeline?.server.find(e => e.name === name);
    const end = seen('on-end')?.data;
    const anchor = timeline?.client.find(e => e.name === 'client-abort');
    return {
      outcome: typeof end === 'object' ? end : undefined,
      propagated: before(anchor, seen('request-signal-abort')),
      modelAborted: before(anchor, seen('model-signal-abort')),
      sdkAborted: before(anchor, seen('stream-text-on-abort')),
      timing: timeline && {
        zero: 'client-abort',
        client: relative(timeline.client, anchor?.ms ?? 0),
        server: relative(timeline.server, anchor?.ms ?? 0),
      },
    };
  };
  const a = disconnect(disconnectA);
  const b = disconnect(disconnectB);

  return {
    H1: {
      ...assess({
        separateReads: timeline && chunks.length > 1,
        firstReadBeforeLastEnqueue: before(firstChunk, lastEnqueue),
        lastEnqueueBeforeLastRead: before(lastEnqueue, lastChunk),
      }, errors(stream)),
      timing: streamTiming,
    },
    H2: {
      ...assess({ directHeadersMatch: headerMatches(headersDirect), httpHeadersMatch: headerMatches(headersHttp) },
        errors(headersDirect, headersHttp)),
      direct: value(headersDirect),
      http: value(headersHttp),
    },
    H3: {
      ...assess({
        consumerStartedBeforeReturn: before(consumerStart, teeEvent('response-return')),
        responseReturnedBeforeConsumerEnd: before(teeEvent('response-return'), consumerEnd),
        bodyReadableBeforeConsumerEnd: before(teeEvent('first-readable'), consumerEnd),
      }, errors(tee)),
      timing: teeEvents && { zero: 'consume-start', events: relative(teeEvents, consumerStart?.ms ?? 0) },
    },
    H4: {
      ...assess({
        requestAAborted: a.propagated,
        requestBAborted: b.propagated,
        modelAObservedAbort: a.modelAborted,
        modelBObservedAbort: b.modelAborted,
        sdkAObservedAbort: a.sdkAborted,
        sdkBObservedAbort: b.sdkAborted,
        withoutDrainCancelled: a.outcome && a.outcome.isCancelled === true
          && a.outcome.isAborted === false && a.outcome.outcome.status === 'unknown',
        withDrainAborted: b.outcome && b.outcome.isAborted === true
          && !Object.hasOwn(b.outcome, 'isCancelled') && b.outcome.outcome.status === 'aborted',
      }, errors(disconnectA, disconnectB)),
      withoutDrain: a,
      withDrain: b,
    },
    H5: {
      ...assess({
        callbackAfterHandlerReturn: before(findServer('handler-return'), callback),
        callbackAfterFirstRead: before(firstChunk, callback),
        callbackAfterServerBodyClose: before(serverClose, callback),
        promiseStartedBeforeFirstRead: before(promiseStart, firstChunk),
        promiseSettledAfterClientEof: before(clientEof, promiseEnd),
        shutdownRequestedBeforePromiseEnd: before(timeline?.client.find(e => e.name === 'shutdown-request'), promiseEnd),
        gracefulExitAfterPromiseEnd: before(promiseEnd, timeline?.client.find(e => e.name === 'server-exit')),
      }, errors(stream)),
      timing: streamTiming,
    },
  };
}
