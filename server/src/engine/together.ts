import type { AiProvider, Batch, ChatRequest, ChatResult, EmbedRequest, EmbedResult, Usage } from '../ai/types.ts';
import type { AiAccess, AiConnection } from '../services/connections.ts';

/** The steps that ask the AI once for each item, so that their questions can be sent together. */
export const ASKS_ONCE: ReadonlySet<string> = new Set(['ai.generate', 'ai.summarize', 'ai.classify', 'ai.translate', 'ai.extract', 'ai.embed']);

type Outcome<T> = { value: T } | { error: unknown };

/**
 * Does the same step for many items with one request to a provider that takes many questions at a time. The step itself does
 * not know: each item asks as always, and the questions are sent when every item has asked or ended without asking.
 */
export async function together<T>(connection: AiConnection, tasks: ((ai: AiAccess) => Promise<T>)[]): Promise<{ outcomes: Outcome<T>[]; usage: (Usage & { model: string }) | null }> {
  const batch = connection.provider.batch!;
  const chats = new Gathering<ChatRequest, ChatResult>((r) => batch.chat(r));
  const embeds = new Gathering<EmbedRequest, EmbedResult>((r) => batch.embed(r));
  let thinking = tasks.length;
  const settled = () => {
    if (--thinking > 0) return;
    chats.send();
    embeds.send();
  };
  const outcomes = await Promise.all(
    tasks.map(async (task): Promise<Outcome<T>> => {
      let asked = false;
      const once = <Q, A>(gathering: Gathering<Q, A>, alone: (q: Q) => Promise<A>) => (question: Q): Promise<A> => {
        if (asked) return alone(question);
        asked = true;
        const answer = gathering.add(question);
        settled();
        return answer;
      };
      const provider: AiProvider = { ...connection.provider, chat: once(chats, connection.provider.chat), embed: once(embeds, connection.provider.embed) };
      try {
        return { value: await task({ open: async () => ({ ...connection, provider }) }) };
      } catch (error) {
        return { error };
      } finally {
        // It never got as far as a question, for example because its text was empty.
        if (!asked) {
          asked = true;
          settled();
        }
      }
    }),
  );
  return { outcomes, usage: chats.usage ?? embeds.usage };
}

class Gathering<Q, A> {
  usage: (Usage & { model: string }) | null = null;
  private readonly ask: (questions: Q[]) => Promise<Batch<A>>;
  private readonly waiting: { question: Q; resolve: (a: A) => void; reject: (e: unknown) => void }[] = [];

  constructor(ask: (questions: Q[]) => Promise<Batch<A>>) {
    this.ask = ask;
  }

  add(question: Q): Promise<A> {
    return new Promise((resolve, reject) => this.waiting.push({ question, resolve, reject }));
  }

  send(): void {
    const all = this.waiting.splice(0);
    if (all.length === 0) return;
    this.ask(all.map((w) => w.question)).then(
      ({ answers, usage, model }) => {
        this.usage = { ...usage, model };
        all.forEach((w, i) => {
          const answer = answers[i]!;
          if (answer instanceof Error) w.reject(answer);
          else w.resolve(answer);
        });
      },
      (err: unknown) => all.forEach((w) => w.reject(err)),
    );
  }
}
