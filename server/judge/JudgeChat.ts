export interface JudgeRequest {
  system: string;
  user: string;
  maxTokens: number;
  temperature?: number;
  json?: boolean;
  interactive?: boolean;
  timeoutMs?: number;
}

export type JudgeChat = (req: JudgeRequest) => Promise<string>;
