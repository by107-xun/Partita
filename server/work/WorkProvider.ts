export type ExternalWorkState =
  | "submitted"
  | "queued"
  | "waiting_local"
  | "pending_approval"
  | "running"
  | "aggregating"
  | "succeeded"
  | "partial"
  | "failed"
  | "cancelled";

export interface WorkProviderCapability {
  id: string;
  name: string;
  description: string;
  risk: "read" | "act";
  destructive: boolean;
  supportsCancel: boolean;
  supportsIdempotency: boolean;
  supportsRefinement: boolean;
}

export interface WorkProviderDescriptor {
  id: string;
  name: string;
  version: number;
  capabilities: WorkProviderCapability[];
}

export interface WorkProviderHealth {
  online: boolean;
  ready: boolean;
  status: string;
  contractVersion?: number;
  note: string;
}

export interface ExternalWorkRequest {
  idempotencyKey: string;
  conversationId: string;
  task: string;
  workspace?: string;
  mode?: "auto" | "agent" | "route" | "team" | "full";
  selectionId?: string;
  priority?: "low" | "normal" | "high" | "urgent";
  riskClass?: "read_only" | "standard" | "elevated";
}

export interface ExternalWorkRef {
  providerId: string;
  externalTaskId: string;
  taskCode: string;
  duplicate: boolean;
  agent: string;
  routeId: string;
  target: string;
  pollPath: string;
}

export interface ExternalWorkTask {
  providerId: string;
  externalTaskId: string;
  taskCode: string;
  workItemCode: string | null;
  state: ExternalWorkState;
  providerState: string;
  terminal: boolean;
  cancellable: boolean;
  agent: string;
  routeId: string;
  target: string;
  createdAt: string;
  updatedAt: string;
  summary: string;
  error: string;
  quality: Record<string, unknown> | null;
  feedback: Record<string, unknown> | null;
  result: Record<string, unknown> | null;
}

export interface WorkFeedback {
  rating: "useful" | "incomplete" | "wrong_agent" | "retry";
  suggestedAgent?: string;
  comment?: string;
}

export interface WorkProvider {
  readonly id: string;
  describe(): Promise<WorkProviderDescriptor>;
  health(): Promise<WorkProviderHealth>;
  submit(request: ExternalWorkRequest): Promise<ExternalWorkRef>;
  getTask(externalTaskId: string): Promise<ExternalWorkTask>;
  cancel(externalTaskId: string, reason: string): Promise<ExternalWorkTask>;
  sendFeedback(externalTaskId: string, feedback: WorkFeedback): Promise<ExternalWorkTask>;
}
