import type { ChatStatus } from "ai";

export type ChatSample = {
  at: number;
  status: ChatStatus;
  text: string;
  assistants: number;
  error?: { name: string; message: string };
};

export type ObjectSample = {
  at: number;
  object?: unknown;
  loading: boolean;
  error?: string;
};

export type Probe = {
  chat: Record<string, ChatSample[]>;
  objects: Record<string, ObjectSample[]>;
  finishes: { at: number; object?: unknown; error?: string }[];
  requests: { at: number; method: string; abortedAt?: number; error?: string }[];
  lifecycle: string[];
  close: number;
  disposed?: boolean;
};

declare global {
  interface Window {
    lifecycleLab?: Probe;
  }
}

export function probe(): Probe {
  return window.lifecycleLab ??= {
    chat: {}, objects: {}, finishes: [], requests: [], lifecycle: [], close: 0,
  };
}
