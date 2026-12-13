/**
 * 把 Bus Host 的领域快照映射成 Relay 认识的 SealedSnapshot
 *
 * 外层只留 Relay 需要路由的字段，完整对象进 sealed；任务按 updatedAt 倒序取前 200
 */
import { Sealer } from "./relay-crypto.js";

export type DomainSnapshot = {
  agents?: Array<Record<string, unknown>>;
  tasks?: Array<Record<string, unknown>>;
  projects?: Array<Record<string, unknown>>;
  recentResults?: Array<Record<string, unknown>>;
  recentMessages?: Array<Record<string, unknown>>;
  seq?: number;
  generatedAt?: string;
};

export function sealSnapshot(
  domain: Record<string, unknown>,
  agentId: string,
  sealer: Sealer,
): Record<string, unknown> {
  const agents = ((domain.agents as Array<Record<string, unknown>> | undefined) ?? []).map((agent) => ({
    agentId,
    online: Boolean(agent.online ?? true),
    lastSeenAt: String(agent.lastSeenAt ?? ""),
    sealed: sealer.seal({ ...agent, agentId }, `agent:${agentId}`),
  }));

  const tasks = [...((domain.tasks as Array<Record<string, unknown>> | undefined) ?? [])]
    .sort((left, right) =>
      String(right.updatedAt ?? "").localeCompare(String(left.updatedAt ?? "")),
    )
    .slice(0, 200)
    .map((task) => ({
      id: String(task.id),
      agentId,
      updatedAt: String(task.updatedAt ?? ""),
      sealed: sealer.seal({ ...task, agentId }, `task:${agentId}:${String(task.id)}`),
    }));

  const projects = [
    {
      agentId,
      sealed: sealer.seal(
        ((domain.projects as Array<Record<string, unknown>> | undefined) ?? []).map(
          (project) => ({ ...project, agentId }),
        ),
        `projects:${agentId}`,
      ),
    },
  ];

  const recentResults = ((domain.recentResults as Array<Record<string, unknown>> | undefined) ?? []).map((result) => ({
    commandId: String(result.commandId),
    finishedAt: String(result.finishedAt ?? ""),
    sealed: sealer.seal(result, `result:${String(result.commandId)}`),
  }));

  const recentMessages = ((domain.recentMessages as Array<Record<string, unknown>> | undefined) ?? []).map((messages) => ({
    taskId: String(messages.taskId),
    agentId,
    fetchedAt: String(messages.fetchedAt ?? ""),
    sealed: sealer.seal(
      { ...messages, agentId },
      `messages:${agentId}:${String(messages.taskId)}`,
    ),
  }));

  return {
    agents,
    tasks,
    projects,
    recentResults,
    recentMessages,
    seq: Number.isInteger(domain.seq) ? domain.seq : 0,
    generatedAt: String(domain.generatedAt ?? new Date().toISOString()),
  };
}

export function openRelayCommand(
  sealedCommand: { id: string; agentId: string; sealed: string },
  agentId: string,
  sealer: Sealer,
): unknown {
  return sealer.open(sealedCommand.sealed, `command:${agentId}:${sealedCommand.id}`);
}
