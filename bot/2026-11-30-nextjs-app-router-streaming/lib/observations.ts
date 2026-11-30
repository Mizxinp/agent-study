import type { Event } from './trace';

export type Capture<T> = { value: T } | { error: string };
export type Timeline = { server: Event[]; client: Event[] };
export type Observations = {
  transport: string;
  stream: Capture<Timeline>;
  headersDirect: Capture<Record<string, string>>;
  headersHttp: Capture<Record<string, string>>;
  tee: Capture<Event[]>;
  disconnectA: Capture<Timeline>;
  disconnectB: Capture<Timeline>;
};
