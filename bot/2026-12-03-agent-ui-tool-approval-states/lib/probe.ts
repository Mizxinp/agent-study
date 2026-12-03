import type { ChatStatus, ToolUIPart } from 'ai';

export type ToolSample = {
  name: string;
  state: ToolUIPart['state'];
  automatic?: boolean;
  approved?: boolean;
  reason?: string;
  signature: boolean;
  output?: unknown;
};

export type Commit = { status: ChatStatus; tools: ToolSample[]; error?: string };

declare global {
  interface Window {
    approvalLab?: Commit[];
  }
}
