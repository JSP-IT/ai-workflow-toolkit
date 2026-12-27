import type { Executor } from '../types.ts';
import { actionExecutors } from './actions.ts';
import { agentExecutor } from './agent.ts';
import { aiExecutors } from './ai.ts';
import { basicExecutors } from './basic.ts';

export const EXECUTORS: Readonly<Record<string, Executor>> = { ...basicExecutors, ...aiExecutors, ...actionExecutors, 'ai.agent': agentExecutor };
